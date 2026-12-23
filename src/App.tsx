import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  type LibrarySection,
  type ReadingDirection,
  type ReadingProgress,
  type ReadingStats,
  type SeriesOverride,
  type WatchedFolder,
} from './types/library';
import {
  computeUpdatedStats,
  deleteBookmark,
  deleteItemRecord,
  getAllBookmarks,
  getAllCollections,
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
  saveSettings,
  saveStats,
} from './core/storage';
import { installDemoLibrary } from './core/demoLibrary';
import { importFilesBatch, importLooseImageSet, importSingleFile } from './core/importer';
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
import { ImportModal } from './components/ImportModal';
import { BookDetailsModal } from './components/BookDetailsModal';
import { SettingsView } from './components/SettingsView';
import { ReaderView } from './components/ReaderView';
import { ToastHost, type ToastItem } from './components/ToastHost';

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

  const [importOpen, setImportOpen] = useState<false | 'local' | 'cloud' | 'remote'>(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detailsItem, setDetailsItem] = useState<LibraryItem | null>(null);
  const [activeItem, setActiveItem] = useState<LibraryItem | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [globalDrag, setGlobalDrag] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [importJob, setImportJob] = useState<ImportJobState | null>(null);

  const dragDepthRef = useRef(0);
  const itemsRef = useRef<LibraryItem[]>([]);
  itemsRef.current = items;

  const notify = useCallback((kind: ToastItem['kind'], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
  }, []);

  const reloadAll = useCallback(async () => {
    const [it, pr, bm, co, so, wf, se, st] = await Promise.all([
      getAllItems(),
      getAllProgress(),
      getAllBookmarks(),
      getAllCollections(),
      getAllSeriesOverrides(),
      getAllWatchedFolders(),
      loadSettings(),
      loadStats(),
    ]);
    setItems(it);
    setProgressList(pr);
    setBookmarks(bm);
    setCollections(co);
    setSeriesOverrides(so);
    setWatchedFolders(wf);
    setSettings(se);
    setStats(st);
  }, []);

  // Non-blocking background import queue with instant placeholder shelf appearance & cancel button
  const startBatchImport = useCallback(
    async (
      entries: Array<{ file: File; handle?: FileSystemFileHandle }>,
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
          const res = await importLooseImageSet(
            entries.map((e) => e.file),
            opts.asImageFolderName || entries[0].file.name.replace(/\.[^.]+$/, ''),
          );
          if (res.item) {
            setItems((prev) => [...prev, res.item!]);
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
          const added: LibraryItem[] = [];
          for (const handle of params.files) {
            const file = await handle.getFile();
            const res = await importSingleFile(file, {
              existingItems: [...existing, ...added],
              seriesOverrides: overrides,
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
          ? '#f4f1ec'
          : settings.theme === 'sepia'
            ? '#f0e4ce'
            : settings.theme === 'amoled'
              ? '#000000'
              : '#181614',
      );
    }
  }, [settings]);

  // Drag and drop anywhere on the window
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
    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setGlobalDrag(false);
      if (importOpen) return;
      const dropped = Array.from(e.dataTransfer.files);
      void startBatchImport(dropped.map((file) => ({ file })));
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

  const handleLoadDemo = async () => {
    setDemoLoading(true);
    try {
      const created = await installDemoLibrary();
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
      const ordered = [...prev].sort((a, b) => (a.sortOrder ?? a.addedAt) - (b.sortOrder ?? b.addedAt));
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
          const item = await addCloudFileToLibrary(f, rolling);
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
        demoLoading={demoLoading}
        onUpdateSettings={handleUpdateSettings}
        onOpenImport={(tab = 'local') => setImportOpen(tab)}
        onLoadDemo={() => void handleLoadDemo()}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenItem={(item) => {
          const updated = { ...item, lastOpenedAt: Date.now(), lastAccessAt: Date.now() };
          void putItem(updated);
          setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
          setActiveItem(updated);
        }}
        onDetailsItem={setDetailsItem}
        onMoveSection={(item, section: LibrarySection) => {
          const updated = { ...item, section, sectionManualOverride: true };
          void putItem(updated);
          setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
          notify('ok', `Moved "${item.title}".`);
        }}
        onReorder={handleReorder}
        onCreateCollection={(name) => {
          const col: Collection = { id: `col-${Date.now()}`, name, color: settings.accentColor, createdAt: Date.now() };
          void putCollection(col);
          setCollections((prev) => [...prev, col]);
          notify('ok', `Created list "${name}".`);
        }}
        onCheckWatchedFolders={() => void handleCheckWatchedFolders()}
      />

      {importOpen && (
        <ImportModal
          existingItems={items}
          watchedFolders={watchedFolders}
          initialTab={importOpen}
          onStartBatch={(entries, opts) => void startBatchImport(entries, opts)}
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
          progress={progressMap.get(detailsItem.progressKey)}
          collections={collections}
          onSaveItem={(updated, updateDir) => {
            void putItem(updated);
            setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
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
          onKeepOffline={(it) => void handleKeepOffline(it)}
          onRemoveOffline={(it) => void handleRemoveOffline(it)}
          onDelete={(it) => {
            void deleteItemRecord(it.id);
            setItems((prev) => prev.filter((x) => x.id !== it.id));
            notify('info', `Deleted "${it.title}".`);
          }}
          onRead={(it) => {
            setDetailsItem(null);
            setActiveItem(it);
          }}
          onClose={() => setDetailsItem(null)}
        />
      )}

      {settingsOpen && (
        <SettingsView
          settings={settings}
          stats={stats}
          items={items}
          onUpdateSettings={handleUpdateSettings}
          onBackupRestored={reloadAll}
          onCloudUnlinked={async () => reloadAll()}
          onNotify={notify}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {activeItem && (
        <ReaderView
          item={activeItem}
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
          onClose={() => setActiveItem(null)}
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
    </>
  );
}
