import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const FIXTURES = path.resolve(process.cwd(), 'test-fixtures');
const SHOT_DIR = 'C:/Users/User/.gemini/antigravity/brain/d7a5cfe3-a6cc-4a4f-a840-c57c0a1445d9/screenshots';
fs.mkdirSync(SHOT_DIR, { recursive: true });

function trackErrorsAndGlb(page: Page, errors: string[], glbRequests: string[]) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('request', (req) => {
    if (req.url().includes('reader-bookshelf.glb')) glbRequests.push(req.url());
  });
}

async function clearDb(page: Page) {
  await page.goto('/', { waitUntil: 'load' });
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('panelshelf-db');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('button', { timeout: 15000 });
}

async function seedSyntheticBooks(page: Page, count: number, withSmallCovers = true) {
  return page.evaluate(async ({ total, makeCovers }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('panelshelf-db', 3);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    const beforeEst = navigator.storage?.estimate ? await navigator.storage.estimate() : { usage: 0 };

    // Generate one tiny valid webp cover blob per distinct color (~1.5 KB each, matches small stored cover budget)
    const sampleBlobs: Blob[] = [];
    if (makeCovers) {
      const palette = ['#8c3b2f', '#2f5d62', '#4a4e69', '#6f5e3e', '#2b4570', '#475941'];
      for (let i = 0; i < palette.length; i++) {
        const c = document.createElement('canvas');
        c.width = 160;
        c.height = 240;
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = palette[i];
        ctx.fillRect(0, 0, 160, 240);
        ctx.fillStyle = '#ede9dd';
        ctx.font = 'bold 20px sans-serif';
        ctx.fillText(`VOL ${i + 1}`, 24, 120);
        const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/webp', 0.72));
        sampleBlobs.push(blob);
      }
    }

    const palette = ['#8c3b2f', '#2f5d62', '#4a4e69', '#6f5e3e', '#2b4570', '#475941'];
    const tx = db.transaction(['items', 'blobs'], 'readwrite');
    const itemsStore = tx.objectStore('items');
    const blobsStore = tx.objectStore('blobs');
    const now = Date.now();
    itemsStore.clear();

    for (let i = 0; i < total; i++) {
      const id = `syn-${i + 1}`;
      const colId = i < Math.ceil(total * 0.7) ? 'shelf-comics' : 'shelf-books';
      const coverKey = makeCovers ? `cover-${id}` : undefined;
      if (makeCovers && coverKey) {
        const b = sampleBlobs[i % sampleBlobs.length];
        blobsStore.put({ key: coverKey, blob: b, size: b.size, updatedAt: now });
      }
      const isLastSearch = i === total - 1;
      itemsStore.put({
        id,
        progressKey: `local:${id}`,
        title: isLastSearch ? 'Zebra Beacon Final Volume' : `Atlas Issue #${i + 1}`,
        series: isLastSearch ? 'Zebra Beacon' : colId === 'shelf-comics' ? 'Atlas' : 'Field Notes',
        seriesKey: isLastSearch ? 'zebra-beacon' : colId === 'shelf-comics' ? 'atlas' : 'field-notes',
        number: String(i + 1),
        volume: String(Math.floor(i / 6) + 1),
        fileName: `atlas-${i + 1}.cbz`,
        fileSize: 12 * 1024 * 1024,
        format: colId === 'shelf-comics' ? 'cbz' : 'epub',
        detectionConfidence: 'high',
        detectionReason: 'Synthetic scale test item',
        isHeuristic: false,
        section: colId === 'shelf-comics' ? 'comics' : 'books',
        sectionManualOverride: false,
        isManga: false,
        isWebtoon: false,
        defaultDirection: 'ltr',
        pageCount: 24 + ((i * 37) % 360),
        coverPageIndex: 0,
        coverBlobKey: coverKey,
        coverAspectRatio: 0.66 + (i % 5) * 0.025,
        spineColor: palette[i % palette.length],
        accentColor: '#ede9dd',
        hasCover: Boolean(coverKey),
        sourceKind: 'linked-handle',
        offlineState: 'available-offline',
        blobStorage: 'fs-handle',
        fsHandleKey: `missing-fsh-${id}`,
        collectionIds: [colId],
        tags: [],
        addedAt: now + i,
        lastAccessAt: now + i,
      });
    }

    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const afterEst = navigator.storage?.estimate ? await navigator.storage.estimate() : { usage: 0 };
    db.close();
    return { beforeBytes: beforeEst.usage ?? 0, afterBytes: afterEst.usage ?? 0 };
  }, { total: count, makeCovers: withSmallCovers });
}

test.describe('Deckle v0.3.0 UI, 3D, No-Copy & Scale Verification', () => {
  test('Desktop: Home hero, lighting tiers (High/Med/Low), Series, Settings a11y, zero GLB requests', async ({ browser }) => {
    test.setTimeout(180000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    const glbRequests: string[] = [];
    trackErrorsAndGlb(page, errors, glbRequests);

    await clearDb(page);
    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.shelf3d-canvas', { timeout: 20000 });
    await page.waitForTimeout(1000);

    // Zero reader-bookshelf.glb requests when absent
    expect(glbRequests).toEqual([]);

    // Hero shows "Start reading" for unopened book + shorter height so shelf is visible above fold!
    const heroBox = await page.locator('.parallax-hero').boundingBox();
    const shelfBox = await page.locator('.shelf3d-wrap').boundingBox();
    expect(heroBox!.height).toBeLessThan(210);
    expect(shelfBox!.y).toBeLessThan(500);
    await expect(page.locator('.parallax-hero')).toContainText('Start reading');

    // Verify title is NOT behind cover (parallax-bg-title removed)
    await expect(page.locator('.parallax-bg-title')).toHaveCount(0);

    // Test High quality (all effects: N8AO + GodRays + beams + dust)
    await page.locator('.top-nav').getByRole('button', { name: 'Settings' }).click();
    await page.waitForSelector('[role="dialog"][aria-label="Settings"]');

    // @fixing-accessibility: focus inside dialog, Tab wraps inside, Shift+Tab wraps, Escape closes & restores focus
    const focusedTag = await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null);
    expect(focusedTag).toBe(true);
    await page.keyboard.press('Shift+Tab');
    const stillInsideShift = await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null);
    expect(stillInsideShift).toBe(true);
    await page.keyboard.press('Tab');
    const stillInsideTab = await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null);
    expect(stillInsideTab).toBe(true);

    // Select High quality
    await page.locator('.settings-section select', { hasText: 'Automatic' }).selectOption('high');
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-desktop-settings.png') });
    // Close via Escape!
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"][aria-label="Settings"]')).toHaveCount(0);
    await page.waitForTimeout(1400);
    expect(await page.locator('.shelf3d-canvas').getAttribute('data-quality')).toBe('high');
    expect(await page.locator('.shelf3d-canvas').getAttribute('data-out-of-bounds')).toBe('0');
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-desktop-home.png') });

    // Close via backdrop click check + switch to Medium & capture
    await page.locator('.top-nav').getByRole('button', { name: 'Settings' }).click();
    await page.waitForSelector('[role="dialog"][aria-label="Settings"]');
    await page.locator('.settings-section select', { hasText: 'Automatic' }).selectOption('medium');
    await page.mouse.click(20, 20);
    await expect(page.locator('[role="dialog"][aria-label="Settings"]')).toHaveCount(0);
    await page.waitForTimeout(900);
    expect(await page.locator('.shelf3d-canvas').getAttribute('data-quality')).toBe('medium');
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-desktop-home-med.png') });

    // Switch to Low & capture
    await page.locator('.top-nav').getByRole('button', { name: 'Settings' }).click();
    await page.locator('.settings-section select', { hasText: 'Automatic' }).selectOption('low');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    expect(await page.locator('.shelf3d-canvas').getAttribute('data-quality')).toBe('low');
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-desktop-home-low.png') });

    // Series: 1-volume simple card screenshot
    await page.locator('.top-nav').getByRole('button', { name: 'Series' }).click();
    await page.waitForSelector('.series-single-card', { timeout: 10000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-desktop-series-single.png') });

    // Series: multi-volume accordion screenshot (whole cover over blurred copy + single-line banner)
    await page.getByRole('button', { name: /DEMO Standalone Books/i }).click();
    await page.waitForSelector('.series-accordion', { timeout: 10000 });
    await expect(page.locator('.accordion-single-banner')).toHaveCount(1);
    await expect(page.locator('.cover-blur-bg').first()).toBeVisible();
    await expect(page.locator('.cover-whole-fg').first()).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-desktop-series-multi.png') });

    // Import modal: default "Read files where they already are" ON when FS Access API exists
    await page.locator('.top-nav').getByRole('button', { name: 'Add books' }).click();
    await page.waitForSelector('[role="dialog"][aria-label="Add books"]');
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-desktop-import.png') });
    await expect(page.getByRole('button', { name: 'Read once without adding' })).toBeVisible();
    const linkToggle = page.getByLabel(/Read files where they already are/i);
    if (await linkToggle.isVisible().catch(() => false)) {
      await expect(linkToggle).toBeChecked();
    }

    // "Read once without adding" opens CBZ without saving to library!
    await page.locator('input[type="file"]').nth(1).setInputFiles(path.join(FIXTURES, 'multi-page-220.cbz'));
    await page.waitForSelector('.comic-img', { timeout: 12000 });
    await page.getByRole('button', { name: 'Back to shelf' }).click();
    await page.waitForSelector('.series-accordion');
    await page.locator('.top-nav').getByRole('button', { name: 'Library' }).click();
    await expect(page.locator('.tab-btn', { hasText: 'All' })).toContainText('6');

    expect(glbRequests).toEqual([]);
    expect(errors.filter((e) => !e.includes('reader-bookshelf'))).toEqual([]);
    await context.close();
  });

  test('Section 5 fallback notice (Safari/Firefox/no FS Access) + missing file Locate flow', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.addInitScript(() => {
      delete (window as Window & { showOpenFilePicker?: unknown }).showOpenFilePicker;
      delete (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
    await clearDb(page);

    await page.locator('.top-nav').getByRole('button', { name: 'Add books' }).click();
    await expect(page.locator('.modal-panel')).toContainText('This browser must keep a copy inside Deckle');
    await expect(page.getByRole('button', { name: 'Read once without adding' })).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).first().click();

    // Seed 1 linked item whose handle is missing -> verify "Can't find this file" + Locate!
    await seedSyntheticBooks(page, 1, true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.parallax-hero', { timeout: 15000 });
    await page.getByRole('button', { name: 'Start reading', exact: true }).click();
    await expect(page.locator('.reader-state')).toContainText("Can’t find this file");
    await expect(page.getByRole('button', { name: 'Locate' })).toBeVisible();

    await context.close();
  });

  test('Section 6 scale tests: 1, 50, 288, and 1000 books + storage measurement + search jump', async ({ browser }) => {
    test.setTimeout(180000);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    const glbRequests: string[] = [];
    trackErrorsAndGlb(page, errors, glbRequests);
    await clearDb(page);

    for (const count of [1, 50, 288, 1000]) {
      const storage = await seedSyntheticBooks(page, count, count <= 288);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.shelf3d-canvas', { timeout: 25000 });
      await page.waitForFunction(
        () => {
          const c = document.querySelector('.shelf3d-canvas') as HTMLCanvasElement | null;
          return c && Number(c.dataset.hasCases) >= 1 && Number(c.dataset.visibleBooks) >= 1;
        },
        { timeout: 20000 },
      );
      await page.waitForTimeout(800);

      const stats = await page.evaluate(() => {
        const c = document.querySelector('.shelf3d-canvas') as HTMLCanvasElement;
        return {
          shelfPage: c.dataset.shelfPage,
          totalPages: c.dataset.totalPages,
          casesOnPage: c.dataset.casesOnPage,
          totalCases: c.dataset.totalCases,
          visibleBooks: c.dataset.visibleBooks,
          outOfBounds: c.dataset.outOfBounds,
          plates: c.dataset.plates,
          coversLoaded: c.dataset.coversLoaded,
          hasCases: c.dataset.hasCases,
        };
      });
      console.log(`SCALE ${count} books:`, stats, 'storage delta bytes:', storage.afterBytes - storage.beforeBytes, 'before:', storage.beforeBytes, 'after:', storage.afterBytes);

      expect(Number(stats.outOfBounds)).toBe(0);
      expect(Number(stats.casesOnPage)).toBeLessThanOrEqual(3);
      expect(Number(stats.plates)).toBeLessThanOrEqual(4); // Never repeats "Comics (288)" under every bay!

      if (count === 288) {
        expect(Number(stats.totalPages)).toBeGreaterThan(1);
        await expect(page.locator('.shelf3d-hud')).toContainText('Shelf 1 of');
        await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-desktop-288-books.png') });

        // Test pagination forward keeps outOfBounds === 0
        await page.getByRole('button', { name: 'Next shelf page' }).click();
        await page.waitForTimeout(700);
        expect(await page.locator('.shelf3d-canvas').getAttribute('data-shelf-page')).toBe('2');
        expect(await page.locator('.shelf3d-canvas').getAttribute('data-out-of-bounds')).toBe('0');

        // Test search jumps directly to the matching book's shelf page!
        await page.getByPlaceholder(/Find title, series, author/i).fill('Zebra Beacon');
        await page.waitForTimeout(700);
        const jumpedPage = Number(await page.locator('.shelf3d-canvas').getAttribute('data-shelf-page'));
        const totalPages = Number(await page.locator('.shelf3d-canvas').getAttribute('data-total-pages'));
        expect(jumpedPage).toBe(totalPages);
        await page.getByPlaceholder(/Find title, series, author/i).fill('');
      }
    }

    expect(glbRequests).toEqual([]);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('Phone (390x844): full bookcase width, 1 bookcase per page, zero GLB requests', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors: string[] = [];
    const glbRequests: string[] = [];
    trackErrorsAndGlb(page, errors, glbRequests);
    await clearDb(page);

    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.shelf3d-canvas', { timeout: 20000 });
    await page.waitForTimeout(1000);
    expect(await page.locator('.shelf3d-canvas').getAttribute('data-cases-on-page')).toBe('1');
    expect(await page.locator('.shelf3d-canvas').getAttribute('data-out-of-bounds')).toBe('0');
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-phone-home.png') });

    // Multi-volume series on phone
    await page.locator('.top-nav').getByRole('button', { name: 'Series' }).click();
    await page.getByRole('button', { name: /DEMO Standalone Books/i }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-phone-series-multi.png') });

    // 288 books on phone: still strictly 1 bookcase per shelf page and 0 out-of-bounds!
    await seedSyntheticBooks(page, 288, true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.shelf3d-canvas', { timeout: 25000 });
    await page.waitForTimeout(900);
    expect(await page.locator('.shelf3d-canvas').getAttribute('data-cases-on-page')).toBe('1');
    expect(await page.locator('.shelf3d-canvas').getAttribute('data-out-of-bounds')).toBe('0');
    await page.screenshot({ path: path.join(SHOT_DIR, 'v3-after-phone-288-books.png') });

    expect(glbRequests).toEqual([]);
    expect(errors).toEqual([]);
    await context.close();
  });
});
