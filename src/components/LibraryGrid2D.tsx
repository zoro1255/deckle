import React, { useState } from 'react';
import { Cloud, CloudDownload, CloudOff, Info, Pencil } from 'lucide-react';
import type {
  Collection,
  LibraryDensity,
  LibraryItem,
  ReadingProgress,
} from '../types/library';
import { CoverImage } from './CoverImage';
import { sortShelves } from '../core/shelfUtils';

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
}

function formatCloudStatus(item: LibraryItem) {
  if (item.sourceKind !== 'cloud') return null;
  if (item.offlineState === 'available-offline') {
    return (
      <span className="badge badge-ok" title="Saved on this device">
        <CloudDownload size={11} /> Saved
      </span>
    );
  }
  if (item.offlineState === 'downloading') {
    return <span className="badge badge-accent">Saving…</span>;
  }
  if (item.offlineState === 'error') {
    return (
      <span className="badge badge-danger">
        <CloudOff size={11} /> Problem
      </span>
    );
  }
  return (
    <span className="badge" title="Online only — needs internet">
      <Cloud size={11} /> Online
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
}) => {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [overShelfId, setOverShelfId] = useState<string | null>(null);
  const [editingShelfId, setEditingShelfId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const itemById = new Map(items.map((it) => [it.id, it]));

  const renderCard = (item: LibraryItem) => {
    const prog = progressMap.get(item.progressKey);
    const pct = prog ? Math.min(100, Math.round(prog.percent * 100)) : 0;
    const isStarted = Boolean(prog && prog.percent > 0.01 && !prog.finished);

    return (
      <div
        key={item.id}
        className={`book-card ${dragId === item.id ? 'dragging' : ''} ${overId === item.id ? 'drag-over' : ''}`}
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
          onClick={() => onOpen(item)}
          style={{
            padding: 0,
            margin: 0,
            border: 'none',
            background: 'transparent',
            textAlign: 'left',
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
          }}
          aria-label={`Open ${item.title}`}
        >
          <div className="book-cover-wrap" data-liquid-surface="">
            <CoverImage item={item} />
            {isStarted && <div className="cover-ribbon" aria-hidden="true" />}
            {item.sourceKind === 'cloud' && (
              <div className="cover-badges">{formatCloudStatus(item)}</div>
            )}
            {pct > 0 && (
              <div className="cover-progress" aria-label={`${pct}% read`}>
                <span style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
          <div className="book-card-info">
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 2 }}>
              {item.importPending && <span className="badge badge-accent">Loading…</span>}
              {item.isDemo && <span className="badge badge-demo">Sample</span>}
              <span className="badge">{item.format === 'epub-fixed' ? 'Fixed' : item.format}</span>
              {item.isManga && <span className="badge badge-accent">Manga</span>}
              {item.isWebtoon && <span className="badge badge-accent">Strip</span>}
            </div>
            <div className="book-card-title">{item.title}</div>
            <div className="book-card-sub">
              {item.series !== item.title ? item.series : item.author || item.fileName}
            </div>
            <div className="book-card-foot">
              <span className="subtle" style={{ fontSize: '0.76rem' }}>
                {pct > 0 ? (prog?.finished ? 'Finished' : `${pct}%`) : item.importPending ? 'Adding…' : `${item.pageCount} pages`}
              </span>
            </div>
          </div>
        </button>
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '0 6px 6px',
            marginTop: '-4px',
          }}
        >
          <button
            type="button"
            className="btn btn-ghost"
            style={{ minHeight: 28, padding: '0 6px', fontSize: '0.76rem' }}
            onClick={(e) => {
              e.stopPropagation();
              onDetails(item);
            }}
            aria-label={`Info for ${item.title}`}
          >
            <Info size={13} /> Info
          </button>
        </div>
      </div>
    );
  };

  const renderListRow = (item: LibraryItem) => {
    const prog = progressMap.get(item.progressKey);
    const pct = prog ? Math.min(100, Math.round(prog.percent * 100)) : 0;
    return (
      <div
        key={item.id}
        className="list-row"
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
        <CoverImage item={item} />
        <button
          type="button"
          className="btn-ghost"
          onClick={() => onOpen(item)}
          style={{ background: 'transparent', border: 'none', textAlign: 'left', padding: 0, minWidth: 0 }}
        >
          <div style={{ fontWeight: 600, fontSize: '0.92rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {item.title}
          </div>
          <div className="muted" style={{ fontSize: '0.78rem', display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
            {item.isDemo && <span className="badge badge-demo">Sample</span>}
            <span className="badge">{item.format === 'epub-fixed' ? 'Fixed' : item.format}</span>
            {item.isManga && <span className="badge badge-accent">Manga</span>}
            {formatCloudStatus(item)}
          </div>
        </button>
        <div className="muted list-row-hide-sm" style={{ fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {item.series} {item.number ? `#${item.number}` : ''}
        </div>
        <div className="subtle list-row-hide-sm tabular" style={{ fontSize: '0.78rem' }}>
          {pct > 0 ? `${pct}%` : `${item.pageCount} pages`}
        </div>
        <button
          type="button"
          className="btn"
          style={{ minHeight: 32, padding: '0 10px', fontSize: '0.8rem' }}
          onClick={() => onDetails(item)}
        >
          Info
        </button>
      </div>
    );
  };

  const renderCollectionBlock = (list: LibraryItem[]) =>
    mode === 'list' ? (
      <div className="list-2d">{list.map(renderListRow)}</div>
    ) : (
      <div className={`grid-2d density-${density}`}>{list.map(renderCard)}</div>
    );

  // Shelf label headings in 2D view (D5!)
  if (showShelfHeadings && !groupBySeries) {
    const orderedShelves = sortShelves(shelves);
    const assigned = new Set<string>();
    const sections = orderedShelves.map((shelf) => {
      const shelfItems = items.filter((it) => {
        if (assigned.has(it.id)) return false;
        if (it.collectionIds.includes(shelf.id)) {
          assigned.add(it.id);
          return true;
        }
        return false;
      });
      return { shelf, items: shelfItems };
    });
    const unfiled = items.filter((it) => !assigned.has(it.id));

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
        {sections.map(({ shelf, items: shelfItems }) => (
          <section
            key={shelf.id}
            className={`series-group shelf-section-2d ${overShelfId === shelf.id ? 'drag-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (dragId) setOverShelfId(shelf.id);
            }}
            onDragLeave={() => {
              if (overShelfId === shelf.id) setOverShelfId(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const draggedItem = dragId ? itemById.get(dragId) : undefined;
              if (draggedItem && draggedItem.collectionIds[0] !== shelf.id) {
                onMoveToShelf(draggedItem, shelf.id);
              }
              setDragId(null);
              setOverId(null);
              setOverShelfId(null);
            }}
          >
            <div className="series-group-title">
              {editingShelfId === shelf.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renameDraft.trim()) onRenameShelf(shelf.id, renameDraft.trim());
                    setEditingShelfId(null);
                  }}
                  style={{ display: 'flex', gap: 6, alignItems: 'center', flex: 1 }}
                >
                  <input
                    className="input"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    aria-label="Rename shelf"
                    style={{ maxWidth: 260, minHeight: 32 }}
                  />
                  <button type="submit" className="btn btn-primary" style={{ minHeight: 32 }}>
                    Save
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ minHeight: 32 }}
                    onClick={() => setEditingShelfId(null)}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 600 }}>
                    {shelf.name}
                  </h2>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="tab-count">{shelfItems.length}</span>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ minHeight: 28, padding: '0 6px', fontSize: '0.76rem' }}
                      onClick={() => {
                        setEditingShelfId(shelf.id);
                        setRenameDraft(shelf.name);
                      }}
                      aria-label={`Rename shelf ${shelf.name}`}
                    >
                      <Pencil size={12} /> Rename
                    </button>
                  </div>
                </>
              )}
            </div>
            {shelfItems.length === 0 ? (
              <div className="subtle" style={{ fontSize: '0.82rem', padding: '6px 0' }}>
                No books on this shelf yet. Drag a book here or use &ldquo;Move to shelf&rdquo;.
              </div>
            ) : (
              renderCollectionBlock(shelfItems)
            )}
          </section>
        ))}

        {unfiled.length > 0 && (
          <section className="series-group">
            <div className="series-group-title">
              <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 600 }}>
                Not sure what these are
              </h2>
              <span className="tab-count">{unfiled.length}</span>
            </div>
            {renderCollectionBlock(unfiled)}
          </section>
        )}
      </div>
    );
  }

  if (!groupBySeries) {
    return renderCollectionBlock(items);
  }

  const groups = new Map<string, { label: string; items: LibraryItem[] }>();
  for (const item of items) {
    const existing = groups.get(item.seriesKey);
    if (existing) existing.items.push(item);
    else groups.set(item.seriesKey, { label: item.series || item.title, items: [item] });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {Array.from(groups.entries()).map(([key, group]) => (
        <section key={key} className="series-group">
          <h3 className="series-group-title">
            <span>{group.label}</span>
            <span className="tab-count">{group.items.length}</span>
          </h3>
          {renderCollectionBlock(group.items)}
        </section>
      ))}
    </div>
  );
};
