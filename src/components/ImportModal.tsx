import React, { useRef, useState } from 'react';
import {
  Cloud,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDrive,
  Upload,
  X,
} from 'lucide-react';
import type { LibraryItem, SourceFolderStatus, WatchedFolder } from '../types/library';
import { detectPlatformCapabilities } from '../core/platform';
import { buildFolderLocation } from '../core/librarySearch';
import { saveDirHandle } from '../core/storage';
import { scanDirectoryHandle } from '../core/freeUpSpace';
import {
  downloadRemoteEntry,
  fetchOpdsFeed,
  listWebDavDirectory,
  type RemoteCatalogEntry,
} from '../core/opdsService';
import { CloudBrowser } from './CloudBrowser';

export interface ImportQueueEntry {
  file: File;
  handle?: FileSystemFileHandle;
  dirHandleKey?: string;
  relativePath?: string;
  sourceFolder?: string;
  sourceRelativePath?: string;
  sourceFolderStatus?: SourceFolderStatus;
}

interface ImportModalProps {
  existingItems: LibraryItem[];
  watchedFolders: WatchedFolder[];
  initialTab?: 'local' | 'cloud' | 'remote';
  onStartBatch: (
    entries: ImportQueueEntry[],
    opts: { linkOnly: boolean; asImageFolderName?: string },
  ) => void;
  onReadOnce: (file: File) => void;
  onItemsAdded: (items: LibraryItem[]) => void;
  onWatchedChanged: (folders: WatchedFolder[]) => void;
  onNotify: (kind: 'info' | 'ok' | 'warn' | 'error', msg: string) => void;
  onClose: () => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  existingItems,
  watchedFolders,
  initialTab = 'local',
  onStartBatch,
  onReadOnce,
  onItemsAdded,
  onWatchedChanged,
  onNotify,
  onClose,
}) => {
  const caps = detectPlatformCapabilities();
  const [tab, setTab] = useState<'local' | 'cloud' | 'remote'>(initialTab);
  // Default to reading files where they already are whenever the browser allows it
  const [linkOnly, setLinkOnly] = useState(caps.hasFileSystemAccess);
  const [dragActive, setDragActive] = useState(false);

  const [remoteKind, setRemoteKind] = useState<'opds' | 'webdav'>('opds');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [remoteUser, setRemoteUser] = useState('');
  const [remotePass, setRemotePass] = useState('');
  const [remoteEntries, setRemoteEntries] = useState<RemoteCatalogEntry[]>([]);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const readOnceInputRef = useRef<HTMLInputElement>(null);

  const handleQueueFiles = (entries: ImportQueueEntry[], asImageFolderName?: string) => {
    if (entries.length === 0) return;
    onStartBatch(entries, { linkOnly, asImageFolderName });
    onClose();
  };

  const handleDesktopPicker = async () => {
    if (!caps.hasFileSystemAccess) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const picker = (window as Window & {
        showOpenFilePicker?: (opts: unknown) => Promise<FileSystemFileHandle[]>;
      }).showOpenFilePicker!;
      const handles = await picker({
        multiple: true,
        types: [
          {
            description: 'Comics, books, and PDFs',
            accept: {
              'application/zip': ['.cbz', '.epub'],
              'application/vnd.rar': ['.cbr'],
              'application/x-7z-compressed': ['.cb7'],
              'application/x-tar': ['.cbt'],
              'application/pdf': ['.pdf'],
              'text/plain': ['.txt'],
              'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'],
            },
          },
        ],
      });
      const files = await Promise.all(
        handles.map(async (h) => ({
          file: await h.getFile(),
          handle: h,
          sourceFolderStatus: 'not-shared-by-browser' as const,
        })),
      );
      handleQueueFiles(files);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        onNotify('error', 'Could not open the file picker.');
      }
    }
  };

  const handleAddFolder = async () => {
    if (!caps.hasDirectoryPicker) {
      folderInputRef.current?.click();
      return;
    }
    try {
      const picker = (window as Window & {
        showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
      }).showDirectoryPicker!;
      const dirHandle = await picker({ mode: 'read' });
      const dirKey = `dir-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await saveDirHandle(dirKey, dirHandle.name, dirHandle);
      const scanned = await scanDirectoryHandle(dirHandle);
      if (scanned.length === 0) {
        onNotify('info', 'No supported comics, books, or PDFs were found inside that folder.');
        return;
      }
      handleQueueFiles(
        scanned.map((s) => {
          const loc = buildFolderLocation(dirHandle.name, s.relativePath);
          return {
            file: s.file,
            handle: s.handle,
            dirHandleKey: dirKey,
            relativePath: s.relativePath,
            sourceFolder: loc.sourceFolder ?? dirHandle.name,
            sourceRelativePath: loc.sourceRelativePath ?? s.relativePath,
            sourceFolderStatus: 'recorded' as const,
          };
        }),
      );
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        onNotify('error', 'Could not open that folder.');
      }
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const items = Array.from(e.dataTransfer.items ?? []);
    const entries: ImportQueueEntry[] = [];
    let usedHandles = false;

    for (const dtItem of items) {
      const getHandle = (
        dtItem as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }
      ).getAsFileSystemHandle;
      if (typeof getHandle === 'function') {
        try {
          const handle = await getHandle.call(dtItem);
          if (handle?.kind === 'directory') {
            usedHandles = true;
            const dirHandle = handle as FileSystemDirectoryHandle;
            const dirKey = `dir-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            if (linkOnly) await saveDirHandle(dirKey, dirHandle.name, dirHandle);
            const scanned = await scanDirectoryHandle(dirHandle);
            for (const s of scanned) {
              const loc = buildFolderLocation(dirHandle.name, s.relativePath);
              entries.push({
                file: s.file,
                handle: linkOnly ? s.handle : undefined,
                dirHandleKey: linkOnly ? dirKey : undefined,
                relativePath: s.relativePath,
                sourceFolder: loc.sourceFolder ?? dirHandle.name,
                sourceRelativePath: loc.sourceRelativePath ?? s.relativePath,
                sourceFolderStatus: 'recorded',
              });
            }
            continue;
          }
          if (handle?.kind === 'file') {
            usedHandles = true;
            const fh = handle as FileSystemFileHandle;
            entries.push({
              file: await fh.getFile(),
              handle: linkOnly ? fh : undefined,
              sourceFolderStatus: 'not-shared-by-browser',
            });
            continue;
          }
        } catch {
          // Fall back to DataTransfer.files below
        }
      }
    }

    if (!usedHandles || entries.length === 0) {
      const dropped = Array.from(e.dataTransfer.files);
      if (dropped.length > 0) {
        handleQueueFiles(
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
        );
      }
      return;
    }
    handleQueueFiles(entries);
  };

  const handleBrowseRemote = async (urlOverride?: string) => {
    const target = (urlOverride ?? remoteUrl).trim();
    if (!target) return;
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      if (remoteKind === 'opds') {
        const feed = await fetchOpdsFeed(target, remoteUser || undefined, remotePass || undefined);
        setRemoteEntries(feed.entries);
        setRemoteUrl(target);
      } else {
        const entries = await listWebDavDirectory(target, remoteUser || undefined, remotePass || undefined);
        setRemoteEntries(entries);
        setRemoteUrl(target);
      }
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Could not reach that server.');
    } finally {
      setRemoteLoading(false);
    }
  };

  const handleDownloadRemote = async (entry: RemoteCatalogEntry) => {
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      const blob = await downloadRemoteEntry(entry.href, remoteUser || undefined, remotePass || undefined);
      const name = entry.title.includes('.')
        ? entry.title
        : decodeURIComponent(new URL(entry.href).pathname.split('/').pop() || entry.title);
      handleQueueFiles([{ file: new File([blob], name, { type: entry.mimeType || blob.type }) }]);
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Could not download that book.');
    } finally {
      setRemoteLoading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Add books">
        <div className="modal-header">
          <h2>Add books</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="import-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'local'}
              className={`tab-btn ${tab === 'local' ? 'active' : ''}`}
              onClick={() => setTab('local')}
            >
              <HardDrive size={15} /> This device
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'cloud'}
              className={`tab-btn ${tab === 'cloud' ? 'active' : ''}`}
              onClick={() => setTab('cloud')}
            >
              <Cloud size={15} /> Online drives
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'remote'}
              className={`tab-btn ${tab === 'remote' ? 'active' : ''}`}
              onClick={() => setTab('remote')}
            >
              <Globe size={15} /> Home server
            </button>
          </div>

          {tab === 'local' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {!caps.hasFileSystemAccess && (
                <div className="notice-box warn">
                  <strong>This browser must keep a copy inside Deckle.</strong>
                  <div style={{ marginTop: 4 }}>
                    Safari, iPhone, iPad, Firefox, and Android WebView cannot keep a permanent link to files in your folders yet. Use &ldquo;Read once without adding&rdquo; below if you do not want a copy stored.
                  </div>
                </div>
              )}

              <div
                className={`dropzone ${dragActive ? 'active' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => void handleDrop(e)}
              >
                <Upload size={28} style={{ color: 'var(--accent)' }} />
                <div>
                  <strong>Drop your files or folder here</strong>
                  <div className="muted" style={{ fontSize: '0.84rem', marginTop: 4 }}>
                    CBZ, CBR, CB7, CBT, PDF, EPUB, TXT, or picture folders. Only small covers and details are saved when reading from your folders.
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() =>
                      caps.hasFileSystemAccess ? void handleDesktopPicker() : fileInputRef.current?.click()
                    }
                  >
                    <FilePlus2 size={15} /> Pick files
                  </button>
                  {caps.hasDirectoryPicker && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleAddFolder()}
                    >
                      <FolderPlus size={15} /> Add a folder
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => folderInputRef.current?.click()}
                  >
                    <FolderOpen size={15} /> Pick picture folder
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => readOnceInputRef.current?.click()}
                  >
                    Read once without adding
                  </button>
                </div>

                {caps.hasFileSystemAccess && (
                  <label className="check-row" style={{ maxWidth: 480, textAlign: 'left', marginTop: 8 }}>
                    <div className="check-row-text">
                      <strong>Read files where they already are</strong>
                      <span>Does not copy your books into Deckle. Saves only the small cover, details, progress, and link.</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={linkOnly}
                      onChange={(e) => setLinkOnly(e.target.checked)}
                    />
                  </label>
                )}

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    const list = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (list.length > 0) {
                      handleQueueFiles(
                        list.map((file) => ({
                          file,
                          sourceFolderStatus: 'not-shared-by-browser' as const,
                        })),
                      );
                    }
                  }}
                />
                <input
                  ref={readOnceInputRef}
                  type="file"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) {
                      onReadOnce(file);
                      onClose();
                    }
                  }}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  hidden
                  {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                  onChange={(e) => {
                    const list = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (list.length > 0) {
                      const folder =
                        (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split('/')[0] ||
                        'Pictures';
                      handleQueueFiles(
                        list.map((file) => {
                          const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
                          const loc = buildFolderLocation(folder, rel);
                          return {
                            file,
                            sourceFolder: loc.sourceFolder ?? folder,
                            sourceRelativePath: loc.sourceRelativePath ?? rel,
                            sourceFolderStatus: 'recorded' as const,
                          };
                        }),
                        folder,
                      );
                    }
                  }}
                />
              </div>
            </div>
          )}

          {tab === 'cloud' && (
            <CloudBrowser
              existingItems={existingItems}
              watchedFolders={watchedFolders}
              onItemsAdded={onItemsAdded}
              onWatchedChanged={onWatchedChanged}
              onNotify={onNotify}
            />
          )}

          {tab === 'remote' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="notice-box warn">
                Your home book server (such as Komga, Kavita, or Nextcloud) must allow this web address to connect, or your browser will block it.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className={`btn ${remoteKind === 'opds' ? 'btn-primary' : ''}`}
                  onClick={() => setRemoteKind('opds')}
                >
                  Book catalog
                </button>
                <button
                  type="button"
                  className={`btn ${remoteKind === 'webdav' ? 'btn-primary' : ''}`}
                  onClick={() => setRemoteKind('webdav')}
                >
                  Folder address
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}>
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label>Web address</label>
                  <input
                    className="input"
                    placeholder="https://books.example.com/..."
                    value={remoteUrl}
                    onChange={(e) => setRemoteUrl(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Username (if needed)</label>
                  <input className="input" value={remoteUser} onChange={(e) => setRemoteUser(e.target.value)} />
                </div>
                <div className="field">
                  <label>Password (if needed)</label>
                  <input type="password" className="input" value={remotePass} onChange={(e) => setRemotePass(e.target.value)} />
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={remoteLoading || !remoteUrl.trim()}
                onClick={() => void handleBrowseRemote()}
                style={{ alignSelf: 'flex-start' }}
              >
                {remoteLoading ? 'Connecting…' : 'Open'}
              </button>

              {remoteError && <div className="notice-box danger">{remoteError}</div>}

              {remoteEntries.length > 0 && (
                <div className="cloud-list">
                  {remoteEntries.map((entry) => (
                    <div key={entry.id} className="cloud-row">
                      <span className="badge">{entry.type === 'folder' ? 'Folder' : 'Book'}</span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: '0.88rem' }}>{entry.title}</div>
                        {entry.author && <div className="subtle" style={{ fontSize: '0.76rem' }}>{entry.author}</div>}
                      </div>
                      <button
                        type="button"
                        className="btn"
                        style={{ minHeight: 32, fontSize: '0.8rem' }}
                        onClick={() =>
                          entry.type === 'folder'
                            ? void handleBrowseRemote(entry.href)
                            : void handleDownloadRemote(entry)
                        }
                      >
                        {entry.type === 'folder' ? 'Open' : 'Add'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
