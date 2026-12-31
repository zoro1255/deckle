import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SHOT_DIR = 'C:/Users/User/.gemini/antigravity/brain/d7a5cfe3-a6cc-4a4f-a840-c57c0a1445d9/screenshots';
fs.mkdirSync(SHOT_DIR, { recursive: true });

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
  await page.waitForSelector('header.app-header', { timeout: 15000 });
}

test('Poppy empty showcase, sample covers, and dark theme check', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));

  await clearDb(page);

  // Confirm warm light paper default + 5 original poppy comic/manga covers
  await expect(page.locator('.poppy-fan-card')).toHaveCount(5);
  await expect(page.getByText('Original sample comic & manga artwork')).toBeVisible();
  await expect(page.getByRole('button', { name: /Folders/i })).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-desktop-empty.png') });

  // Load procedural sample books first (upgraded poppy comic/manga covers!)
  await page.getByRole('button', { name: 'Try sample books' }).click();
  await page.waitForSelector('.shelf2d-book', { timeout: 30000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-desktop-home-samples.png') });

  // Switch to dark theme in Settings and capture
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('select').first().selectOption('dark');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-desktop-dark.png') });

  // Switch back to light for phone home screenshot
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('select').first().selectOption('light');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const phoneOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(phoneOverflow).toBe(false);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-phone-home-samples.png') });

  expect(errors).toEqual([]);
});

test('Scroll wheel does NOT turn pages in Single or Double page modes (Long strip only)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await clearDb(page);
  await page.getByRole('button', { name: 'Try sample books' }).click();
  await page.waitForSelector('.shelf2d-book', { timeout: 20000 });

  // Open DEMO: Copper Harbor #1 (10-page CBZ)
  await page.getByRole('button', { name: /Open Copper Harbor/i }).click();
  await page.waitForSelector('.reader-root', { timeout: 15000 });
  await page.waitForTimeout(450);

  const reader = page.locator('.reader-root');
  const getPageText = async () => reader.innerText();

  // Confirm initial page indicator says Page 1 of 10
  await expect(reader.locator('.reader-subtitle')).toHaveText(/Page 1 of 10/i);

  // Switch to Single page mode inside Reader settings drawer
  await reader.getByRole('button', { name: 'Reader settings' }).click();
  const drawer = reader.getByRole('complementary', { name: 'Reader panel' });
  await drawer.locator('select').first().selectOption('single');
  await drawer.getByRole('button', { name: 'Close panel' }).click();
  await page.waitForTimeout(200);

  // Dispatch wheel scroll in center of screen — MUST stay on page 1!
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(250);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(250);
  expect(await getPageText()).toMatch(/Page 1 of 10/i);

  // NOW zoom in to 2x and verify wheel/trackpad scrolls/pans the zoomed page WITHOUT click-and-hold
  // and WITHOUT turning to Page 2!
  await page.keyboard.press('+');
  await page.waitForTimeout(150);
  await page.keyboard.press('+');
  await page.waitForTimeout(200);
  const getTransform = () =>
    page.evaluate(() => (document.querySelector('.comic-page-group') as HTMLElement | null)?.style.transform || '');
  const beforeWheelZoom = await getTransform();
  expect(beforeWheelZoom).toContain('scale(');
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 260);
  await page.waitForTimeout(200);
  const afterWheelZoom = await getTransform();
  expect(afterWheelZoom).not.toBe(beforeWheelZoom);
  expect(await getPageText()).toMatch(/Page 1 of 10/i);
  // Reset zoom back to 100%
  await page.keyboard.press('0');
  await page.waitForTimeout(150);

  // Switch to Double page mode — wheel scroll MUST STILL NOT turn page!
  await page.keyboard.press('h');
  await page.waitForTimeout(150);
  const settingsBtn = reader.getByRole('button', { name: 'Reader settings' });
  if (!(await settingsBtn.isVisible())) await page.mouse.move(640, 20);
  await settingsBtn.click();
  await drawer.locator('select').first().selectOption('double');
  await drawer.getByRole('button', { name: 'Close panel' }).click();
  await page.waitForTimeout(200);

  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(250);
  expect(await getPageText()).toMatch(/Page 1 of 10/i);

  // Switch to Long strip mode — vertical wheel scroll works normally!
  await page.keyboard.press('h');
  await page.waitForTimeout(150);
  if (!(await settingsBtn.isVisible())) await page.mouse.move(640, 20);
  await settingsBtn.click();
  await drawer.locator('select').first().selectOption('webtoon');
  await drawer.getByRole('button', { name: 'Close panel' }).click();
  await page.waitForSelector('.comic-viewport.webtoon', { timeout: 10000 });
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 800);
  await page.waitForTimeout(350);
  const scrollTop = await page.evaluate(() => document.querySelector('.comic-viewport.webtoon')?.scrollTop ?? 0);
  expect(scrollTop).toBeGreaterThan(0);
});

test('Dedicated Folders section searches strictly by folder name (secret wars)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));

  await clearDb(page);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('panelshelf-db', 3);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    const makePoppyCover = async (title: string, bg: string, accent: string): Promise<Blob> => {
      const c = document.createElement('canvas');
      c.width = 200;
      c.height = 300;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 200, 300);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(0, 180);
      ctx.lineTo(200, 140);
      ctx.lineTo(200, 300);
      ctx.lineTo(0, 300);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#171614';
      ctx.lineWidth = 8;
      ctx.strokeRect(8, 8, 184, 284);
      ctx.fillStyle = '#171614';
      ctx.fillRect(8, 196, 184, 96);
      ctx.fillStyle = '#f6f4ef';
      ctx.font = 'bold 18px sans-serif';
      ctx.fillText(title.slice(0, 15), 20, 240);
      return new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/webp', 0.85));
    };

    const rows = [
      { id: 'sw-1', title: 'Secret Wars #1', folder: 'Comics/Secret Wars', bg: '#e05336', ac: '#eab839', col: 'shelf-comics' },
      { id: 'sw-2', title: 'Secret Wars #2', folder: 'Comics/Secret Wars', bg: '#2855c7', ac: '#eab839', col: 'shelf-comics' },
      { id: 'sw-15', title: 'Secret Wars (2015) #1', folder: 'Comics/Secret Wars 2015', bg: '#7b61d9', ac: '#f6f4ef', col: 'shelf-comics' },
      { id: 'other-1', title: 'Secret Wars Essay Notes', folder: 'Books/Essays', bg: '#2c7f5b', ac: '#f6f4ef', col: 'shelf-books' },
      { id: 'mg-1', title: 'Wind Blade Vol 1', folder: 'Manga/Action', bg: '#eab839', ac: '#e05336', col: 'shelf-manga', isManga: true },
    ];

    const blobs: Array<{ key: string; blob: Blob }> = [];
    for (const r of rows) {
      blobs.push({ key: `cover-${r.id}`, blob: await makePoppyCover(r.title, r.bg, r.ac) });
    }

    const tx = db.transaction(['items', 'blobs'], 'readwrite');
    const itemsStore = tx.objectStore('items');
    const blobsStore = tx.objectStore('blobs');
    itemsStore.clear();
    const now = Date.now();
    for (const b of blobs) {
      blobsStore.put({ key: b.key, blob: b.blob, size: b.blob.size, updatedAt: now });
    }
    rows.forEach((r, idx) => {
      itemsStore.put({
        id: r.id,
        progressKey: `local:${r.id}`,
        title: r.title,
        series: r.folder.split('/').pop(),
        seriesKey: r.folder.toLowerCase(),
        number: String(idx + 1),
        fileName: `${r.id}.cbz`,
        fileSize: 2 * 1024 * 1024,
        format: r.col === 'shelf-books' ? 'epub' : 'cbz',
        detectionConfidence: 'high',
        detectionReason: 'Folder test fixture',
        isHeuristic: false,
        section: r.col === 'shelf-books' ? 'books' : 'comics',
        sectionManualOverride: false,
        isManga: Boolean(r.isManga),
        isWebtoon: false,
        defaultDirection: r.isManga ? 'rtl' : 'ltr',
        pageCount: 32,
        coverPageIndex: 0,
        coverBlobKey: `cover-${r.id}`,
        spineColor: r.bg,
        accentColor: r.ac,
        hasCover: true,
        sourceKind: 'local',
        sourceFolder: r.folder,
        sourceRelativePath: `${r.folder}/${r.id}.cbz`,
        sourceFolderStatus: 'recorded',
        offlineState: 'available-offline',
        blobStorage: 'idb',
        collectionIds: [r.col],
        tags: [],
        addedAt: now + idx,
        lastAccessAt: now + idx,
      });
    });
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('header.app-header', { timeout: 15000 });

  // Open dedicated Folders tab
  await page.getByRole('button', { name: /Folders/i }).click();
  await expect(page.getByRole('heading', { name: 'Folders' })).toBeVisible();
  await expect(page.locator('.folder-card')).toHaveCount(4);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-desktop-folders.png') });

  // Search "secret wars" — MUST match ONLY Secret Wars folders, NOT Books/Essays even though title says "Secret Wars Essay Notes"
  await page.getByLabel('Search folder name').fill('secret wars');
  await expect(page.locator('.folder-card')).toHaveCount(2);
  await expect(page.getByText('Essays')).toHaveCount(0);

  // Click "Secret Wars" folder card -> shows ONLY the 2 issues in Comics/Secret Wars!
  await page.locator('.folder-card', { hasText: 'Secret Wars' }).first().click();
  await expect(page.locator('[data-total-books="2"]')).toBeVisible();
  await expect(page.getByText('Secret Wars #1')).toBeVisible();
  await expect(page.getByText('Secret Wars #2')).toBeVisible();
  await expect(page.getByText('Secret Wars Essay Notes')).toHaveCount(0);
  await expect(page.getByText('Wind Blade Vol 1')).toHaveCount(0);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-desktop-folder-open.png') });

  // Phone view of Folders
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'All folders' }).click();
  const phoneOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(phoneOverflow).toBe(false);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-phone-folders.png') });

  expect(errors).toEqual([]);
});

test('Auto-recovers folder names from dirHandles & relativePath after update', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await clearDb(page);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('panelshelf-db', 3);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['items', 'dirHandles'], 'readwrite');
    tx.objectStore('dirHandles').put({
      key: 'dir-legacy-1',
      name: 'MyComics',
      handle: { kind: 'directory', name: 'MyComics' },
      updatedAt: Date.now(),
    });
    tx.objectStore('items').clear();
    const now = Date.now();
    tx.objectStore('items').put({
      id: 'legacy-linked-1',
      progressKey: 'local:legacy-linked-1',
      title: 'Legacy Secret Wars #1',
      series: 'Secret Wars',
      seriesKey: 'secret-wars',
      fileName: 'sw1.cbz',
      fileSize: 1024,
      format: 'cbz',
      detectionConfidence: 'high',
      detectionReason: 'Legacy linked item',
      isHeuristic: false,
      section: 'comics',
      sectionManualOverride: false,
      isManga: false,
      isWebtoon: false,
      defaultDirection: 'ltr',
      pageCount: 22,
      coverPageIndex: 0,
      spineColor: '#2855c7',
      accentColor: '#eab839',
      hasCover: false,
      sourceKind: 'linked-handle',
      blobStorage: 'dir-handle',
      dirHandleKey: 'dir-legacy-1',
      relativePath: 'Secret Wars/sw1.cbz',
      // No sourceFolder — simulates book imported before v0.4.0!
      offlineState: 'available-offline',
      collectionIds: ['shelf-comics'],
      tags: [],
      addedAt: now,
      lastAccessAt: now,
    });
    tx.objectStore('items').put({
      id: 'legacy-copied-1',
      progressKey: 'local:legacy-copied-1',
      title: 'Old Copied Book',
      series: 'Old Series',
      seriesKey: 'old-series',
      fileName: 'old.pdf',
      fileSize: 2048,
      format: 'pdf',
      detectionConfidence: 'high',
      detectionReason: 'Legacy copied item',
      isHeuristic: false,
      section: 'documents',
      sectionManualOverride: false,
      isManga: false,
      isWebtoon: false,
      defaultDirection: 'ltr',
      pageCount: 10,
      coverPageIndex: 0,
      spineColor: '#2c7f5b',
      accentColor: '#f6f4ef',
      hasCover: false,
      sourceKind: 'local',
      offlineState: 'available-offline',
      collectionIds: ['shelf-documents'],
      tags: [],
      addedAt: now + 1,
      lastAccessAt: now + 1,
    });
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('header.app-header', { timeout: 15000 });
  await page.getByRole('button', { name: /Folders/i }).click();

  // Linked book recovered "MyComics / Secret Wars" automatically!
  await expect(page.locator('.folder-card', { hasText: 'Secret Wars' })).toBeVisible();
  await expect(page.locator('.folder-card', { hasText: 'MyComics' })).toBeVisible();
  // Truly unrecorded copied book shows the Match folder helper banner
  await expect(page.getByText(/1 older book does not have a saved folder yet/i)).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-folders-recovery.png') });
});

test('F11 and reader button toggle fullscreen without closing the book', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await clearDb(page);

  // Stub Fullscreen API on prototypes so headless Chromium verifies the exact contract cleanly
  await page.addInitScript(() => {
    let fsEl: Element | null = null;
    Object.defineProperty(Document.prototype, 'fullscreenEnabled', {
      configurable: true,
      get: () => true,
    });
    Object.defineProperty(Document.prototype, 'fullscreenElement', {
      configurable: true,
      get: () => fsEl,
    });
    Element.prototype.requestFullscreen = async function () {
      fsEl = this;
      document.dispatchEvent(new Event('fullscreenchange'));
    };
    Document.prototype.exitFullscreen = async function () {
      fsEl = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    };
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('header.app-header', { timeout: 15000 });

  // F11 works on Library screen
  await page.keyboard.press('F11');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await page.keyboard.press('F11');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);

  // Load sample book and open reader
  await page.getByRole('button', { name: 'Try sample books' }).click();
  await page.waitForSelector('.shelf2d-book', { timeout: 20000 });
  await page.getByRole('button', { name: /Open Copper Harbor/i }).click();
  const reader = page.locator('.reader-root');
  await expect(reader).toBeVisible({ timeout: 15000 });

  // Header shows Fullscreen button and shortcuts table lists F11
  const enterBtn = reader.getByRole('button', { name: 'Enter fullscreen' });
  await expect(enterBtn).toBeVisible();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v5-reader-fullscreen-btn.png') });

  // Toggle via button -> updates label to Exit fullscreen
  await enterBtn.click();
  await expect(reader.getByRole('button', { name: 'Exit fullscreen' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);

  // Pressing Esc while fullscreen exits fullscreen FIRST and keeps the reader open!
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
  await expect(reader).toBeVisible();

  // F11 inside reader toggles fullscreen on and off again
  await page.keyboard.press('F11');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await page.keyboard.press('F11');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);

  // Shortcuts list includes F11
  await reader.getByRole('button', { name: 'Reader settings' }).click();
  await expect(reader.getByText('Fullscreen on / off')).toBeVisible();
  await expect(reader.getByRole('cell', { name: 'F11' })).toBeVisible();
});
