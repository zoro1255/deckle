import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Box,
  Cloud,
  Filter,
  FolderPlus,
  Grid2x2,
  List,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Upload,
} from 'lucide-react';
import { APP_CONFIG } from '../config/appConfig';
import type {
  AppSettings,
  Collection,
  ComicSubFilter,
  LibraryItem,
  LibrarySection,
  ReadingProgress,
  WatchedFolder,
} from '../types/library';
import { Bookshelf3D } from './Bookshelf3D';
import { LibraryGrid2D } from './LibraryGrid2D';
import { CoverImage } from './CoverImage';
import { naturalCompare } from '../core/formatDetection';

interface LibraryViewProps {
  items: LibraryItem[];
  progressMap: Map<string, ReadingProgress>;
  collections: Collection[];
  watchedFolders: WatchedFolder[];
  settings: AppSettings;
  demoLoading: boolean;
  onUpdateSettings: (next: AppSettings) => void;
  onOpenImport: (tab?: 'local' | 'cloud' | 'remote') => void;
  onLoadDemo: () => void;
  onOpenSettings: () => void;
  onOpenItem: (item: LibraryItem) => void;
  onDetailsItem: (item: LibraryItem) => void;
  onMoveSection: (item: LibraryItem, section: LibrarySection) => void;
  onReorder: (dragId: string, targetId: string) => void;
  onCreateCollection: (name: string) => void;
  onCheckWatchedFolders: () => void;
}

type NavTab = 'all' | LibrarySection | `col:${string}`;

export const LibraryView: React.FC<LibraryViewProps> = ({
  items,
  progressMap,
  collections,
  watchedFolders,
  settings,
  demoLoading,
  onUpdateSettings,
  onOpenImport,
  onLoadDemo,
  onOpenSettings,
  onOpenItem,
  onDetailsItem,
  onMoveSection,
  onReorder,
  onCreateCollection,
  onCheckWatchedFolders,
}) => {
  const [activeTab, setActiveTab] = useState<NavTab>('all');
  const [comicSub, setComicSub] = useState<ComicSubFilter>('all');
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [formatFilter, setFormatFilter] = useState('all');
  const [readFilter, setReadFilter] = useState<'all' | 'unread' | 'reading' | 'finished'>('all');
  const [locationFilter, setLocationFilter] = useState<'all' | 'local' | 'cloud' | 'offline'>('all');
  const [groupBySeries, setGroupBySeries] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');

  const counts = useMemo(() => {
    const c = { all: items.length, comics: 0, books: 0, documents: 0, needs_review: 0 };
    for (const it of items) c[it.section] = (c[it.section] || 0) + 1;
    return c;
  }, [items]);

  const continueItems = useMemo(() => {
    return items
      .map((it) => ({ item: it, prog: progressMap.get(it.progressKey) }))
      .filter((x) => x.prog && x.prog.percent > 0 && !x.prog.finished)
      .sort((a, b) => (b.prog?.updatedAt || 0) - (a.prog?.updatedAt || 0))
      .slice(0, 6);
  }, [items, progressMap]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter((it) => {
        if (activeTab.startsWith('col:')) {
          const cid = activeTab.slice(4);
          if (!it.collectionIds.includes(cid)) return false;
        } else if (activeTab !== 'all' && it.section !== activeTab) {
          return false;
        }
        if (activeTab === 'comics' && comicSub === 'manga' && !it.isManga) return false;
        if (activeTab === 'comics' && comicSub === 'webtoon' && !it.isWebtoon) return false;

        if (formatFilter !== 'all' && it.format !== formatFilter) return false;

        const prog = progressMap.get(it.progressKey);
        if (readFilter === 'unread' && prog && prog.percent > 0.01) return false;
        if (readFilter === 'reading' && (!prog || prog.percent <= 0.01 || prog.finished)) return false;
        if (readFilter === 'finished' && !prog?.finished) return false;

        if (locationFilter === 'local' && it.sourceKind === 'cloud') return false;
        if (locationFilter === 'cloud' && it.sourceKind !== 'cloud') return false;
        if (locationFilter === 'offline' && it.offlineState !== 'available-offline') return false;

        if (q) {
          const hay = `${it.title} ${it.series} ${it.author || ''} ${it.fileName} ${it.tags.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.sortOrder !== undefined && b.sortOrder !== undefined && a.sortOrder !== b.sortOrder) {
          return a.sortOrder - b.sortOrder;
        }
        const sCmp = naturalCompare(a.series, b.series);
        if (sCmp !== 0) return sCmp;
        return naturalCompare(a.number || a.title, b.number || b.title);
      });
  }, [items, activeTab, comicSub, formatFilter, readFilter, locationFilter, search, progressMap]);

  return (
    <>
      <header className="app-header">
        <div className="brand">
          <img src="/icons/favicon.svg" alt="" className="brand-mark" />
          <h1 className="brand-title">{APP_CONFIG.name}</h1>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="toggle-3d"
            aria-pressed={settings.use3DShelf}
            onClick={() =>
              onUpdateSettings({
                ...settings,
                use3DShelf: !settings.use3DShelf,
                autoFallbackReason: undefined,
              })
            }
            title="Switch between 3D shelf and simple grid"
          >
            <Box size={15} /> {settings.use3DShelf ? '3D' : '2D'}
          </button>
          {watchedFolders.length > 0 && (
            <button
              type="button"
              className="icon-btn"
              onClick={onCheckWatchedFolders}
              aria-label="Check watched folders for new books"
              title="Check watched folders"
            >
              <RefreshCw size={17} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenSettings}
            aria-label="Settings"
          >
            <Settings size={18} />
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onOpenImport('local')}
          >
            <Plus size={16} /> Add
          </button>
        </div>
      </header>

      <main className="library-main">
        {settings.autoFallbackReason && (
          <div
            className="notice-box warn"
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}
          >
            <span>{settings.autoFallbackReason}</span>
            <button
              type="button"
              className="btn"
              style={{ minHeight: 30, fontSize: '0.8rem' }}
              onClick={() => onUpdateSettings({ ...settings, autoFallbackReason: undefined })}
            >
              OK
            </button>
          </div>
        )}

        {items.length === 0 ? (
          <section className="empty-library" aria-label="Empty library">
            <h2>No books on your shelf yet</h2>
            <p>
              Add comics, manga, ebooks, or PDFs you already own from this device or from Google Drive. Your files stay private and readable without internet.
            </p>
            <div className="empty-actions">
              <button type="button" className="btn btn-primary" onClick={() => onOpenImport('local')}>
                <Upload size={15} /> Add from this device
              </button>
              <button type="button" className="btn" onClick={() => onOpenImport('cloud')}>
                <Cloud size={15} /> Add from Google Drive
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={demoLoading}
                onClick={onLoadDemo}
              >
                <BookOpen size={15} /> {demoLoading ? 'Creating sample books…' : 'Try sample books'}
              </button>
            </div>
            <div className="empty-formats">
              Supports CBZ, CBR, CB7, CBT, image folders, PDF, EPUB, and TXT. Drop files anywhere on this window to add them.
            </div>
          </section>
        ) : (
          <>
            {continueItems.length > 0 && (
              <section className="continue-section" aria-label="Continue reading">
                <div className="section-heading">
                  <h2>Continue reading</h2>
                </div>
                <div className="continue-strip">
                  {continueItems.map(({ item, prog }) => (
                    <button
                      key={item.id}
                      type="button"
                      className="continue-card"
                      onClick={() => onOpenItem(item)}
                    >
                      <CoverImage item={item} className="continue-thumb" />
                      <div className="continue-meta">
                        <div className="continue-title">{item.title}</div>
                        <div className="continue-sub">
                          <span>{Math.round((prog?.percent ?? 0) * 100)}%</span>
                          <span>·</span>
                          <span>
                            {item.format === 'epub' || item.format === 'txt'
                              ? item.format.toUpperCase()
                              : `Page ${(prog?.pageIndex ?? 0) + 1} of ${item.pageCount}`}
                          </span>
                          {item.sourceKind === 'cloud' && item.offlineState !== 'available-offline' && (
                            <Cloud size={12} />
                          )}
                        </div>
                        <div className="progress-bar">
                          <span style={{ width: `${Math.round((prog?.percent ?? 0) * 100)}%` }} />
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <div className="section-bar">
              <nav className="tabs" aria-label="Library groups">
                {(
                  [
                    ['all', 'All', counts.all],
                    ['comics', 'Comics', counts.comics],
                    ['books', 'Books', counts.books],
                    ['documents', 'Documents', counts.documents],
                    ['needs_review', 'Not sure what these are', counts.needs_review],
                  ] as const
                ).map(([id, label, cnt]) => (
                  <button
                    key={id}
                    type="button"
                    className={`tab-btn ${activeTab === id ? 'active' : ''}`}
                    onClick={() => setActiveTab(id)}
                  >
                    {label} <span className="tab-count">{cnt}</span>
                  </button>
                ))}
                {collections.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`tab-btn ${activeTab === `col:${c.id}` ? 'active' : ''}`}
                    onClick={() => setActiveTab(`col:${c.id}`)}
                  >
                    {c.name}
                  </button>
                ))}
              </nav>

              <div className="search-controls">
                <div className="search-box">
                  <Search size={15} />
                  <input
                    className="input"
                    placeholder="Find title, series, author…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="Search library"
                  />
                </div>
                <button
                  type="button"
                  className={`icon-btn ${showFilters ? 'active' : ''}`}
                  onClick={() => setShowFilters((s) => !s)}
                  aria-label="Show filters"
                  title="Filters and lists"
                >
                  <Filter size={17} />
                </button>
                {!settings.use3DShelf && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        library2DMode: settings.library2DMode === 'grid' ? 'list' : 'grid',
                      })
                    }
                    aria-label={settings.library2DMode === 'grid' ? 'Show as list' : 'Show as grid'}
                  >
                    {settings.library2DMode === 'grid' ? <List size={17} /> : <Grid2x2 size={17} />}
                  </button>
                )}
              </div>
            </div>

            {activeTab === 'comics' && (
              <div className="subfilter-row">
                {(
                  [
                    ['all', 'All comics'],
                    ['manga', 'Manga'],
                    ['webtoon', 'Long strip'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`btn ${comicSub === id ? 'btn-primary' : ''}`}
                    style={{ minHeight: 32, padding: '0 10px', fontSize: '0.82rem' }}
                    onClick={() => setComicSub(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {showFilters && (
              <div className="filters-drawer">
                <div className="field">
                  <label>File type</label>
                  <select className="select" value={formatFilter} onChange={(e) => setFormatFilter(e.target.value)}>
                    <option value="all">All types</option>
                    <option value="cbz">CBZ</option>
                    <option value="cbr">CBR</option>
                    <option value="cb7">CB7</option>
                    <option value="cbt">CBT</option>
                    <option value="images">Pictures</option>
                    <option value="pdf">PDF</option>
                    <option value="epub">EPUB</option>
                    <option value="epub-fixed">Fixed-page EPUB</option>
                    <option value="txt">TXT</option>
                  </select>
                </div>
                <div className="field">
                  <label>Reading status</label>
                  <select className="select" value={readFilter} onChange={(e) => setReadFilter(e.target.value as typeof readFilter)}>
                    <option value="all">Any status</option>
                    <option value="unread">Not started</option>
                    <option value="reading">Reading</option>
                    <option value="finished">Finished</option>
                  </select>
                </div>
                <div className="field">
                  <label>Where it is stored</label>
                  <select className="select" value={locationFilter} onChange={(e) => setLocationFilter(e.target.value as typeof locationFilter)}>
                    <option value="all">Everywhere</option>
                    <option value="local">On this device</option>
                    <option value="cloud">Linked online</option>
                    <option value="offline">Ready without internet</option>
                  </select>
                </div>
                <div className="field">
                  <label>New list</label>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!newCollectionName.trim()) return;
                      onCreateCollection(newCollectionName.trim());
                      setNewCollectionName('');
                    }}
                    style={{ display: 'flex', gap: 6 }}
                  >
                    <input
                      className="input"
                      placeholder="List name"
                      value={newCollectionName}
                      onChange={(e) => setNewCollectionName(e.target.value)}
                    />
                    <button type="submit" className="icon-btn" style={{ border: '1px solid var(--border)' }} aria-label="Add list">
                      <FolderPlus size={16} />
                    </button>
                  </form>
                </div>
                <label className="check-row" style={{ alignSelf: 'end', paddingBottom: 6 }}>
                  <div className="check-row-text">
                    <strong>Group by series</strong>
                    <span>Keeps books from the same series together in 2D view.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={groupBySeries}
                    onChange={(e) => setGroupBySeries(e.target.checked)}
                  />
                </label>
              </div>
            )}

            {filteredItems.length === 0 ? (
              <div className="notice-box" style={{ textAlign: 'center', padding: 24 }}>
                No books match those filters.
              </div>
            ) : settings.use3DShelf ? (
              <Bookshelf3D
                items={filteredItems}
                progressMap={progressMap}
                shelfStyle={settings.shelfStyle}
                spineStyle={settings.spineStyle}
                reduceAnimations={settings.reduceAnimations}
                onOpen={onOpenItem}
                onDetails={onDetailsItem}
                onMoveSection={onMoveSection}
                onReorder={onReorder}
                onFallbackTo2D={(reason) =>
                  onUpdateSettings({
                    ...settings,
                    use3DShelf: false,
                    autoFallbackReason: reason,
                  })
                }
              />
            ) : (
              <LibraryGrid2D
                items={filteredItems}
                progressMap={progressMap}
                mode={settings.library2DMode}
                density={settings.density}
                groupBySeries={groupBySeries}
                onOpen={onOpenItem}
                onDetails={onDetailsItem}
                onReorder={onReorder}
              />
            )}
          </>
        )}
      </main>

      <footer className="app-footer">
        <span>{APP_CONFIG.name}</span>
        <span>{APP_CONFIG.authorCredit}</span>
      </footer>
    </>
  );
};
