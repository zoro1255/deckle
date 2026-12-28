import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { APP_CONFIG } from '../config/appConfig';
import type {
  AppSettings,
  ComicFitMode,
  ComicViewMode,
  ReadingDirection,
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
  jumpTarget?: { pageIndex: number; nonce: number } | null;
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

interface PageGroupBox {
  vw: number;
  vh: number;
  l0: number;
  t0: number;
  w0: number;
  h0: number;
}

function clampPanToBox(
  rawX: number,
  rawY: number,
  z: number,
  box: PageGroupBox,
): { x: number; y: number } {
  const sw = box.w0 * z;
  const sh = box.h0 * z;
  const minSl = Math.min(0, box.vw - sw);
  const maxSl = Math.max(0, box.vw - sw);
  const minSt = Math.min(0, box.vh - sh);
  const maxSt = Math.max(0, box.vh - sh);
  return {
    x: Math.max(minSl - box.l0, Math.min(maxSl - box.l0, rawX)),
    y: Math.max(minSt - box.t0, Math.min(maxSt - box.t0, rawY)),
  };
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
      const toRevoke = [...raw.values(), ...clr.values()];
      raw.clear();
      clr.clear();
      blobs.clear();
      window.setTimeout(() => {
        for (const u of toRevoke) URL.revokeObjectURL(u);
      }, 600);
    };
  }, [provider]);

  return { ensureUrl, ensureClearUrl };
}

export const ComicReader: React.FC<ComicReaderProps> = ({
  provider,
  initialPage,
  initialZoom,
  jumpTarget,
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
  const [zoom, setZoom] = useState(() => Math.max(1, initialZoom || 1));
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [visiblePages, setVisiblePages] = useState<Array<{ idx: number; rawUrl: string; clearUrl?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [webtoonUrls, setWebtoonUrls] = useState<Record<number, string>>({});
  const [webtoonBaseWidth, setWebtoonBaseWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.min(920, window.innerWidth) : 920,
  );
  const [minimapTick, setMinimapTick] = useState(0);

  // Magnifier loupe state (hold Z key or long-press on touch)
  const [loupe, setLoupe] = useState<{ active: boolean; x: number; y: number; bgUrl: string; bgSize: string; bgPos: string } | null>(null);
  const zHeldRef = useRef(false);
  const longPressTimerRef = useRef<number | null>(null);

  const viewportRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const webtoonRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const slotRefs = useRef<Array<HTMLDivElement | null>>([]);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const pendingCornerAlignRef = useRef(zoom > 1.01);
  const lastHandledJumpNonceRef = useRef(0);
  const clickTimerRef = useRef<number | null>(null);
  const justPinchedUntilRef = useRef(0);
  const suppressWebtoonScrollUntilRef = useRef(0);
  const pendingWebtoonTargetPageRef = useRef<number | null>(null);
  const pendingWebtoonZoomAnchorRef = useRef<{
    ax: number;
    ay: number;
    fracX: number;
    fracY: number;
  } | null>(null);

  const pointerRef = useRef({
    down: false,
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startScrollLeft: 0,
    startScrollTop: 0,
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
  const isSingleLeadingPage = wantsSpread && !doublePageOffset && pageIndex === 0;
  const useSpread = wantsSpread && !isSingleLeadingPage && pageIndex + 1 < provider.pageCount;

  useEffect(() => {
    const onResize = () => setIsLandscape(window.innerWidth > window.innerHeight * 1.15);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const getGroupBox = useCallback((): PageGroupBox | null => {
    const vp = viewportRef.current;
    const grp = groupRef.current;
    if (!vp || !grp) return null;
    const w0 = grp.offsetWidth;
    const h0 = grp.offsetHeight;
    if (w0 <= 1 || h0 <= 1) return null;
    return {
      vw: vp.clientWidth,
      vh: vp.clientHeight,
      l0: grp.offsetLeft,
      t0: grp.offsetTop,
      w0,
      h0,
    };
  }, []);

  const alignToPageStartCorner = useCallback(
    (z: number) => {
      if (z <= 1.01) {
        panRef.current = { x: 0, y: 0 };
        setPan({ x: 0, y: 0 });
        return;
      }
      const box = getGroupBox();
      if (!box) return;
      if (viewportRef.current) {
        viewportRef.current.scrollTop = 0;
        viewportRef.current.scrollLeft = 0;
      }
      const sw = box.w0 * z;
      const targetX = direction === 'rtl' ? box.vw - sw - box.l0 : -box.l0;
      const targetY = -box.t0;
      const clamped = clampPanToBox(targetX, targetY, z, box);
      panRef.current = clamped;
      setPan(clamped);
    },
    [direction, getGroupBox],
  );

  // Measure real long-strip base width cleanly
  useEffect(() => {
    if (!isWebtoon || !webtoonRef.current) return;
    const el = webtoonRef.current;
    const update = () => {
      if (el.clientWidth > 0) {
        setWebtoonBaseWidth(Math.min(920, el.clientWidth));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isWebtoon]);

  // Apply zoom anchored cleanly around a viewport point (cursor, fingers, or center) without jumping.
  const applyZoomAt = useCallback(
    (nextZoomRaw: number, anchorX?: number, anchorY?: number) => {
      const nextZoom = Math.max(1, Math.min(4, Number(nextZoomRaw.toFixed(3))));
      const prevZoom = zoomRef.current;

      if (isWebtoon) {
        const root = webtoonRef.current;
        const strip = stripRef.current;
        if (root && strip) {
          const rRect = root.getBoundingClientRect();
          const sRect = strip.getBoundingClientRect();
          const vw = root.clientWidth;
          const vh = root.clientHeight;
          const ax = anchorX ?? vw / 2;
          const ay = anchorY ?? vh / 2;
          const fracX = (ax - (sRect.left - rRect.left)) / Math.max(1, sRect.width);
          const fracY = (root.scrollTop + ay) / Math.max(1, root.scrollHeight);
          pendingWebtoonZoomAnchorRef.current = { ax, ay, fracX, fracY };
        }
        zoomRef.current = nextZoom;
        setZoom(nextZoom);
        onZoomChanged(nextZoom);
        onPageChange(
          pageIndex,
          provider.pageCount,
          root && root.scrollHeight > root.clientHeight
            ? root.scrollTop / (root.scrollHeight - root.clientHeight)
            : 0,
          nextZoom,
        );
        return;
      }

      if (nextZoom <= 1.01) {
        zoomRef.current = 1;
        panRef.current = { x: 0, y: 0 };
        setZoom(1);
        setPan({ x: 0, y: 0 });
        onZoomChanged(1);
        onPageChange(pageIndex, provider.pageCount, 0, 1);
        return;
      }

      const vp = viewportRef.current;
      const box = getGroupBox();
      const vw = vp?.clientWidth ?? window.innerWidth;
      const vh = vp?.clientHeight ?? window.innerHeight;
      const ax = anchorX ?? vw / 2;
      const ay = anchorY ?? vh / 2;

      let prevPanX = panRef.current.x;
      let prevPanY = panRef.current.y;
      if (prevZoom <= 1.01 && vp) {
        prevPanX = -vp.scrollLeft;
        prevPanY = -vp.scrollTop;
        vp.scrollLeft = 0;
        vp.scrollTop = 0;
      }

      if (box) {
        const pageU = (ax - (box.l0 + prevPanX)) / prevZoom;
        const pageV = (ay - (box.t0 + prevPanY)) / prevZoom;
        const rawX = ax - box.l0 - pageU * nextZoom;
        const rawY = ay - box.t0 - pageV * nextZoom;
        const clamped = clampPanToBox(rawX, rawY, nextZoom, box);
        panRef.current = clamped;
        setPan(clamped);
      }

      zoomRef.current = nextZoom;
      setZoom(nextZoom);
      onZoomChanged(nextZoom);
      onPageChange(pageIndex, provider.pageCount, 0, nextZoom);
    },
    [isWebtoon, getGroupBox, onZoomChanged, onPageChange, pageIndex, provider.pageCount],
  );

  // Restore scroll anchor synchronously after Long Strip zoom width changes
  useLayoutEffect(() => {
    if (!isWebtoon || !pendingWebtoonZoomAnchorRef.current) return;
    const anchor = pendingWebtoonZoomAnchorRef.current;
    pendingWebtoonZoomAnchorRef.current = null;
    const root = webtoonRef.current;
    const strip = stripRef.current;
    if (!root || !strip) return;
    const newStripW = strip.offsetWidth;
    const newOffsetL = strip.offsetLeft;
    const maxL = Math.max(0, root.scrollWidth - root.clientWidth);
    const maxT = Math.max(0, root.scrollHeight - root.clientHeight);
    root.scrollLeft = Math.max(0, Math.min(maxL, newOffsetL + anchor.fracX * newStripW - anchor.ax));
    root.scrollTop = Math.max(0, Math.min(maxT, anchor.fracY * root.scrollHeight - anchor.ay));
    setMinimapTick((t) => t + 1);
  }, [zoom, isWebtoon, webtoonBaseWidth]);

  // Sync external zoom slider / buttons from ReaderView
  useEffect(() => {
    if (zoomNonce === 0) return;
    if (Math.abs(zoomControl - zoomRef.current) < 0.005) return;
    applyZoomAt(zoomControl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomNonce]);

  // Re-align page start corner when visible images finish loading or container resizes
  useLayoutEffect(() => {
    if (isWebtoon || zoomRef.current <= 1.01) return;
    if (pendingCornerAlignRef.current) {
      const box = getGroupBox();
      if (box) {
        alignToPageStartCorner(zoomRef.current);
        pendingCornerAlignRef.current = false;
      }
    }
  }, [visiblePages, isWebtoon, fitMode, getGroupBox, alignToPageStartCorner]);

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

    onPageChange(pageIndex, provider.pageCount, 0, zoomRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIndex, useSpread, direction, isWebtoon, provider, settings.clearerPagesEnabled]);

  const scrollToWebtoonSlot = useCallback(
    (targetIdx: number) => {
      const root = webtoonRef.current;
      const slot = slotRefs.current[targetIdx];
      if (!root || !slot) return;
      suppressWebtoonScrollUntilRef.current = performance.now() + 700;
      pendingWebtoonTargetPageRef.current = targetIdx;
      root.scrollTop = slot.offsetTop;
      root.scrollLeft =
        direction === 'rtl' ? Math.max(0, root.scrollWidth - root.clientWidth) : 0;
      setMinimapTick((t) => t + 1);
    },
    [direction],
  );

  // Lazy load long-strip images with generous preload margin WITHOUT ever misreporting preloaded pages as read!
  useEffect(() => {
    if (!isWebtoon || !webtoonRef.current) return;
    const root = webtoonRef.current;
    let active = true;

    const loadIndex = (i: number) => {
      if (i < 0 || i >= provider.pageCount) return;
      void ensureUrl(i)
        .then((url) => {
          if (active) setWebtoonUrls((prev) => (prev[i] === url ? prev : { ...prev, [i]: url }));
        })
        .catch(() => undefined);
    };

    // Start at saved page and preload it + neighbors first
    loadIndex(pageIndex);
    loadIndex(pageIndex + 1);
    loadIndex(Math.max(0, pageIndex - 1));
    requestAnimationFrame(() => scrollToWebtoonSlot(pageIndex));

    const preloadObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const idx = Number((entry.target as HTMLElement).dataset.idx);
          loadIndex(idx);
          loadIndex(idx + 1);
        }
      },
      { root, rootMargin: '900px 0px' },
    );

    slotRefs.current.forEach((el) => {
      if (el) preloadObserver.observe(el);
    });
    return () => {
      active = false;
      preloadObserver.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWebtoon, provider]);

  // Track ONLY the page currently visible on screen in Long Strip (never preloaded margins!)
  const handleWebtoonScroll = useCallback(() => {
    const root = webtoonRef.current;
    if (!root) return;
    setMinimapTick((t) => t + 1);
    if (performance.now() < suppressWebtoonScrollUntilRef.current) return;
    pendingWebtoonTargetPageRef.current = null;

    const viewTop = root.scrollTop;
    const viewBottom = viewTop + root.clientHeight;
    const focalY = viewTop + root.clientHeight * 0.35;

    let bestIdx = pageIndex;
    let bestOverlap = -1;
    let focalMatch: number | null = null;

    for (let i = 0; i < provider.pageCount; i++) {
      const slot = slotRefs.current[i];
      if (!slot) continue;
      const top = slot.offsetTop;
      const bottom = top + slot.offsetHeight;
      if (focalY >= top && focalY <= bottom) {
        focalMatch = i;
        break;
      }
      const overlap = Math.min(bottom, viewBottom) - Math.max(top, viewTop);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestIdx = i;
      }
    }

    const visibleIdx = focalMatch ?? bestIdx;
    const ratio =
      root.scrollHeight > root.clientHeight
        ? root.scrollTop / (root.scrollHeight - root.clientHeight)
        : 0;
    if (visibleIdx !== pageIndex) {
      setPageIndex(visibleIdx);
    }
    onPageChange(visibleIdx, provider.pageCount, ratio, zoomRef.current);
  }, [pageIndex, provider.pageCount, onPageChange]);

  // Handle explicit jumps from SegmentedPageBar / TOC (always reacts to jumpTarget.nonce — B5 fix!)
  useEffect(() => {
    if (!jumpTarget || jumpTarget.nonce === 0 || jumpTarget.nonce === lastHandledJumpNonceRef.current) {
      return;
    }
    lastHandledJumpNonceRef.current = jumpTarget.nonce;
    const clamped = Math.max(0, Math.min(provider.pageCount - 1, jumpTarget.pageIndex));
    pendingCornerAlignRef.current = zoomRef.current > 1.01;
    setPageIndex(clamped);
    if (isWebtoon) {
      void ensureUrl(clamped).then((url) => {
        setWebtoonUrls((prev) => (prev[clamped] === url ? prev : { ...prev, [clamped]: url }));
        requestAnimationFrame(() => scrollToWebtoonSlot(clamped));
      });
      onPageChange(clamped, provider.pageCount, 0, zoomRef.current);
    }
  }, [jumpTarget, provider.pageCount, isWebtoon, ensureUrl, scrollToWebtoonSlot, onPageChange]);

  // Turn page WITHOUT resetting zoom (A1), aligning new page to top-left / top-right (A2)!
  const step = useCallback(
    (delta: number) => {
      pendingCornerAlignRef.current = zoomRef.current > 1.01;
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
          if (isWebtoon) {
            requestAnimationFrame(() => scrollToWebtoonSlot(next));
          }
        }
        return next;
      });
    },
    [wantsSpread, doublePageOffset, provider.pageCount, settings.enableSound, settings.enableHaptics, isWebtoon, scrollToWebtoonSlot],
  );

  const updateLoupeAt = useCallback((clientX: number, clientY: number) => {
    const imgs = Array.from((isWebtoon ? stripRef.current : groupRef.current)?.querySelectorAll('img') ?? []);
    const imgEl =
      imgs.find((img) => {
        const r = img.getBoundingClientRect();
        return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
      }) ?? imgs[0];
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
  }, [isWebtoon]);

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
        pendingCornerAlignRef.current = zoomRef.current > 1.01;
        setPageIndex(0);
        if (isWebtoon) scrollToWebtoonSlot(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        const last = provider.pageCount - 1;
        pendingCornerAlignRef.current = zoomRef.current > 1.01;
        setPageIndex(last);
        if (isWebtoon) scrollToWebtoonSlot(last);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoomAt(
          zoomRef.current + 0.35,
          pointerRef.current.cursorX || undefined,
          pointerRef.current.cursorY || undefined,
        );
      } else if (e.key === '-') {
        e.preventDefault();
        applyZoomAt(
          zoomRef.current - 0.35,
          pointerRef.current.cursorX || undefined,
          pointerRef.current.cursorY || undefined,
        );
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
  }, [step, direction, provider.pageCount, applyZoomAt, updateLoupeAt, isWebtoon, scrollToWebtoonSlot]);

  // Register non-passive wheel listener so Ctrl+Wheel zoom prevents browser scroll without console warnings
  const handleWheelRef = useRef<(e: WheelEvent) => void>(() => {});
  handleWheelRef.current = (e: WheelEvent) => {
    const activeStage = isWebtoon ? webtoonRef.current : viewportRef.current;
    if (isWebtoon && !e.ctrlKey && !e.metaKey) {
      pendingWebtoonTargetPageRef.current = null;
      suppressWebtoonScrollUntilRef.current = 0;
    }
    if (activeStage) {
      const r = activeStage.getBoundingClientRect();
      pointerRef.current.cursorX = e.clientX - r.left;
      pointerRef.current.cursorY = e.clientY - r.top;
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      applyZoomAt(
        zoomRef.current + (e.deltaY < 0 ? 0.25 : -0.25),
        pointerRef.current.cursorX || undefined,
        pointerRef.current.cursorY || undefined,
      );
      return;
    }
    // When zoomed in Single or Double page mode, scroll/pan smoothly through panels with wheel/trackpad
    // without forcing the user to click-and-hold and without turning to another page.
    if (!isWebtoon && zoomRef.current > 1.01) {
      const vp = viewportRef.current;
      const box = getGroupBox();
      if (!vp || !box) return;
      const scale =
        e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? Math.max(vp.clientHeight, 320) : 1;
      const dx = (e.shiftKey && Math.abs(e.deltaX) < 0.01 ? e.deltaY : e.deltaX) * scale;
      const dy = (e.shiftKey && Math.abs(e.deltaX) < 0.01 ? 0 : e.deltaY) * scale;
      const next = clampPanToBox(
        panRef.current.x - dx,
        panRef.current.y - dy,
        zoomRef.current,
        box,
      );
      const moved = Math.abs(next.x - panRef.current.x) > 0.25 || Math.abs(next.y - panRef.current.y) > 0.25;
      e.preventDefault();
      if (moved) {
        panRef.current = next;
        setPan(next);
      }
      return;
    }
    // Only Long strip scrolls between pages; unzoomed single/double page never flips pages on wheel.
    return;
  };

  useEffect(() => {
    const el = isWebtoon ? webtoonRef.current : viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => handleWheelRef.current(e);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [isWebtoon]);

  const handleMouseMove = (e: React.MouseEvent) => {
    const activeStage = isWebtoon ? webtoonRef.current : viewportRef.current;
    const rect = activeStage?.getBoundingClientRect();
    if (rect) {
      pointerRef.current.cursorX = e.clientX - rect.left;
      pointerRef.current.cursorY = e.clientY - rect.top;
    }
    if (zHeldRef.current) updateLoupeAt(e.clientX, e.clientY);
    if (!pointerRef.current.down || zoomRef.current <= 1.05) return;

    const dx = e.clientX - pointerRef.current.startX;
    const dy = e.clientY - pointerRef.current.startY;
    if (Math.hypot(dx, dy) > 4) pointerRef.current.moved = true;

    if (isWebtoon && webtoonRef.current) {
      webtoonRef.current.scrollLeft = pointerRef.current.startScrollLeft - dx;
      webtoonRef.current.scrollTop = pointerRef.current.startScrollTop - dy;
      return;
    }

    const box = getGroupBox();
    if (box) {
      const next = clampPanToBox(
        pointerRef.current.startPanX + dx,
        pointerRef.current.startPanY + dy,
        zoomRef.current,
        box,
      );
      panRef.current = next;
      setPan(next);
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    const activeStage = isWebtoon ? webtoonRef.current : viewportRef.current;
    if (isWebtoon) {
      pendingWebtoonTargetPageRef.current = null;
      suppressWebtoonScrollUntilRef.current = 0;
    }
    const rect = activeStage?.getBoundingClientRect();
    if (e.touches.length === 2) {
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pointerRef.current.pinchDist = Math.hypot(dx, dy);
      pointerRef.current.pinchStartZoom = zoomRef.current;
      pointerRef.current.pinchAnchorX =
        (e.touches[0].clientX + e.touches[1].clientX) / 2 - (rect?.left ?? 0);
      pointerRef.current.pinchAnchorY =
        (e.touches[0].clientY + e.touches[1].clientY) / 2 - (rect?.top ?? 0);
      pointerRef.current.pinchStartPanX = panRef.current.x;
      pointerRef.current.pinchStartPanY = panRef.current.y;
      return;
    }
    const t = e.touches[0];
    pointerRef.current.startX = t.clientX;
    pointerRef.current.startY = t.clientY;
    pointerRef.current.startPanX = panRef.current.x;
    pointerRef.current.startPanY = panRef.current.y;
    pointerRef.current.moved = false;
    longPressTimerRef.current = window.setTimeout(() => {
      if (!pointerRef.current.moved) updateLoupeAt(t.clientX, t.clientY);
    }, 380);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pointerRef.current.pinchDist > 0) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const nextZoom = Math.max(
        1,
        Math.min(4, pointerRef.current.pinchStartZoom * (dist / pointerRef.current.pinchDist)),
      );
      if (isWebtoon) {
        applyZoomAt(nextZoom, pointerRef.current.pinchAnchorX, pointerRef.current.pinchAnchorY);
      } else {
        const box = getGroupBox();
        const {
          pinchAnchorX: ax,
          pinchAnchorY: ay,
          pinchStartZoom: sz,
          pinchStartPanX: spx,
          pinchStartPanY: spy,
        } = pointerRef.current;
        if (nextZoom <= 1.01) {
          zoomRef.current = 1;
          panRef.current = { x: 0, y: 0 };
          setZoom(1);
          setPan({ x: 0, y: 0 });
        } else if (box) {
          const pageU = (ax - (box.l0 + spx)) / sz;
          const pageV = (ay - (box.t0 + spy)) / sz;
          const clamped = clampPanToBox(
            ax - box.l0 - pageU * nextZoom,
            ay - box.t0 - pageV * nextZoom,
            nextZoom,
            box,
          );
          zoomRef.current = nextZoom;
          panRef.current = clamped;
          setZoom(nextZoom);
          setPan(clamped);
        }
        onZoomChanged(nextZoom);
      }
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
    if (!isWebtoon && zoomRef.current > 1.05) {
      const box = getGroupBox();
      if (box) {
        const clamped = clampPanToBox(
          pointerRef.current.startPanX + dx,
          pointerRef.current.startPanY + dy,
          zoomRef.current,
          box,
        );
        panRef.current = clamped;
        setPan(clamped);
      }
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
      if (e.touches.length === 0 && pointerRef.current.pinchDist > 0) {
        pointerRef.current.pinchDist = 0;
        justPinchedUntilRef.current = performance.now() + 360;
        return;
      }
      return;
    }
    if (e.touches.length > 0) return;
    if (pointerRef.current.pinchDist > 0) {
      pointerRef.current.pinchDist = 0;
      justPinchedUntilRef.current = performance.now() + 360;
      return;
    }
    const endX = e.changedTouches[0]?.clientX ?? pointerRef.current.startX;
    const dx = endX - pointerRef.current.startX;
    if (pointerRef.current.moved) {
      if (settings.enableSwipe && zoomRef.current <= 1.05 && Math.abs(dx) > 55) {
        const forwardLeft = direction === 'rtl' && !settings.rightSideAlwaysForward;
        step(dx < 0 ? (forwardLeft ? -1 : 1) : forwardLeft ? 1 : -1);
      }
      return;
    }
    const now = Date.now();
    if (now - pointerRef.current.lastTapTs < 280) {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      justPinchedUntilRef.current = performance.now() + 360;
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      applyZoomAt(
        zoomRef.current > 1.2 ? 1 : 2.2,
        endX - rect.left,
        (e.changedTouches[0]?.clientY ?? 0) - rect.top,
      );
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
    if (performance.now() < justPinchedUntilRef.current) return;
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);

    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      if (isWebtoon && webtoonRef.current) {
        const root = webtoonRef.current;
        const delta = Math.round(root.clientHeight * 0.88);
        if (rx < 0.30) {
          root.scrollBy({ top: -delta, behavior: settings.reduceAnimations ? 'auto' : 'smooth' });
        } else if (rx > 0.70) {
          root.scrollBy({ top: delta, behavior: settings.reduceAnimations ? 'auto' : 'smooth' });
        } else {
          onToggleUi();
        }
        return;
      }
      const forwardLeft = direction === 'rtl' && !settings.rightSideAlwaysForward;
      if (rx < 0.30) {
        if (settings.tapZones.left === 'none') return;
        step(forwardLeft ? 1 : -1);
      } else if (rx > 0.70) {
        if (settings.tapZones.right === 'none') return;
        step(forwardLeft ? -1 : 1);
      } else {
        onToggleUi();
      }
    }, 220);
  };

  // Compute accurate minimap metrics directly against the REAL page group or active webtoon page!
  const renderMinimap = () => {
    if (zoom <= 1.05) return null;

    if (isWebtoon) {
      const root = webtoonRef.current;
      const strip = stripRef.current;
      const curUrl = webtoonUrls[pageIndex];
      const slot = slotRefs.current[pageIndex];
      if (!root || !strip || !curUrl || !slot) return null;
      const stripW = strip.offsetWidth || 1;
      const stripL = strip.offsetLeft;
      const vw = root.clientWidth;
      const vh = root.clientHeight;
      const pageTop = slot.offsetTop;
      const pageH = Math.max(1, slot.offsetHeight);

      const visL = Math.max(0, (root.scrollLeft - stripL) / stripW);
      const visR = Math.min(1, (root.scrollLeft + vw - stripL) / stripW);
      const visT = Math.max(0, (root.scrollTop - pageTop) / pageH);
      const visB = Math.min(1, (root.scrollTop + vh - pageTop) / pageH);
      const boxW = Math.max(4, (visR - visL) * 100);
      const boxH = Math.max(4, (visB - visT) * 100);
      const ratio = stripW / pageH;
      const mw = ratio >= 1 ? 132 : Math.max(76, Math.round(142 * ratio));
      const mh = Math.min(156, Math.round(mw / Math.max(0.4, ratio)));

      return (
        <div
          key={minimapTick}
          className="zoom-minimap"
          style={{ width: mw, height: mh }}
          aria-label="Zoom overview map"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
            root.scrollLeft = Math.max(0, Math.min(root.scrollWidth - vw, stripL + rx * stripW - vw / 2));
            root.scrollTop = Math.max(0, Math.min(root.scrollHeight - vh, pageTop + ry * pageH - vh / 2));
          }}
        >
          <div className="zoom-minimap-pages">
            <img src={curUrl} alt="" />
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
    }

    const box = getGroupBox();
    if (!box || visiblePages.length === 0) return null;
    const sw = box.w0 * zoom;
    const sh = box.h0 * zoom;
    const sl = box.l0 + pan.x;
    const st = box.t0 + pan.y;

    const visL = Math.max(0, -sl / sw);
    const visT = Math.max(0, -st / sh);
    const visR = Math.min(1, (box.vw - sl) / sw);
    const visB = Math.min(1, (box.vh - st) / sh);
    const boxW = Math.max(4, (visR - visL) * 100);
    const boxH = Math.max(4, (visB - visT) * 100);

    const aspect = box.w0 / box.h0;
    const mw = aspect >= 1 ? 148 : Math.max(82, Math.round(142 * aspect));
    const mh = Math.min(156, Math.round(mw / Math.max(0.35, aspect)));

    return (
      <div
        className="zoom-minimap"
        style={{ width: mw, height: mh }}
        aria-label="Zoom overview map"
        onClick={(e) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
          const clamped = clampPanToBox(
            box.vw / 2 - rx * sw - box.l0,
            box.vh / 2 - ry * sh - box.t0,
            zoom,
            box,
          );
          panRef.current = clamped;
          setPan(clamped);
        }}
      >
        <div className="zoom-minimap-pages">
          {visiblePages.map((p) => (
            <img
              key={p.idx}
              src={showOriginalHold ? p.rawUrl : p.clearUrl || p.rawUrl}
              alt=""
            />
          ))}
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

  if (isWebtoon) {
    const stripWidthPx = Math.round(webtoonBaseWidth * zoom);
    return (
      <>
        <div
          ref={webtoonRef}
          className="comic-viewport webtoon"
          style={{
            filter: filterCss,
            cursor: zoom > 1.05 ? 'grab' : 'default',
          }}
          onScroll={handleWebtoonScroll}
          onMouseDown={(e) => {
            pendingWebtoonTargetPageRef.current = null;
            suppressWebtoonScrollUntilRef.current = 0;
            pointerRef.current.down = true;
            pointerRef.current.startX = e.clientX;
            pointerRef.current.startY = e.clientY;
            pointerRef.current.startScrollLeft = webtoonRef.current?.scrollLeft ?? 0;
            pointerRef.current.startScrollTop = webtoonRef.current?.scrollTop ?? 0;
            pointerRef.current.moved = false;
          }}
          onMouseMove={handleMouseMove}
          onMouseUp={() => {
            pointerRef.current.down = false;
          }}
          onMouseLeave={() => {
            pointerRef.current.down = false;
          }}
          onDoubleClick={(e) => {
            if (clickTimerRef.current !== null) {
              window.clearTimeout(clickTimerRef.current);
              clickTimerRef.current = null;
            }
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            applyZoomAt(zoomRef.current > 1.2 ? 1 : 2.0, e.clientX - rect.left, e.clientY - rect.top);
          }}
          onClick={handleClick}
          onTouchStart={(e) => {
            pendingWebtoonTargetPageRef.current = null;
            suppressWebtoonScrollUntilRef.current = 0;
            handleTouchStart(e);
          }}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          <div
            ref={stripRef}
            className="webtoon-strip"
            style={{
              width: zoom <= 1.01 ? undefined : `${stripWidthPx}px`,
              maxWidth: zoom <= 1.01 ? undefined : 'none',
              gap: `${webtoonGapPx}px`,
            }}
          >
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
                    draggable={false}
                    onLoad={() => {
                      const target = pendingWebtoonTargetPageRef.current;
                      if (target !== null && idx <= target && webtoonRef.current) {
                        const slot = slotRefs.current[target];
                        if (slot) {
                          suppressWebtoonScrollUntilRef.current = performance.now() + 450;
                          webtoonRef.current.scrollTop = slot.offsetTop;
                        }
                      }
                    }}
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

        {renderMinimap()}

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
  }

  return (
    <>
      <div
        ref={viewportRef}
        className={`comic-viewport ${fitMode} ${useSpread ? 'spread' : ''} ${zoom > 1.01 ? 'zoomed' : ''}`}
        style={{
          filter: filterCss,
          cursor: zoom > 1.05 ? 'grab' : 'default',
        }}
        onMouseDown={(e) => {
          pointerRef.current.down = true;
          pointerRef.current.startX = e.clientX;
          pointerRef.current.startY = e.clientY;
          pointerRef.current.startPanX = panRef.current.x;
          pointerRef.current.startPanY = panRef.current.y;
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
          if (clickTimerRef.current !== null) {
            window.clearTimeout(clickTimerRef.current);
            clickTimerRef.current = null;
          }
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          applyZoomAt(zoomRef.current > 1.2 ? 1 : 2.2, e.clientX - rect.left, e.clientY - rect.top);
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
                onLoad={() => {
                  if (pendingCornerAlignRef.current && zoomRef.current > 1.01) {
                    alignToPageStartCorner(zoomRef.current);
                    pendingCornerAlignRef.current = false;
                  }
                }}
              />
            ))}
          </div>
        )}
      </div>

      {showOriginalHold && settings.clearerPagesEnabled && (
        <div className="compare-badge">Showing original page</div>
      )}

      {renderMinimap()}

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
