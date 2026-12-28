import { describe, expect, it } from 'vitest';
import type { LibraryItem, ReadingProgress } from '../types/library';
import {
  backfillSourceFoldersFromDirHandles,
  buildFolderLocation,
  extractFolderFromRelativePath,
  filterFoldersByQuery,
  findVolumeIndexByNumber,
  formatSourceFolder,
  getAccordionWindow,
  getUniqueFolders,
  getVolumeReadState,
  groupItemsByFolder,
  matchesLibrarySearch,
  parseVolumeNumber,
  sortSeriesVolumes,
} from '../core/librarySearch';

function makeItem(partial: Partial<LibraryItem>): LibraryItem {
  return {
    id: partial.id ?? 'i1',
    progressKey: partial.progressKey ?? 'local:i1',
    title: partial.title ?? 'Book One',
    series: partial.series ?? 'Test Series',
    seriesKey: partial.seriesKey ?? 'test-series',
    fileName: partial.fileName ?? 'book-01.cbz',
    fileSize: 1024,
    format: 'cbz',
    detectionConfidence: 'high',
    detectionReason: 'test',
    isHeuristic: false,
    section: 'comics',
    sectionManualOverride: false,
    isManga: false,
    isWebtoon: false,
    defaultDirection: 'ltr',
    pageCount: 20,
    coverPageIndex: 0,
    spineColor: '#10261d',
    accentColor: '#c7a9f2',
    hasCover: true,
    sourceKind: 'local',
    offlineState: 'available-offline',
    collectionIds: [],
    tags: [],
    addedAt: 0,
    lastAccessAt: 0,
    ...partial,
  };
}

describe('Search (English, Hindi, Marathi, Japanese, folder & volume)', () => {
  it('matches title, series, volume number, author, file name, and folder', () => {
    const it1 = makeItem({
      title: 'Sky Harbor',
      series: 'Coastal Tales',
      volume: '12',
      number: '12',
      author: 'A. Rao',
      fileName: 'coastal_12.cbz',
      sourceFolder: 'Manga/Coastal',
    });
    expect(matchesLibrarySearch(it1, 'sky')).toBe(true);
    expect(matchesLibrarySearch(it1, 'coastal 12')).toBe(true);
    expect(matchesLibrarySearch(it1, 'rao')).toBe(true);
    expect(matchesLibrarySearch(it1, 'coastal_12')).toBe(true);
    expect(matchesLibrarySearch(it1, 'manga/coastal')).toBe(true);
    expect(matchesLibrarySearch(it1, 'missing-term')).toBe(false);
  });

  it('supports Hindi, Marathi, and Japanese queries cleanly', () => {
    const hi = makeItem({ title: 'मायाजाल', series: 'हिंदी कॉमिक्स', sourceFolder: 'संग्रह/हिंदी' });
    const mr = makeItem({ title: 'गडद रात्र', series: 'मराठी कथा', sourceFolder: 'पुस्तके/मराठी' });
    const ja = makeItem({ title: '星の旅人', series: '宇宙漫画', sourceFolder: '漫画/SF' });

    expect(matchesLibrarySearch(hi, 'मायाजाल')).toBe(true);
    expect(matchesLibrarySearch(hi, 'संग्रह')).toBe(true);
    expect(matchesLibrarySearch(mr, 'मराठी')).toBe(true);
    expect(matchesLibrarySearch(ja, '星の旅人')).toBe(true);
    expect(matchesLibrarySearch(ja, '漫画/sf')).toBe(true);
  });
});

describe('Series volume sorting, jump parsing & 7-volume accordion window', () => {
  it('sorts volumes numerically (2 before 10)', () => {
    const vols = [
      makeItem({ id: 'a', volume: '10', title: 'V10' }),
      makeItem({ id: 'b', volume: '2', title: 'V2' }),
      makeItem({ id: 'c', volume: '1', title: 'V1' }),
      makeItem({ id: 'd', volume: '2.5', title: 'V2.5' }),
    ];
    expect(sortSeriesVolumes(vols).map((v) => v.volume)).toEqual(['1', '2', '2.5', '10']);
  });

  it('parses and jumps to exact volume numbers', () => {
    expect(parseVolumeNumber('12')).toBe(12);
    expect(parseVolumeNumber('Vol. 4')).toBe(4);
    expect(parseVolumeNumber('#7.5')).toBe(7.5);
    expect(parseVolumeNumber('abc')).toBeNull();

    const sorted = sortSeriesVolumes([
      makeItem({ id: '1', volume: '1' }),
      makeItem({ id: '2', volume: '5' }),
      makeItem({ id: '3', volume: '12' }),
    ]);
    expect(findVolumeIndexByNumber(sorted, 5)).toBe(1);
    expect(findVolumeIndexByNumber(sorted, 12)).toBe(2);
    expect(findVolumeIndexByNumber(sorted, 99)).toBe(-1);
  });

  it('keeps the accordion window around 7 volumes centered on selection', () => {
    expect(getAccordionWindow(5, 2, 7)).toEqual({ start: 0, end: 5 });
    expect(getAccordionWindow(100, 0, 7)).toEqual({ start: 0, end: 7 });
    expect(getAccordionWindow(100, 50, 7)).toEqual({ start: 47, end: 54 });
    expect(getAccordionWindow(100, 99, 7)).toEqual({ start: 93, end: 100 });
  });

  it('classifies unread / reading / read states accurately', () => {
    const base: ReadingProgress = {
      progressKey: 'local:1',
      itemId: '1',
      pageIndex: 0,
      totalPages: 10,
      scrollOffsetRatio: 0,
      zoom: 1,
      percent: 0,
      updatedAt: 0,
      finished: false,
    };
    expect(getVolumeReadState(undefined)).toBe('unread');
    expect(getVolumeReadState(base)).toBe('unread');
    expect(getVolumeReadState({ ...base, percent: 0.4, pageIndex: 3 })).toBe('reading');
    expect(getVolumeReadState({ ...base, percent: 1, finished: true })).toBe('read');
  });
});

describe('Source folder tracking & honest fallbacks', () => {
  it('extracts folder paths cleanly and never guesses single-file folders', () => {
    expect(extractFolderFromRelativePath('Manga/Naruto/vol-01.cbz')).toBe('Manga/Naruto');
    expect(buildFolderLocation('Comics', 'DC/Batman/01.cbz')).toEqual({
      sourceFolder: 'Comics/DC/Batman',
      sourceRelativePath: 'Comics/DC/Batman/01.cbz',
    });

    expect(formatSourceFolder(makeItem({ sourceFolder: 'Manga/Naruto', sourceFolderStatus: 'recorded' }))).toBe('Manga/Naruto');
    expect(formatSourceFolder(makeItem({ sourceFolderStatus: 'not-shared-by-browser' }))).toBe('Folder not shared by the browser');
    expect(formatSourceFolder(makeItem({ sourceKind: 'cloud', cloudRef: { providerId: 'google-drive', accountId: 'a', fileId: 'f', folderName: 'My Drive/Comics' } }))).toBe('My Drive/Comics');
    expect(formatSourceFolder(makeItem({ isDemo: true, sourceFolderStatus: 'sample' }))).toBe('Sample book');
    expect(formatSourceFolder(makeItem({}))).toBe('Folder not recorded');

    const folders = getUniqueFolders([
      makeItem({ sourceFolder: 'Manga/Naruto' }),
      makeItem({ sourceFolder: 'Books/Essays' }),
      makeItem({ sourceFolderStatus: 'not-shared-by-browser' }),
      makeItem({ isDemo: true }),
    ]);
    expect(folders).toEqual(['Books/Essays', 'Manga/Naruto']);
  });

  it('groups by folder and searches strictly by folder name (e.g. secret wars)', () => {
    const sw1 = makeItem({ id: 'sw1', title: 'Issue 1', sourceFolder: 'Comics/Secret Wars', sourceFolderStatus: 'recorded' });
    const sw2 = makeItem({ id: 'sw2', title: 'Issue 2', sourceFolder: 'Comics/Secret Wars', sourceFolderStatus: 'recorded' });
    const other = makeItem({ id: 'o1', title: 'Secret Wars Notes', sourceFolder: 'Books/Essays', sourceFolderStatus: 'recorded' });
    const unrec = makeItem({ id: 'u1', title: 'Older Book' });

    const groups = groupItemsByFolder([other, sw2, unrec, sw1]);
    expect(groups.map((g) => g.leafName)).toEqual(['Essays', 'Secret Wars', 'Folder not recorded']);

    const hits = filterFoldersByQuery(groups, 'secret wars');
    expect(hits).toHaveLength(1);
    expect(hits[0].folderPath).toBe('Comics/Secret Wars');
    expect(hits[0].items.map((i) => i.id).sort()).toEqual(['sw1', 'sw2']);
  });

  it('auto-recovers folders for older linked/relativePath/cloud books without guessing', () => {
    const linkedSub = makeItem({
      id: 'l1',
      dirHandleKey: 'dir-1',
      relativePath: 'Secret Wars/issue-01.cbz',
      sourceKind: 'linked-handle',
      sourceFolder: undefined,
    });
    const linkedRoot = makeItem({
      id: 'l2',
      dirHandleKey: 'dir-2',
      relativePath: 'issue-02.cbz',
      sourceKind: 'linked-handle',
      sourceFolder: undefined,
    });
    const relOnly = makeItem({
      id: 'l3',
      relativePath: 'Manga/One Piece/vol-01.cbz',
      sourceKind: 'linked-handle',
      sourceFolder: undefined,
    });
    const trulyOld = makeItem({
      id: 'old',
      sourceKind: 'local',
      sourceFolder: undefined,
      relativePath: undefined,
    });
    const cloudBook = makeItem({
      id: 'c1',
      sourceKind: 'cloud',
      sourceFolder: undefined,
      cloudRef: { providerId: 'google-drive', accountId: 'a', fileId: 'f', remotePath: 'My Drive/Comics' },
    });

    // formatSourceFolder immediately derives from relativePath even before backfill saves
    expect(formatSourceFolder(relOnly)).toBe('Manga/One Piece');

    const dirNames = new Map([
      ['dir-1', 'Comics'],
      ['dir-2', 'Secret Wars'],
    ]);
    const res = backfillSourceFoldersFromDirHandles(
      [linkedSub, linkedRoot, relOnly, trulyOld, cloudBook],
      dirNames,
    );
    expect(res.items[0].sourceFolder).toBe('Comics/Secret Wars');
    expect(res.items[0].sourceFolderStatus).toBe('recorded');
    expect(res.items[1].sourceFolder).toBe('Secret Wars');
    expect(res.items[1].sourceFolderStatus).toBe('recorded');
    expect(res.items[2].sourceFolder).toBe('Manga/One Piece');
    expect(res.items[3].sourceFolder).toBeUndefined();
    expect(formatSourceFolder(res.items[3])).toBe('Folder not recorded');
    expect(res.items[4].sourceFolder).toBe('My Drive/Comics');
    expect(res.items[4].sourceFolderStatus).toBe('cloud');
    expect(res.changedItems).toHaveLength(4);
  });
});
