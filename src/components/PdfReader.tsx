import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  getPdfOutline,
  isPdfPasswordError,
  openPdfDocument,
  searchPdfText,
  type OpenedPdfHandle,
  type PdfOutlineNode,
} from '../core/pdfService';
import type { AppSettings, ComicFitMode, ReadingDirection } from '../types/library';
import { playPageTurnSound, triggerHaptic } from '../core/soundHaptics';

interface PdfReaderProps {
  source:
    | { kind: 'blob'; blob: Blob }
    | { kind: 'url'; url: string; headers?: Record<string, string> };
  initialPage: number;
  initialZoom: number;
  zoomControl: number;
  zoomNonce: number;
  direction?: ReadingDirection;
  rightSideAlwaysForward?: boolean;
  fitMode: ComicFitMode;
  settings: AppSettings;
  filterCss: string;
  onZoomChanged: (z: number) => void;
  onToggleUi: () => void;
  onPageChange: (pageIndex: number, totalPages: number, zoom: number) => void;
  onOutlineReady?: (outline: PdfOutlineNode[]) => void;
  onRegisterSearch?: (fn: (q: string) => Promise<Array<{ label: string; excerpt: string; target: number }>>) => void;
  jumpTarget?: { pageIndex: number; nonce: number } | null;
}

export const PdfReader: React.FC<PdfReaderProps> = ({
  source,
  initialPage,
  initialZoom,
  zoomControl,
  zoomNonce,
  direction = 'ltr',
  rightSideAlwaysForward = false,
  fitMode,
  settings,
  filterCss,
  onZoomChanged,
  onToggleUi,
  onPageChange,
  onOutlineReady,
  onRegisterSearch,
  jumpTarget,
}) => {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState(Math.max(1, initialPage + 1));
  const [zoom, setZoom] = useState(() => Math.max(1, initialZoom || 1));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [minimapThumb, setMinimapThumb] = useState<string | null>(null);
  const [minimapTick, setMinimapTick] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pendingCornerRef = useRef(zoom > 1.01);
  const pendingAnchorRef = useRef<{ ax: number; ay: number; fracX: number; fracY: number } | null>(null);
  const lastJumpNonceRef = useRef(0);
  const clickTimerRef = useRef<number | null>(null);
  const justPinchedUntilRef = useRef(0);

  const pointerRef = useRef({
    down: false,
    startX: 0,
    startY: 0,
    startScrollLeft: 0,
    startScrollTop: 0,
    moved: false,
    pinchDist: 0,
    pinchStartZoom: 1,
    pinchAnchorX: 0,
    pinchAnchorY: 0,
    cursorX: 0,
    cursorY: 0,
  });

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
    if (!jumpTarget || jumpTarget.nonce === 0 || jumpTarget.nonce === lastJumpNonceRef.current || !doc) {
      return;
    }
    lastJumpNonceRef.current = jumpTarget.nonce;
    pendingCornerRef.current = zoomRef.current > 1.01;
    setPageNumber(Math.max(1, Math.min(doc.numPages, jumpTarget.pageIndex + 1)));
  }, [jumpTarget, doc]);

  const applyPdfZoomAt = useCallback(
    (nextRaw: number, anchorX?: number, anchorY?: number) => {
      const nextZoom = Math.max(1, Math.min(4, Number(nextRaw.toFixed(3))));
      const box = containerRef.current;
      const canvas = canvasRef.current;
      if (box && canvas) {
        const bRect = box.getBoundingClientRect();
        const cRect = canvas.getBoundingClientRect();
        const ax = anchorX ?? box.clientWidth / 2;
        const ay = anchorY ?? box.clientHeight / 2;
        const fracX = (ax - (cRect.left - bRect.left)) / Math.max(1, cRect.width);
        const fracY = (ay - (cRect.top - bRect.top)) / Math.max(1, cRect.height);
        pendingAnchorRef.current = { ax, ay, fracX, fracY };
      }
      zoomRef.current = nextZoom;
      setZoom(nextZoom);
      onZoomChanged(nextZoom);
      if (doc) onPageChange(pageNumber - 1, doc.numPages, nextZoom);
    },
    [doc, pageNumber, onZoomChanged, onPageChange],
  );

  // Sync external zoom slider / reset button from ReaderView
  useEffect(() => {
    if (zoomNonce === 0) return;
    if (Math.abs(zoomControl - zoomRef.current) < 0.005) return;
    applyPdfZoomAt(zoomControl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomNonce]);

  const alignPdfScrollAfterLayout = useCallback(() => {
    const box = containerRef.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return;
    if (pendingAnchorRef.current) {
      const { ax, ay, fracX, fracY } = pendingAnchorRef.current;
      pendingAnchorRef.current = null;
      const targetLeft = canvas.offsetLeft + fracX * canvas.offsetWidth - ax;
      const targetTop = canvas.offsetTop + fracY * canvas.offsetHeight - ay;
      box.scrollLeft = Math.max(0, Math.min(box.scrollWidth - box.clientWidth, targetLeft));
      box.scrollTop = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, targetTop));
    } else if (pendingCornerRef.current) {
      pendingCornerRef.current = false;
      box.scrollTop = 0;
      box.scrollLeft =
        direction === 'rtl' ? Math.max(0, box.scrollWidth - box.clientWidth) : 0;
    }
    setMinimapTick((t) => t + 1);
  }, [direction]);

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

      alignPdfScrollAfterLayout();

      renderTask = page.render({ canvas, viewport: vp });
      try {
        await renderTask.promise;
        if (!cancelled && zoom > 1.05) {
          setMinimapThumb(canvas.toDataURL('image/webp', 0.5));
        } else if (!cancelled) {
          setMinimapThumb(null);
        }
      } catch {
        // Render cancelled during fast page turn or zoom scrub
      }
      page.cleanup();
      if (!cancelled) {
        onPageChange(pageNumber - 1, doc.numPages, zoom);
      }
    };

    void render();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, pageNumber, fitMode, zoom]);

  const step = useCallback(
    (delta: number) => {
      if (!doc) return;
      pendingCornerRef.current = zoomRef.current > 1.01;
      setPageNumber((p) => {
        const next = Math.max(1, Math.min(doc.numPages, p + delta));
        if (next !== p) {
          playPageTurnSound(settings.enableSound);
          triggerHaptic(settings.enableHaptics, 8);
        }
        return next;
      });
    },
    [doc, settings.enableSound, settings.enableHaptics],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
        e.preventDefault();
        step(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
        e.preventDefault();
        step(-1);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyPdfZoomAt(
          zoomRef.current + 0.35,
          pointerRef.current.cursorX || undefined,
          pointerRef.current.cursorY || undefined,
        );
      } else if (e.key === '-') {
        e.preventDefault();
        applyPdfZoomAt(
          zoomRef.current - 0.35,
          pointerRef.current.cursorX || undefined,
          pointerRef.current.cursorY || undefined,
        );
      } else if (e.key === '0') {
        e.preventDefault();
        applyPdfZoomAt(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, applyPdfZoomAt]);

  const pdfWheelRef = useRef<(e: WheelEvent) => void>(() => {});
  pdfWheelRef.current = (e: WheelEvent) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    pointerRef.current.cursorX = e.clientX - rect.left;
    pointerRef.current.cursorY = e.clientY - rect.top;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      applyPdfZoomAt(
        zoomRef.current + (e.deltaY < 0 ? 0.25 : -0.25),
        pointerRef.current.cursorX,
        pointerRef.current.cursorY,
      );
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => pdfWheelRef.current(e);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [doc, loading]);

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

  const renderMinimap = () => {
    if (zoom <= 1.05 || !minimapThumb || !containerRef.current || !canvasRef.current) return null;
    const box = containerRef.current;
    const canvas = canvasRef.current;
    const cw = Math.max(1, canvas.offsetWidth);
    const ch = Math.max(1, canvas.offsetHeight);
    const visL = Math.max(0, (box.scrollLeft - canvas.offsetLeft) / cw);
    const visT = Math.max(0, (box.scrollTop - canvas.offsetTop) / ch);
    const visR = Math.min(1, (box.scrollLeft + box.clientWidth - canvas.offsetLeft) / cw);
    const visB = Math.min(1, (box.scrollTop + box.clientHeight - canvas.offsetTop) / ch);
    const boxW = Math.max(4, (visR - visL) * 100);
    const boxH = Math.max(4, (visB - visT) * 100);
    const aspect = cw / ch;
    const mw = aspect >= 1 ? 140 : Math.max(82, Math.round(142 * aspect));
    const mh = Math.min(156, Math.round(mw / Math.max(0.35, aspect)));

    return (
      <div
        key={minimapTick}
        className="zoom-minimap"
        style={{ width: mw, height: mh }}
        aria-label="Zoom overview map"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          const rx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
          const ry = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
          box.scrollLeft = Math.max(0, Math.min(box.scrollWidth - box.clientWidth, canvas.offsetLeft + rx * cw - box.clientWidth / 2));
          box.scrollTop = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, canvas.offsetTop + ry * ch - box.clientHeight / 2));
        }}
      >
        <div className="zoom-minimap-pages">
          <img src={minimapThumb} alt="" />
        </div>
        <div
          className="zoom-minimap-box"
          style={{
            left: `${Math.min(100 - boxW, visL * 100)}%`,
            top: `${Math.min(100 - boxH, visT * 100)}%`,
            width: `${boxW}%`,
            height: `${boxH}%`,
          }}
        />
      </div>
    );
  };

  return (
    <>
      <div
        ref={containerRef}
        className="pdf-stage"
        style={{
          filter: filterCss,
          cursor: zoom > 1.05 ? 'grab' : 'default',
        }}
        onScroll={() => setMinimapTick((t) => t + 1)}
        onMouseDown={(e) => {
          pointerRef.current.down = true;
          pointerRef.current.startX = e.clientX;
          pointerRef.current.startY = e.clientY;
          pointerRef.current.startScrollLeft = e.currentTarget.scrollLeft;
          pointerRef.current.startScrollTop = e.currentTarget.scrollTop;
          pointerRef.current.moved = false;
        }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          pointerRef.current.cursorX = e.clientX - rect.left;
          pointerRef.current.cursorY = e.clientY - rect.top;
          if (!pointerRef.current.down || zoomRef.current <= 1.05) return;
          const dx = e.clientX - pointerRef.current.startX;
          const dy = e.clientY - pointerRef.current.startY;
          if (Math.hypot(dx, dy) > 4) pointerRef.current.moved = true;
          e.currentTarget.scrollLeft = pointerRef.current.startScrollLeft - dx;
          e.currentTarget.scrollTop = pointerRef.current.startScrollTop - dy;
        }}
        onMouseUp={() => {
          pointerRef.current.down = false;
        }}
        onMouseLeave={() => {
          pointerRef.current.down = false;
        }}
        onTouchStart={(e) => {
          if (e.touches.length === 2) {
            const rect = e.currentTarget.getBoundingClientRect();
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            pointerRef.current.pinchDist = Math.hypot(dx, dy);
            pointerRef.current.pinchStartZoom = zoomRef.current;
            pointerRef.current.pinchAnchorX =
              (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
            pointerRef.current.pinchAnchorY =
              (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
          }
        }}
        onTouchMove={(e) => {
          if (e.touches.length === 2 && pointerRef.current.pinchDist > 0) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const dist = Math.hypot(dx, dy);
            const next = Math.max(
              1,
              Math.min(4, pointerRef.current.pinchStartZoom * (dist / pointerRef.current.pinchDist)),
            );
            applyPdfZoomAt(next, pointerRef.current.pinchAnchorX, pointerRef.current.pinchAnchorY);
          }
        }}
        onTouchEnd={(e) => {
          if (e.touches.length < 2 && pointerRef.current.pinchDist > 0) {
            pointerRef.current.pinchDist = 0;
            justPinchedUntilRef.current = performance.now() + 360;
          }
        }}
        onClick={(e) => {
          if (pointerRef.current.moved) {
            pointerRef.current.moved = false;
            return;
          }
          if (performance.now() < justPinchedUntilRef.current) return;
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
          if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
          clickTimerRef.current = window.setTimeout(() => {
            clickTimerRef.current = null;
            const forwardLeft = direction === 'rtl' && !rightSideAlwaysForward;
            if (rx < 0.30) step(forwardLeft ? 1 : -1);
            else if (rx > 0.70) step(forwardLeft ? -1 : 1);
            else onToggleUi();
          }, 220);
        }}
        onDoubleClick={(e) => {
          if (clickTimerRef.current !== null) {
            window.clearTimeout(clickTimerRef.current);
            clickTimerRef.current = null;
          }
          const rect = e.currentTarget.getBoundingClientRect();
          applyPdfZoomAt(
            zoomRef.current > 1.2 ? 1 : 2.0,
            e.clientX - rect.left,
            e.clientY - rect.top,
          );
        }}
      >
        <canvas ref={canvasRef} className="pdf-page-canvas" />
      </div>

      {renderMinimap()}
    </>
  );
};
