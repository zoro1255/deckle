import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Upload, X } from 'lucide-react';
import { APP_CONFIG } from './config/appConfig';
import {
  DEFAULT_SETTINGS,
  DEFAULT_STATS,
  type AppSettings,
  type BookmarkEntry,
  type Collection,
  type ComicFitMode,
  type ComicViewMode,
  type LibraryItem,
  type ReadingDirection,
  type ReadingProgress,
  type ReadingStats,
  type SeriesOverride,
  type WatchedFolder,
} from './types/library';
import {
  canToggleFullscreen,
  exitFullscreen,
  isFullscreenSync,
  toggleFullscreen,
} from './core/fullscreen';
import {
  computeUpdatedStats,
  deleteBookmark,
  deleteCollection,
  deleteItemRecord,
  getAllBookmarks,
  getAllCollections,
  getAllDirHandles,
  getAllItems,
  getAllProgress,
  getAllSeriesOverrides,
  getAllWatchedFolders,
  loadSettings,
  loadStats,
  putBookmark,
  putCollection,
  putItem,
  putProgress,
  putSeriesOverride,
  requestPersistentStorage,
  saveDirHandle,
  saveSettings,
  saveStats,
} from './core/storage';
import {
  ensureStarterShelvesAndAssign,
  sectionForShelf,
  sortLibraryItems,
  sortShelves,
} from './core/shelfUtils';
import { installDemoLibrary } from './core/demoLibrary';
import { importFilesBatch, importLooseImageSet, importSingleFile } from './core/importer';
import { scanDirectoryHandle } from './core/freeUpSpace';
import { buildFolderLocation, backfillSourceFoldersFromDirHandles } from './core/librarySearch';
import { detectFormatBySignature } from './core/formatDetection';
import { detectPlatformCapabilities, isImageLikeBatch } from './core/platform';
import {
  addCloudFileToLibrary,
  checkWatchedFolder,
  downloadCloudItemOffline,
  removeOfflineCloudCopy,
} from './cloud/cloudSync';
import { DropboxProvider } from './cloud/DropboxProvider';
import { OneDriveProvider } from './cloud/OneDriveProvider';
import { LibraryView } from './components/LibraryView';
import { ImportModal, type ImportQueueEntry } from './components/ImportModal';
import { BookDetailsModal } from './components/BookDetailsModal';
import { SettingsView } from './components/SettingsView';
import { ReaderView } from './components/ReaderView';
import { ToastHost, type ToastItem } from './components/ToastHost';
import { EffectsLayer, type EffectsLayerHandle } from './components/EffectsLayer';

interface ImportJobState {
  done: number;
  total: number;
  currentName: string;
  controller: AbortController;
}

export function App() {
  const [ready, setReady] = useState(false);
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [progressList, setProgressList] = useState<ReadingProgress[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [seriesOverrides, setSeriesOverrides] = useState<SeriesOverride[]>([]);
  const [watchedFolders, setWatchedFolders] = useState<WatchedFolder[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [stats, setStats] = useState<ReadingStats>(DEFAULT_STATS);

  const effectsRef = useRef<EffectsLayerHandle | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);

  const [importOpen, setImportOpen] = useState<false | 'local' | 'cloud' | 'remote'>(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detailsItem, setDetailsItem] = useState<LibraryItem | null>(null);
  const [activeItem, setActiveItem] = useState<LibraryItem | null>(null);
  const [ephemeralFile, setEphemeralFile] = useState<File | null>(null);
  const [readerSubOpen, setReaderSubOpen] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [globalDrag, setGlobalDrag] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [importJob, setImportJob] = useState<ImportJobState | null>(null);

  const dragDepthRef = useRef(0);
  const itemsRef = useRef<LibraryItem[]>([]);
  itemsRef.current = items;
  const collectionsRef = useRef<Collection[]>([]);
  collectionsRef.current = collections;

  const readerBackRef = useRef<(() => boolean) | null>(null);
  const pushedDepthRef = useRef(0);
  const skipPopRef = useRef(0);

  const notify = useCallback((kind: ToastItem['kind'], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
  }, []);

  const reloadAll = useCallback(async () => {
    const [it, pr, bm, co, so, wf, se, st, dirs] = await Promise.all([
      getAllItems(),
      getAllProgress(),
      getAllBookmarks(),
      getAllCollections(),
      getAllSeriesOverrides(),
      getAllWatchedFolders(),
      loadSettings(),
      loadStats(),
      getAllDirHandles().catch(() => []),
    ]);

    const shelfBoot = ensureStarterShelvesAndAssign(co, it, se.shelvesInitialized);
    for (const s of shelfBoot.changedShelves) void putCollection(s);

    let nextSettings = se;
    if (shelfBoot.didInitialize && !se.shelvesInitialized) {
      nextSettings = { ...se, shelvesInitialized: true };
      void saveSettings(nextSettings);
    }

    const updatedItemMap = new Map(shelfBoot.changedItems.map((x) => [x.id, x]));
    const shelfAssignedItems = it.map((orig) => updatedItemMap.get(orig.id) ?? orig);

    // Recover source folders automatically on update from real saved dirHandles / relativePath / cloudRef
    const dirNameMap = new Map(dirs.map((d) => [d.key, d.name]));
    const folderBackfill = backfillSourceFoldersFromDirHandles(shelfAssignedItems, dirNameMap);
    const persistById = new Map<string, LibraryItem>();
    for (const changedIt of shelfBoot.changedItems) persistById.set(changedIt.id, changedIt);
    for (const backfilled of folderBackfill.changedItems) persistById.set(backfilled.id, backfilled);
    for (const rec of persistById.values()) void putItem(rec);

    setItems(folderBackfill.items);
    setProgressList(pr);
    setBookmarks(bm);
    setCollections(shelfBoot.shelves);
    setSeriesOverrides(so);
    setWatchedFolders(wf);
    setSettings(nextSettings);
    setStats(st);
  }, []);

  // Close topmost modal / panel / book cleanly for Browser & Android Back (B3)
  const closeTopOverlay = useCallback((): boolean => {
    if (activeItem) {
      if (readerBackRef.current) {
        return readerBackRef.current();
      }
      setActiveItem(null);
      return true;
    }
    if (searchOpen) {
      setSearchOpen(false);
      return true;
    }
    if (importOpen) {
      setImportOpen(false);
      return true;
    }
    if (settingsOpen) {
      setSettingsOpen(false);
      return true;
    }
    if (detailsItem) {
      setDetailsItem(null);
      return true;
    }
    return false;
  }, [activeItem, searchOpen, importOpen, settingsOpen, detailsItem]);

  const closeTopRef = useRef(closeTopOverlay);
  closeTopRef.current = closeTopOverlay;

  const desiredOverlayDepth =
    (activeItem ? 1 : 0) +
    (activeItem && readerSubOpen ? 1 : 0) +
    (searchOpen || importOpen || settingsOpen || detailsItem ? 1 : 0);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.history === 'undefined') return;
    while (pushedDepthRef.current < desiredOverlayDepth) {
      pushedDepthRef.current++;
      window.history.pushState({ deckleDepth: pushedDepthRef.current }, '');
    }
    while (pushedDepthRef.current > desiredOverlayDepth) {
      pushedDepthRef.current--;
      skipPopRef.current++;
      window.history.back();
    }
  }, [desiredOverlayDepth]);

  useEffect(() => {
    const onPopState = () => {
      if (skipPopRef.current > 0) {
        skipPopRef.current--;
        return;
      }
      pushedDepthRef.current = Math.max(0, pushedDepthRef.current - 1);
      closeTopRef.current();
    };
    window.addEventListener('popstate', onPopState);

    let capHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapApp.addListener('backButton', () => {
        if (closeTopRef.current()) return;
        void CapApp.exitApp();
      }).then((h) => {
        capHandle = h;
      });
    }

    return () => {
      window.removeEventListener('popstate', onPopState);
      if (capHandle) void capHandle.remove();
    };
  }, []);

  // Non-blocking background import queue with instant placeholder shelf appearance & cancel button
  const startBatchImport = useCallback(
    async (
      entries: ImportQueueEntry[],
      opts: { linkOnly?: boolean; asImageFolderName?: string } = {},
    ) => {
      if (entries.length === 0) return;
      const controller = new AbortController();
      setImportJob({ done: 0, total: entries.length, currentName: entries[0].file.name, controller });

      try {
        if (
          isImageLikeBatch(entries.map((e) => e.file.name)) &&
          (opts.asImageFolderName || entries.length > 1)
        ) {
          const folderName = opts.asImageFolderName || entries[0].file.name.replace(/\.[^.]+$/, '');
          const res = await importLooseImageSet(
            entries.map((e) => e.file),
            folderName,
            undefined,
            {
              sourceFolder: entries[0].sourceFolder ?? folderName,
              sourceRelativePath: entries[0].sourceRelativePath ?? folderName,
              sourceFolderStatus: entries[0].sourceFolderStatus ?? 'recorded',
            },
          );
          if (res.item) {
            const firstComicsShelf = collectionsRef.current.find((c) => c.systemKind === 'comics');
            const finalItem = firstComicsShelf
              ? { ...res.item, collectionIds: [firstComicsShelf.id] }
              : res.item;
            if (firstComicsShelf) void putItem(finalItem);
            setItems((prev) => [...prev, finalItem]);
            notify('ok', res.message);
          } else {
            notify('error', res.message);
          }
          return;
        }

        const batchStart = performance.now();
        const results = await importFilesBatch(entries, {
          existingItems: itemsRef.current,
          seriesOverrides,
          shelves: collectionsRef.current,
          linkOnly: opts.linkOnly,
          signal: controller.signal,
          onBatchProgress: (done, total, currentName) => {
            setImportJob({ done, total, currentName, controller });
          },
          onItemAppeared: (placeholder) => {
            setItems((prev) => [...prev, placeholder]);
          },
          onItemUpdated: (finalItem) => {
            setItems((prev) => prev.map((it) => (it.id === finalItem.id ? finalItem : it)));
            if (finalItem.hasCover && finalItem.coverBlobKey && !activeItem) {
              effectsRef.current?.triggerDither({
                kind: 'form',
                coverBlobKey: finalItem.coverBlobKey,
                fallbackColor: finalItem.spineColor,
                durationMs: 420,
                rect: new DOMRect(window.innerWidth - 220, window.innerHeight - 240, 140, 200),
              });
            }
          },
          onItemRemoved: (itemId) => {
            setItems((prev) => prev.filter((it) => it.id !== itemId));
          },
        });

        const added = results.filter((r) => r.status === 'imported').length;
        const skipped = results.filter((r) => r.status === 'duplicate');
        const problems = results.filter(
          (r) => r.status === 'error' || r.status === 'drm' || r.status === 'unsupported',
        );
        const wallMs = Math.round(performance.now() - batchStart);

        if (controller.signal.aborted) {
          notify('info', `Cancelled after adding ${added} book(s).`);
        } else if (added > 0) {
          const secs = wallMs > 0 ? ` (${(wallMs / 1000).toFixed(2)}s)` : '';
          notify(
            'ok',
            `Added ${added} book(s)${secs}.${problems.length ? ` ${problems.length} could not be added.` : ''}`,
          );
        }
        for (const dup of skipped.slice(0, 2)) notify('warn', dup.message);
        for (const err of problems.slice(0, 3)) notify('error', `${err.fileName}: ${err.message}`);
      } finally {
        setImportJob(null);
      }
    },
    [seriesOverrides, notify],
  );

  // Boot sequence
  useEffect(() => {
    document.title = APP_CONFIG.name;
    void (async () => {
      try {
        const dbxAcc = await new DropboxProvider().completeRedirectIfPresent();
        if (dbxAcc) notify('ok', `Connected Dropbox (${dbxAcc.email || dbxAcc.displayName}).`);
        const odAcc = await new OneDriveProvider().completeRedirectIfPresent();
        if (odAcc) notify('ok', `Connected OneDrive (${odAcc.email || odAcc.displayName}).`);
      } catch (err) {
        notify('error', err instanceof Error ? err.message : 'Could not finish signing in.');
      }

      await reloadAll();
      setReady(true);
      void requestPersistentStorage();

      const caps = detectPlatformCapabilities();
      if (caps.hasFileHandling) {
        const lq = (window as Window & {
          launchQueue?: {
            setConsumer: (cb: (params: { files: FileSystemFileHandle[] }) => void) => void;
          };
        }).launchQueue;
        lq?.setConsumer(async (params) => {
          if (!params.files?.length) return;
          const existing = await getAllItems();
          const overrides = await getAllSeriesOverrides();
          const shelves = await getAllCollections();
          const added: LibraryItem[] = [];
          for (const handle of params.files) {
            const file = await handle.getFile();
            const res = await importSingleFile(file, {
              existingItems: [...existing, ...added],
              seriesOverrides: overrides,
              shelves,
              fsHandle: handle,
            });
            if (res.item) added.push(res.item);
          }
          if (added.length > 0) {
            await reloadAll();
            setActiveItem(added[0]);
          }
        });
      }
    })();
  }, [notify, reloadAll]);

  // Apply theme, accent, contrast, scale, reduced motion
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    root.dataset.contrast = settings.highContrast ? 'high' : 'normal';
    root.dataset.reduceMotion = settings.reduceAnimations ? 'true' : 'false';
    root.style.setProperty('--accent', settings.accentColor);
    root.style.setProperty('--ui-scale', String(settings.uiScale));
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute(
        'content',
        settings.theme === 'light'
          ? '#f6f4ef'
          : settings.theme === 'sepia'
            ? '#efe4cf'
            : settings.theme === 'amoled'
              ? '#050506'
              : '#141416',
      );
    }
  }, [settings]);

  const handleReadOnce = useCallback(async (file: File) => {
    const header = new Uint8Array(await file.slice(0, 512).arrayBuffer());
    const sig = detectFormatBySignature(header, file.name);
    if (sig.isKnownUnsupported || sig.format === 'unknown') {
      notify('warn', sig.unsupportedReason || 'Deckle does not recognize this file type.');
      return;
    }
    const id = `once-${Date.now()}`;
    const now = Date.now();
    const tempItem: LibraryItem = {
      id,
      progressKey: `ephemeral:${id}`,
      title: file.name.replace(/\.[^.]+$/, ''),
      series: file.name.replace(/\.[^.]+$/, ''),
      seriesKey: id,
      fileName: file.name,
      fileSize: file.size,
      format: sig.format,
      detectionConfidence: sig.confidence,
      detectionReason: 'Opened once without adding to your shelf.',
      isHeuristic: false,
      section: sig.format === 'pdf' ? 'documents' : sig.format === 'epub' || sig.format === 'txt' ? 'books' : 'comics',
      sectionManualOverride: false,
      isManga: false,
      isWebtoon: false,
      defaultDirection: 'ltr',
      pageCount: 1,
      coverPageIndex: 0,
      spineColor: '#17294a',
      accentColor: '#c7a9f2',
      hasCover: false,
      sourceKind: 'ephemeral',
      offlineState: 'available-offline',
      blobStorage: 'none',
      collectionIds: [],
      tags: [],
      addedAt: now,
      lastAccessAt: now,
    };
    setEphemeralFile(file);
    setActiveItem(tempItem);
  }, [notify]);

  // Drag and drop anywhere on the window (uses getAsFileSystemHandle when supported to avoid copies)
  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current++;
      setGlobalDrag(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setGlobalDrag(false);
    };
    const onDrop = async (e: DragEvent) => {
      if (!e.dataTransfer?.files?.length && !e.dataTransfer?.items?.length) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setGlobalDrag(false);
      if (importOpen) return;

      const caps = detectPlatformCapabilities();
      const dtItems = Array.from(e.dataTransfer.items ?? []);
      const entries: ImportQueueEntry[] = [];
      let gotHandle = false;

      if (typeof getComputedStyle !== 'undefined') {
        for (const dtItem of dtItems) {
          const getHandle = (
            dtItem as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }
          ).getAsFileSystemHandle;
          if (typeof getHandle !== 'function') continue;
          try {
            const handle = await getHandle.call(dtItem);
            if (handle?.kind === 'directory') {
              gotHandle = true;
              const dirHandle = handle as FileSystemDirectoryHandle;
              const dirKey = `dir-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              if (caps.hasFileSystemAccess) await saveDirHandle(dirKey, dirHandle.name, dirHandle);
              const scanned = await scanDirectoryHandle(dirHandle);
              for (const s of scanned) {
                const loc = buildFolderLocation(dirHandle.name, s.relativePath);
                entries.push({
                  file: s.file,
                  handle: caps.hasFileSystemAccess ? s.handle : undefined,
                  dirHandleKey: caps.hasFileSystemAccess ? dirKey : undefined,
                  relativePath: s.relativePath,
                  sourceFolder: loc.sourceFolder ?? dirHandle.name,
                  sourceRelativePath: loc.sourceRelativePath ?? s.relativePath,
                  sourceFolderStatus: 'recorded',
                });
              }
            } else if (handle?.kind === 'file') {
              gotHandle = true;
              const fh = handle as FileSystemFileHandle;
              entries.push({
                file: await fh.getFile(),
                handle: caps.hasFileSystemAccess ? fh : undefined,
                sourceFolderStatus: 'not-shared-by-browser',
              });
            }
          } catch {
            // Fall through to File fallback
          }
        }
      }

      if (!gotHandle || entries.length === 0) {
        const dropped = Array.from(e.dataTransfer.files);
        if (dropped.length > 0) {
          void startBatchImport(
            dropped.map((file) => {
              const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
              const loc = rel ? buildFolderLocation(undefined, rel) : {};
              return {
                file,
                sourceFolder: loc.sourceFolder,
                sourceRelativePath: loc.sourceRelativePath,
                sourceFolderStatus: loc.sourceFolder ? 'recorded' : 'not-shared-by-browser',
              };
            }),
            { linkOnly: false },
          );
        }
        return;
      }
      void startBatchImport(entries, { linkOnly: caps.hasFileSystemAccess });
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [importOpen, startBatchImport]);

  const progressMap = useMemo(() => {
    const m = new Map<string, ReadingProgress>();
    for (const p of progressList) m.set(p.progressKey, p);
    return m;
  }, [progressList]);

  const handleUpdateSettings = useCallback((next: AppSettings) => {
    setSettings(next);
    void saveSettings(next);
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    if (!canToggleFullscreen()) {
      notify('warn', 'Fullscreen is not available in this browser.');
      return;
    }
    void toggleFullscreen().catch(() => {
      notify('warn', 'Could not switch to fullscreen on this device.');
    });
  }, [notify]);

  // Global F11 fullscreen toggle across all screens + Esc exits fullscreen first (needed in Tauri Windows)
  useEffect(() => {
    const onFullscreenKey = (e: KeyboardEvent) => {
      if (e.key === 'F11' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        if (!canToggleFullscreen()) return;
        e.preventDefault();
        handleToggleFullscreen();
        return;
      }
      if (e.key === 'Escape' && isFullscreenSync()) {
        e.preventDefault();
        e.stopPropagation();
        void exitFullscreen().catch(() => {});
      }
    };
    window.addEventListener('keydown', onFullscreenKey, true);
    return () => window.removeEventListener('keydown', onFullscreenKey, true);
  }, [handleToggleFullscreen]);

  // Global search shortcut: "/" or Ctrl/Cmd+K on every non-reader screen
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeItem) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
          return;
        }
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeItem]);

  const handleLoadDemo = async () => {
    setDemoLoading(true);
    try {
      const created = await installDemoLibrary(collectionsRef.current);
      setItems((prev) => {
        const ids = new Set(prev.map((x) => x.id));
        return [...prev, ...created.filter((c) => !ids.has(c.id))];
      });
      notify('ok', 'Added sample books. You can delete them anytime.');
    } catch {
      notify('error', 'Could not create the sample books.');
    } finally {
      setDemoLoading(false);
    }
  };

  const handleReorder = useCallback((dragId: string, targetId: string) => {
    setItems((prev) => {
      const ordered = sortLibraryItems(prev);
      const fromIdx = ordered.findIndex((x) => x.id === dragId);
      const toIdx = ordered.findIndex((x) => x.id === targetId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const [moved] = ordered.splice(fromIdx, 1);
      ordered.splice(toIdx, 0, moved);
      const reindexed = ordered.map((it, i) => ({ ...it, sortOrder: i + 1 }));
      for (const it of reindexed) void putItem(it);
      return reindexed;
    });
  }, []);

  const handleResetSortOrder = useCallback(() => {
    setItems((prev) => {
      const next = prev.map((it) => {
        if (it.sortOrder === undefined) return it;
        const cleaned = { ...it, sortOrder: undefined };
        void putItem(cleaned);
        return cleaned;
      });
      return next;
    });
    notify('info', 'Books are sorted by series and volume again.');
  }, [notify]);

  const handleMoveToShelf = useCallback(
    (item: LibraryItem, shelfId: string) => {
      const target = collectionsRef.current.find((c) => c.id === shelfId);
      const nextSection = sectionForShelf(target, item.section);
      const nextIsManga = target?.systemKind === 'manga' ? true : target?.systemKind === 'comics' ? false : item.isManga;
      const updated: LibraryItem = {
        ...item,
        collectionIds: [shelfId],
        section: nextSection,
        sectionManualOverride: true,
        isManga: nextIsManga,
      };
      void putItem(updated);
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      notify('ok', `Moved "${item.title}" to ${target?.name || 'shelf'}.`);
    },
    [notify],
  );

  const handleCreateCollection = useCallback(
    (name: string) => {
      setCollections((prev) => {
        const ordered = sortShelves(prev);
        const maxOrder = ordered.reduce((mx, s) => Math.max(mx, s.order ?? 0), -1);
        const col: Collection = {
          id: `shelf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name,
          color: settings.accentColor,
          createdAt: Date.now(),
          order: maxOrder + 1,
        };
        void putCollection(col);
        return sortShelves([...ordered, col]);
      });
      notify('ok', `Added shelf "${name}".`);
    },
    [settings.accentColor, notify],
  );

  const handleRenameCollection = useCallback(
    (shelfId: string, name: string) => {
      setCollections((prev) =>
        prev.map((c) => {
          if (c.id !== shelfId) return c;
          const upd = { ...c, name };
          void putCollection(upd);
          return upd;
        }),
      );
      notify('ok', `Renamed shelf to "${name}".`);
    },
    [notify],
  );

  const handleReorderCollection = useCallback((shelfId: string, dir: -1 | 1) => {
    setCollections((prev) => {
      const ordered = sortShelves(prev).map((c, idx) => ({ ...c, order: idx }));
      const i = ordered.findIndex((c) => c.id === shelfId);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= ordered.length) return prev;
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
      const reindexed = ordered.map((c, idx) => ({ ...c, order: idx }));
      for (const c of reindexed) void putCollection(c);
      return reindexed;
    });
  }, []);

  const handleDeleteCollection = useCallback(
    (shelfId: string, moveTargetId?: string) => {
      const remaining = sortShelves(collectionsRef.current.filter((c) => c.id !== shelfId));
      const fallbackId =
        moveTargetId && moveTargetId !== shelfId && remaining.some((c) => c.id === moveTargetId)
          ? moveTargetId
          : remaining[0]?.id;

      // Never delete books when removing a shelf label: move affected books cleanly
      setItems((prev) =>
        prev.map((it) => {
          if (!it.collectionIds.includes(shelfId)) return it;
          const stripped = it.collectionIds.filter((id) => id !== shelfId);
          const nextIds = stripped.length > 0 ? stripped : fallbackId ? [fallbackId] : [];
          const upd = { ...it, collectionIds: nextIds };
          void putItem(upd);
          return upd;
        }),
      );
      setCollections(remaining);
      void deleteCollection(shelfId);
      notify('info', 'Removed shelf label. All books were kept safe.');
    },
    [notify],
  );

  const handleSaveProgress = useCallback(
    (
      progress: ReadingProgress,
      override?: { direction?: ReadingDirection; viewMode?: ComicViewMode; fitMode?: ComicFitMode },
    ) => {
      setProgressList((prev) => {
        const idx = prev.findIndex((p) => p.progressKey === progress.progressKey);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = progress;
          return copy;
        }
        return [...prev, progress];
      });
      void putProgress(progress);

      if (override && activeItem) {
        const nextOverride: SeriesOverride = {
          ...(seriesOverrides.find((s) => s.seriesKey === activeItem.seriesKey) ?? {
            seriesKey: activeItem.seriesKey,
          }),
          ...override,
        };
        setSeriesOverrides((prev) => {
          const idx = prev.findIndex((s) => s.seriesKey === nextOverride.seriesKey);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = nextOverride;
            return copy;
          }
          return [...prev, nextOverride];
        });
        void putSeriesOverride(nextOverride);
      }
    },
    [activeItem, seriesOverrides],
  );

  const handleRecordDelta = useCallback((deltaMs: number, deltaPages: number) => {
    setStats((prev) => {
      const next = computeUpdatedStats(prev, deltaMs, deltaPages);
      void saveStats(next);
      return next;
    });
  }, []);

  const handleCheckWatchedFolders = useCallback(async () => {
    if (watchedFolders.length === 0) return;
    let totalNew = 0;
    const nextFolders: WatchedFolder[] = [];
    const added: LibraryItem[] = [];
    const rolling = [...items];
    for (const wf of watchedFolders) {
      try {
        const res = await checkWatchedFolder(wf);
        nextFolders.push(res.folder);
        for (const f of res.newFiles) {
          const item = await addCloudFileToLibrary(f, rolling, collectionsRef.current, wf.folderName);
          added.push(item);
          rolling.push(item);
          totalNew++;
        }
      } catch (err) {
        nextFolders.push(wf);
        notify('warn', `Could not check "${wf.folderName}": ${err instanceof Error ? err.message : 'sign in again'}`);
      }
    }
    setWatchedFolders(nextFolders);
    if (added.length > 0) setItems((prev) => [...prev, ...added]);
    notify('info', totalNew > 0 ? `Found ${totalNew} new book(s).` : 'No new books found.');
  }, [watchedFolders, items, notify]);

  const handleKeepOffline = async (item: LibraryItem) => {
    try {
      notify('info', `Saving "${item.title}" to this device…`);
      const dl = await downloadCloudItemOffline(item, items, {
        allowLruEviction: settings.allowCloudLruEviction,
        cloudCacheLimitMb: settings.cloudCacheLimitMb,
      });
      setItems((prev) => prev.map((it) => (it.id === dl.item.id ? dl.item : it)));
      setDetailsItem(dl.item);
      notify('ok', `"${item.title}" is now saved on this device.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not save this book.');
    }
  };

  const handleRemoveOffline = async (item: LibraryItem) => {
    const updated = await removeOfflineCloudCopy(item);
    setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
    setDetailsItem(updated);
    notify('info', `Removed downloaded copy of "${item.title}". Your reading spot is safe.`);
  };

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const effectsEnabled =
    settings.visualEffects && !settings.reduceAnimations && !prefersReducedMotion;

  const openWithDither = useCallback(
    (item: LibraryItem) => {
      const updated = { ...item, lastOpenedAt: Date.now(), lastAccessAt: Date.now() };
      void putItem(updated);
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      setActiveItem(updated);
      if (effectsEnabled) {
        effectsRef.current?.triggerDither({
          kind: 'explode',
          coverBlobKey: item.coverBlobKey,
          fallbackColor: item.spineColor,
          durationMs: 620,
        });
      }
    },
    [effectsEnabled],
  );

  if (!ready) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100dvh', color: 'var(--text-muted)' }}>
        Opening {APP_CONFIG.name}…
      </div>
    );
  }

  return (
    <>
      <LibraryView
        items={items}
        progressMap={progressMap}
        collections={collections}
        watchedFolders={watchedFolders}
        settings={settings}
        searchOpen={searchOpen}
        demoLoading={demoLoading}
        onSearchOpenChange={setSearchOpen}
        onUpdateSettings={handleUpdateSettings}
        onOpenImport={(tab = 'local') => setImportOpen(tab)}
        onLoadDemo={() => void handleLoadDemo()}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenItem={openWithDither}
        onDetailsItem={setDetailsItem}
        onMoveToShelf={handleMoveToShelf}
        onReorder={handleReorder}
        onResetSortOrder={handleResetSortOrder}
        onCreateCollection={handleCreateCollection}
        onRenameCollection={handleRenameCollection}
        onReorderCollection={handleReorderCollection}
        onDeleteCollection={handleDeleteCollection}
        onCheckWatchedFolders={() => void handleCheckWatchedFolders()}
        onItemsUpdated={(updatedList) => {
          const byId = new Map(updatedList.map((u) => [u.id, u]));
          setItems((prev) => prev.map((it) => byId.get(it.id) ?? it));
        }}
        onNotify={notify}
      />

      {importOpen && (
        <ImportModal
          existingItems={items}
          watchedFolders={watchedFolders}
          initialTab={importOpen}
          onStartBatch={(entries, opts) => void startBatchImport(entries, opts)}
          onReadOnce={(file) => void handleReadOnce(file)}
          onItemsAdded={(added) => {
            setItems((prev) => {
              const map = new Map(prev.map((x) => [x.id, x]));
              for (const a of added) map.set(a.id, a);
              return Array.from(map.values());
            });
          }}
          onWatchedChanged={setWatchedFolders}
          onNotify={notify}
          onClose={() => setImportOpen(false)}
        />
      )}

      {detailsItem && (
        <BookDetailsModal
          item={detailsItem}
          allItems={items}
          progress={progressMap.get(detailsItem.progressKey)}
          collections={collections}
          onSaveItem={(updated, updateDir) => {
            void putItem(updated);
            setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
            setDetailsItem(updated);
            if (updateDir) {
              const ov: SeriesOverride = {
                ...(seriesOverrides.find((s) => s.seriesKey === updated.seriesKey) ?? {
                  seriesKey: updated.seriesKey,
                }),
                direction: updateDir,
              };
              void putSeriesOverride(ov);
              setSeriesOverrides((prev) => {
                const idx = prev.findIndex((s) => s.seriesKey === ov.seriesKey);
                if (idx >= 0) {
                  const copy = [...prev];
                  copy[idx] = ov;
                  return copy;
                }
                return [...prev, ov];
              });
            }
            notify('ok', `Saved "${updated.title}".`);
          }}
          onItemsUpdated={(updatedList) => {
            const byId = new Map(updatedList.map((u) => [u.id, u]));
            setItems((prev) => prev.map((it) => byId.get(it.id) ?? it));
          }}
          onKeepOffline={(it) => void handleKeepOffline(it)}
          onRemoveOffline={(it) => void handleRemoveOffline(it)}
          onDelete={(it) => {
            void deleteItemRecord(it.id);
            setItems((prev) => prev.filter((x) => x.id !== it.id));
            notify('info', `Deleted "${it.title}".`);
          }}
          onRead={(it) => {
            setDetailsItem(null);
            openWithDither(it);
          }}
          onNotify={notify}
          onClose={() => setDetailsItem(null)}
        />
      )}

      {settingsOpen && (
        <SettingsView
          settings={settings}
          stats={stats}
          items={items}
          onUpdateSettings={handleUpdateSettings}
          onItemsUpdated={(updatedList) => {
            const byId = new Map(updatedList.map((u) => [u.id, u]));
            setItems((prev) => prev.map((it) => byId.get(it.id) ?? it));
          }}
          onBackupRestored={reloadAll}
          onCloudUnlinked={async () => reloadAll()}
          onNotify={notify}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {activeItem && (
        <ReaderView
          item={activeItem}
          ephemeralFile={ephemeralFile}
          allItems={items}
          initialProgress={progressMap.get(activeItem.progressKey)}
          bookmarks={bookmarks}
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onSaveProgress={handleSaveProgress}
          onAddBookmark={(entry) => {
            const bm: BookmarkEntry = {
              ...entry,
              id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              createdAt: Date.now(),
            };
            void putBookmark(bm);
            setBookmarks((prev) => [...prev, bm]);
            notify('ok', `Saved spot: ${bm.label}.`);
          }}
          onDeleteBookmark={(id) => {
            void deleteBookmark(id);
            setBookmarks((prev) => prev.filter((b) => b.id !== id));
          }}
          onItemUpdated={(updated) => {
            setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
            setActiveItem(updated);
          }}
          onRecordReadingDelta={handleRecordDelta}
          registerBackHandler={(fn) => {
            readerBackRef.current = fn;
          }}
          onSubOverlayChange={setReaderSubOpen}
          onToggleFullscreen={handleToggleFullscreen}
          onClose={() => {
            setActiveItem(null);
            setEphemeralFile(null);
          }}
        />
      )}

      {/* Non-blocking background adding bar with cancel button */}
      {importJob && (
        <div className="import-tray" role="status" aria-live="polite">
          <div className="import-tray-row">
            <strong>
              Adding {Math.min(importJob.total, importJob.done + 1)} of {importJob.total} books
            </strong>
            <button
              type="button"
              className="btn"
              style={{ minHeight: 28, padding: '0 8px', fontSize: '0.78rem' }}
              onClick={() => importJob.controller.abort()}
            >
              <X size={13} /> Cancel
            </button>
          </div>
          <div className="subtle" style={{ fontSize: '0.78rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {importJob.currentName}
          </div>
          <div className="progress-bar">
            <span style={{ width: `${Math.round((importJob.done / Math.max(1, importJob.total)) * 100)}%` }} />
          </div>
        </div>
      )}

      {globalDrag && !importOpen && (
        <div className="drop-overlay">
          <div className="drop-overlay-inner">
            <Upload size={32} style={{ color: 'var(--accent)', marginBottom: 8 }} />
            <h2 style={{ margin: 0, fontFamily: 'var(--font-serif)' }}>Drop books here</h2>
            <p className="muted" style={{ margin: '6px 0 0', fontSize: '0.9rem' }}>
              CBZ, CBR, CB7, CBT, PDF, EPUB, TXT, or pictures
            </p>
          </div>
        </div>
      )}

      <ToastHost
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />

      <EffectsLayer ref={effectsRef} enabled={effectsEnabled} />
    </>
  );
}
