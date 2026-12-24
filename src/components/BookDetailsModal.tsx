import React, { useState } from 'react';
import { BookOpen, CloudDownload, Image, Trash2, X } from 'lucide-react';
import type {
  Collection,
  LibraryItem,
  LibrarySection,
  ReadingDirection,
  ReadingProgress,
} from '../types/library';
import { CoverImage } from './CoverImage';
import { resolveItemBlob, saveFileBlob } from '../core/storage';
import { openArchiveSession } from '../core/archiveService';
import { createThumbnailBlob, extractDominantColorFromBlob } from '../core/coverGenerator';

interface BookDetailsModalProps {
  item: LibraryItem;
  progress?: ReadingProgress;
  collections: Collection[];
  onSaveItem: (item: LibraryItem, updateSeriesDirection?: ReadingDirection) => void;
  onKeepOffline: (item: LibraryItem) => void;
  onRemoveOffline: (item: LibraryItem) => void;
  onDelete: (item: LibraryItem) => void;
  onRead: (item: LibraryItem) => void;
  onClose: () => void;
}

export const BookDetailsModal: React.FC<BookDetailsModalProps> = ({
  item,
  progress,
  collections,
  onSaveItem,
  onKeepOffline,
  onRemoveOffline,
  onDelete,
  onRead,
  onClose,
}) => {
  const [title, setTitle] = useState(item.title);
  const [series, setSeries] = useState(item.series);
  const [number, setNumber] = useState(item.number || '');
  const [author, setAuthor] = useState(item.author || '');
  const [summary, setSummary] = useState(item.summary || '');
  const [section, setSection] = useState<LibrarySection>(item.section);
  const [shelfId, setShelfId] = useState<string>(item.collectionIds[0] || '');
  const [isManga, setIsManga] = useState(item.isManga);
  const [isWebtoon, setIsWebtoon] = useState(item.isWebtoon);
  const [direction, setDirection] = useState<ReadingDirection>(item.defaultDirection);
  const [collectionIds, setCollectionIds] = useState<string[]>(item.collectionIds);
  const [tagsText, setTagsText] = useState(item.tags.join(', '));
  const [coverPageIndex, setCoverPageIndex] = useState(item.coverPageIndex);
  const [pickingCover, setPickingCover] = useState(false);

  const isArchive =
    item.format === 'cbz' || item.format === 'cbr' || item.format === 'cb7' || item.format === 'cbt';

  const handleApplyCoverPage = async (pageIdx: number) => {
    setPickingCover(true);
    try {
      const blob = await resolveItemBlob(item);
      if (!blob) throw new Error('Save this book on your device first to change its cover.');
      const sess = await openArchiveSession({
        kind: 'blob',
        blob,
        fileName: item.fileName,
        format: item.format,
      });
      try {
        const clamped = Math.max(0, Math.min(sess.pageCount - 1, pageIdx));
        const page = await sess.getPageBlob(clamped);
        const thumb = (await createThumbnailBlob(page.blob, 360, 540)) ?? page.blob;
        const dom = await extractDominantColorFromBlob(thumb);
        const coverKey = item.coverBlobKey || `cover-${item.id}`;
        await saveFileBlob(coverKey, thumb, true);
        setCoverPageIndex(clamped);
        onSaveItem({
          ...item,
          coverBlobKey: coverKey,
          coverPageIndex: clamped,
          spineColor: dom || item.spineColor,
          hasCover: true,
        });
      } finally {
        await sess.close();
      }
    } finally {
      setPickingCover(false);
    }
  };

  const handleSave = () => {
    onSaveItem(
      {
        ...item,
        title: title.trim() || item.title,
        series: series.trim() || item.series,
        number: number.trim() || undefined,
        author: author.trim() || undefined,
        summary: summary.trim() || undefined,
        section,
        sectionManualOverride: section !== item.section ? true : item.sectionManualOverride,
        isManga,
        isWebtoon,
        defaultDirection: direction,
        collectionIds: shelfId
          ? [shelfId, ...collectionIds.filter((id) => id !== shelfId)]
          : collectionIds,
        tags: tagsText.split(',').map((t) => t.trim()).filter(Boolean),
        coverPageIndex,
      },
      direction,
    );
    onClose();
  };

  const pct = progress ? Math.round(progress.percent * 100) : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Info for ${item.title}`}>
        <div className="modal-header">
          <h2>Book info</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <div className="book-cover-wrap" style={{ width: 112, borderRadius: 4, flexShrink: 0, border: '1px solid var(--border)' }}>
              <CoverImage item={item} />
            </div>
            <div style={{ flex: 1, minWidth: 200, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {item.isDemo && <span className="badge badge-demo">Sample</span>}
                <span className="badge">{item.format === 'epub-fixed' ? 'Fixed book' : item.format}</span>
                <span className="badge">{item.pageCount} pages</span>
                <span className="badge">{pct}% read</span>
              </div>
              <div className="notice-box" style={{ fontSize: '0.8rem' }}>
                {item.detectionReason}
                {item.isHeuristic && !item.sectionManualOverride && (
                  <span> (This was our best guess — change the group below if needed.)</span>
                )}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button type="button" className="btn btn-primary" onClick={() => onRead(item)}>
                  <BookOpen size={15} /> Open
                </button>
                {item.sourceKind === 'cloud' && item.offlineState !== 'available-offline' && (
                  <button type="button" className="btn" onClick={() => onKeepOffline(item)}>
                    <CloudDownload size={15} /> Save on this device
                  </button>
                )}
                {item.sourceKind === 'cloud' && item.offlineState === 'available-offline' && (
                  <button type="button" className="btn" onClick={() => onRemoveOffline(item)}>
                    Remove the downloaded copy to free up space
                  </button>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
            <div className="field">
              <label>Title</label>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="field">
              <label>Series</label>
              <input className="input" value={series} onChange={(e) => setSeries(e.target.value)} />
            </div>
            <div className="field">
              <label>Issue or volume number</label>
              <input className="input" value={number} onChange={(e) => setNumber(e.target.value)} />
            </div>
            <div className="field">
              <label>Author</label>
              <input className="input" value={author} onChange={(e) => setAuthor(e.target.value)} />
            </div>
            <div className="field">
              <label>Move to shelf</label>
              <select
                className="select"
                aria-label="Move to shelf"
                value={shelfId}
                onChange={(e) => {
                  const id = e.target.value;
                  setShelfId(id);
                  const target = collections.find((c) => c.id === id);
                  if (target?.systemKind === 'manga') {
                    setSection('comics');
                    setIsManga(true);
                  } else if (target?.systemKind === 'comics') {
                    setSection('comics');
                    setIsManga(false);
                  } else if (target?.systemKind === 'books') {
                    setSection('books');
                  } else if (target?.systemKind === 'documents') {
                    setSection('documents');
                  }
                }}
              >
                <option value="">No shelf (Not sure)</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Shelf type</label>
              <select className="select" value={section} onChange={(e) => setSection(e.target.value as LibrarySection)}>
                <option value="comics">Comics</option>
                <option value="books">Books</option>
                <option value="documents">Documents</option>
                <option value="needs_review">Not sure what these are</option>
              </select>
            </div>
            <div className="field">
              <label>Reading direction</label>
              <select
                className="select"
                value={direction}
                onChange={(e) => setDirection(e.target.value as ReadingDirection)}
              >
                <option value="ltr">Left to right</option>
                <option value="rtl">Right to left (manga style)</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label className="check-row">
              <div className="check-row-text">
                <strong>Show in Manga filter</strong>
                <span>Groups this book when you pick Manga under Comics.</span>
              </div>
              <input type="checkbox" checked={isManga} onChange={(e) => setIsManga(e.target.checked)} />
            </label>
            <label className="check-row">
              <div className="check-row-text">
                <strong>Show in Long strip filter</strong>
                <span>Opens tall scrolling comics as a single vertical strip.</span>
              </div>
              <input type="checkbox" checked={isWebtoon} onChange={(e) => setIsWebtoon(e.target.checked)} />
            </label>
          </div>

          <div className="field">
            <label>Notes</label>
            <textarea className="textarea" rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>

          <div className="field">
            <label>Labels (separated by commas)</label>
            <input className="input" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="favorites, weekend" />
          </div>

          {collections.length > 0 && (
            <div className="field">
              <label>Lists</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {collections.map((c) => {
                  const active = collectionIds.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`btn ${active ? 'btn-primary' : ''}`}
                      style={{ minHeight: 32, fontSize: '0.82rem' }}
                      onClick={() =>
                        setCollectionIds((prev) =>
                          prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                        )
                      }
                    >
                      {c.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {isArchive && item.offlineState === 'available-offline' && (
            <div className="field">
              <label>Pick a different cover page (1 to {item.pageCount})</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="number"
                  className="input"
                  min={1}
                  max={item.pageCount}
                  value={coverPageIndex + 1}
                  onChange={(e) => setCoverPageIndex(Math.max(0, Number(e.target.value) - 1))}
                  style={{ width: 100 }}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={pickingCover}
                  onClick={() => void handleApplyCoverPage(coverPageIndex)}
                >
                  <Image size={15} /> {pickingCover ? 'Updating…' : 'Use this page'}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              onDelete(item);
              onClose();
            }}
          >
            <Trash2 size={15} /> Delete
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSave}>
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
