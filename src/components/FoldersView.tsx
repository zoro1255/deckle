import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Folder,
  FolderOpen,
  FolderSearch,
  Grid2x2,
  List,
  Search,
  X,
} from 'lucide-react';
import type {
  Collection,
  LibraryDensity,
  LibraryItem,
  ReadingProgress,
} from '../types/library';
import {
  filterFoldersByQuery,
  groupItemsByFolder,
  type FolderGroup,
} from '../core/librarySearch';
import { matchOlderBooksInFolder } from '../core/freeUpSpace';
import { detectPlatformCapabilities } from '../core/platform';
import { sortLibraryItems } from '../core/shelfUtils';
import { CoverImage } from './CoverImage';
import { LibraryGrid2D } from './LibraryGrid2D';
import { EmptyLineFigure } from './EmptyLineFigure';

interface FoldersViewProps {
  items: LibraryItem[];
  shelves: Collection[];
  progressMap: Map<string, ReadingProgress>;
  mode: 'grid' | 'list';
  density: LibraryDensity;
  onToggleMode: () => void;
  onOpen: (item: LibraryItem) => void;
  onDetails: (item: LibraryItem) => void;
  onReorder: (dragId: string, targetId: string) => void;
  onMoveToShelf: (item: LibraryItem, shelfId: string) => void;
  onRenameShelf: (shelfId: string, name: string) => void;
  onItemsUpdated?: (updated: LibraryItem[]) => void;
  onNotify?: (kind: 'info' | 'ok' | 'warn' | 'error', msg: string) => void;
}

const FOLDER_TONES = ['cobalt', 'vermilion', 'marigold', 'matcha', 'lilac'] as const;

export const FoldersView: React.FC<FoldersViewProps> = ({
  items,
  shelves,
  progressMap,
  mode,
  density,
  onToggleMode,
  onOpen,
  onDetails,
  onReorder,
  onMoveToShelf,
  onRenameShelf,
  onItemsUpdated,
  onNotify,
}) => {
  const caps = detectPlatformCapabilities();
  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [matchingStatus, setMatchingStatus] = useState<string | null>(null);

  const allGroups = useMemo(() => groupItemsByFolder(items), [items]);
  const matchingGroups = useMemo(
    () => filterFoldersByQuery(allGroups, query),
    [allGroups, query],
  );

  const activeGroup: FolderGroup | null = useMemo(() => {
    if (!selectedKey) return null;
    return allGroups.find((g) => g.key === selectedKey) ?? null;
  }, [allGroups, selectedKey]);

  const activeItems = useMemo(
    () => (activeGroup ? sortLibraryItems(activeGroup.items) : []),
    [activeGroup],
  );

  const recordedCount = useMemo(
    () => allGroups.filter((g) => !g.isSpecial).length,
    [allGroups],
  );

  const unrecordedLocalCount = useMemo(
    () =>
      items.filter(
        (it) => !it.isDemo && it.sourceKind !== 'cloud' && !it.sourceFolder?.trim(),
      ).length,
    [items],
  );

  const handleMatchFolder = async () => {
    if (!caps.hasDirectoryPicker) {
      onNotify?.('warn', 'This browser cannot pick folders to match older books.');
      return;
    }
    try {
      const picker = (window as Window & {
        showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
      }).showDirectoryPicker!;
      const dirHandle = await picker({ mode: 'read' });
      setMatchingStatus('Scanning folder for matching books…');
      const report = await matchOlderBooksInFolder(items, dirHandle, (label) =>
        setMatchingStatus(label),
      );
      setMatchingStatus(null);
      if (report.updatedItems.length > 0) {
        onItemsUpdated?.(report.updatedItems);
        setSelectedKey(null);
        onNotify?.(
          'ok',
          `Recorded folders for ${report.matchedCount} book(s). No files were copied or changed.`,
        );
      } else {
        onNotify?.('info', 'No matching books were found in that folder.');
      }
    } catch (err) {
      setMatchingStatus(null);
      if ((err as { name?: string })?.name !== 'AbortError') {
        onNotify?.('error', 'Could not check that folder.');
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (matchingGroups.length > 0) {
      setSelectedKey(matchingGroups[0].key);
    }
  };

  return (
    <section className="folders-page" aria-label="Folders">
      <div className="folders-head-row">
        <div className="folders-title-block">
          <h2 className="folders-title">Folders</h2>
          <span className="folders-subtitle">
            {activeGroup
              ? `${activeGroup.items.length} ${activeGroup.items.length === 1 ? 'book' : 'books'} inside this folder`
              : 'Search by folder name to see only the comics inside it'}
          </span>
        </div>

        {activeGroup && (
          <div className="folders-active-actions">
            <button
              type="button"
              className="pill-btn"
              onClick={() => setSelectedKey(null)}
            >
              <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>All folders</span>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onToggleMode}
              aria-label={mode === 'grid' ? 'Show as list' : 'Show as grid'}
            >
              {mode === 'grid' ? (
                <List size={17} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <Grid2x2 size={17} strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>
          </div>
        )}
      </div>

      <form className="folders-search-bar" onSubmit={handleSubmit}>
        <Search size={16} strokeWidth={1.5} className="folders-search-icon" aria-hidden="true" />
        <input
          type="text"
          className="folders-search-input"
          placeholder="Search folder name (for example Secret Wars)"
          aria-label="Search folder name"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (activeGroup) setSelectedKey(null);
          }}
        />
        {query && (
          <button
            type="button"
            className="folders-clear-btn"
            aria-label="Clear folder search"
            onClick={() => {
              setQuery('');
              setSelectedKey(null);
            }}
          >
            <X size={15} strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
        <button
          type="submit"
          className="pill-btn pill-btn-ink"
          disabled={matchingGroups.length === 0}
        >
          Open folder
        </button>
      </form>

      {unrecordedLocalCount > 0 && (
        <div className="notice-box" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--s3)', borderRadius: 'var(--radius-md)' }}>
          <span>
            {matchingStatus ||
              `${unrecordedLocalCount} older ${unrecordedLocalCount === 1 ? 'book does' : 'books do'} not have a saved folder yet. Pick your comics folder to match them by size and content.`}
          </span>
          {caps.hasDirectoryPicker ? (
            <button
              type="button"
              className="pill-btn"
              disabled={Boolean(matchingStatus)}
              onClick={() => void handleMatchFolder()}
            >
              <FolderSearch size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>{matchingStatus ? 'Matching' : 'Match folder'}</span>
            </button>
          ) : (
            <span className="subtle">This browser cannot pick folders to keep matched.</span>
          )}
        </div>
      )}

      {activeGroup ? (
        <div className="folders-selected-wrap">
          <div className="folders-breadcrumb-bar">
            <span className="folders-icon-tile tone-cobalt" aria-hidden="true">
              <FolderOpen size={17} strokeWidth={1.5} />
            </span>
            <div className="folders-crumb-text">
              {activeGroup.parentPath && (
                <span className="subtle">{activeGroup.parentPath} / </span>
              )}
              <strong>{activeGroup.leafName}</strong>
            </div>
            <span className="folders-count-pill tabular">
              {activeItems.length} {activeItems.length === 1 ? 'file' : 'files'}
            </span>
          </div>

          <LibraryGrid2D
            items={activeItems}
            shelves={shelves}
            progressMap={progressMap}
            mode={mode}
            density={density}
            groupBySeries={false}
            showShelfHeadings={false}
            onOpen={onOpen}
            onDetails={onDetails}
            onReorder={onReorder}
            onMoveToShelf={onMoveToShelf}
            onRenameShelf={onRenameShelf}
          />
        </div>
      ) : matchingGroups.length === 0 ? (
        <div className="empty-filter-state">
          <EmptyLineFigure variant="search" />
          <strong>
            {query.trim()
              ? `No folders match "${query.trim()}"`
              : 'No folders yet'}
          </strong>
          <span className="muted">
            {query.trim()
              ? 'Try another word from the folder name or clear your search.'
              : 'Add books from a folder on this device or Google Drive to browse them here.'}
          </span>
          {query.trim() && (
            <button type="button" className="pill-btn" onClick={() => setQuery('')}>
              Show all folders
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="folders-summary-line tabular">
            {query.trim()
              ? `${matchingGroups.length} matching ${matchingGroups.length === 1 ? 'folder' : 'folders'}`
              : `${recordedCount} recorded ${recordedCount === 1 ? 'folder' : 'folders'} (${allGroups.length} total groups)`}
          </div>

          <div className="folders-grid" role="list" aria-label="Folder list">
            {matchingGroups.map((group, idx) => {
              const tone = group.isSpecial
                ? 'neutral'
                : FOLDER_TONES[idx % FOLDER_TONES.length];
              const previewCovers = group.items.slice(0, 3);

              return (
                <button
                  key={group.key}
                  type="button"
                  role="listitem"
                  className="folder-card"
                  onClick={() => setSelectedKey(group.key)}
                >
                  <div className="folder-card-top">
                    <div className={`folders-icon-tile tone-${tone}`} aria-hidden="true">
                      <Folder size={18} strokeWidth={1.5} />
                    </div>
                    <div className="folder-card-stack" aria-hidden="true">
                      {previewCovers.map((it, cIdx) => (
                        <div
                          key={it.id}
                          className={`folder-mini-cover pos-${cIdx}`}
                        >
                          <CoverImage item={it} alt="" />
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="folder-card-body">
                    <div className="folder-card-name">{group.leafName}</div>
                    <div className="folder-card-path">
                      {group.parentPath || (group.isSpecial ? 'Source info unavailable' : 'Top folder')}
                    </div>
                  </div>

                  <div className="folder-card-foot">
                    <span className="folders-count-pill tabular">
                      {group.items.length} {group.items.length === 1 ? 'book' : 'books'}
                    </span>
                    <span className="folder-open-circle" aria-hidden="true">
                      <ArrowUpRight size={14} strokeWidth={1.5} />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
};
