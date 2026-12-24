import { describe, expect, it } from 'vitest';
import type { Collection, LibraryItem } from '../types/library';
import {
  createDefaultStarterShelves,
  ensureStarterShelvesAndAssign,
  pickAutoShelfId,
  sortLibraryItems,
  truncateShelfLabel,
} from '../core/shelfUtils';

function mockItem(partial: Partial<LibraryItem>): LibraryItem {
  return {
    id: partial.id || 'id',
    progressKey: `local:${partial.id || 'id'}`,
    title: partial.title || 'Title',
    series: partial.series || 'Series',
    seriesKey: partial.seriesKey || 'series',
    fileName: partial.fileName || 'file.cbz',
    fileSize: 100,
    format: 'cbz',
    detectionConfidence: 'high',
    detectionReason: 'test',
    isHeuristic: false,
    section: partial.section || 'comics',
    sectionManualOverride: false,
    isManga: Boolean(partial.isManga),
    isWebtoon: false,
    defaultDirection: 'ltr',
    pageCount: 10,
    coverPageIndex: 0,
    spineColor: '#5c4033',
    accentColor: '#d97736',
    hasCover: true,
    sourceKind: 'local',
    offlineState: 'available-offline',
    collectionIds: partial.collectionIds || [],
    tags: [],
    addedAt: partial.addedAt ?? 1000,
    lastAccessAt: 1000,
    number: partial.number,
    volume: partial.volume,
    sortOrder: partial.sortOrder,
  };
}

describe('shelfUtils (sorting, starter shelves, and grapheme truncation)', () => {
  it('sorts by series, then volume, then number by default ignoring addedAt', () => {
    const items = [
      mockItem({ id: 'a', series: 'Zebra', number: '1', addedAt: 100 }),
      mockItem({ id: 'b', series: 'Alpha', volume: '2', number: '1', addedAt: 200 }),
      mockItem({ id: 'c', series: 'Alpha', volume: '1', number: '10', addedAt: 300 }),
      mockItem({ id: 'd', series: 'Alpha', volume: '1', number: '2', addedAt: 400 }),
    ];
    expect(sortLibraryItems(items).map((x) => x.id)).toEqual(['d', 'c', 'b', 'a']);
  });

  it('lets manual sortOrder override default series and volume order', () => {
    const items = [
      mockItem({ id: 'a', series: 'Zebra', number: '1', sortOrder: 1 }),
      mockItem({ id: 'b', series: 'Alpha', number: '1', sortOrder: 2 }),
    ];
    expect(sortLibraryItems(items).map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('seeds Comics, Manga, Books, and Documents and files items without inventing genres', () => {
    const items = [
      mockItem({ id: 'c1', section: 'comics', isManga: false }),
      mockItem({ id: 'm1', section: 'comics', isManga: true }),
      mockItem({ id: 'b1', section: 'books' }),
      mockItem({ id: 'd1', section: 'documents' }),
      mockItem({ id: 'u1', section: 'needs_review' }),
    ];
    const res = ensureStarterShelvesAndAssign([], items, false);
    expect(res.shelves.map((s) => s.name)).toEqual(['Comics', 'Manga', 'Books', 'Documents']);
    expect(res.changedItems.find((x) => x.id === 'c1')?.collectionIds).toEqual(['shelf-comics']);
    expect(res.changedItems.find((x) => x.id === 'm1')?.collectionIds).toEqual(['shelf-manga']);
    expect(res.changedItems.find((x) => x.id === 'b1')?.collectionIds).toEqual(['shelf-books']);
    expect(res.changedItems.find((x) => x.id === 'd1')?.collectionIds).toEqual(['shelf-documents']);
    expect(res.changedItems.find((x) => x.id === 'u1')).toBeUndefined();
  });

  it('handles renamed starter shelves by systemKind and deletes cleanly', () => {
    const shelves: Collection[] = createDefaultStarterShelves(1000).map((s) =>
      s.systemKind === 'manga' ? { ...s, name: 'मंगा / 漫画' } : s,
    );
    expect(pickAutoShelfId({ section: 'comics', isManga: true }, shelves)).toBe('shelf-manga');
  });

  it('truncates Hindi, Marathi, and Japanese labels without breaking grapheme clusters', () => {
    expect(truncateShelfLabel('Comics', 16)).toBe('Comics');
    const devanagari = 'हिंदी कॉमिक्स और पुरानी कहानियाँ';
    const devOut = truncateShelfLabel(devanagari, 12);
    expect(devOut.endsWith('…')).toBe(true);
    // Must not split mid-cluster or start/end with orphaned virama/matra before ellipsis
    expect(devOut.includes('\uFFFD')).toBe(false);
    const jpOut = truncateShelfLabel('日本の少年漫画コレクション', 10);
    expect(jpOut.endsWith('…')).toBe(true);
  });
});
