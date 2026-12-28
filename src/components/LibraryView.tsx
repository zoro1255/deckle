import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Cloud,
  Filter,
  FolderCog,
  Grid2x2,
  List,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { APP_CONFIG } from '../config/appConfig';
import type {
  AppSettings,
  Collection,
  ComicSubFilter,
  LibraryItem,
  ReadingProgress,
  WatchedFolder,
} from '../types/library';
import { formatSourceFolder, getUniqueFolders } from '../core/librarySearch';
import { POPPY_SHOWCASE_COVERS } from '../core/poppyCovers';
import { sortLibraryItems, sortShelves } from '../core/shelfUtils';
import { LibraryGrid2D } from './LibraryGrid2D';
import { SeriesView, type SeriesJumpRequest } from './SeriesView';
import { FoldersView } from './FoldersView';
import { ParallaxHero } from './ParallaxHero';
import { GlobalSearch } from './GlobalSearch';
import { EmptyLineFigure } from './EmptyLineFigure';

interface LibraryViewProps {
  items: LibraryItem[];
  progressMap: Map<string, ReadingProgress>;
  collections: Collection[];
  watchedFolders: WatchedFolder[];
  settings: AppSettings;
  searchOpen: boolean;
  demoLoading: boolean;
  onSearchOpenChange: (open: boolean) => void;
  onUpdateSettings: (next: AppSettings) => void;
  onOpenImport: (tab?: 'local' | 'cloud' | 'remote') => void;
  onLoadDemo: () => void;
  onOpenSettings: () => void;
  onOpenItem: (item: LibraryItem) => void;
  onDetailsItem: (item: LibraryItem) => void;
  onMoveToShelf: (item: LibraryItem, shelfId: string) => void;
  onReorder: (dragId: string, targetId: string) => void;
  onResetSortOrder: () => void;
  onCreateCollection: (name: string) => void;
  onRenameCollection: (shelfId: string, name: string) => void;
  onReorderCollection: (shelfId: string, dir: -1 | 1) => void;
  onDeleteCollection: (shelfId: string, moveTargetId?: string) => void;
  onCheckWatchedFolders: () => void;
  onItemsUpdated?: (updated: LibraryItem[]) => void;
  onNotify?: (kind: 'info' | 'ok' | 'warn' | 'error', msg: string) => void;
}

type NavTab = 'all' | 'needs_review' | `col:${string}`;

export const LibraryView: React.FC<LibraryViewProps> = ({
  items,
  progressMap,
  collections,
  watchedFolders,
  settings,
  searchOpen,
  demoLoading,
  onSearchOpenChange,
  onUpdateSettings,
  onOpenImport,
  onLoadDemo,
  onOpenSettings,
  onOpenItem,
  onDetailsItem,
  onMoveToShelf,
  onReorder,
  onResetSortOrder,
  onCreateCollection,
  onRenameCollection,
  onReorderCollection,
  onDeleteCollection,
  onCheckWatchedFolders,
  onItemsUpdated,
  onNotify,
}) => {
  const [mainTab, setMainTab] = useState<'library' | 'series' | 'folders'>('library');
  const [activeTab, setActiveTab] = useState<NavTab>('all');
  const [comicSub, setComicSub] = useState<ComicSubFilter>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [manageShelvesOpen, setManageShelvesOpen] = useState(false);
  const [formatFilter, setFormatFilter] = useState('all');
  const [readFilter, setReadFilter] = useState<'all' | 'unread' | 'reading' | 'finished'>('all');
  const [locationFilter, setLocationFilter] = useState<'all' | 'local' | 'cloud' | 'offline'>('all');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [groupBySeries, setGroupBySeries] = useState(false);
  const [newShelfName, setNewShelfName] = useState('');
  const [seriesJump, setSeriesJump] = useState<SeriesJumpRequest | null>(null);

  const orderedShelves = useMemo(() => sortShelves(collections), [collections]);
  const folderOptions = useMemo(() => getUniqueFolders(items), [items]);
  const hasManualOrder = useMemo(
    () => items.some((it) => it.sortOrder !== undefined),
    [items],
  );

  const hasActiveFilters =
    formatFilter !== 'all' ||
    readFilter !== 'all' ||
    locationFilter !== 'all' ||
    folderFilter !== 'all' ||
    groupBySeries;

  const shelfCounts = useMemo(() => {
    const map = new Map<string, number>();
    let needsReview = 0;
    const shelfIdSet = new Set(orderedShelves.map((s) => s.id));
    for (const it of items) {
      const matched = it.collectionIds.filter((cid) => shelfIdSet.has(cid));
      if (matched.length === 0) {
        if (it.section === 'needs_review') needsReview++;
      } else {
        for (const cid of matched) {
          map.set(cid, (map.get(cid) || 0) + 1);
        }
      }
    }
    return { all: items.length, map, needsReview };
  }, [items, orderedShelves]);

  const activeShelfObj = useMemo(
    () => (activeTab.startsWith('col:') ? orderedShelves.find((s) => s.id === activeTab.slice(4)) : undefined),
    [activeTab, orderedShelves],
  );

  const continueItems = useMemo(() => {
    return items
      .map((it) => ({ item: it, prog: progressMap.get(it.progressKey) }))
      .filter((x) => x.prog && x.prog.percent > 0 && !x.prog.finished)
      .sort((a, b) => (b.prog?.updatedAt || 0) - (a.prog?.updatedAt || 0))
      .slice(0, 6);
  }, [items, progressMap]);

  const filteredItems = useMemo(() => {
    const list = items.filter((it) => {
      if (activeTab.startsWith('col:')) {
        const cid = activeTab.slice(4);
        if (!it.collectionIds.includes(cid)) return false;
      } else if (activeTab === 'needs_review') {
        if (it.section !== 'needs_review') return false;
      }

      if (activeShelfObj?.systemKind === 'comics') {
        if (comicSub === 'manga' && !it.isManga) return false;
        if (comicSub === 'webtoon' && !it.isWebtoon) return false;
      }

      if (formatFilter !== 'all' && it.format !== formatFilter) return false;

      const prog = progressMap.get(it.progressKey);
      if (readFilter === 'unread' && prog && prog.percent > 0.01) return false;
      if (readFilter === 'reading' && (!prog || prog.percent <= 0.01 || prog.finished)) return false;
      if (readFilter === 'finished' && !prog?.finished) return false;

      if (locationFilter === 'local' && it.sourceKind === 'cloud') return false;
      if (locationFilter === 'cloud' && it.sourceKind !== 'cloud') return false;
      if (locationFilter === 'offline' && it.offlineState !== 'available-offline') return false;

      if (folderFilter !== 'all' && formatSourceFolder(it) !== folderFilter) return false;

      return true;
    });
    return sortLibraryItems(list);
  }, [items, activeTab, activeShelfObj, comicSub, formatFilter, readFilter, locationFilter, folderFilter, progressMap]);

  const currentBookEntry = useMemo(() => {
    if (continueItems.length > 0) return continueItems[0];
    if (items.length === 0) return null;
    const firstSorted = sortLibraryItems(items)[0];
    return { item: firstSorted, prog: progressMap.get(firstSorted.progressKey) };
  }, [continueItems, items, progressMap]);

  const handleShowInSeries = (item: LibraryItem) => {
    const seriesKey = item.seriesKey || (item.series || item.title).replace(/^DEMO:\s*/i, '').toLowerCase();
    setSeriesJump({ seriesKey, itemId: item.id, nonce: Date.now() });
    setMainTab('series');
  };

  const handleRememberSeries = (seriesKey: string, volIndex: number) => {
    if (settings.lastSeriesKey === seriesKey && settings.lastSeriesVolIndex === volIndex) return;
    onUpdateSettings({
      ...settings,
      lastSeriesKey: seriesKey,
      lastSeriesVolIndex: volIndex,
    });
  };

  const isMac =
    typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || '');

  return (
    <>
      <header className="app-header">
        <div className="brand">
          <img src="/icons/favicon.svg" alt="" className="brand-mark" />
          <h1 className="brand-title">{APP_CONFIG.name}</h1>
        </div>

        <nav className="top-nav" aria-label="Primary">
          <button
            type="button"
            className={`top-nav-link ${mainTab === 'library' ? 'active' : ''}`}
            onClick={() => setMainTab('library')}
          >
            Library
          </button>
          <button
            type="button"
            className={`top-nav-link ${mainTab === 'series' ? 'active' : ''}`}
            onClick={() => setMainTab('series')}
          >
            Series
          </button>
          <button
            type="button"
            className={`top-nav-link top-nav-with-tag ${mainTab === 'folders' ? 'active' : ''}`}
            onClick={() => setMainTab('folders')}
          >
            <span>Folders</span>
            <span className="nav-new-squiggle" aria-hidden="true">
              new
              <svg viewBox="0 0 36 6" fill="none">
                <path
                  d="M1 4.2C6.5 1.2 12 5.4 18 2.8C24 0.4 29.5 4.8 35 2.4"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </span>
          </button>
          <button
            type="button"
            className="top-search-trigger"
            onClick={() => onSearchOpenChange(true)}
            aria-label="Search books"
          >
            <Search size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="top-search-text">Search</span>
            <kbd className="top-search-kbd" aria-hidden="true">
              {isMac ? 'Cmd+K' : 'Ctrl+K'}
            </kbd>
          </button>
          <button
            type="button"
            className="top-nav-link"
            onClick={onOpenSettings}
          >
            Settings
          </button>
          <button
            type="button"
            className="btn-lilac"
            onClick={() => onOpenImport('local')}
          >
            <Plus size={15} strokeWidth={1.8} aria-hidden="true" /> Add books
          </button>
        </nav>
      </header>

      <main className="library-main">
        {mainTab === 'series' ? (
          <SeriesView
            items={items}
            progressMap={progressMap}
            initialSeriesKey={settings.lastSeriesKey}
            initialVolIndex={settings.lastSeriesVolIndex}
            jumpRequest={seriesJump}
            onRememberSeries={handleRememberSeries}
            onOpenItem={onOpenItem}
            onAddBooks={() => onOpenImport('local')}
          />
        ) : mainTab === 'folders' ? (
          <FoldersView
            items={items}
            shelves={orderedShelves}
            progressMap={progressMap}
            mode={settings.library2DMode}
            density={settings.density}
            onToggleMode={() =>
              onUpdateSettings({
                ...settings,
                library2DMode: settings.library2DMode === 'grid' ? 'list' : 'grid',
              })
            }
            onOpen={onOpenItem}
            onDetails={onDetailsItem}
            onReorder={onReorder}
            onMoveToShelf={onMoveToShelf}
            onRenameShelf={onRenameCollection}
            onItemsUpdated={onItemsUpdated}
            onNotify={onNotify}
          />
        ) : items.length === 0 ? (
          <section className="empty-editorial" aria-label="Empty library">
            <div className="empty-editorial-inner">
              <h2 className="editorial-display">Your shelf is empty</h2>
              <p className="empty-editorial-copy">
                Add comics, manga, ebooks, or PDFs you already own from this device or Google Drive. Everything stays private and readable without internet.
              </p>
              <div className="empty-actions">
                <button type="button" className="btn-lilac" onClick={() => onOpenImport('local')}>
                  <Upload size={15} strokeWidth={1.5} aria-hidden="true" /> Add books
                </button>
                <button type="button" className="btn" onClick={() => onOpenImport('cloud')}>
                  <Cloud size={15} strokeWidth={1.5} aria-hidden="true" /> Google Drive
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={demoLoading}
                  onClick={onLoadDemo}
                >
                  <BookOpen size={15} strokeWidth={1.5} aria-hidden="true" />
                  <span>{demoLoading ? 'Creating sample books' : 'Try sample books'}</span>
                </button>
              </div>
              <div className="empty-formats">
                CBZ, CBR, CB7, CBT, image folders, PDF, EPUB, and TXT. Drop files anywhere on this window.
              </div>
            </div>
            <div className="empty-poppy-showcase" aria-label="Original sample comic and manga cover art">
              <div className="poppy-cover-fan">
                {POPPY_SHOWCASE_COVERS.map((cov, idx) => (
                  <div
                    key={cov.id}
                    className={`poppy-fan-card fan-${idx}`}
                    data-liquid-surface=""
                  >
                    <img src={cov.dataUrl} alt={`${cov.title} (${cov.badge})`} />
                    <span className="poppy-fan-tag">{cov.badge}</span>
                  </div>
                ))}
              </div>
              <span className="poppy-showcase-caption">Original sample comic &amp; manga artwork</span>
            </div>
          </section>
        ) : (
          <>
            {currentBookEntry && (
              <ParallaxHero
                item={currentBookEntry.item}
                progress={currentBookEntry.prog}
                onContinue={onOpenItem}
              />
            )}

            <div className="section-bar">
              <nav className="tabs" aria-label="Shelves">
                <button
                  type="button"
                  className={`tab-btn ${activeTab === 'all' ? 'active' : ''}`}
                  onClick={() => setActiveTab('all')}
                >
                  <span>All</span>
                  <span className="tab-count">{shelfCounts.all}</span>
                </button>
                {orderedShelves.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`tab-btn ${activeTab === `col:${c.id}` ? 'active' : ''}`}
                    onClick={() => setActiveTab(`col:${c.id}`)}
                  >
                    <span>{c.name}</span>
                    <span className="tab-count">{shelfCounts.map.get(c.id) || 0}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className={`tab-btn ${activeTab === 'needs_review' ? 'active' : ''}`}
                  onClick={() => setActiveTab('needs_review')}
                >
                  <span>Not sure what these are</span>
                  <span className="tab-count">{shelfCounts.needsReview}</span>
                </button>
              </nav>

              <div className="search-controls">
                {watchedFolders.length > 0 && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={onCheckWatchedFolders}
                    aria-label="Check watched folders for new books"
                    title="Check watched folders"
                  >
                    <RefreshCw size={17} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className={`icon-btn ${manageShelvesOpen ? 'active' : ''}`}
                  onClick={() => setManageShelvesOpen((v) => !v)}
                  aria-label="Edit shelf labels"
                  title="Edit shelf labels"
                >
                  <FolderCog size={17} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`icon-btn ${showFilters || hasActiveFilters ? 'active' : ''}`}
                  onClick={() => setShowFilters((s) => !s)}
                  aria-label="Show filters"
                  title="Filters"
                >
                  <Filter size={17} aria-hidden="true" />
                </button>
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
                  {settings.library2DMode === 'grid' ? (
                    <List size={17} aria-hidden="true" />
                  ) : (
                    <Grid2x2 size={17} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {activeShelfObj?.systemKind === 'comics' && (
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
                    onClick={() => setComicSub(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {manageShelvesOpen && (
              <section className="filters-drawer" aria-label="Edit shelf labels">
                <div className="drawer-head">
                  <strong>Shelf labels (English, हिंदी, मराठी, 日本語)</strong>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setManageShelvesOpen(false)}
                    aria-label="Close shelf manager"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
                <form
                  className="drawer-add-shelf"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newShelfName.trim()) return;
                    onCreateCollection(newShelfName.trim());
                    setNewShelfName('');
                  }}
                >
                  <input
                    className="input"
                    placeholder="New shelf label (e.g. Fiction, मराठी, 漫画)"
                    value={newShelfName}
                    onChange={(e) => setNewShelfName(e.target.value)}
                    aria-label="New shelf label"
                  />
                  <button type="submit" className="btn btn-primary">
                    <Plus size={15} aria-hidden="true" /> Add shelf
                  </button>
                </form>
                <div className="drawer-shelf-list">
                  {orderedShelves.map((shelf, idx) => (
                    <div key={shelf.id} className="import-result-row">
                      <input
                        className="input drawer-shelf-input"
                        defaultValue={shelf.name}
                        aria-label={`Shelf name ${shelf.name}`}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (v && v !== shelf.name) onRenameCollection(shelf.id, v);
                        }}
                      />
                      <div className="drawer-shelf-actions">
                        <span className="subtle tabular">
                          {shelfCounts.map.get(shelf.id) || 0} books
                        </span>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={idx === 0}
                          onClick={() => onReorderCollection(shelf.id, -1)}
                          aria-label={`Move ${shelf.name} up`}
                        >
                          <ArrowUp size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={idx === orderedShelves.length - 1}
                          onClick={() => onReorderCollection(shelf.id, 1)}
                          aria-label={`Move ${shelf.name} down`}
                        >
                          <ArrowDown size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => {
                            const fallback = orderedShelves.find((x) => x.id !== shelf.id)?.id;
                            onDeleteCollection(shelf.id, fallback);
                            if (activeTab === `col:${shelf.id}`) setActiveTab('all');
                          }}
                          title="Removes only the shelf label; books move safely."
                        >
                          <Trash2 size={13} aria-hidden="true" /> Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {showFilters && (
              <div className="filters-drawer">
                <div className="field">
                  <label htmlFor="filter-format">File type</label>
                  <select
                    id="filter-format"
                    className="select"
                    value={formatFilter}
                    onChange={(e) => setFormatFilter(e.target.value)}
                  >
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
                  <label htmlFor="filter-status">Reading status</label>
                  <select
                    id="filter-status"
                    className="select"
                    value={readFilter}
                    onChange={(e) => setReadFilter(e.target.value as typeof readFilter)}
                  >
                    <option value="all">Any status</option>
                    <option value="unread">Not started</option>
                    <option value="reading">Reading</option>
                    <option value="finished">Finished</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="filter-location">Where it is stored</label>
                  <select
                    id="filter-location"
                    className="select"
                    value={locationFilter}
                    onChange={(e) => setLocationFilter(e.target.value as typeof locationFilter)}
                  >
                    <option value="all">Everywhere</option>
                    <option value="local">On this device</option>
                    <option value="cloud">Linked online</option>
                    <option value="offline">Ready without internet</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="filter-folder">Folder</label>
                  <select
                    id="filter-folder"
                    className="select"
                    value={folderFilter}
                    onChange={(e) => setFolderFilter(e.target.value)}
                  >
                    <option value="all">All folders</option>
                    {folderOptions.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="check-row" style={{ alignSelf: 'end', paddingBottom: 4 }}>
                  <div className="check-row-text">
                    <strong>Group by series</strong>
                    <span>Keeps volumes from the same series together.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={groupBySeries}
                    onChange={(e) => setGroupBySeries(e.target.checked)}
                  />
                </label>
                {(hasActiveFilters || hasManualOrder) && (
                  <div className="drawer-filter-actions">
                    {hasActiveFilters && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setFormatFilter('all');
                          setReadFilter('all');
                          setLocationFilter('all');
                          setFolderFilter('all');
                          setGroupBySeries(false);
                        }}
                      >
                        Clear filters
                      </button>
                    )}
                    {hasManualOrder && (
                      <button type="button" className="btn" onClick={onResetSortOrder}>
                        Sort by series and volume
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {filteredItems.length === 0 ? (
              <div className="empty-filter-state">
                <EmptyLineFigure variant="search" />
                <strong>No books match those filters</strong>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setFormatFilter('all');
                    setReadFilter('all');
                    setLocationFilter('all');
                    setFolderFilter('all');
                    setComicSub('all');
                    setActiveTab('all');
                  }}
                >
                  Show all books
                </button>
              </div>
            ) : (
              <LibraryGrid2D
                items={filteredItems}
                shelves={orderedShelves}
                progressMap={progressMap}
                mode={settings.library2DMode}
                density={settings.density}
                groupBySeries={groupBySeries}
                showShelfHeadings={activeTab === 'all' && folderFilter === 'all' && !hasActiveFilters}
                onOpen={onOpenItem}
                onDetails={onDetailsItem}
                onReorder={onReorder}
                onMoveToShelf={onMoveToShelf}
                onRenameShelf={onRenameCollection}
                onReorderShelf={onReorderCollection}
              />
            )}
          </>
        )}
      </main>

      <footer className="app-footer">
        <span>{APP_CONFIG.name}</span>
        <span>{APP_CONFIG.authorCredit}</span>
      </footer>

      <GlobalSearch
        open={searchOpen}
        items={items}
        progressMap={progressMap}
        onOpenChange={onSearchOpenChange}
        onOpenItem={onOpenItem}
        onShowInSeries={handleShowInSeries}
      />
    </>
  );
};
