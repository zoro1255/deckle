import React, { useMemo, useState } from 'react';
import { BookOpen } from 'lucide-react';
import type { LibraryItem, ReadingProgress } from '../types/library';
import { CoverImage } from './CoverImage';
import { sortLibraryItems } from '../core/shelfUtils';

interface SeriesViewProps {
  items: LibraryItem[];
  progressMap: Map<string, ReadingProgress>;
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
  onOpenItem,
  onAddBooks,
}) => {
  const groups = useMemo<SeriesGroup[]>(() => {
    const map = new Map<string, SeriesGroup>();
    for (const it of sortLibraryItems(items)) {
      const cleanName = (it.series || it.title).replace(/^DEMO:\s*/i, '');
      const key = it.seriesKey || cleanName.toLowerCase();
      const existing = map.get(key);
      if (existing) existing.volumes.push(it);
      else map.set(key, { key, name: cleanName, volumes: [it] });
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [items]);

  const [selectedSeriesKey, setSelectedSeriesKey] = useState<string>('');
  const activeGroup = groups.find((g) => g.key === selectedSeriesKey) ?? groups[0];
  const [activeVolIdx, setActiveVolIdx] = useState(0);

  if (!activeGroup) {
    return (
      <section className="empty-editorial" aria-label="No series yet">
        <div className="empty-editorial-inner">
          <h2 className="editorial-display">NO SERIES YET</h2>
          <p>Add comics, manga, or books and Deckle will line up every volume together here.</p>
          <button type="button" className="btn-lilac" onClick={onAddBooks}>
            Add books
          </button>
        </div>
      </section>
    );
  }

  const safeIdx = Math.min(activeVolIdx, activeGroup.volumes.length - 1);
  const letters = activeGroup.name.toUpperCase().replace(/\s+/g, ' ').split('');

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveVolIdx((i) => Math.min(activeGroup.volumes.length - 1, i + 1));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveVolIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpenItem(activeGroup.volumes[safeIdx]);
    }
  };

  return (
    <section className="series-page" aria-label="Series accordion">
      <div className="series-tabs-bar">
        {groups.map((g) => (
          <button
            key={g.key}
            type="button"
            className={`series-tab ${g.key === activeGroup.key ? 'active' : ''}`}
            onClick={() => {
              setSelectedSeriesKey(g.key);
              setActiveVolIdx(0);
            }}
          >
            <span>{g.name}</span>
            <span className="series-tab-count">{g.volumes.length}</span>
          </button>
        ))}
      </div>

      {/* Tall vertical accordion strips on desktop; horizontal bands on phones */}
      <div
        className="series-accordion"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        role="listbox"
        aria-label={`${activeGroup.name} volumes`}
      >
        {activeGroup.volumes.map((vol, i) => {
          const isActive = i === safeIdx;
          const prog = progressMap.get(vol.progressKey);
          const pct = prog ? Math.round(prog.percent * 100) : 0;
          const volLabel = vol.volume || vol.number || String(i + 1);
          // Distribute series display name letters across strips like accordion.png.png
          const spanLetter =
            letters[Math.min(letters.length - 1, Math.floor((i / Math.max(1, activeGroup.volumes.length)) * letters.length))] ||
            '';

          return (
            <div
              key={vol.id}
              className={`accordion-strip ${isActive ? 'active' : ''}`}
              role="option"
              aria-selected={isActive}
              data-liquid-surface=""
              onMouseEnter={() => setActiveVolIdx(i)}
              onClick={() => {
                if (isActive) onOpenItem(vol);
                else setActiveVolIdx(i);
              }}
            >
              <CoverImage item={vol} className="accordion-bg" />
              <div className="accordion-scrim" />

              {!isActive && (
                <div className="accordion-closed-label">
                  <span className="accordion-vol-vertical">Vol. {volLabel}</span>
                </div>
              )}

              {isActive && (
                <div className="accordion-content">
                  <div className="accordion-eyebrow">
                    Vol. {volLabel} · {vol.format.toUpperCase()}
                  </div>
                  <h2 className="accordion-title">{vol.title.replace(/^DEMO:\s*/i, '')}</h2>
                  <div className="accordion-stats">
                    <span>{vol.pageCount} pages</span>
                    <span>·</span>
                    <span>{pct > 0 ? `${pct}% read` : 'Not started'}</span>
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
                    <BookOpen size={15} /> Read
                  </button>
                </div>
              )}

              {activeGroup.volumes.length > 1 && (
                <div className="accordion-giant-letter" aria-hidden="true">
                  {spanLetter}
                </div>
              )}
            </div>
          );
        })}

        {/* If single volume, show full huge series word cleanly across bottom */}
        {activeGroup.volumes.length === 1 && (
          <div className="accordion-single-banner" aria-hidden="true">
            {activeGroup.name.toUpperCase()}
          </div>
        )}
      </div>
    </section>
  );
};
