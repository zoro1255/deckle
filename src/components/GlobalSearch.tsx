import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookOpen, FolderOpen, Layers, Search, X } from 'lucide-react';
import type { LibraryItem, ReadingProgress } from '../types/library';
import { formatSourceFolder, matchesLibrarySearch } from '../core/librarySearch';
import { sortLibraryItems } from '../core/shelfUtils';
import { CoverImage } from './CoverImage';
import { EmptyLineFigure } from './EmptyLineFigure';

interface GlobalSearchProps {
  open: boolean;
  items: LibraryItem[];
  progressMap: Map<string, ReadingProgress>;
  onOpenChange: (open: boolean) => void;
  onOpenItem: (item: LibraryItem) => void;
  onShowInSeries: (item: LibraryItem) => void;
  onFocusFilterFolder?: (folder: string) => void;
}

const MAX_RESULTS = 40;

function formatProgressLabel(item: LibraryItem, prog?: ReadingProgress): string {
  if (!prog || (prog.percent <= 0.01 && prog.pageIndex === 0)) {
    return item.importPending ? 'Adding' : 'Not started';
  }
  if (prog.finished || prog.percent >= 0.98) return 'Finished';
  return `${Math.round(prog.percent * 100)}%`;
}

export const GlobalSearch: React.FC<GlobalSearchProps> = ({
  open,
  items,
  progressMap,
  onOpenChange,
  onOpenItem,
  onShowInSeries,
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  useEffect(() => {
    if (open) {
      prevFocusRef.current = document.activeElement as HTMLElement | null;
      setActiveIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      setQuery('');
      setActiveIdx(0);
      if (prevFocusRef.current && typeof prevFocusRef.current.focus === 'function') {
        prevFocusRef.current.focus();
      }
      prevFocusRef.current = null;
    }
  }, [open]);

  const sortedItems = useMemo(() => sortLibraryItems(items), [items]);

  const results = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      // Show recent books first when search opens empty
      return [...sortedItems]
        .sort((a, b) => {
          const ap = progressMap.get(a.progressKey)?.updatedAt ?? a.lastOpenedAt ?? a.addedAt;
          const bp = progressMap.get(b.progressKey)?.updatedAt ?? b.lastOpenedAt ?? b.addedAt;
          return bp - ap;
        })
        .slice(0, 10);
    }
    return sortedItems.filter((it) => matchesLibrarySearch(it, trimmed)).slice(0, MAX_RESULTS);
  }, [sortedItems, query, progressMap]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  // Keep active row scrolled into view during arrow-key navigation
  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(`[data-result-index="${activeIdx}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  if (!open) return null;

  const safeIdx = results.length > 0 ? Math.min(activeIdx, results.length - 1) : -1;
  const activeOptionId = safeIdx >= 0 ? `${listboxId}-opt-${safeIdx}` : undefined;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onOpenChange(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (results.length > 0) setActiveIdx((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length > 0) setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && safeIdx >= 0) {
      e.preventDefault();
      const target = results[safeIdx];
      onOpenChange(false);
      onOpenItem(target);
    }
  };

  return (
    <div
      className="modal-backdrop global-search-backdrop"
      onClick={() => onOpenChange(false)}
    >
      <div
        className="modal-panel global-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Search books"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="global-search-head">
          <Search size={18} className="global-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="global-search-input"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            placeholder="Search title, series, volume, author, file, or folder"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={() => onOpenChange(false)}
            aria-label="Close search"
          >
            <X size={18} />
          </button>
        </div>

        <div className="global-search-body" ref={listRef}>
          {results.length === 0 ? (
            <div className="global-search-empty">
              <EmptyLineFigure variant="search" />
              <strong>No books found</strong>
              <span>
                Try another word from the title, series, volume number, author, file name, or folder.
              </span>
            </div>
          ) : (
            <div
              id={listboxId}
              role="listbox"
              aria-label="Search results"
              className="global-search-list"
            >
              <div className="global-search-section-label">
                {query.trim()
                  ? `${results.length}${results.length === MAX_RESULTS ? '+' : ''} matching ${results.length === 1 ? 'book' : 'books'}`
                  : 'Recent books'}
              </div>
              {results.map((item, idx) => {
                const prog = progressMap.get(item.progressKey);
                const folderLabel = formatSourceFolder(item);
                const isSelected = idx === safeIdx;
                const cleanTitle = item.title.replace(/^DEMO:\s*/i, '');
                const seriesLabel = item.series && item.series !== item.title
                  ? item.series.replace(/^DEMO:\s*/i, '')
                  : '';
                const volText = item.volume || item.number;

                return (
                  <div
                    key={item.id}
                    id={`${listboxId}-opt-${idx}`}
                    data-result-index={idx}
                    role="option"
                    aria-selected={isSelected}
                    className={`global-search-row ${isSelected ? 'selected' : ''}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                  >
                    <button
                      type="button"
                      className="global-search-main-btn"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenItem(item);
                      }}
                    >
                      <div className="global-search-thumb">
                        <CoverImage item={item} alt="" />
                      </div>
                      <div className="global-search-meta">
                        <div className="global-search-title">{cleanTitle}</div>
                        <div className="global-search-sub">
                          {seriesLabel && <span>{seriesLabel}</span>}
                          {volText && <span className="tabular">Vol {volText}</span>}
                          {item.author && <span>{item.author}</span>}
                        </div>
                        <div className="global-search-origin">
                          <span className="global-search-folder">
                            <FolderOpen size={12} aria-hidden="true" />
                            <span>{folderLabel}</span>
                          </span>
                          <span className="global-search-progress tabular">
                            {formatProgressLabel(item, prog)}
                          </span>
                        </div>
                      </div>
                    </button>

                    <div className="global-search-actions">
                      <button
                        type="button"
                        className="btn global-search-series-btn"
                        onClick={() => {
                          onOpenChange(false);
                          onShowInSeries(item);
                        }}
                      >
                        <Layers size={14} aria-hidden="true" />
                        <span>Show in series</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary global-search-open-btn"
                        aria-label={`Open ${cleanTitle}`}
                        onClick={() => {
                          onOpenChange(false);
                          onOpenItem(item);
                        }}
                      >
                        <BookOpen size={14} aria-hidden="true" />
                        <span>Open</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="global-search-footer">
          <span className="global-search-hint">Arrow keys move, Enter opens, Esc closes</span>
          <span className="tabular">{items.length} {items.length === 1 ? 'book' : 'books'} total</span>
        </div>
      </div>
    </div>
  );
};
