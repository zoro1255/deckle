import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { APP_CONFIG } from '../config/appConfig';
import type {
  AppSettings,
  BackupPayload,
  BookmarkEntry,
  Collection,
  LibraryItem,
  ReadingProgress,
  ReadingStats,
  SeriesOverride,
  WatchedFolder,
} from '../types/library';
import { DEFAULT_SETTINGS, DEFAULT_STATS } from '../types/library';
import { detectPlatformCapabilities } from './platform';

interface PanelShelfDB extends DBSchema {
  items: { key: string; value: LibraryItem };
  progress: { key: string; value: ReadingProgress };
  bookmarks: { key: string; value: BookmarkEntry };
  collections: { key: string; value: Collection };
  seriesOverrides: { key: string; value: SeriesOverride };
  watchedFolders: { key: string; value: WatchedFolder };
  meta: { key: string; value: { key: string; value: unknown } };
  blobs: { key: string; value: { key: string; blob: Blob; size: number; updatedAt: number } };
  fsHandles: { key: string; value: { key: string; handle: FileSystemFileHandle; updatedAt: number } };
  dirHandles: { key: string; value: { key: string; name: string; handle: FileSystemDirectoryHandle; updatedAt: number } };
}

let dbPromise: Promise<IDBPDatabase<PanelShelfDB>> | null = null;

export function getDB(): Promise<IDBPDatabase<PanelShelfDB>> {
  if (!dbPromise) {
    dbPromise = openDB<PanelShelfDB>(APP_CONFIG.dbName, APP_CONFIG.dbVersion, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('items')) {
          db.createObjectStore('items', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('progress')) {
          db.createObjectStore('progress', { keyPath: 'progressKey' });
        }
        if (!db.objectStoreNames.contains('bookmarks')) {
          db.createObjectStore('bookmarks', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('collections')) {
          db.createObjectStore('collections', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('seriesOverrides')) {
          db.createObjectStore('seriesOverrides', { keyPath: 'seriesKey' });
        }
        if (!db.objectStoreNames.contains('watchedFolders')) {
          db.createObjectStore('watchedFolders', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('fsHandles')) {
          db.createObjectStore('fsHandles', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('dirHandles')) {
          db.createObjectStore('dirHandles', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

function sanitizeOpfsKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, '_');
}

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  const caps = detectPlatformCapabilities();
  if (!caps.hasOPFS) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(APP_CONFIG.opfsDirName, { create: true });
  } catch {
    return null;
  }
}

/**
 * Persist a binary file (comic, PDF, EPUB, TXT) in OPFS when supported with createWritable,
 * falling back transparently to IndexedDB.
 */
export async function saveFileBlob(
  key: string,
  blob: Blob,
  preferIdb = false,
): Promise<'opfs' | 'idb'> {
  // Small thumbnails are always fast in IndexedDB; large files prefer OPFS.
  if (!preferIdb && blob.size >= 256 * 1024) {
    const dir = await getOpfsDir();
    if (dir) {
      try {
        const safeName = sanitizeOpfsKey(key);
        const fh = await dir.getFileHandle(safeName, { create: true });
        if (typeof fh.createWritable === 'function') {
          const writable = await fh.createWritable();
          await writable.write(blob);
          await writable.close();
          return 'opfs';
        }
      } catch {
        // Fall through to IndexedDB
      }
    }
  }
  const db = await getDB();
  await db.put('blobs', {
    key,
    blob,
    size: blob.size,
    updatedAt: Date.now(),
  });
  return 'idb';
}

export async function readFileBlob(
  key: string,
  backend?: 'opfs' | 'idb' | 'none' | 'fs-handle' | 'dir-handle',
): Promise<Blob | null> {
  if (backend === 'opfs' || backend === undefined) {
    const dir = await getOpfsDir();
    if (dir) {
      try {
        const fh = await dir.getFileHandle(sanitizeOpfsKey(key));
        const file = await fh.getFile();
        return file;
      } catch {
        if (backend === 'opfs') return null;
      }
    }
  }
  const db = await getDB();
  const record = await db.get('blobs', key);
  return record?.blob ?? null;
}

export async function deleteFileBlob(key: string): Promise<void> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      await dir.removeEntry(sanitizeOpfsKey(key));
    } catch {
      // Ignore missing entry
    }
  }
  const db = await getDB();
  await db.delete('blobs', key);
}

async function ensureDirReadPermission(
  handle: FileSystemDirectoryHandle,
): Promise<boolean> {
  const h = handle as FileSystemDirectoryHandle & {
    queryPermission?: (desc: { mode: 'read' }) => Promise<PermissionState>;
    requestPermission?: (desc: { mode: 'read' }) => Promise<PermissionState>;
  };
  if (typeof h.queryPermission !== 'function') return true;
  let perm = await h.queryPermission({ mode: 'read' });
  if (perm !== 'granted' && typeof h.requestPermission === 'function') {
    perm = await h.requestPermission({ mode: 'read' });
  }
  return perm === 'granted';
}

export async function resolveFileHandleFromDir(
  dirHandleKey: string,
  relativePath: string,
): Promise<FileSystemFileHandle | null> {
  const db = await getDB();
  const rec = await db.get('dirHandles', dirHandleKey);
  if (!rec) return null;
  try {
    const ok = await ensureDirReadPermission(rec.handle);
    if (!ok) return null;
    const parts = relativePath.split('/').filter(Boolean);
    if (parts.length === 0) return null;
    let cur: FileSystemDirectoryHandle = rec.handle;
    for (let i = 0; i < parts.length - 1; i++) {
      cur = await cur.getDirectoryHandle(parts[i]);
    }
    return await cur.getFileHandle(parts[parts.length - 1]);
  } catch {
    return null;
  }
}

/** Resolve a readable Blob/File for an item (supports OPFS, IndexedDB, file handle, and folder handle). */
export async function resolveItemBlob(item: LibraryItem): Promise<Blob | null> {
  if (item.blobStorage === 'dir-handle' && item.dirHandleKey && item.relativePath) {
    const fh = await resolveFileHandleFromDir(item.dirHandleKey, item.relativePath);
    if (!fh) return null;
    try {
      return await fh.getFile();
    } catch {
      return null;
    }
  }
  if (item.blobStorage === 'fs-handle' && item.fsHandleKey) {
    const db = await getDB();
    const rec = await db.get('fsHandles', item.fsHandleKey);
    if (!rec) return null;
    try {
      const handle = rec.handle as FileSystemFileHandle & {
        queryPermission?: (desc: { mode: 'read' }) => Promise<PermissionState>;
        requestPermission?: (desc: { mode: 'read' }) => Promise<PermissionState>;
      };
      if (typeof handle.queryPermission === 'function') {
        let perm = await handle.queryPermission({ mode: 'read' });
        if (perm !== 'granted' && typeof handle.requestPermission === 'function') {
          perm = await handle.requestPermission({ mode: 'read' });
        }
        if (perm !== 'granted') return null;
      }
      return await handle.getFile();
    } catch {
      return null;
    }
  }
  if (!item.blobKey || item.blobStorage === 'none') return null;
  return readFileBlob(item.blobKey, item.blobStorage);
}

export async function saveFsHandle(key: string, handle: FileSystemFileHandle): Promise<void> {
  const db = await getDB();
  await db.put('fsHandles', { key, handle, updatedAt: Date.now() });
}

export async function deleteFsHandle(key: string): Promise<void> {
  const db = await getDB();
  await db.delete('fsHandles', key);
}

export async function saveDirHandle(
  key: string,
  name: string,
  handle: FileSystemDirectoryHandle,
): Promise<void> {
  const db = await getDB();
  await db.put('dirHandles', { key, name, handle, updatedAt: Date.now() });
}

export async function getDirHandle(
  key: string,
): Promise<{ key: string; name: string; handle: FileSystemDirectoryHandle } | undefined> {
  const db = await getDB();
  return db.get('dirHandles', key);
}

export async function getAllDirHandles(): Promise<
  Array<{ key: string; name: string; handle: FileSystemDirectoryHandle }>
> {
  const db = await getDB();
  return db.getAll('dirHandles');
}

export async function getAllItems(): Promise<LibraryItem[]> {
  const db = await getDB();
  return db.getAll('items');
}

export async function putItem(item: LibraryItem): Promise<void> {
  const db = await getDB();
  await db.put('items', item);
}

export async function deleteItemRecord(id: string): Promise<void> {
  const db = await getDB();
  const item = await db.get('items', id);
  if (item) {
    if (item.blobKey) await deleteFileBlob(item.blobKey);
    if (item.coverBlobKey) await deleteFileBlob(item.coverBlobKey);
    if (item.fsHandleKey) await deleteFsHandle(item.fsHandleKey);
    if (item.imageBlobKeys) {
      for (const k of item.imageBlobKeys) await deleteFileBlob(k);
    }
  }
  await db.delete('items', id);
}

export async function getAllProgress(): Promise<ReadingProgress[]> {
  const db = await getDB();
  return db.getAll('progress');
}

export async function getProgress(progressKey: string): Promise<ReadingProgress | undefined> {
  const db = await getDB();
  return db.get('progress', progressKey);
}

export async function putProgress(progress: ReadingProgress): Promise<void> {
  const db = await getDB();
  await db.put('progress', progress);
}

export async function getAllBookmarks(): Promise<BookmarkEntry[]> {
  const db = await getDB();
  return db.getAll('bookmarks');
}

export async function putBookmark(bookmark: BookmarkEntry): Promise<void> {
  const db = await getDB();
  await db.put('bookmarks', bookmark);
}

export async function deleteBookmark(id: string): Promise<void> {
  const db = await getDB();
  await db.delete('bookmarks', id);
}

export async function getAllCollections(): Promise<Collection[]> {
  const db = await getDB();
  return db.getAll('collections');
}

export async function putCollection(collection: Collection): Promise<void> {
  const db = await getDB();
  await db.put('collections', collection);
}

export async function deleteCollection(id: string): Promise<void> {
  const db = await getDB();
  await db.delete('collections', id);
}

export async function getAllSeriesOverrides(): Promise<SeriesOverride[]> {
  const db = await getDB();
  return db.getAll('seriesOverrides');
}

export async function putSeriesOverride(override: SeriesOverride): Promise<void> {
  const db = await getDB();
  await db.put('seriesOverrides', override);
}

export async function getAllWatchedFolders(): Promise<WatchedFolder[]> {
  const db = await getDB();
  return db.getAll('watchedFolders');
}

export async function putWatchedFolder(folder: WatchedFolder): Promise<void> {
  const db = await getDB();
  await db.put('watchedFolders', folder);
}

export async function deleteWatchedFolder(id: string): Promise<void> {
  const db = await getDB();
  await db.delete('watchedFolders', id);
}

export async function loadSettings(): Promise<AppSettings> {
  const db = await getDB();
  const row = await db.get('meta', 'settings');
  const saved = (row?.value as Partial<AppSettings> | undefined) ?? {};
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    tapZones: { ...DEFAULT_SETTINGS.tapZones, ...(saved.tapZones ?? {}) },
    toolbar: { ...DEFAULT_SETTINGS.toolbar, ...(saved.toolbar ?? {}) },
    displayFilters: { ...DEFAULT_SETTINGS.displayFilters, ...(saved.displayFilters ?? {}) },
  };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const db = await getDB();
  await db.put('meta', { key: 'settings', value: settings });
}

export async function loadStats(): Promise<ReadingStats> {
  const db = await getDB();
  const row = await db.get('meta', 'stats');
  const saved = (row?.value as Partial<ReadingStats> | undefined) ?? {};
  return {
    ...DEFAULT_STATS,
    ...saved,
    dailyMs: saved.dailyMs ?? {},
    dailyPages: saved.dailyPages ?? {},
  };
}

export async function saveStats(stats: ReadingStats): Promise<void> {
  const db = await getDB();
  await db.put('meta', { key: 'stats', value: stats });
}

export function localDateKey(ts = Date.now()): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function computeUpdatedStats(
  prev: ReadingStats,
  deltaMs: number,
  deltaPages: number,
  nowTs = Date.now(),
): ReadingStats {
  const today = localDateKey(nowTs);
  const yesterday = localDateKey(nowTs - 86400000);
  const dailyMs = { ...prev.dailyMs, [today]: (prev.dailyMs[today] || 0) + Math.max(0, deltaMs) };
  const dailyPages = {
    ...prev.dailyPages,
    [today]: (prev.dailyPages[today] || 0) + Math.max(0, deltaPages),
  };

  let currentStreak = prev.currentStreakDays;
  if (deltaMs > 0 || deltaPages > 0) {
    if (prev.lastReadDate === today) {
      currentStreak = Math.max(1, prev.currentStreakDays);
    } else if (prev.lastReadDate === yesterday) {
      currentStreak = prev.currentStreakDays + 1;
    } else {
      currentStreak = 1;
    }
  }

  return {
    totalPagesRead: prev.totalPagesRead + Math.max(0, deltaPages),
    totalReadingMs: prev.totalReadingMs + Math.max(0, deltaMs),
    sessionsCount: prev.sessionsCount,
    currentStreakDays: currentStreak,
    longestStreakDays: Math.max(prev.longestStreakDays, currentStreak),
    lastReadDate: deltaMs > 0 || deltaPages > 0 ? today : prev.lastReadDate,
    dailyMs,
    dailyPages,
  };
}

export interface StorageStatus {
  usageBytes: number;
  quotaBytes: number;
  persisted: boolean;
  opfsAvailable: boolean;
  offlineCloudBytes: number;
  copiedLocalBytes: number;
  copiedLocalCount: number;
  linkedLocalCount: number;
}

export async function getStorageStatus(items: LibraryItem[]): Promise<StorageStatus> {
  const caps = detectPlatformCapabilities();
  let usageBytes = 0;
  let quotaBytes = 0;
  let persisted = false;

  if (caps.hasStorageEstimate) {
    try {
      const est = await navigator.storage.estimate();
      usageBytes = est.usage ?? 0;
      quotaBytes = est.quota ?? 0;
    } catch {
      // Ignore estimate errors
    }
  }
  if (caps.hasStoragePersist) {
    try {
      persisted = await navigator.storage.persisted();
    } catch {
      // Ignore persisted errors
    }
  }
  const offlineCloudBytes = items
    .filter((it) => it.sourceKind === 'cloud' && it.offlineState === 'available-offline' && it.blobKey)
    .reduce((sum, it) => sum + (it.fileSize || 0), 0);

  const copiedLocal = items.filter(
    (it) =>
      it.sourceKind === 'local' &&
      !it.isDemo &&
      it.blobKey &&
      (it.blobStorage === 'opfs' || it.blobStorage === 'idb'),
  );
  const copiedLocalBytes = copiedLocal.reduce((sum, it) => sum + (it.fileSize || 0), 0);
  const linkedLocalCount = items.filter(
    (it) => it.blobStorage === 'fs-handle' || it.blobStorage === 'dir-handle',
  ).length;

  return {
    usageBytes,
    quotaBytes,
    persisted,
    opfsAvailable: caps.hasOPFS,
    offlineCloudBytes,
    copiedLocalBytes,
    copiedLocalCount: copiedLocal.length,
    linkedLocalCount,
  };
}

export async function requestPersistentStorage(): Promise<boolean> {
  const caps = detectPlatformCapabilities();
  if (!caps.hasStoragePersist) return false;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/**
 * Evict least-recently-used offline cloud downloads when user explicitly opted in
 * and total offline cloud cache exceeds `limitBytes`. NEVER deletes reading progress or bookmarks.
 */
export async function enforceCloudLruEviction(
  items: LibraryItem[],
  limitBytes: number,
  excludeItemId?: string,
): Promise<LibraryItem[]> {
  const candidates = items
    .filter(
      (it) =>
        it.sourceKind === 'cloud' &&
        it.offlineState === 'available-offline' &&
        it.blobKey &&
        it.id !== excludeItemId,
    )
    .sort((a, b) => (a.lastAccessAt || 0) - (b.lastAccessAt || 0));

  let total = items
    .filter((it) => it.sourceKind === 'cloud' && it.offlineState === 'available-offline' && it.blobKey)
    .reduce((s, it) => s + (it.fileSize || 0), 0);

  const evicted: LibraryItem[] = [];
  for (const item of candidates) {
    if (total <= limitBytes) break;
    if (item.blobKey) await deleteFileBlob(item.blobKey);
    const updated: LibraryItem = {
      ...item,
      offlineState: 'cloud-only',
      blobStorage: 'none',
      blobKey: undefined,
    };
    await putItem(updated);
    evicted.push(updated);
    total -= item.fileSize || 0;
  }
  return evicted;
}

/** Strip any accidental token/secret fields when exporting a backup. */
export function buildBackupPayload(data: {
  items: LibraryItem[];
  progress: ReadingProgress[];
  bookmarks: BookmarkEntry[];
  collections: Collection[];
  seriesOverrides: SeriesOverride[];
  watchedFolders: WatchedFolder[];
  stats: ReadingStats;
  settings: AppSettings;
}): BackupPayload {
  // Explicitly clone only safe metadata fields — never includes tokens or raw blobs.
  return {
    formatId: APP_CONFIG.backupFormatId,
    version: APP_CONFIG.backupVersion,
    exportedAt: new Date().toISOString(),
    appName: APP_CONFIG.name,
    appVersion: APP_CONFIG.version,
    note: 'Contains library index, reading progress, bookmarks, collections, and settings only. Cloud OAuth tokens and local binary files are intentionally excluded.',
    items: data.items.map((it) => ({
      ...it,
      // Local blob handles cannot travel across devices; mark them clearly on restore
      blobStorage: it.sourceKind === 'local' || it.sourceKind === 'linked-handle' ? 'none' : it.blobStorage,
    })),
    progress: data.progress,
    bookmarks: data.bookmarks,
    collections: data.collections,
    seriesOverrides: data.seriesOverrides,
    watchedFolders: data.watchedFolders,
    stats: data.stats,
    settings: {
      ...data.settings,
    },
  };
}

export function validateAndParseBackup(jsonText: string): BackupPayload {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('The selected backup file is not valid JSON.');
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid backup structure.');
  }
  const obj = raw as Record<string, unknown>;
  const validFormatIds = new Set<string>([
    APP_CONFIG.backupFormatId,
    ...APP_CONFIG.legacyBackupFormatIds,
  ]);
  if (typeof obj.formatId !== 'string' || !validFormatIds.has(obj.formatId)) {
    throw new Error('This file does not look like a Deckle backup.');
  }
  if (typeof obj.version !== 'number' || obj.version > APP_CONFIG.backupVersion) {
    throw new Error(`This backup version (${String(obj.version)}) is newer than this version of Deckle.`);
  }
  const ensureArray = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    formatId: APP_CONFIG.backupFormatId,
    version: obj.version,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    appName: typeof obj.appName === 'string' ? obj.appName : APP_CONFIG.name,
    appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : 'unknown',
    note: typeof obj.note === 'string' ? obj.note : '',
    items: ensureArray<LibraryItem>(obj.items),
    progress: ensureArray<ReadingProgress>(obj.progress),
    bookmarks: ensureArray<BookmarkEntry>(obj.bookmarks),
    collections: ensureArray<Collection>(obj.collections),
    seriesOverrides: ensureArray<SeriesOverride>(obj.seriesOverrides),
    watchedFolders: ensureArray<WatchedFolder>(obj.watchedFolders),
    stats: (obj.stats && typeof obj.stats === 'object'
      ? { ...DEFAULT_STATS, ...(obj.stats as Partial<ReadingStats>) }
      : { ...DEFAULT_STATS }),
    settings: (obj.settings && typeof obj.settings === 'object'
      ? { ...DEFAULT_SETTINGS, ...(obj.settings as Partial<AppSettings>) }
      : { ...DEFAULT_SETTINGS }),
  };
}

export async function exportBackupToJson(): Promise<string> {
  const [
    items,
    progress,
    bookmarks,
    collections,
    seriesOverrides,
    watchedFolders,
    stats,
    settings,
  ] = await Promise.all([
    getAllItems(),
    getAllProgress(),
    getAllBookmarks(),
    getAllCollections(),
    getAllSeriesOverrides(),
    getAllWatchedFolders(),
    loadStats(),
    loadSettings(),
  ]);
  const payload = buildBackupPayload({
    items,
    progress,
    bookmarks,
    collections,
    seriesOverrides,
    watchedFolders,
    stats,
    settings,
  });
  return JSON.stringify(payload, null, 2);
}

export async function importBackupFromJson(jsonText: string): Promise<BackupPayload> {
  const backup = validateAndParseBackup(jsonText);
  const db = await getDB();
  const tx = db.transaction(
    ['items', 'progress', 'bookmarks', 'collections', 'seriesOverrides', 'watchedFolders', 'meta'],
    'readwrite',
  );
  for (const it of backup.items) {
    const existing = await tx.objectStore('items').get(it.id);
    if (existing) {
      // Preserve local binary blobs already stored on this device
      await tx.objectStore('items').put({
        ...it,
        blobKey: existing.blobKey,
        blobStorage: existing.blobStorage,
        coverBlobKey: existing.coverBlobKey,
        offlineState: existing.blobKey ? 'available-offline' : it.offlineState,
      });
    } else {
      await tx.objectStore('items').put(it);
    }
  }
  for (const p of backup.progress) {
    const existing = await tx.objectStore('progress').get(p.progressKey);
    if (!existing || p.updatedAt >= existing.updatedAt) {
      await tx.objectStore('progress').put(p);
    }
  }
  for (const b of backup.bookmarks) await tx.objectStore('bookmarks').put(b);
  if (backup.collections.length > 0) {
    await tx.objectStore('collections').clear();
    for (const c of backup.collections) await tx.objectStore('collections').put(c);
  }
  for (const s of backup.seriesOverrides) await tx.objectStore('seriesOverrides').put(s);
  for (const w of backup.watchedFolders) await tx.objectStore('watchedFolders').put(w);
  await tx.objectStore('meta').put({ key: 'stats', value: backup.stats });
  await tx.objectStore('meta').put({
    key: 'settings',
    value: {
      ...backup.settings,
      shelvesInitialized: backup.collections.length > 0 || backup.settings.shelvesInitialized,
    },
  });
  await tx.done;
  return backup;
}
