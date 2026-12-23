import { describe, expect, it } from 'vitest';
import { isJunkArchiveEntry, naturalSortPaths } from '../core/formatDetection';

describe('naturalSortPaths', () => {
  it('orders page2 before page10 and handles nested folders', () => {
    const input = ['page10.jpg', 'page2.jpg', 'page1.jpg', 'page100.jpg', 'page20.jpg'];
    expect(naturalSortPaths(input)).toEqual([
      'page1.jpg',
      'page2.jpg',
      'page10.jpg',
      'page20.jpg',
      'page100.jpg',
    ]);
  });

  it('orders chapters naturally', () => {
    const input = ['ch10/p1.png', 'ch2/p10.png', 'ch2/p2.png', 'ch1/p1.png'];
    expect(naturalSortPaths(input)).toEqual([
      'ch1/p1.png',
      'ch2/p2.png',
      'ch2/p10.png',
      'ch10/p1.png',
    ]);
  });
});

describe('isJunkArchiveEntry', () => {
  it('ignores OS junk files and metadata folders', () => {
    expect(isJunkArchiveEntry('Thumbs.db')).toBe(true);
    expect(isJunkArchiveEntry('sub/Thumbs.db')).toBe(true);
    expect(isJunkArchiveEntry('__MACOSX/._page1.jpg')).toBe(true);
    expect(isJunkArchiveEntry('.DS_Store')).toBe(true);
    expect(isJunkArchiveEntry('._cover.png')).toBe(true);
    expect(isJunkArchiveEntry('ComicInfo.xml')).toBe(true);
    expect(isJunkArchiveEntry('pages/')).toBe(true);
    expect(isJunkArchiveEntry('pages/page001.jpg')).toBe(false);
  });
});
