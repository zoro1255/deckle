import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Cloud,
  CloudDownload,
  CloudOff,
  FolderOpen,
  Info,
  Pencil,
} from 'lucide-react';
import type {
  Collection,
  LibraryDensity,
  LibraryItem,
  ReadingProgress,
} from '../types/library';
import { formatSourceFolder } from '../core/librarySearch';
import { sortShelves } from '../core/shelfUtils';
import { CoverImage } from './CoverImage';

interface LibraryGrid2DProps {
  items: LibraryItem[];
  shelves: Collection[];
  progressMap: Map<string, ReadingProgress>;
  mode: 'grid' | 'list';
  density: LibraryDensity;
  groupBySeries: boolean;
  showShelfHeadings: boolean;
  onOpen: (item: LibraryItem) => void;
  onDetails: (item: LibraryItem) => void;
  onReorder: (dragId: string, targetId: string) => void;
  onMoveToShelf: (item: LibraryItem, shelfId: string) => void;
  onRenameShelf: (shelfId: string, name: string) => void;
  onReorderShelf?: (shelfId: string, dir: -1 | 1) => void;
}

type VirtualRow =
  | {
      kind: 'cover-row';
      key: string;
      shelfId?: string;
      items: LibraryItem[];
      height: number;
      showShelfRail: boolean;
    }
  | {
      kind: 'shelf-label';
      key: string;
      shelf: Collection | null;
      shelfIndex: number;
      shelfCount: number;
      itemCount: number;
      label: string;
      height: number;
      isEmpty: boolean;
    }
  | {
      kind: 'series-header';
      key: string;
      label: string;
      itemCount: number;
      height: number;
    }
  | {
      kind: 'list-row';
      key: string;
      item: LibraryItem;
      shelfId?: string;
      height: number;
    };

function getDensitySpec(density: LibraryDensity): { minCardWidth: number; gap: number } {
  if (density === 'compact') return { minCardWidth: 132, gap: 12 };
  if (density === 'spacious') return { minCardWidth: 204, gap: 16 };
  return { minCardWidth: 164, gap: 16 };
}

const SHELF_LABEL_ROW_H = 56;
const SHELF_EMPTY_ROW_H = 80;
const SERIES_HEADER_ROW_H = 44;
const LIST_ROW_H = 88;
const OVERSCAN_PX = 640;

function formatCloudBadge(item: LibraryItem) {
  if (item.sourceKind !== 'cloud') return null;
  if (item.offlineState === 'available-offline') {
    return (
      <span className="badge badge-ok" title="Saved on this device">
        <CloudDownload size={11} aria-hidden="true" /> Saved
      </span>
    );
  }
  if (item.offlineState === 'downloading') {
    return <span className="badge badge-accent">Saving</span>;
  }
  if (item.offlineState === 'error') {
    return (
      <span className="badge badge-danger">
        <CloudOff size={11} aria-hidden="true" /> Problem
      </span>
    );
  }
  return (
    <span className="badge" title="Online only, needs internet">
      <Cloud size={11} aria-hidden="true" /> Online
    </span>
  );
}

export const LibraryGrid2D: React.FC<LibraryGrid2DProps> = ({
  items,
  shelves,
  progressMap,
  mode,
  density,
  groupBySeries,
  showShelfHeadings,
  onOpen,
  onDetails,
  onReorder,
  onMoveToShelf,
  onRenameShelf,
  onReorderShelf,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.max(320, Math.min(1440, window.innerWidth - 48)) : 1024,
  );
  const [scrollWindow, setScrollWindow] = useState({ start: 0, end: 1200 });

  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [overShelfId, setOverShelfId] = useState<string | null>(null);
  const [editingShelfId, setEditingShelfId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const itemById = useMemo(() => new Map(items.map((it) => [it.id, it])), [items]);
  const orderedShelves = useMemo(() => sortShelves(shelves), [shelves]);
  const spec = getDensitySpec(density);

  // Measure available width for exact column math
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setContainerWidth(w);
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const cols = useMemo(() => {
    if (mode === 'list') return 1;
    const count = Math.floor((containerWidth + spec.gap) / (spec.minCardWidth + spec.gap));
    return Math.max(2, Math.min(9, count));
  }, [mode, containerWidth, spec.gap, spec.minCardWidth]);

  // Derive exact row height from real rendered column width so covers never overlap rows or tabs
  const computedRowHeight = useMemo(() => {
    if (mode === 'list') return LIST_ROW_H;
    const colWidth = Math.max(100, (containerWidth - spec.gap * (cols - 1)) / cols);
    const coverHeight = Math.ceil(colWidth * 1.5); // matches aspect-ratio: 2 / 3
    // cover + caption/sub (~46) + meta row (~34) + oak rail (8) + vertical padding (26)
    return coverHeight + 114;
  }, [mode, containerWidth, spec.gap, cols]);

  // Build flat virtualized row list so 1,000+ books only mount the rows near the screen
  const rows = useMemo<VirtualRow[]>(() => {
    const out: VirtualRow[] = [];

    const pushItems = (list: LibraryItem[], shelfId?: string, showShelfRail = false) => {
      if (mode === 'list') {
        for (const item of list) {
          out.push({
            kind: 'list-row',
            key: `l-${shelfId ?? 'all'}-${item.id}`,
            item,
            shelfId,
            height: LIST_ROW_H,
          });
        }
        return;
      }
      for (let i = 0; i < list.length; i += cols) {
        const chunk = list.slice(i, i + cols);
        out.push({
          kind: 'cover-row',
          key: `r-${shelfId ?? 'all'}-${i}`,
          shelfId,
          items: chunk,
          height: computedRowHeight,
          showShelfRail,
        });
      }
    };

    if (showShelfHeadings && !groupBySeries) {
      const assigned = new Set<string>();
      orderedShelves.forEach((shelf, shelfIdx) => {
        const shelfItems = items.filter((it) => {
          if (assigned.has(it.id)) return false;
          if (it.collectionIds.includes(shelf.id)) {
            assigned.add(it.id);
            return true;
          }
          return false;
        });
        if (shelfItems.length > 0) {
          pushItems(shelfItems, shelf.id, mode === 'grid');
        }
        out.push({
          kind: 'shelf-label',
          key: `sl-${shelf.id}`,
          shelf,
          shelfIndex: shelfIdx,
          shelfCount: orderedShelves.length,
          itemCount: shelfItems.length,
          label: shelf.name,
          height: shelfItems.length === 0 ? SHELF_EMPTY_ROW_H : SHELF_LABEL_ROW_H,
          isEmpty: shelfItems.length === 0,
        });
      });

      const unfiled = items.filter((it) => !assigned.has(it.id));
      if (unfiled.length > 0) {
        pushItems(unfiled, 'unfiled', mode === 'grid');
        out.push({
          kind: 'shelf-label',
          key: 'sl-unfiled',
          shelf: null,
          shelfIndex: -1,
          shelfCount: orderedShelves.length,
          itemCount: unfiled.length,
          label: 'Not sure what these are',
          height: SHELF_LABEL_ROW_H,
          isEmpty: false,
        });
      }
      return out;
    }

    if (groupBySeries) {
      const groups = new Map<string, { label: string; items: LibraryItem[] }>();
      for (const item of items) {
        const existing = groups.get(item.seriesKey);
        if (existing) existing.items.push(item);
        else groups.set(item.seriesKey, { label: item.series || item.title, items: [item] });
      }
      for (const [key, g] of groups.entries()) {
        out.push({
          kind: 'series-header',
          key: `sh-${key}`,
          label: g.label,
          itemCount: g.items.length,
          height: SERIES_HEADER_ROW_H,
        });
        pushItems(g.items, key, mode === 'grid');
      }
      return out;
    }

    pushItems(items, undefined, mode === 'grid');
    return out;
  }, [items, orderedShelves, showShelfHeadings, groupBySeries, mode, cols, computedRowHeight]);

  // Prefix offsets for O(rows) slice calculation
  const layout = useMemo(() => {
    const offsets: number[] = new Array(rows.length);
    let total = 0;
    for (let i = 0; i < rows.length; i++) {
      offsets[i] = total;
      total += rows[i].height;
    }
    return { offsets, total };
  }, [rows]);

  // Windowed scroll observer — keeps scrolling smooth with 1,000+ books
  useEffect(() => {
    let raf = 0;
    const updateWindow = () => {
      raf = 0;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewH = window.innerHeight || 800;
      const start = Math.max(0, -rect.top - OVERSCAN_PX);
      const end = Math.max(viewH + OVERSCAN_PX, viewH - rect.top + OVERSCAN_PX);
      setScrollWindow((prev) =>
        Math.abs(prev.start - start) < 40 && Math.abs(prev.end - end) < 40
          ? prev
          : { start, end },
      );
    };
    const onScrollOrResize = () => {
      if (raf) return;
      raf = requestAnimationFrame(updateWindow);
    };
    updateWindow();
    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [layout.total]);

  const visibleSlice = useMemo(() => {
    if (rows.length === 0) return { startIdx: 0, endIdx: 0, topPad: 0, bottomPad: 0 };
    let startIdx = 0;
    while (
      startIdx < rows.length - 1 &&
      layout.offsets[startIdx] + rows[startIdx].height < scrollWindow.start
    ) {
      startIdx++;
    }
    let endIdx = startIdx;
    while (endIdx < rows.length && layout.offsets[endIdx] < scrollWindow.end) {
      endIdx++;
    }
    const topPad = layout.offsets[startIdx] ?? 0;
    const bottomEdge =
      endIdx > 0 && endIdx <= rows.length
        ? layout.offsets[endIdx - 1] + rows[endIdx - 1].height
        : 0;
    const bottomPad = Math.max(0, layout.total - bottomEdge);
    return { startIdx, endIdx, topPad, bottomPad };
  }, [rows, layout, scrollWindow]);

  const renderedRows = rows.slice(visibleSlice.startIdx, visibleSlice.endIdx);
  const renderedBookCount = renderedRows.reduce((acc, r) => {
    if (r.kind === 'cover-row') return acc + r.items.length;
    if (r.kind === 'list-row') return acc + 1;
    return acc;
  }, 0);

  const renderCard = (item: LibraryItem) => {
    const prog = progressMap.get(item.progressKey);
    const pct = prog ? Math.min(100, Math.round(prog.percent * 100)) : 0;
    const isStarted = Boolean(prog && prog.percent > 0.01 && !prog.finished);
    const cleanTitle = item.title.replace(/^DEMO:\s*/i, '');
    const statusText =
      pct > 0 ? (prog?.finished ? 'Finished' : `${pct}%`) : item.importPending ? 'Adding' : `${item.pageCount}p`;

    return (
      <div
        key={item.id}
        className={`shelf2d-book ${dragId === item.id ? 'dragging' : ''} ${overId === item.id ? 'drag-over' : ''}`}
        role="article"
        draggable
        onDragStart={(e) => {
          setDragId(item.id);
          e.dataTransfer?.setData('text/plain', item.id);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (dragId && dragId !== item.id) setOverId(item.id);
        }}
        onDragLeave={() => {
          if (overId === item.id) setOverId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const draggedItem = dragId ? itemById.get(dragId) : undefined;
          if (draggedItem && draggedItem.id !== item.id) {
            const targetShelf = item.collectionIds[0];
            if (targetShelf && draggedItem.collectionIds[0] !== targetShelf) {
              onMoveToShelf(draggedItem, targetShelf);
            } else {
              onReorder(draggedItem.id, item.id);
            }
          }
          setDragId(null);
          setOverId(null);
          setOverShelfId(null);
        }}
        onDragEnd={() => {
          setDragId(null);
          setOverId(null);
          setOverShelfId(null);
        }}
      >
        <button
          type="button"
          className="shelf2d-cover-btn"
          onClick={() => onOpen(item)}
          aria-label={`Open ${cleanTitle}`}
        >
          <div className="book-cover-wrap shelf2d-cover-frame" data-liquid-surface="">
            <CoverImage item={item} alt={cleanTitle} />
            {isStarted && <div className="cover-ribbon" aria-hidden="true" />}
            {item.sourceKind === 'cloud' && (
              <div className="cover-badges">{formatCloudBadge(item)}</div>
            )}
            <span className="cover-open-arrow" aria-hidden="true">
              <ArrowUpRight size={14} strokeWidth={1.5} />
            </span>
            {pct > 0 && (
              <div className="cover-progress" aria-label={`${pct}% read`}>
                <span style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
          <div className="shelf2d-caption">
            <div className="shelf2d-title">{cleanTitle}</div>
            <div className="shelf2d-sub">
              <span>{item.format === 'epub-fixed' ? 'Fixed' : item.format.toUpperCase()}</span>
              <span className="tabular">{statusText}</span>
            </div>
          </div>
        </button>

        <div className="shelf2d-meta-row">
          <div className="shelf2d-tags">
            {item.isDemo && <span className="badge badge-demo">Sample</span>}
            {item.isManga && <span className="badge badge-accent">Manga</span>}
            {item.isWebtoon && <span className="badge badge-accent">Strip</span>}
          </div>
          <button
            type="button"
            className="btn btn-ghost shelf2d-info-btn"
            onClick={(e) => {
              e.stopPropagation();
              onDetails(item);
            }}
            aria-label={`Info for ${cleanTitle}`}
          >
            <Info size={13} aria-hidden="true" />
            <span>Info</span>
          </button>
        </div>
      </div>
    );
  };

  const renderListRow = (item: LibraryItem) => {
    const prog = progressMap.get(item.progressKey);
    const pct = prog ? Math.min(100, Math.round(prog.percent * 100)) : 0;
    const cleanTitle = item.title.replace(/^DEMO:\s*/i, '');
    const folderLabel = formatSourceFolder(item);

    return (
      <div
        key={item.id}
        className="list-row virtual-list-row"
        style={{ height: LIST_ROW_H - 8 }}
        role="article"
        draggable
        onDragStart={(e) => {
          setDragId(item.id);
          e.dataTransfer?.setData('text/plain', item.id);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const draggedItem = dragId ? itemById.get(dragId) : undefined;
          if (draggedItem && draggedItem.id !== item.id) {
            onReorder(draggedItem.id, item.id);
          }
          setDragId(null);
          setOverShelfId(null);
        }}
      >
        <CoverImage item={item} alt="" />
        <button
          type="button"
          className="list-row-main"
          onClick={() => onOpen(item)}
        >
          <span className="list-row-title">{cleanTitle}</span>
          <span className="list-row-tags">
            {item.isDemo && <span className="badge badge-demo">Sample</span>}
            <span className="badge">{item.format === 'epub-fixed' ? 'Fixed' : item.format.toUpperCase()}</span>
            {item.isManga && <span className="badge badge-accent">Manga</span>}
            {formatCloudBadge(item)}
          </span>
        </button>
        <div className="list-row-origin list-row-hide-sm">
          <FolderOpen size={13} aria-hidden="true" />
          <span>{folderLabel}</span>
        </div>
        <div className="subtle list-row-hide-sm tabular list-row-pct">
          {pct > 0 ? (prog?.finished ? 'Finished' : `${pct}%`) : `${item.pageCount} pages`}
        </div>
        <button
          type="button"
          className="btn list-row-info-btn"
          onClick={() => onDetails(item)}
        >
          Info
        </button>
      </div>
    );
  };

  return (
    <div
      ref={containerRef}
      className="shelf2d-virtual-root"
      data-rendered-books={renderedBookCount}
      data-total-books={items.length}
      data-mode={mode}
    >
      {visibleSlice.topPad > 0 && (
        <div aria-hidden="true" style={{ height: visibleSlice.topPad }} />
      )}

      {renderedRows.map((row) => {
        if (row.kind === 'cover-row') {
          return (
            <div
              key={row.key}
              className={`shelf2d-row-wrap ${row.showShelfRail ? 'with-rail' : ''}`}
              style={{ height: row.height }}
              onDragOver={
                row.shelfId && row.shelfId !== 'unfiled'
                  ? (e) => {
                      e.preventDefault();
                      if (dragId) setOverShelfId(row.shelfId!);
                    }
                  : undefined
              }
              onDrop={
                row.shelfId && row.shelfId !== 'unfiled'
                  ? (e) => {
                      e.preventDefault();
                      const draggedItem = dragId ? itemById.get(dragId) : undefined;
                      if (draggedItem && draggedItem.collectionIds[0] !== row.shelfId) {
                        onMoveToShelf(draggedItem, row.shelfId!);
                      }
                      setDragId(null);
                      setOverId(null);
                      setOverShelfId(null);
                    }
                  : undefined
              }
            >
              <div
                className="shelf2d-row-grid"
                style={{
                  gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                  gap: spec.gap,
                }}
              >
                {row.items.map(renderCard)}
              </div>
              {row.showShelfRail && <div className="shelf2d-rail" aria-hidden="true" />}
            </div>
          );
        }

        if (row.kind === 'list-row') {
          return (
            <div key={row.key} style={{ height: row.height, paddingBottom: 8 }}>
              {renderListRow(row.item)}
            </div>
          );
        }

        if (row.kind === 'series-header') {
          return (
            <div key={row.key} className="series-group-title" style={{ height: row.height }}>
              <span>{row.label}</span>
              <span className="tab-count tabular">{row.itemCount}</span>
            </div>
          );
        }

        // Shelf label plate BELOW the books (like a public library)
        const shelf = row.shelf;
        const isEditing = Boolean(shelf && editingShelfId === shelf.id);
        const isDropOver = Boolean(shelf && overShelfId === shelf.id);

        return (
          <div
            key={row.key}
            className={`shelf-label-band ${row.isEmpty ? 'empty' : ''} ${isDropOver ? 'drag-over' : ''}`}
            style={{ height: row.height }}
            onDragOver={
              shelf
                ? (e) => {
                    e.preventDefault();
                    if (dragId) setOverShelfId(shelf.id);
                  }
                : undefined
            }
            onDragLeave={() => {
              if (shelf && overShelfId === shelf.id) setOverShelfId(null);
            }}
            onDrop={
              shelf
                ? (e) => {
                    e.preventDefault();
                    const draggedItem = dragId ? itemById.get(dragId) : undefined;
                    if (draggedItem && draggedItem.collectionIds[0] !== shelf.id) {
                      onMoveToShelf(draggedItem, shelf.id);
                    }
                    setDragId(null);
                    setOverId(null);
                    setOverShelfId(null);
                  }
                : undefined
            }
          >
            {row.isEmpty && (
              <div className="shelf-empty-rail">
                <div className="shelf2d-rail" aria-hidden="true" />
                <span className="subtle">No books on this shelf yet. Drag one here or use Move to shelf.</span>
              </div>
            )}

            <div className="shelf-label-plate-row">
              {isEditing && shelf ? (
                <form
                  className="shelf-rename-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renameDraft.trim()) onRenameShelf(shelf.id, renameDraft.trim());
                    setEditingShelfId(null);
                  }}
                >
                  <input
                    className="input shelf-rename-input"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    aria-label="Rename shelf"
                    autoFocus
                  />
                  <button type="submit" className="btn btn-primary">
                    Save
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setEditingShelfId(null)}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <div className="shelf-label-plate">
                    <h2 className="shelf-label-name">{row.label}</h2>
                    <span className="shelf-label-count tabular">
                      {row.itemCount} {row.itemCount === 1 ? 'book' : 'books'}
                    </span>
                  </div>
                  {shelf && (
                    <div className="shelf-label-controls">
                      {onReorderShelf && (
                        <>
                          <button
                            type="button"
                            className="icon-btn"
                            disabled={row.shelfIndex === 0}
                            onClick={() => onReorderShelf(shelf.id, -1)}
                            aria-label={`Move ${shelf.name} shelf up`}
                            title="Move shelf up"
                          >
                            <ArrowUp size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            disabled={row.shelfIndex === row.shelfCount - 1}
                            onClick={() => onReorderShelf(shelf.id, 1)}
                            aria-label={`Move ${shelf.name} shelf down`}
                            title="Move shelf down"
                          >
                            <ArrowDown size={14} aria-hidden="true" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost shelf-rename-btn"
                        onClick={() => {
                          setEditingShelfId(shelf.id);
                          setRenameDraft(shelf.name);
                        }}
                        aria-label={`Rename shelf ${shelf.name}`}
                      >
                        <Pencil size={13} aria-hidden="true" />
                        <span>Rename</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}

      {visibleSlice.bottomPad > 0 && (
        <div aria-hidden="true" style={{ height: visibleSlice.bottomPad }} />
      )}
    </div>
  );
};
