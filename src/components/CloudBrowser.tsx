import React, { useEffect, useState } from 'react';
import {
  CheckSquare,
  Cloud,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderPlus,
  RefreshCw,
  Search,
  Square,
} from 'lucide-react';
import type {
  CloudAccount,
  CloudFile,
  CloudProviderId,
  GoogleAccessMode,
} from '../types/cloud';
import type { LibraryItem, WatchedFolder } from '../types/library';
import { getCloudProvider, getCloudProviders } from '../cloud/CloudProvider';
import { addCloudFileToLibrary } from '../cloud/cloudSync';
import { isSupportedExtension } from '../core/formatDetection';
import { deleteWatchedFolder, putWatchedFolder } from '../core/storage';

interface CloudBrowserProps {
  existingItems: LibraryItem[];
  watchedFolders: WatchedFolder[];
  onItemsAdded: (items: LibraryItem[]) => void;
  onWatchedChanged: (folders: WatchedFolder[]) => void;
  onNotify: (kind: 'info' | 'ok' | 'warn' | 'error', msg: string) => void;
}

export const CloudBrowser: React.FC<CloudBrowserProps> = ({
  existingItems,
  watchedFolders,
  onItemsAdded,
  onWatchedChanged,
  onNotify,
}) => {
  const providers = getCloudProviders();
  const [providerId, setProviderId] = useState<CloudProviderId>('google-drive');
  const provider = getCloudProvider(providerId);
  const [accounts, setAccounts] = useState<CloudAccount[]>(() => provider.getAccounts());
  const [activeAccountId, setActiveAccountId] = useState<string>(() => accounts[0]?.id || '');

  const [googleMode, setGoogleMode] = useState<GoogleAccessMode>('picker');
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ id: string; name: string }>>([
    { id: 'root', name: 'My Drive' },
  ]);
  const [files, setFiles] = useState<CloudFile[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [supportedOnly, setSupportedOnly] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [sortBy, setSortBy] = useState<'name' | 'modified' | 'size'>('name');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const accs = provider.getAccounts();
    setAccounts(accs);
    setActiveAccountId(accs[0]?.id || '');
    setFiles([]);
    setSelectedIds(new Set());
    setBreadcrumbs([{ id: 'root', name: providerId === 'google-drive' ? 'My Drive' : 'Home' }]);
    setError(null);
  }, [providerId, provider]);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? null;
  const linked = activeAccount ? provider.isLinked(activeAccount.id) : false;

  const loadFolder = async (folderId: string, query?: string) => {
    if (!activeAccount) return;
    setLoading(true);
    setError(null);
    setSelectedIds(new Set());
    try {
      const res = await provider.listFolder(activeAccount.id, folderId, { query, sortBy });
      setFiles(res.files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open that folder.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeAccount && linked && provider.supportsFolderBrowse(activeAccount)) {
      void loadFolder(breadcrumbs[breadcrumbs.length - 1].id, searchText || undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccountId, linked, sortBy]);

  const handleLink = async () => {
    setError(null);
    setLoading(true);
    try {
      const acc = await provider.link(
        providerId === 'google-drive' ? { accessMode: googleMode } : undefined,
      );
      setAccounts(provider.getAccounts());
      setActiveAccountId(acc.id);
      onNotify('ok', `Connected ${provider.displayName} (${acc.email || acc.displayName}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect.');
    } finally {
      setLoading(false);
    }
  };

  const handleReconnect = async () => {
    if (!activeAccount) return;
    setError(null);
    setLoading(true);
    try {
      if (provider.trySilentReauth) {
        const silent = await provider.trySilentReauth(activeAccount);
        if (silent) {
          setAccounts(provider.getAccounts());
          onNotify('ok', `Reconnected ${provider.displayName}.`);
          setLoading(false);
          return;
        }
      }
      const acc = await provider.link({
        accessMode: activeAccount.accessMode,
        loginHint: activeAccount.email,
      });
      setAccounts(provider.getAccounts());
      setActiveAccountId(acc.id);
      onNotify('ok', `Reconnected ${provider.displayName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reconnect.');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickPick = async () => {
    if (!activeAccount || !provider.pickFiles) return;
    setError(null);
    try {
      const picked = await provider.pickFiles(activeAccount.id);
      if (picked.length === 0) return;
      const added: LibraryItem[] = [];
      for (const f of picked) added.push(await addCloudFileToLibrary(f, existingItems, undefined, f.folderName));
      onItemsAdded(added);
      onNotify('ok', `Added ${added.length} book(s) from your drive.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open Google file picker.');
    }
  };

  const handleBatchAdd = async () => {
    const chosen = files.filter((f) => !f.isFolder && selectedIds.has(f.id));
    if (chosen.length === 0) return;
    setLoading(true);
    try {
      const added: LibraryItem[] = [];
      const folderLabel = breadcrumbs.map((b) => b.name).filter(Boolean).join(' / ');
      for (const f of chosen) {
        added.push(await addCloudFileToLibrary(f, existingItems, undefined, folderLabel || undefined));
      }
      onItemsAdded(added);
      setSelectedIds(new Set());
      onNotify('ok', `Added ${added.length} book(s). They will only download when you open or save them.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the selected books.');
    } finally {
      setLoading(false);
    }
  };

  const visibleFiles = files.filter((f) => {
    if (f.isFolder) return true;
    if (!supportedOnly) return true;
    return isSupportedExtension(f.name) || Boolean(f.isNativeWorkspaceDoc);
  });

  const currentFolder = breadcrumbs[breadcrumbs.length - 1];
  const watchedMatch = activeAccount
    ? watchedFolders.find(
        (w) =>
          w.providerId === providerId &&
          w.accountId === activeAccount.id &&
          w.folderId === currentFolder.id,
      )
    : undefined;

  const toggleWatch = async () => {
    if (!activeAccount) return;
    if (watchedMatch) {
      await deleteWatchedFolder(watchedMatch.id);
      onWatchedChanged(watchedFolders.filter((w) => w.id !== watchedMatch.id));
      onNotify('info', `Stopped checking "${currentFolder.name}".`);
    } else {
      const wf: WatchedFolder = {
        id: `${providerId}:${activeAccount.id}:${currentFolder.id}`,
        providerId,
        accountId: activeAccount.id,
        folderId: currentFolder.id,
        folderName: currentFolder.name,
        lastCheckedAt: Date.now(),
        knownFileIds: files.filter((f) => !f.isFolder).map((f) => f.id),
      };
      await putWatchedFolder(wf);
      onWatchedChanged([...watchedFolders, wf]);
      onNotify('ok', `"${currentFolder.name}" will be checked when you open Deckle or press refresh.`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {providers.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`btn ${providerId === p.id ? 'btn-primary' : ''}`}
            onClick={() => setProviderId(p.id)}
          >
            <Cloud size={15} /> {p.displayName}
          </button>
        ))}
      </div>

      <div className="notice-box">
        Deckle only reads your online files. It never uploads, edits, renames, or deletes anything in your drive. Listing files never downloads the whole book.
        {providerId !== 'google-drive' && (
          <div style={{ marginTop: 4 }}>
            Note: {provider.displayName} support is ready to use with your own setup, but has not been tested against a live {provider.displayName} account yet.
          </div>
        )}
      </div>

      {!provider.isConfigured() && (
        <div className="notice-box warn">
          {provider.displayName} is not set up on this copy of Deckle yet. See the setup steps in README.md to add your own app ID.
        </div>
      )}

      {providerId === 'google-drive' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
          <label
            style={{
              padding: 10,
              borderRadius: 'var(--radius-sm)',
              border: `1px solid ${googleMode === 'picker' ? 'var(--accent)' : 'var(--border)'}`,
              background: googleMode === 'picker' ? 'var(--accent-soft)' : 'var(--bg-elev)',
              cursor: 'pointer',
              fontSize: '0.84rem',
            }}
          >
            <input
              type="radio"
              name="gd-mode"
              checked={googleMode === 'picker'}
              onChange={() => setGoogleMode('picker')}
              style={{ marginRight: 6 }}
            />
            <strong>Only the files I pick</strong>
            <div className="muted" style={{ marginTop: 4 }}>
              Deckle can only open books you select one by one in Google’s picker window. Picking a folder does not unlock files already inside it.
            </div>
          </label>
          <label
            style={{
              padding: 10,
              borderRadius: 'var(--radius-sm)',
              border: `1px solid ${googleMode === 'readonly' ? 'var(--accent)' : 'var(--border)'}`,
              background: googleMode === 'readonly' ? 'var(--accent-soft)' : 'var(--bg-elev)',
              cursor: 'pointer',
              fontSize: '0.84rem',
            }}
          >
            <input
              type="radio"
              name="gd-mode"
              checked={googleMode === 'readonly'}
              onChange={() => setGoogleMode('readonly')}
              style={{ marginRight: 6 }}
            />
            <strong>Let me browse my whole Google Drive (view only)</strong>
            <div className="muted" style={{ marginTop: 4 }}>
              Shows your folders right inside Deckle. Google requires extra review before sharing apps with this wider view publicly.
            </div>
          </label>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        {accounts.length > 0 && (
          <select
            className="select"
            value={activeAccountId}
            onChange={(e) => setActiveAccountId(e.target.value)}
            aria-label="Connected account"
            style={{ flex: 1, minWidth: 200 }}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.email || a.displayName} {provider.isLinked(a.id) ? '— Connected' : '— Needs sign-in'}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={loading || !provider.isConfigured()}
          onClick={() => void handleLink()}
        >
          <Cloud size={15} /> Connect {accounts.length > 0 ? 'another account' : provider.displayName}
        </button>
        {activeAccount && !linked && (
          <button type="button" className="btn" disabled={loading} onClick={() => void handleReconnect()}>
            <RefreshCw size={15} /> Sign in again
          </button>
        )}
      </div>

      {error && (
        <div className="notice-box danger" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <span>{error}</span>
          <button
            type="button"
            className="btn"
            style={{ minHeight: 30, fontSize: '0.8rem' }}
            onClick={() =>
              activeAccount && provider.supportsFolderBrowse(activeAccount)
                ? void loadFolder(currentFolder.id, searchText || undefined)
                : void handleReconnect()
            }
          >
            Try again
          </button>
        </div>
      )}

      {activeAccount && linked && activeAccount.accessMode === 'picker' && provider.pickFiles && (
        <button type="button" className="btn btn-primary" onClick={() => void handleQuickPick()} style={{ alignSelf: 'flex-start' }}>
          <FolderPlus size={15} /> Pick books from Google Drive
        </button>
      )}

      {activeAccount && linked && provider.supportsFolderBrowse(activeAccount) && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <nav className="breadcrumbs" aria-label="Folder path">
              {breadcrumbs.map((b, idx) => (
                <React.Fragment key={b.id}>
                  {idx > 0 && <span className="subtle">/</span>}
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ minHeight: 30, padding: '0 6px', fontSize: '0.84rem' }}
                    onClick={() => {
                      setBreadcrumbs(breadcrumbs.slice(0, idx + 1));
                      void loadFolder(b.id);
                    }}
                  >
                    {b.name}
                  </button>
                </React.Fragment>
              ))}
            </nav>

            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn" style={{ minHeight: 32, fontSize: '0.8rem' }} onClick={() => void toggleWatch()}>
                {watchedMatch ? <EyeOff size={14} /> : <Eye size={14} />}
                {watchedMatch ? 'Stop checking folder' : 'Check folder for new books'}
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 32, height: 32 }}
                onClick={() => void loadFolder(currentFolder.id, searchText || undefined)}
                aria-label="Refresh folder"
              >
                <RefreshCw size={15} />
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadFolder(currentFolder.id, searchText || undefined);
            }}
            style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
          >
            <div className="search-box" style={{ flex: 1, maxWidth: 'none' }}>
              <Search size={15} />
              <input
                className="input"
                placeholder="Search file name…"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
              />
            </div>
            <select
              className="select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'name' | 'modified' | 'size')}
              style={{ width: 'auto' }}
              aria-label="Sort files"
            >
              <option value="name">Name</option>
              <option value="modified">Newest</option>
              <option value="size">Size</option>
            </select>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.82rem' }}>
              <input type="checkbox" checked={supportedOnly} onChange={(e) => setSupportedOnly(e.target.checked)} />
              Show readable books only
            </label>
          </form>

          <div className="cloud-list">
            {loading && <div className="muted" style={{ padding: 16, textAlign: 'center' }}>Loading…</div>}
            {!loading && visibleFiles.length === 0 && (
              <div className="muted" style={{ padding: 16, textAlign: 'center', fontSize: '0.86rem' }}>
                No matching books in this folder.
              </div>
            )}
            {!loading &&
              visibleFiles.map((f) => {
                const isSel = selectedIds.has(f.id);
                return (
                  <div
                    key={f.id}
                    className={`cloud-row ${isSel ? 'selected' : ''}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      if (f.isFolder) {
                        setBreadcrumbs((prev) => [...prev, { id: f.id, name: f.name }]);
                        void loadFolder(f.id);
                      } else {
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(f.id)) next.delete(f.id);
                          else next.add(f.id);
                          return next;
                        });
                      }
                    }}
                  >
                    {f.isFolder ? (
                      <Folder size={17} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    ) : (
                      <>
                        {isSel ? (
                          <CheckSquare size={17} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                        ) : (
                          <Square size={17} className="subtle" style={{ flexShrink: 0 }} />
                        )}
                        <FileText size={16} className="muted" style={{ flexShrink: 0 }} />
                      </>
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: '0.88rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {f.name}
                      </div>
                      <div className="subtle" style={{ fontSize: '0.76rem' }}>
                        {f.isFolder
                          ? 'Folder'
                          : f.isNativeWorkspaceDoc
                            ? 'Google Doc (saved as PDF, up to 10 MB)'
                            : f.sizeBytes
                              ? `${(f.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                              : 'File'}
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="muted tabular" style={{ fontSize: '0.84rem' }}>
              {selectedIds.size} selected
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={selectedIds.size === 0 || loading}
              onClick={() => void handleBatchAdd()}
            >
              Add selected
            </button>
          </div>
        </>
      )}
    </div>
  );
};
