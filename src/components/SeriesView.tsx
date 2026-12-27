import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, Search } from 'lucide-react';
import type { LibraryItem, ReadingProgress } from '../types/library';
import {
  findVolumeIndexByNumber,
  getAccordionWindow,
  getVolumeDisplayLabel,
  getVolumeReadState,
  parseVolumeNumber,
  sortSeriesVolumes,
} from '../core/librarySearch';
import { CoverImage } from './CoverImage';
import { EmptyLineFigure } from './EmptyLineFigure';

export interface SeriesJumpRequest {
  seriesKey: string;
  itemId?: string;
  nonce: number;
}

interface SeriesViewProps {
  items: LibraryItem[];
  progressMap: Map<string, ReadingProgress>;
  initialSeriesKey?: string;
  initialVolIndex?: number;
  jumpRequest?: SeriesJumpRequest | null;
  onRememberSeries?: (seriesKey: string, volIndex: number) => void;
  onOpenItem: (item: LibraryItem) => void;
  onAddBooks: () => void;
}

interface SeriesGroup {
  key: string;
  name: string;
  volumes: LibraryItem[];
}

export const SeriesView: React.FC<SeriesViewProps> = ({
  items,
  progressMap,
  initialSeriesKey,
  initialVolIndex = 0,
  jumpRequest,
  onRememberSeries,
  onOpenItem,
  onAddBooks,
}) => {
  const groups = useMemo<SeriesGroup[]>(() => {
    const map = new Map<string, SeriesGroup>();
    for (const it of items) {
      const cleanName = (it.series || it.title).replace(/^DEMO:\s*/i, '');
      const key = it.seriesKey || cleanName.toLowerCase();
      const existing = map.get(key);
      if (existing) existing.volumes.push(it);
      else map.set(key, { key, name: cleanName, volumes: [it] });
    }
    return Array.from(map.values())
      .map((g) => ({ ...g, volumes: sortSeriesVolumes(g.volumes) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [items]);

  const [seriesQuery, setSeriesQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [selectedSeriesKey, setSelectedSeriesKey] = useState<string>(initialSeriesKey || '');
  const [activeVolIdx, setActiveVolIdx] = useState<number>(initialVolIndex || 0);
  const [volJumpInput, setVolJumpInput] = useState('');
  const [volJumpError, setVolJumpError] = useState<string | null>(null);
  const lastJumpNonceRef = useRef<number | null>(null);

  // Sync incoming jump requests from GlobalSearch ("Show in series") exactly once per nonce
  useEffect(() => {
    if (!jumpRequest || lastJumpNonceRef.current === jumpRequest.nonce) return;
    const targetGroup = groups.find((g) => g.key === jumpRequest.seriesKey);
    if (!targetGroup) return;
    lastJumpNonceRef.current = jumpRequest.nonce;
    setSelectedSeriesKey(targetGroup.key);
    const idx = jumpRequest.itemId
      ? Math.max(0, targetGroup.volumes.findIndex((v) => v.id === jumpRequest.itemId))
      : 0;
    setActiveVolIdx(idx);
    setVolJumpError(null);
    setDropdownOpen(false);
    onRememberSeries?.(targetGroup.key, idx);
  }, [jumpRequest, groups, onRememberSeries]);

  const filteredGroups = useMemo(() => {
    const q = seriesQuery.trim().normalize('NFC').toLocaleLowerCase();
    if (!q) return groups;
    return groups.filter((g) => g.name.normalize('NFC').toLocaleLowerCase().includes(q));
  }, [groups, seriesQuery]);

  const activeGroup = groups.find((g) => g.key === selectedSeriesKey) ?? groups[0];

  const safeIdx = activeGroup
    ? Math.max(0, Math.min(activeVolIdx, activeGroup.volumes.length - 1))
    : 0;

  const selectSeries = (key: string) => {
    setSelectedSeriesKey(key);
    setActiveVolIdx(0);
    setVolJumpInput('');
    setVolJumpError(null);
    setDropdownOpen(false);
    onRememberSeries?.(key, 0);
  };

  const selectVolume = (idx: number) => {
    if (!activeGroup) return;
    const clamped = Math.max(0, Math.min(activeGroup.volumes.length - 1, idx));
    setActiveVolIdx(clamped);
    setVolJumpError(null);
    onRememberSeries?.(activeGroup.key, clamped);
  };

  if (!activeGroup) {
    return (
      <section className="empty-editorial" aria-label="No series yet">
        <div className="empty-editorial-inner">
          <h2 className="editorial-display">No series yet</h2>
          <p>Add comics, manga, or books and Deckle will line up every volume together here.</p>
          <button type="button" className="btn-lilac" onClick={onAddBooks}>
            Add books
          </button>
        </div>
        <div className="empty-editorial-figure">
          <EmptyLineFigure variant="series" />
        </div>
      </section>
    );
  }

  const activeVol = activeGroup.volumes[safeIdx];
  const activeProg = progressMap.get(activeVol.progressKey);
  const activeState = getVolumeReadState(activeProg);
  const activePct = activeProg ? Math.round(activeProg.percent * 100) : 0;
  const activeCta =
    activeState === 'read'
      ? 'Read again'
      : activeState === 'reading'
        ? 'Continue reading'
        : 'Start reading';

  const windowSlice = getAccordionWindow(activeGroup.volumes.length, safeIdx, 7);
  const visibleVolumes = activeGroup.volumes.slice(windowSlice.start, windowSlice.end);

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseVolumeNumber(volJumpInput);
    if (num === null) {
      setVolJumpError('Enter a volume number.');
      return;
    }
    const found = findVolumeIndexByNumber(activeGroup.volumes, num);
    if (found < 0) {
      setVolJumpError(`Volume ${volJumpInput.trim()} is not in this series.`);
      return;
    }
    selectVolume(found);
  };

  const handleAccordionKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      selectVolume(safeIdx + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      selectVolume(safeIdx - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpenItem(activeVol);
    }
  };

  const renderPickerContent = () => (
    <>
      <div className="series-picker-search">
        <Search size={14} aria-hidden="true" />
        <input
          type="search"
          className="input"
          placeholder="Find a series"
          aria-label="Find a series"
          value={seriesQuery}
          onChange={(e) => setSeriesQuery(e.target.value)}
        />
      </div>
      <div className="series-picker-list" role="listbox" aria-label="Series list">
        {filteredGroups.length === 0 ? (
          <div className="series-picker-empty">No matching series.</div>
        ) : (
          filteredGroups.map((g) => {
            const isSel = g.key === activeGroup.key;
            return (
              <button
                key={g.key}
                type="button"
                role="option"
                aria-selected={isSel}
                className={`series-picker-item ${isSel ? 'active' : ''}`}
                onClick={() => selectSeries(g.key)}
              >
                <span className="series-picker-name">{g.name}</span>
                <span className="series-picker-count tabular">{g.volumes.length}</span>
              </button>
            );
          })
        )}
      </div>
    </>
  );

  return (
    <section className="series-layout" aria-label="Series">
      {/* Desktop searchable sidebar */}
      <aside className="series-sidebar" aria-label="Series picker">
        <div className="series-sidebar-head">
          <span>Series</span>
          <span className="tabular subtle">{groups.length}</span>
        </div>
        {renderPickerContent()}
      </aside>

      {/* Phone searchable drop-down */}
      <div className="series-mobile-picker">
        <button
          type="button"
          className="series-dropdown-trigger"
          aria-expanded={dropdownOpen}
          aria-controls="series-mobile-menu"
          onClick={() => setDropdownOpen((v) => !v)}
        >
          <span className="series-dropdown-label">
            <span>{activeGroup.name}</span>
            <span className="subtle tabular">{activeGroup.volumes.length} volumes</span>
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
        {dropdownOpen && (
          <div id="series-mobile-menu" className="series-dropdown-panel">
            {renderPickerContent()}
          </div>
        )}
      </div>

      {/* Main series content */}
      <div className="series-content">
        <div className="series-toolbar">
          <div className="series-heading-block">
            <h2 className="series-page-title">{activeGroup.name}</h2>
            <span className="subtle tabular">
              {activeGroup.volumes.length} {activeGroup.volumes.length === 1 ? 'volume' : 'volumes'}
            </span>
          </div>

          {activeGroup.volumes.length > 1 && (
            <form className="series-jump-form" onSubmit={handleJumpSubmit}>
              <label htmlFor="go-to-volume-input" className="sr-only">
                Go to volume
              </label>
              <input
                id="go-to-volume-input"
                type="text"
                inputMode="decimal"
                className="input series-jump-input"
                placeholder="Go to volume"
                value={volJumpInput}
                onChange={(e) => {
                  setVolJumpInput(e.target.value);
                  if (volJumpError) setVolJumpError(null);
                }}
              />
              <button type="submit" className="btn">
                Go
              </button>
            </form>
          )}
        </div>

        {volJumpError && (
          <div className="series-jump-error" role="alert">
            {volJumpError}
          </div>
        )}

        {activeGroup.volumes.length === 1 ? (
          <article className="series-single-card" aria-label={activeVol.title}>
            <div className="series-single-cover-box" data-liquid-surface="">
              <CoverImage item={activeVol} preferLarge className="cover-blur-bg" alt="" />
              <CoverImage item={activeVol} preferLarge className="cover-whole-fg" />
            </div>
            <div className="series-single-info">
              <div className="series-single-meta">
                <span>{activeVol.format === 'epub-fixed' ? 'Fixed book' : activeVol.format.toUpperCase()}</span>
                <span className="tabular">{activeVol.pageCount} pages</span>
                <span className="tabular">
                  {activeState === 'unread' ? 'Not started' : activeState === 'read' ? 'Finished' : `${activePct}% read`}
                </span>
              </div>
              <h3 className="editorial-display series-single-title">
                {activeVol.title.replace(/^DEMO:\s*/i, '')}
              </h3>
              {activeVol.author && (
                <div className="muted">{activeVol.author}</div>
              )}
              <div className="accordion-progress series-single-progress">
                <span style={{ width: `${activePct}%` }} />
              </div>
              <button
                type="button"
                className="btn-lilac"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => onOpenItem(activeVol)}
              >
                <BookOpen size={15} aria-hidden="true" /> {activeCta}
              </button>
            </div>
          </article>
        ) : (
          <>
            {/* Accordion showing only ~7 volumes centered around the selected one */}
            <div className="series-accordion-shell">
              <div
                className="series-accordion"
                tabIndex={0}
                onKeyDown={handleAccordionKeyDown}
                role="listbox"
                aria-label={`${activeGroup.name} volumes`}
              >
                {visibleVolumes.map((vol, offset) => {
                  const realIdx = windowSlice.start + offset;
                  const isActive = realIdx === safeIdx;
                  const prog = progressMap.get(vol.progressKey);
                  const pct = prog ? Math.round(prog.percent * 100) : 0;
                  const st = getVolumeReadState(prog);
                  const volLabel = getVolumeDisplayLabel(vol, realIdx);

                  return (
                    <div
                      key={vol.id}
                      className={`accordion-strip ${isActive ? 'active' : ''}`}
                      role="option"
                      aria-selected={isActive}
                      data-volume-index={realIdx}
                      data-liquid-surface=""
                      onMouseEnter={() => selectVolume(realIdx)}
                      onClick={() => {
                        if (isActive) onOpenItem(vol);
                        else selectVolume(realIdx);
                      }}
                    >
                      <CoverImage item={vol} preferLarge={isActive} className="cover-blur-bg" alt="" />
                      <CoverImage item={vol} preferLarge={isActive} className="cover-whole-fg" />
                      <div className="accordion-scrim" />

                      {!isActive && (
                        <div className="accordion-closed-label">
                          <span className="accordion-vol-vertical tabular">Vol {volLabel}</span>
                        </div>
                      )}

                      {isActive && (
                        <div className="accordion-content">
                          <div className="accordion-meta-line tabular">
                            <span>Vol {volLabel}</span>
                            <span>{vol.format === 'epub-fixed' ? 'Fixed' : vol.format.toUpperCase()}</span>
                          </div>
                          <h3 className="accordion-title">{vol.title.replace(/^DEMO:\s*/i, '')}</h3>
                          <div className="accordion-stats tabular">
                            <span>{vol.pageCount} pages</span>
                            <span>
                              {st === 'unread' ? 'Not started' : st === 'read' ? 'Finished' : `${pct}% read`}
                            </span>
                          </div>
                          <div className="accordion-progress">
                            <span style={{ width: `${pct}%` }} />
                          </div>
                          <button
                            type="button"
                            className="btn-lilac accordion-read-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenItem(vol);
                            }}
                          >
                            <BookOpen size={15} aria-hidden="true" /> {activeCta}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="accordion-single-banner" aria-hidden="true">
                {activeGroup.name}
              </div>
            </div>

            {/* Compact grid of ALL volume numbers */}
            <div className="series-volume-panel">
              <div className="series-volume-head">
                <span className="tabular">
                  All volumes ({windowSlice.start + 1} to {windowSlice.end} shown above)
                </span>
                <div className="series-volume-legend" aria-label="Reading status legend">
                  <span className="legend-item">
                    <span className="legend-swatch unread" aria-hidden="true" /> Unread
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch reading" aria-hidden="true" /> Reading
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch read" aria-hidden="true" /> Read
                  </span>
                </div>
              </div>

              <div className="series-volume-grid" role="group" aria-label="Volume numbers">
                {activeGroup.volumes.map((vol, i) => {
                  const state = getVolumeReadState(progressMap.get(vol.progressKey));
                  const label = getVolumeDisplayLabel(vol, i);
                  const isActive = i === safeIdx;
                  return (
                    <button
                      key={vol.id}
                      type="button"
                      className={`vol-cell state-${state} ${isActive ? 'active' : ''}`}
                      aria-pressed={isActive}
                      aria-label={`Volume ${label}, ${state}`}
                      onClick={() => selectVolume(i)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
};
