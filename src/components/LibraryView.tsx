import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Box,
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
import type { EffectiveQuality } from '../core/qualityTier';
import type { PosterSlotId } from '../core/studyPosters';
import { Bookshelf3D } from './Bookshelf3D';
import { LibraryGrid2D } from './LibraryGrid2D';
import { SeriesView } from './SeriesView';
import { ParallaxHero } from './ParallaxHero';
import { sortLibraryItems, sortShelves } from '../core/shelfUtils';

// Self-made procedural SVG study hero artwork (CC0 / original) for liquid distortion on empty first screen
const EMPTY_STUDY_ART =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480">
      <rect width="640" height="480" fill="#17294a"/>
      <rect x="44" y="42" width="230" height="396" fill="#10261d" stroke="#ede9dd" stroke-width="3"/>
      <rect x="64" y="88" width="190" height="10" fill="#b7804a"/>
      <rect x="64" y="188" width="190" height="10" fill="#b7804a"/>
      <rect x="64" y="294" width="190" height="10" fill="#b7804a"/>
      <rect x="74" y="114" width="26" height="74" fill="#c7a9f2"/>
      <rect x="106" y="128" width="32" height="60" fill="#ede9dd"/>
      <rect x="146" y="108" width="24" height="80" fill="#b7804a"/>
      <rect x="74" y="218" width="38" height="76" fill="#ede9dd"/>
      <rect x="118" y="232" width="24" height="62" fill="#c7a9f2"/>
      <rect x="148" y="214" width="30" height="80" fill="#b7804a"/>
      <circle cx="468" cy="216" r="126" fill="none" stroke="#c7a9f2" stroke-width="2" stroke-dasharray="6 8"/>
      <circle cx="468" cy="216" r="82" fill="none" stroke="#ede9dd" stroke-width="2"/>
      <circle cx="468" cy="216" r="24" fill="#b7804a"/>
      <circle cx="386" cy="216" r="10" fill="#ede9dd"/>
      <circle cx="578" cy="154" r="14" fill="#c7a9f2"/>
      <text x="330" y="424" font-family="sans-serif" font-weight="700" font-size="14" fill="#ede9dd" letter-spacing="4">DECKLE STUDY</text>
    </svg>`,
  );

interface LibraryViewProps {
  items: LibraryItem[];
  progressMap: Map<string, ReadingProgress>;
  collections: Collection[];
  watchedFolders: WatchedFolder[];
  settings: AppSettings;
  effectsEnabled: boolean;
  session3DFallbackReason: string | null;
  demoLoading: boolean;
  onUpdateSettings: (next: AppSettings) => void;
  onQualityDetected?: (tier: EffectiveQuality) => void;
  onCustomPosterChanged?: (slotId: PosterSlotId, blobKey: string | null) => void;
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
  onFallbackTo2D: (reason: string) => void;
  onRetry3D: () => void;
  onDismissFallback: () => void;
  registerShelfBackHandler?: (fn: (() => boolean) | null) => void;
  onShelfOverlayChange?: (open: boolean) => void;
}

type NavTab = 'all' | 'needs_review' | `col:${string}`;

export const LibraryView: React.FC<LibraryViewProps> = ({
  items,
  progressMap,
  collections,
  watchedFolders,
  settings,
  effectsEnabled,
  session3DFallbackReason,
  demoLoading,
  onUpdateSettings,
  onQualityDetected,
  onCustomPosterChanged,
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
  onFallbackTo2D,
  onRetry3D,
  onDismissFallback,
  registerShelfBackHandler,
  onShelfOverlayChange,
}) => {
  const [mainTab, setMainTab] = useState<'library' | 'series'>('library');
  const [activeTab, setActiveTab] = useState<NavTab>('all');
  const [comicSub, setComicSub] = useState<ComicSubFilter>('all');
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [manageShelvesOpen, setManageShelvesOpen] = useState(false);
  const [formatFilter, setFormatFilter] = useState('all');
  const [readFilter, setReadFilter] = useState<'all' | 'unread' | 'reading' | 'finished'>('all');
  const [locationFilter, setLocationFilter] = useState<'all' | 'local' | 'cloud' | 'offline'>('all');
  const [groupBySeries, setGroupBySeries] = useState(false);
  const [newShelfName, setNewShelfName] = useState('');

  const orderedShelves = useMemo(() => sortShelves(collections), [collections]);
  const hasManualOrder = useMemo(
    () => items.some((it) => it.sortOrder !== undefined),
    [items],
  );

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
    const q = search.trim().toLowerCase();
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

      if (q) {
        const hay = `${it.title} ${it.series} ${it.author || ''} ${it.fileName} ${it.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sortLibraryItems(list);
  }, [items, activeTab, activeShelfObj, comicSub, formatFilter, readFilter, locationFilter, search, progressMap]);

  const effective3DActive = settings.use3DShelf && !session3DFallbackReason;
  const activeShelfIdForView =
    activeTab === 'all'
      ? undefined
      : activeTab === 'needs_review'
        ? 'needs_review'
        : activeTab.slice(4);

  const currentBookEntry = useMemo(() => {
    if (continueItems.length > 0) return continueItems[0];
    if (items.length === 0) return null;
    const firstSorted = sortLibraryItems(items)[0];
    return { item: firstSorted, prog: progressMap.get(firstSorted.progressKey) };
  }, [continueItems, items, progressMap]);

  const searchJumpBookId = useMemo(() => {
    if (!search.trim() || filteredItems.length === 0) return null;
    return filteredItems[0].id;
  }, [search, filteredItems]);

  const shelfBaseItems = useMemo(() => {
    if (!search.trim() || !effective3DActive) return filteredItems;
    // Keep the full active shelf in 3D when searching so Search jumps cleanly to the book's shelf page!
    return sortLibraryItems(
      items.filter((it) => {
        if (activeTab.startsWith('col:')) {
          return it.collectionIds.includes(activeTab.slice(4));
        }
        if (activeTab === 'needs_review') return it.section === 'needs_review';
        return true;
      }),
    );
  }, [search, effective3DActive, filteredItems, items, activeTab]);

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
            <Plus size={15} /> Add books
          </button>
        </nav>
      </header>

      <main className="library-main">
        {session3DFallbackReason && (
          <div
            className="notice-box warn"
            style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
          >
            <span>{session3DFallbackReason}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ minHeight: 30, fontSize: '0.8rem' }}
                onClick={onRetry3D}
              >
                Try 3D again
              </button>
              <button
                type="button"
                className="btn"
                style={{ minHeight: 30, fontSize: '0.8rem' }}
                onClick={onDismissFallback}
              >
                OK
              </button>
            </div>
          </div>
        )}

        {mainTab === 'series' ? (
          <SeriesView
            items={items}
            progressMap={progressMap}
            onOpenItem={onOpenItem}
            onAddBooks={() => onOpenImport('local')}
          />
        ) : items.length === 0 ? (
          <section className="empty-editorial" aria-label="Empty library">
            <div className="empty-editorial-inner">
              <h2 className="editorial-display">YOUR SHELF IS EMPTY</h2>
              <p style={{ margin: 0, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                Add comics, manga, ebooks, or PDFs you already own from this device or Google Drive. Everything stays private and readable without internet.
              </p>
              <div className="empty-actions" style={{ justifyContent: 'flex-start' }}>
                <button type="button" className="btn-lilac" onClick={() => onOpenImport('local')}>
                  <Upload size={15} /> Add books
                </button>
                <button type="button" className="btn" onClick={() => onOpenImport('cloud')}>
                  <Cloud size={15} /> Google Drive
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
                CBZ, CBR, CB7, CBT, image folders, PDF, EPUB, and TXT. Drop files anywhere on this window.
              </div>
            </div>
            <div className="empty-editorial-art" data-liquid-surface="">
              <img src={EMPTY_STUDY_ART} alt="Illustrated bookshelf and solar system diagram" />
            </div>
          </section>
        ) : (
          <>
            {currentBookEntry && (
              <ParallaxHero
                item={currentBookEntry.item}
                progress={currentBookEntry.prog}
                effectsEnabled={effectsEnabled}
                tiltEnabled={settings.enableTiltParallax}
                onToggleTilt={(enabled) =>
                  onUpdateSettings({ ...settings, enableTiltParallax: enabled })
                }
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
                  All <span className="tab-count">{shelfCounts.all}</span>
                </button>
                {orderedShelves.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`tab-btn ${activeTab === `col:${c.id}` ? 'active' : ''}`}
                    onClick={() => setActiveTab(`col:${c.id}`)}
                  >
                    {c.name} <span className="tab-count">{shelfCounts.map.get(c.id) || 0}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className={`tab-btn ${activeTab === 'needs_review' ? 'active' : ''}`}
                  onClick={() => setActiveTab('needs_review')}
                >
                  Not sure what these are <span className="tab-count">{shelfCounts.needsReview}</span>
                </button>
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
                  className="toggle-3d"
                  aria-pressed={effective3DActive}
                  onClick={() => {
                    if (session3DFallbackReason) {
                      onRetry3D();
                    } else {
                      onUpdateSettings({
                        ...settings,
                        use3DShelf: !settings.use3DShelf,
                        autoFallbackReason: undefined,
                      });
                    }
                  }}
                  title="Switch between 3D shelf and simple grid"
                >
                  <Box size={15} /> {effective3DActive ? '3D' : '2D'}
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
                  className={`icon-btn ${manageShelvesOpen ? 'active' : ''}`}
                  onClick={() => setManageShelvesOpen((v) => !v)}
                  aria-label="Edit shelf labels"
                  title="Edit shelf labels"
                >
                  <FolderCog size={17} />
                </button>
                <button
                  type="button"
                  className={`icon-btn ${showFilters ? 'active' : ''}`}
                  onClick={() => setShowFilters((s) => !s)}
                  aria-label="Show filters"
                  title="Filters"
                >
                  <Filter size={17} />
                </button>
                {!effective3DActive && (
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
                    style={{ minHeight: 32, padding: '0 10px', fontSize: '0.82rem' }}
                    onClick={() => setComicSub(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {manageShelvesOpen && (
              <section className="filters-drawer" aria-label="Edit shelf labels">
                <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>Shelf labels (English, हिंदी, मराठी, 日本語 supported)</strong>
                  <button type="button" className="icon-btn" onClick={() => setManageShelvesOpen(false)} aria-label="Close shelf manager">
                    <X size={16} />
                  </button>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newShelfName.trim()) return;
                    onCreateCollection(newShelfName.trim());
                    setNewShelfName('');
                  }}
                  style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, flexWrap: 'wrap' }}
                >
                  <input
                    className="input"
                    style={{ maxWidth: 280 }}
                    placeholder="New shelf label (e.g. Fiction, मराठी, 漫画)…"
                    value={newShelfName}
                    onChange={(e) => setNewShelfName(e.target.value)}
                    aria-label="New shelf label"
                  />
                  <button type="submit" className="btn btn-primary">
                    <Plus size={15} /> Add shelf
                  </button>
                </form>
                <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {orderedShelves.map((shelf, idx) => (
                    <div key={shelf.id} className="import-result-row">
                      <input
                        className="input"
                        style={{ maxWidth: 240, minHeight: 32 }}
                        defaultValue={shelf.name}
                        aria-label={`Shelf name ${shelf.name}`}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (v && v !== shelf.name) onRenameCollection(shelf.id, v);
                        }}
                      />
                      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <span className="subtle tabular" style={{ fontSize: '0.78rem', marginRight: 6 }}>
                          {shelfCounts.map.get(shelf.id) || 0} books
                        </span>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={idx === 0}
                          onClick={() => onReorderCollection(shelf.id, -1)}
                          aria-label={`Move ${shelf.name} up`}
                        >
                          <ArrowUp size={15} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={idx === orderedShelves.length - 1}
                          onClick={() => onReorderCollection(shelf.id, 1)}
                          aria-label={`Move ${shelf.name} down`}
                        >
                          <ArrowDown size={15} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger"
                          style={{ minHeight: 30, padding: '0 8px', fontSize: '0.78rem' }}
                          onClick={() => {
                            const fallback = orderedShelves.find((x) => x.id !== shelf.id)?.id;
                            onDeleteCollection(shelf.id, fallback);
                            if (activeTab === `col:${shelf.id}`) setActiveTab('all');
                          }}
                          title="Removes only the shelf label; books move safely."
                        >
                          <Trash2 size={13} /> Delete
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
                {hasManualOrder && (
                  <div style={{ display: 'flex', alignItems: 'end' }}>
                    <button type="button" className="btn" onClick={onResetSortOrder}>
                      Sort by series &amp; volume again
                    </button>
                  </div>
                )}
              </div>
            )}

            {filteredItems.length === 0 && !effective3DActive ? (
              <div className="notice-box" style={{ textAlign: 'center', padding: 24 }}>
                No books match those filters.
              </div>
            ) : effective3DActive ? (
              <Bookshelf3D
                items={shelfBaseItems}
                shelves={orderedShelves}
                activeShelfId={activeShelfIdForView}
                jumpToBookId={searchJumpBookId}
                progressMap={progressMap}
                shelfStyle={settings.shelfStyle}
                spineStyle={settings.spineStyle}
                showRoomDecorations={settings.showRoomDecorations}
                reduceAnimations={settings.reduceAnimations}
                qualityMode={settings.qualityMode}
                enableParallax={effectsEnabled}
                customPosters={settings.customPosters}
                onQualityDetected={onQualityDetected}
                onCustomPosterChanged={onCustomPosterChanged}
                onOpen={onOpenItem}
                onDetails={onDetailsItem}
                onMoveToShelf={onMoveToShelf}
                onReorder={onReorder}
                onRenameShelf={onRenameCollection}
                onCreateShelf={onCreateCollection}
                onReorderShelf={onReorderCollection}
                onDeleteShelf={(id, target) => {
                  onDeleteCollection(id, target);
                  if (activeTab === `col:${id}`) setActiveTab('all');
                }}
                onFallbackTo2D={onFallbackTo2D}
                registerBackHandler={registerShelfBackHandler}
                onSubOverlayChange={onShelfOverlayChange}
              />
            ) : (
              <LibraryGrid2D
                items={filteredItems}
                shelves={orderedShelves}
                progressMap={progressMap}
                mode={settings.library2DMode}
                density={settings.density}
                groupBySeries={groupBySeries}
                showShelfHeadings={activeTab === 'all' && !search.trim()}
                onOpen={onOpenItem}
                onDetails={onDetailsItem}
                onReorder={onReorder}
                onMoveToShelf={onMoveToShelf}
                onRenameShelf={onRenameCollection}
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
