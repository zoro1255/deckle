import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  CloudOff,
  List,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  BookmarkEntry,
  ComicFitMode,
  ComicViewMode,
  LibraryItem,
  PageBarPosition,
  ReaderFontFamily,
  ReadingDirection,
  ReadingProgress,
} from '../types/library';
import { openArchiveSession, type OpenedArchiveSession } from '../core/archiveService';
import { putItem, readFileBlob, resolveItemBlob, saveFileBlob, saveFsHandle } from '../core/storage';
import { getCloudProvider } from '../cloud/CloudProvider';
import { downloadCloudItemOffline, hasRemoteFileChanged } from '../cloud/cloudSync';
import { ComicReader, type ComicPageProvider } from './ComicReader';
import { SegmentedPageBar } from './SegmentedPageBar';
import { PdfReader } from './PdfReader';
import { EpubReader } from './EpubReader';
import { TxtReader } from './TxtReader';
import type { PdfOutlineNode } from '../core/pdfService';
import type { FoliateTocItem } from '../core/epubService';
import type { TxtChapter } from '../core/txtService';
import { CloudError } from '../types/cloud';
import { checkUpscalerDeviceSupport } from '../core/pageUpscaler';
import {
  canToggleFullscreen,
  isFullscreenSync,
  subscribeFullscreenChange,
  toggleFullscreen,
} from '../core/fullscreen';

interface ReaderViewProps {
  item: LibraryItem;
  ephemeralFile?: File | null;
  allItems: LibraryItem[];
  initialProgress?: ReadingProgress;
  bookmarks: BookmarkEntry[];
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  onSaveProgress: (
    progress: ReadingProgress,
    seriesOverride?: { direction?: ReadingDirection; viewMode?: ComicViewMode; fitMode?: ComicFitMode },
  ) => void;
  onAddBookmark: (entry: Omit<BookmarkEntry, 'id' | 'createdAt'>) => void;
  onDeleteBookmark: (id: string) => void;
  onItemUpdated: (item: LibraryItem) => void;
  onRecordReadingDelta: (deltaMs: number, deltaPages: number) => void;
  registerBackHandler?: (fn: (() => boolean) | null) => void;
  onSubOverlayChange?: (open: boolean) => void;
  onToggleFullscreen?: () => void;
  onClose: () => void;
}

type DrawerTab = 'toc' | 'settings' | 'search' | null;

export const ReaderView: React.FC<ReaderViewProps> = ({
  item: initialItem,
  ephemeralFile,
  allItems,
  initialProgress,
  bookmarks,
  settings,
  onUpdateSettings,
  onSaveProgress,
  onAddBookmark,
  onDeleteBookmark,
  onItemUpdated,
  onRecordReadingDelta,
  registerBackHandler,
  onSubOverlayChange,
  onToggleFullscreen,
  onClose,
}) => {
  const [item, setItem] = useState(initialItem);
  const [showHeader, setShowHeader] = useState(true);
  const [isFs, setIsFs] = useState(() => isFullscreenSync());
  const canFullscreen = useMemo(() => canToggleFullscreen(), []);
  const [drawer, setDrawer] = useState<DrawerTab>(null);

  useEffect(() => subscribeFullscreenChange(setIsFs), []);
  const hideTimerRef = useRef<number | null>(null);
  const barActiveRef = useRef(false);
  const drawerRef = useRef<DrawerTab>(null);
  drawerRef.current = drawer;

  const scheduleAutoHide = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (drawerRef.current || barActiveRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      if (!drawerRef.current && !barActiveRef.current) {
        setShowHeader(false);
      }
      hideTimerRef.current = null;
    }, 3000);
  }, []);

  const revealControls = useCallback(() => {
    setShowHeader(true);
    scheduleAutoHide();
  }, [scheduleAutoHide]);

  const setBarActive = useCallback(
    (active: boolean) => {
      barActiveRef.current = active;
      if (active) {
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }
        setShowHeader(true);
      } else {
        scheduleAutoHide();
      }
    },
    [scheduleAutoHide],
  );

  useEffect(() => {
    if (drawer) {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      setShowHeader(true);
    } else {
      scheduleAutoHide();
    }
  }, [drawer, scheduleAutoHide]);

  useEffect(() => {
    scheduleAutoHide();
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const nearTop = e.clientY <= 72;
      const pos = settings.pageBarPosition;
      const nearBar =
        (pos === 'bottom' && e.clientY >= vh - 72) ||
        (pos === 'top' && e.clientY <= 92) ||
        (pos === 'left' && e.clientX <= 56) ||
        (pos === 'right' && e.clientX >= vw - 56);
      if (nearTop || nearBar) revealControls();
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    };
  }, [settings.pageBarPosition, scheduleAutoHide, revealControls]);

  const [loadState, setLoadState] = useState<
    'loading' | 'ready' | 'offline' | 'sign-in' | 'missing-file' | 'error'
  >('loading');
  const [loadMessage, setLoadMessage] = useState('Opening book…');
  const locateInputRef = useRef<HTMLInputElement>(null);
  const [dlProgress, setDlProgress] = useState<{ loaded: number; total?: number } | null>(null);
  const [remoteChangedWarn, setRemoteChangedWarn] = useState(false);

  const [comicProvider, setComicProvider] = useState<ComicPageProvider | null>(null);
  const [fileBlob, setFileBlob] = useState<Blob | null>(null);
  const [pdfSource, setPdfSource] = useState<
    | { kind: 'blob'; blob: Blob }
    | { kind: 'url'; url: string; headers?: Record<string, string> }
    | null
  >(null);

  const [pageIndex, setPageIndex] = useState(initialProgress?.pageIndex ?? 0);
  const [totalPages, setTotalPages] = useState(Math.max(1, initialProgress?.totalPages ?? item.pageCount));
  const [jumpPage, setJumpPage] = useState(initialProgress?.pageIndex ?? 0);
  const [jumpNonce, setJumpNonce] = useState(0);
  const [scrollRatio, setScrollRatio] = useState(initialProgress?.scrollOffsetRatio ?? 0);
  const [cfi, setCfi] = useState<string | undefined>(initialProgress?.cfi);
  const [zoom, setZoom] = useState(Math.max(1, initialProgress?.zoom ?? 1));
  const [zoomNonce, setZoomNonce] = useState(0);
  const [chapterLabel, setChapterLabel] = useState<string | undefined>(undefined);
  const [showOriginalHold, setShowOriginalHold] = useState(false);

  const [viewMode, setViewMode] = useState<ComicViewMode>(
    initialProgress?.viewMode ?? (item.isWebtoon ? 'webtoon' : settings.defaultComicViewMode),
  );
  const [fitMode, setFitMode] = useState<ComicFitMode>(
    initialProgress?.fitMode ?? settings.defaultComicFitMode,
  );
  const [direction, setDirection] = useState<ReadingDirection>(
    initialProgress?.direction ?? item.defaultDirection ?? settings.defaultDirection,
  );

  const [pdfOutline, setPdfOutline] = useState<PdfOutlineNode[]>([]);
  const [epubToc, setEpubToc] = useState<FoliateTocItem[]>([]);
  const [txtChapters, setTxtChapters] = useState<TxtChapter[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{ label: string; excerpt: string; target: unknown }>>([]);
  const [searching, setSearching] = useState(false);

  const searchFnRef = useRef<((q: string) => Promise<Array<{ label: string; excerpt: string; target: unknown }>>) | null>(null);
  const epubNavRef = useRef<{
    goTo: (t: string | number | { fraction: number }) => Promise<void>;
    prev: () => Promise<void>;
    next: () => Promise<void>;
    search: (q: string) => Promise<Array<{ label: string; excerpt: string; target: string }>>;
  } | null>(null);

  const [jumpRatio, setJumpRatio] = useState<{ ratio: number; nonce: number } | null>(null);
  const sessionStartRef = useRef<number>(Date.now());
  const pagesTurnedRef = useRef<number>(0);
  const lastPageRef = useRef<number>(initialProgress?.pageIndex ?? 0);
  const activeArchiveRef = useRef<OpenedArchiveSession | null>(null);

  const isComicLike =
    item.format === 'cbz' ||
    item.format === 'cbr' ||
    item.format === 'cb7' ||
    item.format === 'cbt' ||
    item.format === 'images';

  const effectiveTheme: 'light' | 'sepia' | 'dark' | 'amoled' =
    settings.readerTheme === 'match' ? settings.theme : settings.readerTheme;

  const filterCss = useMemo(() => {
    const f: string[] = [];
    if (settings.displayFilters.brightness !== 1) {
      f.push(`brightness(${settings.displayFilters.brightness})`);
    }
    if (settings.displayFilters.sepia > 0) {
      f.push(`sepia(${settings.displayFilters.sepia})`);
    }
    if (settings.displayFilters.nightMode) {
      f.push('invert(0.92) hue-rotate(180deg)');
    }
    return f.length ? f.join(' ') : 'none';
  }, [settings.displayFilters]);

  const flushProgress = useCallback(
    (overrides?: Partial<ReadingProgress>, saveSeriesOverride = false) => {
      if (item.sourceKind === 'ephemeral') return;
      const percent =
        item.format === 'txt'
          ? scrollRatio
          : totalPages > 0
            ? Math.min(1, (pageIndex + 1) / totalPages)
            : 0;
      const prog: ReadingProgress = {
        progressKey: item.progressKey,
        itemId: item.id,
        pageIndex,
        totalPages,
        scrollOffsetRatio: scrollRatio,
        cfi,
        zoom,
        viewMode: isComicLike ? viewMode : undefined,
        fitMode,
        direction: isComicLike ? direction : undefined,
        percent: Math.max(0, Math.min(1, percent)),
        updatedAt: Date.now(),
        finished: percent >= 0.98,
        remoteModifiedTime: item.cloudRef?.modifiedTime,
        remoteChecksum: item.cloudRef?.checksum,
        ...overrides,
      };
      onSaveProgress(
        prog,
        saveSeriesOverride && isComicLike
          ? { direction, viewMode, fitMode }
          : undefined,
      );
    },
    [item, pageIndex, totalPages, scrollRatio, cfi, zoom, viewMode, fitMode, direction, isComicLike, onSaveProgress],
  );

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        flushProgress();
        const elapsed = Date.now() - sessionStartRef.current;
        if (elapsed > 1500) {
          onRecordReadingDelta(elapsed, pagesTurnedRef.current);
          sessionStartRef.current = Date.now();
          pagesTurnedRef.current = 0;
        }
      }
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      const elapsed = Date.now() - sessionStartRef.current;
      if (elapsed > 1000 || pagesTurnedRef.current > 0) {
        onRecordReadingDelta(elapsed, pagesTurnedRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openContent = useCallback(async (targetItem: LibraryItem) => {
    setLoadState('loading');
    setLoadMessage('Opening book…');
    setDlProgress(null);
    setRemoteChangedWarn(false);

    if (activeArchiveRef.current) {
      void activeArchiveRef.current.close();
      activeArchiveRef.current = null;
    }

    try {
      if (targetItem.format === 'images' && targetItem.imageBlobKeys?.length) {
        const keys = targetItem.imageBlobKeys;
        const names = targetItem.imageNames ?? keys;
        setComicProvider({
          pageCount: keys.length,
          streaming: true,
          async getPageBlob(idx) {
            const b = await readFileBlob(keys[idx]);
            if (!b) throw new Error(`Picture ${idx + 1} is missing from this device.`);
            return { blob: b, name: names[idx] || `page-${idx + 1}` };
          },
          async getThumbnailBlob(idx) {
            const b = await readFileBlob(keys[idx]);
            if (!b) throw new Error('Picture missing');
            return b;
          },
          close() {},
        });
        setTotalPages(keys.length);
        setLoadState('ready');
        return;
      }

      let blob = ephemeralFile ?? (await resolveItemBlob(targetItem));

      if (!blob && targetItem.sourceKind === 'cloud' && targetItem.cloudRef) {
        if (!navigator.onLine) {
          setLoadState('offline');
          setLoadMessage(
            'This book is only online and you are not connected right now. Your saved spot is safe.',
          );
          return;
        }
        const provider = getCloudProvider(targetItem.cloudRef.providerId);
        if (!provider.isLinked(targetItem.cloudRef.accountId)) {
          const saved = provider.getAccounts().find((a) => a.id === targetItem.cloudRef!.accountId);
          if (saved && provider.trySilentReauth) {
            setLoadMessage('Reconnecting your account…');
            const ok = await provider.trySilentReauth(saved);
            if (!ok) {
              setLoadState('sign-in');
              setLoadMessage(`Please sign in to ${provider.displayName} again. Your reading spot is saved.`);
              return;
            }
          } else {
            setLoadState('sign-in');
            setLoadMessage(`Please sign in to ${provider.displayName} again. Your reading spot is saved.`);
            return;
          }
        }

        try {
          const meta = await provider.getFileMetadata(targetItem.cloudRef.accountId, targetItem.cloudRef.fileId);
          if (hasRemoteFileChanged(targetItem, initialProgress, meta)) {
            setRemoteChangedWarn(true);
          }
        } catch (err) {
          if (err instanceof CloudError && err.code === 'TOKEN_EXPIRED') {
            setLoadState('sign-in');
            setLoadMessage('Please sign in again to open this book. Your spot is saved.');
            return;
          }
          if (err instanceof CloudError && err.code === 'NOT_FOUND') {
            setLoadState('error');
            setLoadMessage('This file was moved or deleted from your drive.');
            return;
          }
        }

        if (targetItem.format === 'cbz' && provider.getRangeFetchInfo) {
          const info = await provider.getRangeFetchInfo(
            targetItem.cloudRef.accountId,
            targetItem.cloudRef.fileId,
          );
          if (info) {
            try {
              setLoadMessage('Opening pages directly from your drive…');
              const sess = await openArchiveSession({
                kind: 'http-range',
                url: info.url,
                headers: info.headers,
                fileName: targetItem.fileName,
                format: 'cbz',
              });
              activeArchiveRef.current = sess;
              setTotalPages(sess.pageCount);
              setComicProvider({
                pageCount: sess.pageCount,
                streaming: true,
                getPageBlob: (i) => sess.getPageBlob(i),
                getThumbnailBlob: (i) => sess.getThumbnailBlob(i),
                close: () => sess.close(),
              });
              setLoadState('ready');
              return;
            } catch {
              // Fall back cleanly to full download below
            }
          }
        }

        setLoadMessage(`Downloading ${targetItem.fileName}…`);
        const dl = await downloadCloudItemOffline(targetItem, allItems, {
          onProgress: (loaded, total) => setDlProgress({ loaded, total }),
          allowLruEviction: settings.allowCloudLruEviction,
          cloudCacheLimitMb: settings.cloudCacheLimitMb,
        });
        setItem(dl.item);
        onItemUpdated(dl.item);
        blob = dl.blob;
        targetItem = dl.item;
      }

      if (!blob) {
        if (targetItem.blobStorage === 'fs-handle' || targetItem.blobStorage === 'dir-handle') {
          setLoadState('missing-file');
          setLoadMessage(
            "Can't find this file. It may have been moved, renamed, or deleted. Locate it to keep reading — your saved progress and bookmarks are safe.",
          );
        } else {
          setLoadState('error');
          setLoadMessage('This book file is not saved on this device. Please add it again.');
        }
        return;
      }

      if (targetItem.format === 'pdf') {
        setPdfSource({ kind: 'blob', blob });
        setLoadState('ready');
        return;
      }

      if (targetItem.format === 'epub' || targetItem.format === 'epub-fixed' || targetItem.format === 'txt') {
        setFileBlob(blob);
        setLoadState('ready');
        return;
      }

      setLoadMessage('Unpacking pages on demand…');
      const sess = await openArchiveSession({
        kind: 'blob',
        blob,
        fileName: targetItem.fileName,
        format: targetItem.format,
      });
      activeArchiveRef.current = sess;
      setTotalPages(sess.pageCount);
      setComicProvider({
        pageCount: sess.pageCount,
        streaming: sess.streaming,
        getPageBlob: (i) => sess.getPageBlob(i),
        getThumbnailBlob: (i) => sess.getThumbnailBlob(i),
        close: () => sess.close(),
      });
      setLoadState('ready');
    } catch (err) {
      if (err instanceof CloudError && err.code === 'TOKEN_EXPIRED') {
        setLoadState('sign-in');
        setLoadMessage('Please sign in again to continue reading.');
        return;
      }
      setLoadState('error');
      setLoadMessage(err instanceof Error ? err.message : 'Could not open this book.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void openContent(initialItem);
    return () => {
      if (activeArchiveRef.current) {
        void activeArchiveRef.current.close();
        activeArchiveRef.current = null;
      }
    };
  }, [initialItem, openContent]);

  const handleLocateRelink = async (file: File, handle?: FileSystemFileHandle) => {
    let updated: LibraryItem;
    if (handle) {
      const fshKey = item.fsHandleKey || `fsh-${item.id}`;
      await saveFsHandle(fshKey, handle);
      updated = {
        ...item,
        fileName: file.name,
        fileSize: file.size,
        sourceKind: 'linked-handle',
        blobStorage: 'fs-handle',
        fsHandleKey: fshKey,
        dirHandleKey: undefined,
        relativePath: undefined,
        blobKey: undefined,
        lastError: undefined,
      };
    } else {
      const bKey = item.blobKey || `blob-${item.id}`;
      const backend = await saveFileBlob(bKey, file);
      updated = {
        ...item,
        fileName: file.name,
        fileSize: file.size,
        sourceKind: 'local',
        blobStorage: backend,
        blobKey: bKey,
        dirHandleKey: undefined,
        relativePath: undefined,
        lastError: undefined,
      };
    }
    await putItem(updated);
    setItem(updated);
    onItemUpdated(updated);
    await openContent(updated);
  };

  const handleLocateButton = async () => {
    const picker = (window as Window & {
      showOpenFilePicker?: (opts: unknown) => Promise<FileSystemFileHandle[]>;
    }).showOpenFilePicker;
    if (typeof picker === 'function') {
      try {
        const handles = await picker({ multiple: false });
        if (handles[0]) {
          const f = await handles[0].getFile();
          await handleLocateRelink(f, handles[0]);
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          locateInputRef.current?.click();
        }
      }
      return;
    }
    locateInputRef.current?.click();
  };

  const handleReconnect = async () => {
    if (!item.cloudRef) return;
    try {
      const provider = getCloudProvider(item.cloudRef.providerId);
      const saved = provider.getAccounts().find((a) => a.id === item.cloudRef!.accountId);
      await provider.link({ accessMode: saved?.accessMode ?? 'readonly', loginHint: saved?.email });
      await openContent(item);
    } catch (err) {
      setLoadState('error');
      setLoadMessage(err instanceof Error ? err.message : 'Could not reconnect.');
    }
  };

  const toggleHeader = useCallback(() => {
    setShowHeader((s) => {
      const next = !s;
      if (next) scheduleAutoHide();
      else if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      return next;
    });
  }, [scheduleAutoHide]);

  const itemBookmarks = useMemo(
    () => bookmarks.filter((b) => b.progressKey === item.progressKey),
    [bookmarks, item.progressKey],
  );
  const currentBookmarked = itemBookmarks.some((b) =>
    item.format === 'epub' || item.format === 'epub-fixed'
      ? b.cfi && b.cfi === cfi
      : b.pageIndex === pageIndex,
  );

  const toggleBookmark = () => {
    const existing = itemBookmarks.find((b) =>
      item.format === 'epub' || item.format === 'epub-fixed'
        ? b.cfi && b.cfi === cfi
        : b.pageIndex === pageIndex,
    );
    if (existing) onDeleteBookmark(existing.id);
    else {
      onAddBookmark({
        itemId: item.id,
        progressKey: item.progressKey,
        label:
          chapterLabel ||
          (item.format === 'txt' ? `${Math.round(scrollRatio * 100)}%` : `Page ${pageIndex + 1}`),
        pageIndex,
        scrollRatio,
        cfi,
      });
    }
  };

  const handleJumpPage = (targetIdx: number) => {
    const clamped = Math.max(0, Math.min(totalPages - 1, targetIdx));
    if (item.format === 'epub' || item.format === 'epub-fixed') {
      void epubNavRef.current?.goTo({ fraction: clamped / Math.max(1, totalPages - 1) });
    } else if (item.format === 'txt') {
      setJumpRatio({ ratio: clamped / Math.max(1, totalPages - 1), nonce: Date.now() });
    } else {
      setPageIndex(clamped);
      setJumpPage(clamped);
      setJumpNonce((n) => n + 1);
    }
  };

  const runSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      if (epubNavRef.current) setSearchResults(await epubNavRef.current.search(searchQuery));
      else if (searchFnRef.current) setSearchResults(await searchFnRef.current(searchQuery));
    } finally {
      setSearching(false);
    }
  };

  const handleClose = useCallback(() => {
    flushProgress();
    onClose();
  }, [flushProgress, onClose]);

  useEffect(() => {
    if (!registerBackHandler) return;
    registerBackHandler(() => {
      if (drawer) {
        setDrawer(null);
        return true;
      }
      handleClose();
      return true;
    });
    return () => registerBackHandler(null);
  }, [registerBackHandler, drawer, handleClose]);

  useEffect(() => {
    onSubOverlayChange?.(Boolean(drawer));
    return () => onSubOverlayChange?.(false);
  }, [drawer, onSubOverlayChange]);

  // Hotkeys: H (header), B (bookmark), D (direction), O (hold original), Esc (close)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'f11') {
        return;
      } else if (k === 'escape') {
        if (drawer) setDrawer(null);
        else handleClose();
      } else if (k === 'h') {
        toggleHeader();
      } else if (k === 'b') {
        revealControls();
        toggleBookmark();
      } else if (k === 'd' && isComicLike) {
        revealControls();
        const nextDir: ReadingDirection = direction === 'ltr' ? 'rtl' : 'ltr';
        setDirection(nextDir);
        flushProgress({ direction: nextDir }, true);
      } else if (k === 'o' && settings.clearerPagesEnabled) {
        setShowOriginalHold(true);
      } else {
        revealControls();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'o') setShowOriginalHold(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  });

  const handleUpscalerAutoDisabled = useCallback(
    (reason: string) => {
      onUpdateSettings({
        ...settings,
        clearerPagesEnabled: false,
        clearerPagesAutoDisabledReason: reason,
      });
    },
    [settings, onUpdateSettings],
  );

  const upscalerSupport = useMemo(() => checkUpscalerDeviceSupport(), []);

  const supportsZoomUi = isComicLike || item.format === 'pdf';
  const bottomBarOffset = settings.pageBarPosition === 'bottom' ? '44px' : '12px';

  return (
    <div
      className={`reader-root reader-theme-${effectiveTheme}`}
      data-controls-visible={showHeader ? 'true' : 'false'}
      style={
        {
          '--header-offset': '52px',
          '--seg-bottom-offset': bottomBarOffset,
        } as React.CSSProperties
      }
      role="dialog"
      aria-label={`Reading ${item.title}`}
    >
      {remoteChangedWarn && (
        <div
          className="notice-box warn"
          style={{
            position: 'fixed',
            top: 'calc(56px + var(--safe-top))',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 95,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            maxWidth: 'min(520px, 92vw)',
          }}
        >
          <span>This online file changed since you last read it, so your saved page may not match exactly.</span>
          <button type="button" className="btn" style={{ minHeight: 30 }} onClick={() => setRemoteChangedWarn(false)}>
            OK
          </button>
        </div>
      )}

      {/* Floating header — fades out after 3s idle, never resizes page. NO footer here. */}
      <header
        className={`reader-topbar ${showHeader ? '' : 'hidden'}`}
        aria-hidden={!showHeader || undefined}
        onPointerEnter={() => setBarActive(true)}
        onPointerLeave={() => setBarActive(false)}
        onFocus={() => setBarActive(true)}
        onBlur={() => setBarActive(false)}
      >
        <div className="reader-controls-row">
          <button type="button" className="icon-btn" onClick={handleClose} aria-label="Back to shelf">
            <ArrowLeft size={19} />
          </button>
        </div>
        <div className="reader-title-wrap">
          <h2 className="reader-title">{item.title}</h2>
          <div className="reader-subtitle">
            {chapterLabel || `Page ${pageIndex + 1} of ${totalPages}`}
          </div>
        </div>
        <div className="reader-controls-row">
          {settings.toolbar.showBookmark && (
            <button
              type="button"
              className={`icon-btn ${currentBookmarked ? 'active' : ''}`}
              onClick={toggleBookmark}
              aria-label={currentBookmarked ? 'Remove bookmark' : 'Add bookmark'}
            >
              {currentBookmarked ? <BookmarkCheck size={18} /> : <Bookmark size={18} />}
            </button>
          )}
          {settings.toolbar.showSearch && !isComicLike && (
            <button
              type="button"
              className={`icon-btn ${drawer === 'search' ? 'active' : ''}`}
              onClick={() => setDrawer((d) => (d === 'search' ? null : 'search'))}
              aria-label="Find in book"
            >
              <Search size={18} />
            </button>
          )}
          <button
            type="button"
            className={`icon-btn ${drawer === 'toc' ? 'active' : ''}`}
            onClick={() => setDrawer((d) => (d === 'toc' ? null : 'toc'))}
            aria-label="Pages and bookmarks"
          >
            <List size={18} />
          </button>
          {canFullscreen && (
            <button
              type="button"
              className={`icon-btn ${isFs ? 'active' : ''}`}
              onClick={() => {
                if (onToggleFullscreen) onToggleFullscreen();
                else void toggleFullscreen().catch(() => {});
              }}
              aria-label={isFs ? 'Exit fullscreen' : 'Enter fullscreen'}
              title={isFs ? 'Exit fullscreen (F11)' : 'Fullscreen (F11)'}
            >
              {isFs ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          )}
          <button
            type="button"
            className={`icon-btn ${drawer === 'settings' ? 'active' : ''}`}
            onClick={() => setDrawer((d) => (d === 'settings' ? null : 'settings'))}
            aria-label="Reader settings"
          >
            <SlidersHorizontal size={18} />
          </button>
        </div>
      </header>

      <main className="reader-stage">
        {loadState === 'loading' && (
          <div className="reader-state">
            <h2>{loadMessage}</h2>
            {dlProgress && (
              <div style={{ width: '100%' }}>
                <div className="progress-bar">
                  <span
                    style={{
                      width: dlProgress.total
                        ? `${Math.min(100, Math.round((dlProgress.loaded / dlProgress.total) * 100))}%`
                        : '45%',
                    }}
                  />
                </div>
                <p className="tabular" style={{ marginTop: 8, fontSize: '0.82rem' }}>
                  {(dlProgress.loaded / (1024 * 1024)).toFixed(1)} MB
                  {dlProgress.total ? ` of ${(dlProgress.total / (1024 * 1024)).toFixed(1)} MB` : ''}
                </p>
              </div>
            )}
          </div>
        )}

        {loadState === 'offline' && (
          <div className="reader-state">
            <CloudOff size={30} style={{ color: 'var(--warn)' }} />
            <h2>No internet connection</h2>
            <p>{loadMessage}</p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => void openContent(item)}>
                <RefreshCw size={15} /> Try again
              </button>
              <button type="button" className="btn" onClick={handleClose}>
                Back to shelf
              </button>
            </div>
          </div>
        )}

        {loadState === 'sign-in' && (
          <div className="reader-state">
            <RefreshCw size={30} style={{ color: 'var(--accent)' }} />
            <h2>Sign in again</h2>
            <p>{loadMessage}</p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => void handleReconnect()}>
                Reconnect Drive
              </button>
              <button type="button" className="btn" onClick={handleClose}>
                Back to shelf
              </button>
            </div>
          </div>
        )}

        {loadState === 'missing-file' && (
          <div className="reader-state">
            <h2>Can&rsquo;t find this file</h2>
            <p>{loadMessage}</p>
            <input
              ref={locateInputRef}
              type="file"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleLocateRelink(f);
              }}
            />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button type="button" className="btn btn-primary" onClick={() => void handleLocateButton()}>
                Locate
              </button>
              <button type="button" className="btn" onClick={handleClose}>
                Back to shelf
              </button>
            </div>
          </div>
        )}

        {loadState === 'error' && (
          <div className="reader-state">
            <h2>Could not open book</h2>
            <p>{loadMessage}</p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => void openContent(item)}>
                <RefreshCw size={15} /> Try again
              </button>
              <button type="button" className="btn" onClick={handleClose}>
                Back to shelf
              </button>
            </div>
          </div>
        )}

        {loadState === 'ready' && isComicLike && comicProvider && (
          <ComicReader
            provider={comicProvider}
            initialPage={initialProgress?.pageIndex ?? 0}
            initialZoom={initialProgress?.zoom ?? 1}
            jumpTarget={{ pageIndex: jumpPage, nonce: jumpNonce }}
            viewMode={viewMode}
            fitMode={fitMode}
            direction={direction}
            doublePageOffset={settings.doublePageOffset}
            webtoonGapPx={settings.webtoonGapPx}
            settings={settings}
            showOriginalHold={showOriginalHold}
            zoomControl={zoom}
            zoomNonce={zoomNonce}
            onZoomChanged={(z) => {
              setZoom(z);
              flushProgress({ zoom: z });
            }}
            filterCss={filterCss}
            onToggleUi={toggleHeader}
            onUpscalerAutoDisabled={handleUpscalerAutoDisabled}
            onPageChange={(idx, total, ratio, z) => {
              if (idx !== lastPageRef.current) {
                pagesTurnedRef.current += Math.abs(idx - lastPageRef.current);
                lastPageRef.current = idx;
              }
              setPageIndex(idx);
              setTotalPages(total);
              setScrollRatio(ratio);
              setZoom(z);
              flushProgress({ pageIndex: idx, totalPages: total, scrollOffsetRatio: ratio, zoom: z });
            }}
          />
        )}

        {loadState === 'ready' && item.format === 'pdf' && pdfSource && (
          <PdfReader
            source={pdfSource}
            initialPage={initialProgress?.pageIndex ?? 0}
            initialZoom={initialProgress?.zoom ?? 1}
            zoomControl={zoom}
            zoomNonce={zoomNonce}
            direction={direction}
            rightSideAlwaysForward={settings.rightSideAlwaysForward}
            fitMode={fitMode}
            settings={settings}
            filterCss={filterCss}
            onZoomChanged={(z) => {
              setZoom(z);
              flushProgress({ zoom: z });
            }}
            onToggleUi={toggleHeader}
            jumpTarget={{ pageIndex: jumpPage, nonce: jumpNonce }}
            onOutlineReady={setPdfOutline}
            onRegisterSearch={(fn) => {
              searchFnRef.current = fn;
            }}
            onPageChange={(idx, total, z) => {
              if (idx !== lastPageRef.current) {
                pagesTurnedRef.current += Math.abs(idx - lastPageRef.current);
                lastPageRef.current = idx;
              }
              setPageIndex(idx);
              setTotalPages(total);
              setZoom(z);
              flushProgress({ pageIndex: idx, totalPages: total, zoom: z });
            }}
          />
        )}

        {loadState === 'ready' && (item.format === 'epub' || item.format === 'epub-fixed') && fileBlob && (
          <EpubReader
            blob={fileBlob}
            fileName={item.fileName}
            initialCfi={initialProgress?.cfi}
            settings={settings}
            filterCss={filterCss}
            effectiveTheme={effectiveTheme}
            onToggleUi={toggleHeader}
            onTocReady={setEpubToc}
            onRegisterNav={(api) => {
              epubNavRef.current = api;
            }}
            onRelocate={(d) => {
              const pIdx = Math.round(d.fraction * Math.max(1, d.totalSections - 1));
              if (pIdx !== lastPageRef.current) {
                pagesTurnedRef.current += 1;
                lastPageRef.current = pIdx;
              }
              setCfi(d.cfi);
              setScrollRatio(d.fraction);
              setPageIndex(pIdx);
              setTotalPages(Math.max(1, d.totalSections));
              if (d.chapterLabel) setChapterLabel(d.chapterLabel);
              flushProgress({
                cfi: d.cfi,
                scrollOffsetRatio: d.fraction,
                pageIndex: pIdx,
                totalPages: Math.max(1, d.totalSections),
                percent: d.fraction,
              });
            }}
          />
        )}

        {loadState === 'ready' && item.format === 'txt' && fileBlob && (
          <TxtReader
            blob={fileBlob}
            initialScrollRatio={initialProgress?.scrollOffsetRatio ?? 0}
            settings={settings}
            filterCss={filterCss}
            onToggleUi={toggleHeader}
            jumpRatio={jumpRatio}
            onChaptersReady={setTxtChapters}
            onRegisterSearch={(fn) => {
              searchFnRef.current = fn;
            }}
            onProgress={(ratio) => {
              setScrollRatio(ratio);
              setPageIndex(Math.min(totalPages - 1, Math.floor(ratio * totalPages)));
              flushProgress({ scrollOffsetRatio: ratio, percent: ratio });
            }}
          />
        )}
      </main>

      {/* On-screen zoom bar (hides alongside header controls) */}
      {loadState === 'ready' && supportsZoomUi && (
        <div
          className={`reader-zoom-pill ${showHeader ? '' : 'hidden'}`}
          role="group"
          aria-label="Zoom controls"
          aria-hidden={!showHeader || undefined}
          onPointerEnter={() => setBarActive(true)}
          onPointerLeave={() => setBarActive(false)}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="reader-zoom-btn"
            aria-label="Zoom out"
            onClick={() => {
              const next = Math.max(1, Number((zoom - 0.3).toFixed(2)));
              setZoom(next);
              setZoomNonce((n) => n + 1);
            }}
          >
            −
          </button>
          <input
            type="range"
            min={1}
            max={4}
            step={0.1}
            value={zoom}
            aria-label="On-screen zoom slider"
            onChange={(e) => {
              setZoom(Number(e.target.value));
              setZoomNonce((n) => n + 1);
            }}
          />
          <button
            type="button"
            className="reader-zoom-btn"
            aria-label="Zoom in"
            onClick={() => {
              const next = Math.min(4, Number((zoom + 0.3).toFixed(2)));
              setZoom(next);
              setZoomNonce((n) => n + 1);
            }}
          >
            +
          </button>
          <span className="tabular" style={{ fontSize: '0.78rem', minWidth: 38, textAlign: 'right' }}>
            {Math.round(zoom * 100)}%
          </span>
          {zoom > 1.02 && (
            <button
              type="button"
              className="reader-zoom-btn"
              onClick={() => {
                setZoom(1);
                setZoomNonce((n) => n + 1);
              }}
            >
              Reset
            </button>
          )}
        </div>
      )}

      {/* Segmented page bar (NO progress slider anywhere!) */}
      {loadState === 'ready' && (
        <SegmentedPageBar
          currentPage={pageIndex}
          totalPages={totalPages}
          position={settings.pageBarPosition}
          hidden={!showHeader}
          onHoverChange={setBarActive}
          onInteract={revealControls}
          onJump={handleJumpPage}
        />
      )}

      {/* Side settings / pages / search panel — stays on the page */}
      {drawer && (
        <aside className="reader-drawer" aria-label="Reader panel">
          <div className="reader-drawer-head">
            <h3>
              {drawer === 'toc'
                ? 'Pages & bookmarks'
                : drawer === 'settings'
                  ? 'Reading settings'
                  : 'Find in book'}
            </h3>
            <button type="button" className="icon-btn" onClick={() => setDrawer(null)} aria-label="Close panel">
              <X size={18} />
            </button>
          </div>
          <div className="reader-drawer-body">
            {drawer === 'settings' && (
              <>
                {isComicLike && (
                  <>
                    <div className="field">
                      <label>Page layout</label>
                      <select
                        className="select"
                        value={viewMode}
                        onChange={(e) => {
                          const vm = e.target.value as ComicViewMode;
                          setViewMode(vm);
                          flushProgress({ viewMode: vm }, true);
                        }}
                      >
                        <option value="single">Single page</option>
                        <option value="double">Double page</option>
                        <option value="auto-double">Double page on wide screens</option>
                        <option value="webtoon">Long strip</option>
                      </select>
                    </div>

                    {(viewMode === 'double' || viewMode === 'auto-double') && (
                      <label className="check-row">
                        <div className="check-row-text">
                          <strong>Shift double pages by one</strong>
                          <span>Pairs pages differently so two-page artwork lines up.</span>
                        </div>
                        <input
                          type="checkbox"
                          checked={settings.doublePageOffset}
                          onChange={(e) =>
                            onUpdateSettings({ ...settings, doublePageOffset: e.target.checked })
                          }
                        />
                      </label>
                    )}

                    {viewMode === 'webtoon' && (
                      <div className="field">
                        <label>Space between pages ({settings.webtoonGapPx}px)</label>
                        <input
                          type="range"
                          min={0}
                          max={48}
                          step={4}
                          value={settings.webtoonGapPx}
                          onChange={(e) =>
                            onUpdateSettings({ ...settings, webtoonGapPx: Number(e.target.value) })
                          }
                        />
                      </div>
                    )}

                    <div className="field">
                      <label>Reading direction</label>
                      <select
                        className="select"
                        value={direction}
                        onChange={(e) => {
                          const d = e.target.value as ReadingDirection;
                          setDirection(d);
                          flushProgress({ direction: d }, true);
                        }}
                      >
                        <option value="ltr">Left to right</option>
                        <option value="rtl">Right to left (manga style)</option>
                      </select>
                    </div>

                    <label className="check-row">
                      <div className="check-row-text">
                        <strong>Right side always goes forward</strong>
                        <span>Even in manga style, clicking or tapping the right side turns to the next page.</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.rightSideAlwaysForward}
                        onChange={(e) =>
                          onUpdateSettings({ ...settings, rightSideAlwaysForward: e.target.checked })
                        }
                      />
                    </label>

                    <div className="field">
                      <label>Page fit</label>
                      <select
                        className="select"
                        value={fitMode}
                        onChange={(e) => {
                          const fm = e.target.value as ComicFitMode;
                          setFitMode(fm);
                          flushProgress({ fitMode: fm }, true);
                        }}
                      >
                        <option value="fit-screen">Fit screen</option>
                        <option value="fit-width">Fit width</option>
                        <option value="fit-height">Fit height</option>
                        <option value="original">Original size</option>
                      </select>
                    </div>

                    <hr className="divider" />

                    <label className="check-row">
                      <div className="check-row-text">
                        <strong>Keep pages crisp</strong>
                        <span>Uses gentle sharpening tuned for your screen.</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.sharpScaling}
                        onChange={(e) =>
                          onUpdateSettings({ ...settings, sharpScaling: e.target.checked })
                        }
                      />
                    </label>

                    <label className="check-row">
                      <div className="check-row-text">
                        <strong>Make pages clearer</strong>
                        <span>
                          Cleans up small or blurry lines on this device without changing the original file. It cannot bring back detail that was never there, and may distort tiny text.
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        disabled={!upscalerSupport.supported}
                        checked={settings.clearerPagesEnabled && upscalerSupport.supported}
                        onChange={(e) =>
                          onUpdateSettings({
                            ...settings,
                            clearerPagesEnabled: e.target.checked,
                            clearerPagesAutoDisabledReason: undefined,
                          })
                        }
                      />
                    </label>

                    {(!upscalerSupport.supported || settings.clearerPagesAutoDisabledReason) && (
                      <div className="notice-box warn" style={{ fontSize: '0.78rem' }}>
                        {settings.clearerPagesAutoDisabledReason || upscalerSupport.reason}
                      </div>
                    )}

                    {settings.clearerPagesEnabled && (
                      <button
                        type="button"
                        className="btn"
                        onPointerDown={() => setShowOriginalHold(true)}
                        onPointerUp={() => setShowOriginalHold(false)}
                        onPointerLeave={() => setShowOriginalHold(false)}
                      >
                        Hold to see original (or hold O)
                      </button>
                    )}

                    <hr className="divider" />
                  </>
                )}

                {supportsZoomUi && (
                  <>
                    {!isComicLike && (
                      <div className="field">
                        <label>Page fit</label>
                        <select
                          className="select"
                          value={fitMode}
                          onChange={(e) => {
                            const fm = e.target.value as ComicFitMode;
                            setFitMode(fm);
                            flushProgress({ fitMode: fm }, true);
                          }}
                        >
                          <option value="fit-screen">Fit screen</option>
                          <option value="fit-width">Fit width</option>
                          <option value="fit-height">Fit height</option>
                          <option value="original">Original size</option>
                        </select>
                      </div>
                    )}
                    <div className="field">
                      <label className="tabular">Zoom ({Math.round(zoom * 100)}%)</label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          type="range"
                          min={1}
                          max={4}
                          step={0.1}
                          style={{ flex: 1 }}
                          value={zoom}
                          onChange={(e) => {
                            setZoom(Number(e.target.value));
                            setZoomNonce((n) => n + 1);
                          }}
                          aria-label="Zoom level"
                        />
                        <button
                          type="button"
                          className="btn"
                          style={{ minHeight: 30, padding: '0 8px' }}
                          onClick={() => {
                            setZoom(1);
                            setZoomNonce((n) => n + 1);
                          }}
                        >
                          Reset
                        </button>
                      </div>
                    </div>
                  </>
                )}

                <div className="field">
                  <label>Page bar position</label>
                  <select
                    className="select"
                    value={settings.pageBarPosition}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        pageBarPosition: e.target.value as PageBarPosition,
                      })
                    }
                  >
                    <option value="bottom">Bottom</option>
                    <option value="top">Top</option>
                    <option value="left">Left</option>
                    <option value="right">Right</option>
                    <option value="hidden">Hidden</option>
                  </select>
                </div>

                <div className="field">
                  <label>Page color</label>
                  <select
                    className="select"
                    value={settings.readerTheme}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        readerTheme: e.target.value as AppSettings['readerTheme'],
                      })
                    }
                  >
                    <option value="match">Match app theme</option>
                    <option value="light">Light paper</option>
                    <option value="sepia">Warm cream</option>
                    <option value="dark">Dark</option>
                    <option value="amoled">Pure black</option>
                  </select>
                </div>

                <div className="field">
                  <label className="tabular">Brightness ({Math.round(settings.displayFilters.brightness * 100)}%)</label>
                  <input
                    type="range"
                    min={0.5}
                    max={1.3}
                    step={0.05}
                    value={settings.displayFilters.brightness}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        displayFilters: { ...settings.displayFilters, brightness: Number(e.target.value) },
                      })
                    }
                  />
                </div>

                <div className="field">
                  <label className="tabular">Warm tint ({Math.round(settings.displayFilters.sepia * 100)}%)</label>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.displayFilters.sepia}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        displayFilters: { ...settings.displayFilters, sepia: Number(e.target.value) },
                      })
                    }
                  />
                </div>

                <label className="check-row">
                  <div className="check-row-text">
                    <strong>Invert page colors</strong>
                    <span>Makes bright white pages dark for night reading.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.displayFilters.nightMode}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        displayFilters: { ...settings.displayFilters, nightMode: e.target.checked },
                      })
                    }
                  />
                </label>

                {!isComicLike && (
                  <>
                    <hr className="divider" />
                    <div className="field">
                      <label>Font</label>
                      <select
                        className="select"
                        value={settings.readerFontFamily}
                        onChange={(e) =>
                          onUpdateSettings({
                            ...settings,
                            readerFontFamily: e.target.value as ReaderFontFamily,
                          })
                        }
                      >
                        <option value="serif">Book serif (Newsreader)</option>
                        <option value="sans">Clean sans (Inter)</option>
                        <option value="system">Device default</option>
                      </select>
                    </div>
                    <div className="field">
                      <label className="tabular">Text size ({settings.readerFontSize}px)</label>
                      <input
                        type="range"
                        min={13}
                        max={30}
                        step={1}
                        value={settings.readerFontSize}
                        onChange={(e) =>
                          onUpdateSettings({ ...settings, readerFontSize: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label className="tabular">Line spacing ({settings.readerLineHeight.toFixed(2)})</label>
                      <input
                        type="range"
                        min={1.2}
                        max={2.2}
                        step={0.05}
                        value={settings.readerLineHeight}
                        onChange={(e) =>
                          onUpdateSettings({ ...settings, readerLineHeight: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label className="tabular">Side space ({settings.readerMargins}px)</label>
                      <input
                        type="range"
                        min={12}
                        max={72}
                        step={4}
                        value={settings.readerMargins}
                        onChange={(e) =>
                          onUpdateSettings({ ...settings, readerMargins: Number(e.target.value) })
                        }
                      />
                    </div>
                  </>
                )}

                <hr className="divider" />
                <div>
                  <div className="muted" style={{ fontSize: '0.78rem', fontWeight: 600, marginBottom: 4 }}>
                    Keyboard shortcuts
                  </div>
                  <table className="shortcut-table">
                    <tbody>
                      <tr><td>Previous / next page</td><td>← / → or Space</td></tr>
                      <tr><td>Show or hide top bar</td><td>H</td></tr>
                      <tr><td>Fullscreen on / off</td><td>F11</td></tr>
                      <tr><td>Zoom in / out / reset</td><td>+ / − / 0</td></tr>
                      <tr><td>Magnify spot (hold)</td><td>Z</td></tr>
                      <tr><td>See original page (hold)</td><td>O</td></tr>
                      <tr><td>Bookmark this spot</td><td>B</td></tr>
                      <tr><td>Flip reading direction</td><td>D</td></tr>
                      <tr><td>Close reader</td><td>Esc</td></tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {drawer === 'toc' && (
              <>
                {!isComicLike && (
                  <section>
                    <h4 className="muted" style={{ margin: '0 0 6px', fontSize: '0.78rem' }}>
                      Chapters
                    </h4>
                    {item.format === 'pdf' && pdfOutline.length === 0 && (
                      <p className="subtle" style={{ fontSize: '0.84rem' }}>No chapter list in this PDF.</p>
                    )}
                    {item.format === 'pdf' &&
                      pdfOutline.map((n, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="toc-item"
                          onClick={() => {
                            if (n.pageNumber) {
                              handleJumpPage(n.pageNumber - 1);
                              setDrawer(null);
                            }
                          }}
                        >
                          <span>{n.title}</span>
                          {n.pageNumber && <span className="subtle tabular">{n.pageNumber}</span>}
                        </button>
                      ))}
                    {(item.format === 'epub' || item.format === 'epub-fixed') &&
                      epubToc.map((t, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="toc-item"
                          onClick={() => {
                            void epubNavRef.current?.goTo(t.href);
                            setDrawer(null);
                          }}
                        >
                          <span>{t.label}</span>
                        </button>
                      ))}
                    {item.format === 'txt' &&
                      (txtChapters.length === 0 ? (
                        <p className="subtle" style={{ fontSize: '0.84rem' }}>No chapter titles found.</p>
                      ) : (
                        txtChapters.map((c) => (
                          <button
                            key={c.index}
                            type="button"
                            className="toc-item"
                            onClick={() => {
                              setJumpRatio({ ratio: c.startOffset / Math.max(1, c.endOffset || 1), nonce: Date.now() });
                              setDrawer(null);
                            }}
                          >
                            <span>{c.title}</span>
                          </button>
                        ))
                      ))}
                  </section>
                )}

                <section>
                  <h4 className="muted" style={{ margin: '0 0 6px', fontSize: '0.78rem' }}>
                    Go to page
                  </h4>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const input = (e.currentTarget.elements.namedItem('pg') as HTMLInputElement).value;
                      const num = parseInt(input, 10);
                      if (Number.isFinite(num) && num >= 1 && num <= totalPages) {
                        handleJumpPage(num - 1);
                        setDrawer(null);
                      }
                    }}
                    style={{ display: 'flex', gap: 6 }}
                  >
                    <input
                      name="pg"
                      type="number"
                      min={1}
                      max={totalPages}
                      className="input"
                      placeholder={`1 to ${totalPages}`}
                    />
                    <button type="submit" className="btn btn-primary">Go</button>
                  </form>
                </section>

                <hr className="divider" />
                <section>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <h4 className="muted" style={{ margin: 0, fontSize: '0.78rem' }}>
                      Bookmarks ({itemBookmarks.length})
                    </h4>
                    <button type="button" className="btn" style={{ minHeight: 30, fontSize: '0.78rem' }} onClick={toggleBookmark}>
                      {currentBookmarked ? 'Remove' : 'Save spot'}
                    </button>
                  </div>
                  {itemBookmarks.length === 0 ? (
                    <p className="subtle" style={{ fontSize: '0.84rem' }}>No saved spots yet.</p>
                  ) : (
                    itemBookmarks.map((b) => (
                      <div key={b.id} className="toc-item" style={{ alignItems: 'center' }}>
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{ background: 'transparent', border: 'none', textAlign: 'left', flex: 1, padding: 0 }}
                          onClick={() => {
                            if (b.cfi && epubNavRef.current) void epubNavRef.current.goTo(b.cfi);
                            else if (typeof b.pageIndex === 'number') handleJumpPage(b.pageIndex);
                            setDrawer(null);
                          }}
                        >
                          {b.label}
                        </button>
                        <button type="button" className="toast-close" onClick={() => onDeleteBookmark(b.id)} aria-label="Remove bookmark">
                          <X size={14} />
                        </button>
                      </div>
                    ))
                  )}
                </section>
              </>
            )}

            {drawer === 'search' && (
              <>
                <form onSubmit={runSearch} style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Word or phrase…"
                  />
                  <button type="submit" className="btn btn-primary" disabled={searching}>
                    {searching ? '…' : 'Find'}
                  </button>
                </form>
                {searchResults.length === 0 && !searching && (
                  <p className="subtle" style={{ fontSize: '0.82rem' }}>
                    {searchQuery ? 'No matches found.' : 'Type a word to search inside this book.'}
                  </p>
                )}
                {searchResults.map((hit, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="toc-item"
                    style={{ flexDirection: 'column', alignItems: 'flex-start' }}
                    onClick={() => {
                      if (item.format === 'epub' || item.format === 'epub-fixed') {
                        void epubNavRef.current?.goTo(hit.target as string);
                      } else if (item.format === 'pdf') {
                        handleJumpPage(hit.target as number);
                      } else if (item.format === 'txt') {
                        setJumpRatio({ ratio: hit.target as number, nonce: Date.now() });
                      }
                      setDrawer(null);
                    }}
                  >
                    <span className="badge badge-accent">{hit.label}</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                      {hit.excerpt}
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>
        </aside>
      )}
    </div>
  );
};
