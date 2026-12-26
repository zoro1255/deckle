import { describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../config/appConfig';
import { getLargeCoverCacheStats } from '../core/coverCache';
import { computeFullContentHash } from '../core/freeUpSpace';

describe('Deckle v3 small cover cache & Free up space hashing', () => {
  it('stores small cover thumbnails by default (<= 240x360)', () => {
    expect(APP_CONFIG.thumbnailMaxWidth).toBeLessThanOrEqual(240);
    expect(APP_CONFIG.thumbnailMaxHeight).toBeLessThanOrEqual(360);
  });

  it('caps in-memory large cover cache at 8 entries', () => {
    const stats = getLargeCoverCacheStats();
    expect(stats.max).toBe(8);
  });

  it('hashes blobs identically by content and differs when a byte changes', async () => {
    const a = new Blob(['deckle-test-content-123']);
    const b = new Blob(['deckle-test-content-123']);
    const c = new Blob(['deckle-test-content-124']);
    const ha = await computeFullContentHash(a);
    const hb = await computeFullContentHash(b);
    const hc = await computeFullContentHash(c);
    expect(ha).toBe(hb);
    expect(ha).not.toBe(hc);
    expect(ha.length).toBe(64);
  });
});
