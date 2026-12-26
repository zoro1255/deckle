import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { APP_CONFIG } from '../config/appConfig';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfInspectionResult {
  pageCount: number;
  title?: string;
  author?: string;
  isEncryptedOrDrm: boolean;
  drmReason?: string;
  imageHeavy: boolean;
  avgCharsPerPage: number;
  averageAspectRatio: number;
  coverBlob?: Blob;
}

export interface PdfOutlineNode {
  title: string;
  pageNumber: number | null;
  items: PdfOutlineNode[];
}

export interface OpenedPdfHandle {
  doc: PDFDocumentProxy;
  destroy: () => Promise<void>;
}

export async function openPdfDocument(
  source:
    | { kind: 'blob'; blob: Blob }
    | { kind: 'url'; url: string; headers?: Record<string, string> },
): Promise<OpenedPdfHandle> {
  if (source.kind === 'blob') {
    const ab = await source.blob.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(ab) });
    const doc = await loadingTask.promise;
    return { doc, destroy: () => loadingTask.destroy() };
  }
  const loadingTask = pdfjsLib.getDocument({
    url: source.url,
    httpHeaders: source.headers,
    disableRange: false,
    disableStream: false,
    disableAutoFetch: true,
  });
  const doc = await loadingTask.promise;
  return { doc, destroy: () => loadingTask.destroy() };
}

export function isPdfPasswordError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string };
  return (
    e.name === 'PasswordException' ||
    /password|encrypted/i.test(e.message || '')
  );
}

/**
 * Fast PDF import inspection: reads page count, title/author, and page 1 cover + text hint
 * without scanning all 6 pages up front.
 */
export async function inspectPdfBlob(blob: Blob): Promise<PdfInspectionResult> {
  let handle: OpenedPdfHandle | null = null;
  let doc: PDFDocumentProxy | null = null;
  try {
    handle = await openPdfDocument({ kind: 'blob', blob });
    doc = handle.doc;
    const pageCount = doc.numPages;

    let title: string | undefined;
    let author: string | undefined;
    try {
      const meta = await doc.getMetadata();
      const info = meta.info as Record<string, unknown> | undefined;
      if (typeof info?.Title === 'string' && info.Title.trim()) title = info.Title.trim();
      if (typeof info?.Author === 'string' && info.Author.trim()) author = info.Author.trim();
    } catch {
      // Ignore missing PDF details
    }

    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const aspectRatio = vp.width > 0 ? vp.height / vp.width : 1.4;

    const textContent = await page.getTextContent();
    const charCount = textContent.items.reduce((sum, item) => {
      if ('str' in item) return sum + item.str.trim().length;
      return sum;
    }, 0);

    let hasImageOp = false;
    try {
      const ops = await page.getOperatorList();
      const imgOps = new Set<number>([
        pdfjsLib.OPS.paintImageXObject,
        pdfjsLib.OPS.paintInlineImageXObject,
        pdfjsLib.OPS.paintImageXObjectRepeat,
      ]);
      hasImageOp = ops.fnArray.some((fn) => imgOps.has(fn));
    } catch {
      // Ignore
    }

    let coverBlob: Blob | undefined;
    if (typeof document !== 'undefined') {
      const scale = Math.min(
        APP_CONFIG.thumbnailMaxWidth / Math.max(1, vp.width),
        APP_CONFIG.thumbnailMaxHeight / Math.max(1, vp.height),
      );
      const cvp = page.getViewport({ scale: Math.max(0.2, scale) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(cvp.width));
      canvas.height = Math.max(1, Math.round(cvp.height));
      await page.render({ canvas, viewport: cvp }).promise;
      coverBlob = await new Promise<Blob | undefined>((resolve) =>
        canvas.toBlob((b) => resolve(b ?? undefined), 'image/webp', 0.8),
      );
    }

    page.cleanup();
    const imageHeavy = (hasImageOp && charCount < 80) || charCount < 25;

    return {
      pageCount,
      title,
      author,
      isEncryptedOrDrm: false,
      imageHeavy,
      avgCharsPerPage: charCount,
      averageAspectRatio: aspectRatio,
      coverBlob,
    };
  } catch (err) {
    if (isPdfPasswordError(err)) {
      return {
        pageCount: 0,
        isEncryptedOrDrm: true,
        drmReason:
          'This PDF is locked with a password. Deckle cannot open locked files.',
        imageHeavy: false,
        avgCharsPerPage: 0,
        averageAspectRatio: 1.4,
      };
    }
    throw err;
  } finally {
    if (handle) {
      await handle.destroy().catch(() => undefined);
    }
  }
}

export async function getPdfOutline(doc: PDFDocumentProxy): Promise<PdfOutlineNode[]> {
  try {
    const raw = await doc.getOutline();
    if (!raw || raw.length === 0) return [];
    const resolveNode = async (node: (typeof raw)[number]): Promise<PdfOutlineNode> => {
      let pageNumber: number | null = null;
      if (node.dest) {
        try {
          const dest =
            typeof node.dest === 'string' ? await doc.getDestination(node.dest) : node.dest;
          if (dest && dest[0]) {
            const idx = await doc.getPageIndex(dest[0] as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
            pageNumber = idx + 1;
          }
        } catch {
          pageNumber = null;
        }
      }
      const items = await Promise.all((node.items ?? []).map(resolveNode));
      return { title: node.title || 'Untitled', pageNumber, items };
    };
    return Promise.all(raw.map(resolveNode));
  } catch {
    return [];
  }
}

export async function searchPdfText(
  doc: PDFDocumentProxy,
  query: string,
  maxResults = 40,
): Promise<Array<{ pageNumber: number; excerpt: string }>> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const results: Array<{ pageNumber: number; excerpt: string }> = [];
  for (let p = 1; p <= doc.numPages && results.length < maxResults; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const full = tc.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ');
    const idx = full.toLowerCase().indexOf(q);
    if (idx !== -1) {
      const start = Math.max(0, idx - 32);
      const end = Math.min(full.length, idx + q.length + 64);
      results.push({ pageNumber: p, excerpt: full.slice(start, end) });
    }
    page.cleanup();
  }
  return results;
}
