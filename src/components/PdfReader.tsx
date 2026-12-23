import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  getPdfOutline,
  isPdfPasswordError,
  openPdfDocument,
  searchPdfText,
  type OpenedPdfHandle,
  type PdfOutlineNode,
} from '../core/pdfService';
import type { AppSettings, ComicFitMode } from '../types/library';
import { playPageTurnSound, triggerHaptic } from '../core/soundHaptics';

interface PdfReaderProps {
  source:
    | { kind: 'blob'; blob: Blob }
    | { kind: 'url'; url: string; headers?: Record<string, string> };
  initialPage: number;
  fitMode: ComicFitMode;
  settings: AppSettings;
  filterCss: string;
  onToggleUi: () => void;
  onPageChange: (pageIndex: number, totalPages: number) => void;
  onOutlineReady?: (outline: PdfOutlineNode[]) => void;
  onRegisterSearch?: (fn: (q: string) => Promise<Array<{ label: string; excerpt: string; target: number }>>) => void;
  jumpTarget?: { pageIndex: number; nonce: number } | null;
}

export const PdfReader: React.FC<PdfReaderProps> = ({
  source,
  initialPage,
  fitMode,
  settings,
  filterCss,
  onToggleUi,
  onPageChange,
  onOutlineReady,
  onRegisterSearch,
  jumpTarget,
}) => {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState(Math.max(1, initialPage + 1));
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let activeHandle: OpenedPdfHandle | null = null;
    setLoading(true);
    setError(null);

    openPdfDocument(source)
      .then(async (handle) => {
        if (cancelled) {
          await handle.destroy();
          return;
        }
        activeHandle = handle;
        const pdf = handle.doc;
        setDoc(pdf);
        setPageNumber((p) => Math.max(1, Math.min(pdf.numPages, p)));
        setLoading(false);
        const outline = await getPdfOutline(pdf);
        onOutlineReady?.(outline);
        onRegisterSearch?.(async (q: string) => {
          const hits = await searchPdfText(pdf, q);
          return hits.map((h) => ({
            label: `Page ${h.pageNumber}`,
            excerpt: h.excerpt,
            target: h.pageNumber - 1,
          }));
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        if (isPdfPasswordError(err)) {
          setError(
            'This PDF is locked with a password. Deckle cannot open locked files.',
          );
        } else {
          setError(err instanceof Error ? err.message : 'Could not open this PDF.');
        }
      });

    return () => {
      cancelled = true;
      if (activeHandle) void activeHandle.destroy().catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  useEffect(() => {
    if (jumpTarget && doc) {
      setPageNumber(Math.max(1, Math.min(doc.numPages, jumpTarget.pageIndex + 1)));
    }
  }, [jumpTarget, doc]);

  useEffect(() => {
    if (!doc || !canvasRef.current || !containerRef.current) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    const render = async () => {
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const baseVp = page.getViewport({ scale: 1 });
      const box = containerRef.current!;
      const availW = Math.max(200, box.clientWidth - 32);
      const availH = Math.max(200, box.clientHeight - 32);

      let fitScale = 1;
      if (fitMode === 'fit-width') fitScale = availW / baseVp.width;
      else if (fitMode === 'fit-height') fitScale = availH / baseVp.height;
      else if (fitMode === 'fit-screen') fitScale = Math.min(availW / baseVp.width, availH / baseVp.height);
      else fitScale = 1.2;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = page.getViewport({ scale: Math.max(0.25, fitScale * zoom * dpr) });
      const canvas = canvasRef.current!;
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      canvas.style.width = `${Math.round(vp.width / dpr)}px`;
      canvas.style.height = `${Math.round(vp.height / dpr)}px`;

      renderTask = page.render({ canvas, viewport: vp });
      try {
        await renderTask.promise;
      } catch {
        // Render cancelled during fast page turn
      }
      page.cleanup();
      onPageChange(pageNumber - 1, doc.numPages);
    };

    void render();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, pageNumber, fitMode, zoom]);

  const step = (delta: number) => {
    if (!doc) return;
    setPageNumber((p) => {
      const next = Math.max(1, Math.min(doc.numPages, p + delta));
      if (next !== p) {
        playPageTurnSound(settings.enableSound);
        triggerHaptic(settings.enableHaptics, 8);
      }
      return next;
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') step(1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') step(-1);
      else if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(3, z + 0.25));
      else if (e.key === '-') setZoom((z) => Math.max(0.5, z - 0.25));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (loading) {
    return (
      <div className="reader-state">
        <p>Opening PDF…</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="reader-state">
        <h2>Cannot open PDF</h2>
        <p>{error}</p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="pdf-stage"
      style={{ filter: filterCss }}
      onClick={(e) => {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
        if (rx < 0.26) step(-1);
        else if (rx > 0.74) step(1);
        else onToggleUi();
      }}
    >
      <canvas ref={canvasRef} className="pdf-page-canvas" />
    </div>
  );
};
