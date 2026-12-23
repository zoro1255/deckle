import { describe, expect, it } from 'vitest';
import { hasRemoteFileChanged, makeCloudProgressKey } from '../cloud/cloudSync';
import {
  buildBackupPayload,
  computeUpdatedStats,
  validateAndParseBackup,
} from '../core/storage';
import { DEFAULT_SETTINGS, DEFAULT_STATS, type LibraryItem, type ReadingProgress } from '../types/library';

const sampleItem: LibraryItem = {
  id: 'cloud-gd-1',
  progressKey: makeCloudProgressKey('google-drive', 'file-abc'),
  title: 'Cloud Sample',
  series: 'Cloud Series',
  seriesKey: 'cloud-series',
  fileName: 'sample.cbz',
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
  pageCount: 10,
  coverPageIndex: 0,
  spineColor: '#445566',
  accentColor: '#ddeeff',
  hasCover: false,
  sourceKind: 'cloud',
  offlineState: 'cloud-only',
  blobStorage: 'none',
  cloudRef: {
    providerId: 'google-drive',
    accountId: 'google-drive:test@example.com:readonly',
    fileId: 'file-abc',
    modifiedTime: '2026-01-01T00:00:00Z',
    checksum: 'md5-v1',
  },
  collectionIds: [],
  tags: [],
  addedAt: 1,
  lastAccessAt: 1,
};

describe('cloud progress key and remote change detection', () => {
  it('keys cloud progress stably by provider + fileId', () => {
    expect(makeCloudProgressKey('google-drive', 'abc123')).toBe('cloud:google-drive:abc123');
  });

  it('detects when a remote file modified time or checksum changed', () => {
    const progress: ReadingProgress = {
      progressKey: sampleItem.progressKey,
      itemId: sampleItem.id,
      pageIndex: 4,
      totalPages: 10,
      scrollOffsetRatio: 0,
      zoom: 1,
      percent: 0.5,
      updatedAt: 100,
      finished: false,
      remoteModifiedTime: '2026-01-01T00:00:00Z',
      remoteChecksum: 'md5-v1',
    };
    expect(hasRemoteFileChanged(sampleItem, progress)).toBe(false);
    expect(
      hasRemoteFileChanged(sampleItem, progress, {
        id: 'file-abc',
        name: 'sample.cbz',
        mimeType: 'application/zip',
        isFolder: false,
        providerId: 'google-drive',
        accountId: sampleItem.cloudRef!.accountId,
        checksum: 'md5-v2',
      }),
    ).toBe(true);
  });
});

describe('reading stats & streaks', () => {
  it('increments streak on consecutive days and resets after gap', () => {
    const day1 = new Date('2026-05-01T10:00:00').getTime();
    const day2 = new Date('2026-05-02T10:00:00').getTime();
    const day5 = new Date('2026-05-05T10:00:00').getTime();

    const s1 = computeUpdatedStats(DEFAULT_STATS, 60000, 12, day1);
    expect(s1.currentStreakDays).toBe(1);
    const s2 = computeUpdatedStats(s1, 30000, 5, day2);
    expect(s2.currentStreakDays).toBe(2);
    expect(s2.longestStreakDays).toBe(2);
    expect(s2.totalPagesRead).toBe(17);
    const s5 = computeUpdatedStats(s2, 10000, 2, day5);
    expect(s5.currentStreakDays).toBe(1);
    expect(s5.longestStreakDays).toBe(2);
  });
});

describe('backup export/import integrity', () => {
  it('round-trips index & progress and never includes OAuth tokens', () => {
    const payload = buildBackupPayload({
      items: [sampleItem],
      progress: [
        {
          progressKey: sampleItem.progressKey,
          itemId: sampleItem.id,
          pageIndex: 3,
          totalPages: 10,
          scrollOffsetRatio: 0,
          zoom: 1,
          percent: 0.4,
          updatedAt: 500,
          finished: false,
        },
      ],
      bookmarks: [],
      collections: [],
      seriesOverrides: [],
      watchedFolders: [],
      stats: DEFAULT_STATS,
      settings: DEFAULT_SETTINGS,
    });
    const json = JSON.stringify(payload);
    expect(json).not.toMatch(/access_token|refresh_token|ya29\./i);
    const restored = validateAndParseBackup(json);
    expect(restored.items).toHaveLength(1);
    expect(restored.progress[0].pageIndex).toBe(3);
  });

  it('rejects corrupt or wrong-format backups', () => {
    expect(() => validateAndParseBackup('not json')).toThrow();
    expect(() => validateAndParseBackup(JSON.stringify({ formatId: 'other', version: 1 }))).toThrow();
    expect(() => validateAndParseBackup(JSON.stringify({ formatId: 'deckle-backup', version: 99 }))).toThrow();
  });
});
