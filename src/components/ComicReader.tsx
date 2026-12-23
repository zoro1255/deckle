import React, { useCallback, useEffect, useRef, useState } from 'react';
import { APP_CONFIG } from '../config/appConfig';
import type {
  AppSettings,
  ComicFitMode,
  ComicViewMode,
  ReadingDirection,
  TapZoneAction,
} from '../types/library';
import { playPageTurnSound, triggerHaptic } from '../core/soundHaptics';
import {
  checkUpscalerDeviceSupport,
  upscalePageIfSmall,
} from '../core/pageUpscaler';

export interface ComicPageProvider {
  pageCount: number;
  streaming: boolean;
  getPageBlob(index: number): Promise<{ blob: Blob; name: string }>;
  getThumbnailBlob(index: number): Promise<Blob>;
  close(): void | Promise<void>;
}

interface ComicReaderProps {
  provider: ComicPageProvider;
  initialPage: number;
  initialZoom: number;
  viewMode: ComicViewMode;
  fitMode: ComicFitMode;
  direction: ReadingDirection;
  doublePageOffset: boolean;
  webtoonGapPx: number;
  settings: AppSettings;
  showOriginalHold: boolean;
  zoomControl: number;
  zoomNonce: number;
  onZoomChanged: (z: number) => void;
  onToggleUi: () => void;
  onUpscalerAutoDisabled: (reason: string) => void;
  onPageChange: (pageIndex: number, totalPages: number, scrollRatio: number, zoom: number) => void;
  filterCss: string;
}

function usePageCache(
  provider: ComicPageProvider,
  clearerEnabled: boolean,
  onAutoDisabled: (reason: string) => void,
) {
  const rawUrlsRef = useRef<Map<number, string>>(new Map());
  const rawBlobsRef = useRef<Map<number, Blob>>(new Map());
  const clearUrlsRef = useRef<Map<number, string>>(new Map());
  const inflightRef = useRef<Map<number, Promise<string>>>(new Map());

  const ensureUrl = useCallback(
    async (index: number): Promise<string> => {
      if (index < 0 || index >= provider.pageCount) return '';
      const cached = rawUrlsRef.current.get(index);
      if (cached) {
        rawUrlsRef.current.delete(index);
        rawUrlsRef.current.set(index, cached);
        return cached;
      }
      const inflight = inflightRef.current.get(index);
      if (inflight) return inflight;

      const promise = provider
        .getPageBlob(index)
        .then(({ blob }) => {
          const url = URL.createObjectURL(blob);
          rawUrlsRef.current.set(index, url);
          rawBlobsRef.current.set(index, blob);
          while (rawUrlsRef.current.size > APP_CONFIG.comicBitmapCacheSize) {
            const oldestKey = rawUrlsRef.current.keys().next().value;
            if (oldestKey === undefined) break;
            const oldestUrl = rawUrlsRef.current.get(oldestKey);
            rawUrlsRef.current.delete(oldestKey);
            rawBlobsRef.current.delete(oldestKey);
            if (oldestUrl) URL.revokeObjectURL(oldestUrl);
            const oldestClear = clearUrlsRef.current.get(oldestKey);
            if (oldestClear) {
              URL.revokeObjectURL(oldestClear);
              clearUrlsRef.current.delete(oldestKey);
            }
          }
          return url;
        })
        .finally(() => {
          inflightRef.current.delete(index);
        });

      inflightRef.current.set(index, promise);
      return promise;
    },
    [provider],
  );

  const ensureClearUrl = useCallback(
    async (index: number): Promise<string | null> => {
      if (!clearerEnabled) return null;
      const support = checkUpscalerDeviceSupport();
      if (!support.supported) {
        onAutoDisabled(support.reason || 'Turned off automatically on this device.');
        return null;
      }
      const existing = clearUrlsRef.current.get(index);
      if (existing) return existing;
      const blob = rawBlobsRef.current.get(index);
      if (!blob) return null;
      const targetPx = Math.round(window.innerWidth * Math.min(window.devicePixelRatio || 1, 2));
      try {
        const res = await upscalePageIfSmall(blob, targetPx);
        if (res.tooSlow) {
          onAutoDisabled('Turned off automatically because clearing pages was too slow on this device.');
          return null;
        }
        if (res.skipped) return null;
        const url = URL.createObjectURL(res.blob);
        clearUrlsRef.current.set(index, url);
        return url;
      } catch {
        onAutoDisabled('Turned off automatically because your device could not run page clearing.');
        return null;
      }
    },
    [clearerEnabled, onAutoDisabled],
  );

  useEffect(() => {
    const raw = rawUrlsRef.current;
    const clr = clearUrlsRef.current;
    const blobs = rawBlobsRef.current;
    return () => {
      for (const u of raw.values()) URL.revokeObjectURL(u);
      for (const u of clr.values()) URL.revokeObjectURL(u);
      raw.clear();
      clr.clear();
      blobs.clear();
    };
  }, [provider]);

  return { ensureUrl, ensureClearUrl };
}

export const ComicReader: React.FC<ComicReaderProps> = ({
  provider,
  initialPage,
  initialZoom,
  viewMode,
  fitMode,
  direction,
  doublePageOffset,
  webtoonGapPx,
  settings,
  showOriginalHold,
  zoomControl,
  zoomNonce,
  onZoomChanged,
  onToggleUi,
  onUpscalerAutoDisabled,
  onPageChange,
  filterCss,
}) => {
  const [pageIndex, setPageIndex] = useState(() =>
    Math.max(0, Math.min(provider.pageCount - 1, initialPage)),
  );
  const [isLandscape, setIsLandscape] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth > window.innerHeight * 1.15 : false,
  );
  const [zoom, setZoom] = useState(Math.max(1, initialZoom || 1));
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [visiblePages, setVisiblePages] = useState<Array<{ idx: number; rawUrl: string; clearUrl?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [webtoonUrls, setWebtoonUrls] = useState<Record<number, string>>({});

  // Magnifier loupe state (hold Z key or long-press on touch)
  const [loupe, setLoupe] = useState<{ active: boolean; x: number; y: number; bgUrl: string; bgSize: string; bgPos: string } | null>(null);
  const zHeldRef = useRef(false);
  const longPressTimerRef = useRef<number | null>(null);

  const viewportRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const webtoonRef = useRef<HTMLDivElement>(null);
  const slotRefs = useRef<Array<HTMLDivElement | null>>([]);
  const pointerRef = useRef({
    down: false,
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    moved: false,
    pinchDist: 0,
    pinchStartZoom: 1,
    pinchAnchorX: 0,
    pinchAnchorY: 0,
    pinchStartPanX: 0,
    pinchStartPanY: 0,
    lastTapTs: 0,
    cursorX: 0,
    cursorY: 0,
  });

  const { ensureUrl, ensureClearUrl } = usePageCache(
    provider,
    settings.clearerPagesEnabled,
    onUpscalerAutoDisabled,
  );

  const isWebtoon = viewMode === 'webtoon';
  const wantsSpread =
    !isWebtoon && (viewMode === 'double' || (viewMode === 'auto-double' && isLandscape));
  // Option to shift double pages by 1 so two-page spreads line up!
  const isSingleLeadingPage = wantsSpread && !doublePageOffset && pageIndex === 0;
  const useSpread = wantsSpread && !isSingleLeadingPage && pageIndex + 1 < provider.pageCount;

  useEffect(() => {
    const onResize = () => setIsLandscape(window.innerWidth > window.innerHeight * 1.15);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Apply zoom anchored cleanly around a viewport point (cursor, fingers, or screen center).
  const applyZoomAt = useCallback(
    (nextZoomRaw: number, anchorX?: number, anchorY?: number) => {
      const nextZoom = Math.max(1, Math.min(4, nextZoomRaw));
      const vp = viewportRef.current;
      const vw = vp?.clientWidth ?? window.innerWidth;
      const vh = vp?.clientHeight ?? window.innerHeight;
      const ax = anchorX ?? vw / 2;
      const ay = anchorY ?? vh / 2;

      if (nextZoom <= 1.01) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        onZoomChanged(1);
        return;
      }

      setZoom((prevZoom) => {
        setPan((prevPan) => {
          const nx = ax - ((ax - prevPan.x) / prevZoom) * nextZoom;
          const ny = ay - ((ay - prevPan.y) / prevZoom) * nextZoom;
          const maxPanX = 0;
          const minPanX = vw - vw * nextZoom;
          const maxPanY = 0;
          const minPanY = vh - vh * nextZoom;
          return {
            x: Math.max(minPanX, Math.min(maxPanX, nx)),
            y: Math.max(minPanY, Math.min(maxPanY, ny)),
          };
        });
        return nextZoom;
      });
      onZoomChanged(nextZoom);
    },
    [onZoomChanged],
  );

  // Sync external zoom slider / buttons from ReaderView
  useEffect(() => {
    if (zoomNonce === 0) return;
    applyZoomAt(zoomControl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomNonce]);

  // Load current page(s), preload neighbors, and run background upscaler ONLY on current + next page.
  useEffect(() => {
    if (isWebtoon) return;
    let cancelled = false;
    setLoading(true);
    setPageError(null);

    const indices = useSpread ? [pageIndex, pageIndex + 1] : [pageIndex];
    Promise.all(indices.map(async (i) => ({ idx: i, rawUrl: await ensureUrl(i) })))
      .then((loaded) => {
        if (cancelled) return;
        const ordered =
          direction === 'rtl' && loaded.length === 2 ? [loaded[1], loaded[0]] : loaded;
        setVisiblePages(ordered);
        setLoading(false);

        if (settings.clearerPagesEnabled) {
          for (const entry of ordered) {
            void ensureClearUrl(entry.idx).then((clearUrl) => {
              if (cancelled || !clearUrl) return;
              setVisiblePages((prev) =>
                prev.map((p) => (p.idx === entry.idx ? { ...p, clearUrl } : p)),
              );
            });
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setPageError(err instanceof Error ? err.message : 'Could not open this page.');
        setLoading(false);
      });

    // Preload next page & neighbors
    const nextPage = pageIndex + (useSpread ? 2 : 1);
    for (let d = 1; d <= APP_CONFIG.comicPreloadRadius; d++) {
      const n = pageIndex + d + (useSpread ? 1 : 0);
      const p = pageIndex - d;
      if (n < provider.pageCount) {
        void ensureUrl(n)
          .then(() => {
            if (settings.clearerPagesEnabled && n === nextPage) {
              void ensureClearUrl(n);
            }
          })
          .catch(() => undefined);
      }
      if (p >= 0) void ensureUrl(p).catch(() => undefined);
    }

    onPageChange(pageIndex, provider.pageCount, 0, zoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIndex, useSpread, direction, isWebtoon, provider, settings.clearerPagesEnabled]);

  // Lazy load webtoon / long strip pages near viewport
  useEffect(() => {
    if (!isWebtoon || !webtoonRef.current) return;
    const root = webtoonRef.current;
    let active = true;

    const loadIndex = (i: number) => {
      void ensureUrl(i)
        .then((url) => {
          if (active) setWebtoonUrls((prev) => (prev[i] === url ? prev : { ...prev, [i]: url }));
        })
        .catch(() => undefined);
    };

    requestAnimationFrame(() => {
      slotRefs.current[pageIndex]?.scrollIntoView({ behavior: 'auto' });
    });

    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const idx = Number((entry.target as HTMLElement).dataset.idx);
          loadIndex(idx);
          if (idx + 1 < provider.pageCount) loadIndex(idx + 1);
          setPageIndex(idx);
          onPageChange(
            idx,
            provider.pageCount,
            root.scrollHeight > root.clientHeight
              ? root.scrollTop / (root.scrollHeight - root.clientHeight)
              : 0,
            1,
          );
        }
      },
      { root, rootMargin: '600px 0px' },
    );

    slotRefs.current.forEach((el) => {
      if (el) io.observe(el);
    });
    return () => {
      active = false;
      io.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWebtoon, provider]);

  useEffect(() => {
    const clamped = Math.max(0, Math.min(provider.pageCount - 1, initialPage));
    setPageIndex(clamped);
    if (isWebtoon) slotRefs.current[clamped]?.scrollIntoView({ behavior: 'auto' });
  }, [initialPage, provider.pageCount, isWebtoon]);

  const step = useCallback(
    (delta: number) => {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      onZoomChanged(1);
      setPageIndex((curr) => {
        let jump = delta;
        if (wantsSpread) {
          if (delta > 0) jump = !doublePageOffset && curr === 0 ? 1 : 2;
          else jump = !doublePageOffset && curr === 1 ? -1 : -2;
        }
        const next = Math.max(0, Math.min(provider.pageCount - 1, curr + jump));
        if (next !== curr) {
          playPageTurnSound(settings.enableSound);
          triggerHaptic(settings.enableHaptics, 8);
        }
        return next;
      });
    },
    [wantsSpread, doublePageOffset, provider.pageCount, settings.enableSound, settings.enableHaptics, onZoomChanged],
  );

  const runZoneAction = useCallback(
    (action: TapZoneAction) => {
      if (action === 'toggle-ui') onToggleUi();
      else if (action === 'prev') step(direction === 'rtl' ? 1 : -1);
      else if (action === 'next') step(direction === 'rtl' ? -1 : 1);
    },
    [onToggleUi, step, direction],
  );

  const updateLoupeAt = useCallback((clientX: number, clientY: number) => {
    const imgEl = groupRef.current?.querySelector('img');
    if (!imgEl) return;
    const rect = imgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const mag = 2.6;
    const loupeSize = 196;
    const bgW = rect.width * mag;
    const bgH = rect.height * mag;
    setLoupe({
      active: true,
      x: Math.max(12, Math.min(window.innerWidth - loupeSize - 12, clientX - loupeSize / 2)),
      y: Math.max(12, Math.min(window.innerHeight - loupeSize - 12, clientY - loupeSize - 24)),
      bgUrl: imgEl.currentSrc || imgEl.src,
      bgSize: `${bgW}px ${bgH}px`,
      bgPos: `${-(rx * bgW - loupeSize / 2)}px ${-(ry * bgH - loupeSize / 2)}px`,
    });
  }, []);

  // Keyboard shortcuts: arrows/space, + / - / 0 zoom, hold Z magnifier
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
        e.preventDefault();
        step(direction === 'rtl' && e.key === 'ArrowRight' ? -1 : 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
        e.preventDefault();
        step(direction === 'rtl' && e.key === 'ArrowLeft' ? 1 : -1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        setPageIndex(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setPageIndex(provider.pageCount - 1);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoomAt(zoom + 0.35, pointerRef.current.cursorX || undefined, pointerRef.current.cursorY || undefined);
      } else if (e.key === '-') {
        e.preventDefault();
        applyZoomAt(zoom - 0.35, pointerRef.current.cursorX || undefined, pointerRef.current.cursorY || undefined);
      } else if (e.key === '0') {
        e.preventDefault();
        applyZoomAt(1);
      } else if (e.key.toLowerCase() === 'z' && !zHeldRef.current) {
        zHeldRef.current = true;
        updateLoupeAt(
          pointerRef.current.cursorX || window.innerWidth / 2,
          pointerRef.current.cursorY || window.innerHeight / 2,
        );
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'z') {
        zHeldRef.current = false;
        setLoupe(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [step, direction, provider.pageCount, applyZoomAt, zoom, updateLoupeAt]);

  // Ctrl+Wheel zooms around cursor; plain wheel turns pages when not zoomed or scrolling.
  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      applyZoomAt(zoom + (e.deltaY < 0 ? 0.25 : -0.25), e.clientX - rect.left, e.clientY - rect.top);
      return;
    }
    if (isWebtoon || !settings.enableWheelTurn || zoom > 1.05 || fitMode === 'fit-width' || fitMode === 'original') {
      return;
    }
    if (Math.abs(e.deltaY) < 12) return;
    e.preventDefault();
    step(e.deltaY > 0 ? 1 : -1);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    pointerRef.current.cursorX = e.clientX;
    pointerRef.current.cursorY = e.clientY;
    if (zHeldRef.current) updateLoupeAt(e.clientX, e.clientY);
    if (pointerRef.current.down && zoom > 1.05) {
      const dx = e.clientX - pointerRef.current.startX;
      const dy = e.clientY - pointerRef.current.startY;
      if (Math.hypot(dx, dy) > 4) pointerRef.current.moved = true;
      const vw = viewportRef.current?.clientWidth ?? window.innerWidth;
      const vh = viewportRef.current?.clientHeight ?? window.innerHeight;
      setPan({
        x: Math.max(vw - vw * zoom, Math.min(0, pointerRef.current.startPanX + dx)),
        y: Math.max(vh - vh * zoom, Math.min(0, pointerRef.current.startPanY + dy)),
      });
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      pointerRef.current.pinchDist = Math.hypot(dx, dy);
      pointerRef.current.pinchStartZoom = zoom;
      pointerRef.current.pinchAnchorX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      pointerRef.current.pinchAnchorY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      pointerRef.current.pinchStartPanX = pan.x;
      pointerRef.current.pinchStartPanY = pan.y;
      return;
    }
    const t = e.touches[0];
    pointerRef.current.startX = t.clientX;
    pointerRef.current.startY = t.clientY;
    pointerRef.current.startPanX = pan.x;
    pointerRef.current.startPanY = pan.y;
    pointerRef.current.moved = false;
    // Long-press magnifier for touch screens
    longPressTimerRef.current = window.setTimeout(() => {
      if (!pointerRef.current.moved) updateLoupeAt(t.clientX, t.clientY);
    }, 380);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pointerRef.current.pinchDist > 0) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const nextZoom = Math.max(1, Math.min(4, pointerRef.current.pinchStartZoom * (dist / pointerRef.current.pinchDist)));
      const { pinchAnchorX: ax, pinchAnchorY: ay, pinchStartZoom: sz, pinchStartPanX: spx, pinchStartPanY: spy } =
        pointerRef.current;
      const vw = viewportRef.current?.clientWidth ?? window.innerWidth;
      const vh = viewportRef.current?.clientHeight ?? window.innerHeight;
      setZoom(nextZoom);
      setPan(
        nextZoom <= 1.02
          ? { x: 0, y: 0 }
          : {
              x: Math.max(vw - vw * nextZoom, Math.min(0, ax - ((ax - spx) / sz) * nextZoom)),
              y: Math.max(vh - vh * nextZoom, Math.min(0, ay - ((ay - spy) / sz) * nextZoom)),
            },
      );
      onZoomChanged(nextZoom);
      pointerRef.current.moved = true;
      return;
    }
    const t = e.touches[0];
    if (loupe?.active) {
      updateLoupeAt(t.clientX, t.clientY);
      return;
    }
    const dx = t.clientX - pointerRef.current.startX;
    const dy = t.clientY - pointerRef.current.startY;
    if (Math.hypot(dx, dy) > 8) {
      pointerRef.current.moved = true;
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    }
    if (zoom > 1.05) {
      const vw = viewportRef.current?.clientWidth ?? window.innerWidth;
      const vh = viewportRef.current?.clientHeight ?? window.innerHeight;
      setPan({
        x: Math.max(vw - vw * zoom, Math.min(0, pointerRef.current.startPanX + dx)),
        y: Math.max(vh - vh * zoom, Math.min(0, pointerRef.current.startPanY + dy)),
      });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (loupe?.active) {
      setLoupe(null);
      return;
    }
    if (isWebtoon) {
      if (!pointerRef.current.moved) onToggleUi();
      return;
    }
    if (e.touches.length > 0) return;
    if (pointerRef.current.pinchDist > 0) {
      pointerRef.current.pinchDist = 0;
      return;
    }
    const endX = e.changedTouches[0]?.clientX ?? pointerRef.current.startX;
    const dx = endX - pointerRef.current.startX;
    if (pointerRef.current.moved) {
      if (settings.enableSwipe && zoom <= 1.05 && Math.abs(dx) > 55) {
        step(dx < 0 ? (direction === 'rtl' ? -1 : 1) : direction === 'rtl' ? 1 : -1);
      }
      return;
    }
    const now = Date.now();
    if (now - pointerRef.current.lastTapTs < 280) {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      applyZoomAt(zoom > 1.2 ? 1 : 2.2, endX - rect.left, (e.changedTouches[0]?.clientY ?? 0) - rect.top);
      pointerRef.current.lastTapTs = 0;
      return;
    }
    pointerRef.current.lastTapTs = now;
  };

  const handleClick = (e: React.MouseEvent) => {
    if (pointerRef.current.moved) {
      pointerRef.current.moved = false;
      return;
    }
    if (isWebtoon || zoom > 1.05) {
      onToggleUi();
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    if (rx < 0.3) runZoneAction(settings.tapZones.left);
    else if (rx > 0.7) runZoneAction(settings.tapZones.right);
    else runZoneAction(settings.tapZones.center);
  };

  const primaryPage = visiblePages[0];
  const minimapUrl = primaryPage
    ? (showOriginalHold ? primaryPage.rawUrl : primaryPage.clearUrl || primaryPage.rawUrl)
    : '';
  const vw = viewportRef.current?.clientWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1);
  const vh = viewportRef.current?.clientHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 1);
  const boxW = Math.min(100, (1 / zoom) * 100);
  const boxH = Math.min(100, (1 / zoom) * 100);
  const boxL = Math.max(0, Math.min(100 - boxW, (-pan.x / Math.max(1, vw * zoom)) * 100));
  const boxT = Math.max(0, Math.min(100 - boxH, (-pan.y / Math.max(1, vh * zoom)) * 100));

  if (isWebtoon) {
    return (
      <div
        ref={webtoonRef}
        className="comic-viewport webtoon"
        style={{ filter: filterCss }}
        onClick={() => onToggleUi()}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <div className="webtoon-strip" style={{ gap: `${webtoonGapPx}px` }}>
          {Array.from({ length: provider.pageCount }).map((_, idx) => (
            <div
              key={idx}
              data-idx={idx}
              ref={(el) => {
                slotRefs.current[idx] = el;
              }}
              className="webtoon-slot"
            >
              {webtoonUrls[idx] ? (
                <img
                  src={webtoonUrls[idx]}
                  alt={`Page ${idx + 1}`}
                  className={settings.sharpScaling ? 'crisp-sharp' : undefined}
                  decoding="async"
                />
              ) : (
                <span className="muted" style={{ fontSize: '0.82rem' }}>
                  Page {idx + 1}…
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <>
      <div
        ref={viewportRef}
        className={`comic-viewport ${fitMode} ${useSpread ? 'spread' : ''}`}
        style={{
          filter: filterCss,
          cursor: zoom > 1.05 ? 'grab' : 'default',
        }}
        onWheel={handleWheel}
        onMouseDown={(e) => {
          pointerRef.current.down = true;
          pointerRef.current.startX = e.clientX;
          pointerRef.current.startY = e.clientY;
          pointerRef.current.startPanX = pan.x;
          pointerRef.current.startPanY = pan.y;
          pointerRef.current.moved = false;
        }}
        onMouseMove={handleMouseMove}
        onMouseUp={() => {
          pointerRef.current.down = false;
        }}
        onMouseLeave={() => {
          pointerRef.current.down = false;
        }}
        onClick={handleClick}
        onDoubleClick={(e) => {
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          applyZoomAt(zoom > 1.2 ? 1 : 2.2, e.clientX - rect.left, e.clientY - rect.top);
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {pageError ? (
          <div className="reader-state" onClick={(e) => e.stopPropagation()}>
            <h2>Could not show page {pageIndex + 1}</h2>
            <p>{pageError}</p>
          </div>
        ) : (
          <div
            ref={groupRef}
            className="comic-page-group"
            style={{
              transform:
                zoom <= 1.01
                  ? 'none'
                  : `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              opacity: loading && visiblePages.length === 0 ? 0.4 : 1,
            }}
          >
            {visiblePages.map((p) => (
              <img
                key={p.idx}
                src={showOriginalHold ? p.rawUrl : p.clearUrl || p.rawUrl}
                alt={`Page ${p.idx + 1}`}
                className={`comic-img ${settings.sharpScaling && !showOriginalHold ? 'crisp-sharp' : ''}`}
                draggable={false}
              />
            ))}
          </div>
        )}
      </div>

      {/* Hold-to-compare notice */}
      {showOriginalHold && settings.clearerPagesEnabled && (
        <div className="compare-badge">Showing original page</div>
      )}

      {/* Whole-page map when zoomed in */}
      {zoom > 1.05 && minimapUrl && (
        <div
          className="zoom-minimap"
          aria-label="Zoom overview map"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
            const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
            setPan({
              x: Math.max(vw - vw * zoom, Math.min(0, vw / 2 - rx * vw * zoom)),
              y: Math.max(vh - vh * zoom, Math.min(0, vh / 2 - ry * vh * zoom)),
            });
          }}
        >
          <img src={minimapUrl} alt="" />
          <div
            className="zoom-minimap-box"
            style={{
              left: `${boxL}%`,
              top: `${boxT}%`,
              width: `${boxW}%`,
              height: `${boxH}%`,
            }}
          />
        </div>
      )}

      {/* Hold-to-magnify loupe */}
      {loupe?.active && (
        <div
          className="magnifier-loupe"
          style={{
            left: loupe.x,
            top: loupe.y,
            backgroundImage: `url("${loupe.bgUrl}")`,
            backgroundSize: loupe.bgSize,
            backgroundPosition: loupe.bgPos,
          }}
          aria-hidden="true"
        />
      )}
    </>
  );
};
