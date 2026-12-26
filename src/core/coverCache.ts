import type { LibraryItem } from '../types/library';
import { openArchiveSession } from './archiveService';
import { openPdfDocument } from './pdfService';
import { resolveItemBlob } from './storage';

const MAX_LARGE_COVERS = 8;
const MAX_WIDTH = 640;
const MAX_HEIGHT = 920;

interface CacheEntry {
  url: string;
  refs: number;
}

const lru = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string | null>>();

function evictIfNeeded(): void {
  while (lru.size > MAX_LARGE_COVERS) {
    let evicted = false;
    for (const [k, entry] of lru.entries()) {
      if (entry.refs <= 0) {
        URL.revokeObjectURL(entry.url);
        lru.delete(k);
        evicted = true;
        break;
      }
    }
    if (!evicted) break;
  }
}

async function scaleToBlob(source: Blob): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  const tmpUrl = URL.createObjectURL(source);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = tmpUrl;
    });
    const scale = Math.min(MAX_WIDTH / Math.max(1, img.width), MAX_HEIGHT / Math.max(1, img.height), 1);
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.86),
    );
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(tmpUrl);
  }
}

async function renderLargeCoverBlob(item: LibraryItem): Promise<Blob | null> {
  if (item.sourceKind === 'cloud' && item.offlineState !== 'available-offline') return null;
  const fileBlob = await resolveItemBlob(item);
  if (!fileBlob) return null;

  try {
    if (item.format === 'pdf') {
      const handle = await openPdfDocument({ kind: 'blob', blob: fileBlob });
      try {
        const page = await handle.doc.getPage(Math.max(1, item.coverPageIndex + 1));
        const vp = page.getViewport({ scale: 1 });
        const scale = Math.min(MAX_WIDTH / Math.max(1, vp.width), MAX_HEIGHT / Math.max(1, vp.height));
        const cvp = page.getViewport({ scale: Math.max(0.3, scale) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(cvp.width));
        canvas.height = Math.max(1, Math.round(cvp.height));
        await page.render({ canvas, viewport: cvp }).promise;
        page.cleanup();
        return await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), 'image/webp', 0.86),
        );
      } finally {
        await handle.destroy();
      }
    }

    if (item.format === 'cbz' || item.format === 'cbr' || item.format === 'cb7' || item.format === 'cbt') {
      const sess = await openArchiveSession({
        kind: 'blob',
        blob: fileBlob,
        fileName: item.fileName,
        format: item.format,
      });
      try {
        const page = await sess.getPageBlob(Math.max(0, Math.min(sess.pageCount - 1, item.coverPageIndex)));
        return (await scaleToBlob(page.blob)) ?? page.blob;
      } finally {
        await sess.close();
      }
    }

    if (item.format === 'images') {
      return await scaleToBlob(fileBlob);
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Generates a sharp display-sized cover URL on demand and keeps at most 8 in memory.
 * Never writes large covers to IndexedDB or OPFS.
 */
export async function acquireLargeCoverUrl(item: LibraryItem): Promise<string | null> {
  const key = `${item.id}:${item.coverPageIndex}:${item.coverBlobKey ?? ''}`;
  const hit = lru.get(key);
  if (hit) {
    // Refresh recency
    lru.delete(key);
    hit.refs++;
    lru.set(key, hit);
    return hit.url;
  }

  let job = inflight.get(key);
  if (!job) {
    job = renderLargeCoverBlob(item)
      .then((blob) => {
        if (!blob) return null;
        return URL.createObjectURL(blob);
      })
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, job);
  }

  const url = await job;
  if (!url) return null;
  const existing = lru.get(key);
  if (existing) {
    existing.refs++;
    return existing.url;
  }
  lru.set(key, { url, refs: 1 });
  evictIfNeeded();
  return url;
}

export function releaseLargeCoverUrl(item: LibraryItem): void {
  const key = `${item.id}:${item.coverPageIndex}:${item.coverBlobKey ?? ''}`;
  const entry = lru.get(key);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  evictIfNeeded();
}

export function getLargeCoverCacheStats(): { count: number; max: number } {
  return { count: lru.size, max: MAX_LARGE_COVERS };
}
