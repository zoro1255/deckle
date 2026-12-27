import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const FIXTURES = path.resolve(process.cwd(), 'test-fixtures');
const SHOT_DIR = 'C:/Users/User/.gemini/antigravity/brain/d7a5cfe3-a6cc-4a4f-a840-c57c0a1445d9/screenshots';
fs.mkdirSync(SHOT_DIR, { recursive: true });

function trackErrors(page: Page, errors: string[], badRequests: string[]) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('request', (req) => {
    const url = req.url();
    if (/reader-bookshelf\.glb|three\.module|n8ao|postprocessing/i.test(url)) {
      badRequests.push(url);
    }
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
  await page.waitForSelector('header.app-header', { timeout: 15000 });
}

async function seedMultilingualAndSeriesLibrary(page: Page) {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('panelshelf-db', 3);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    const palette = ['#8c3b2f', '#2f5d62', '#17294a', '#6f5e3e', '#2b4570', '#475941', '#5c3c58'];
    const makeCover = async (label: string, bg: string): Promise<Blob> => {
      const c = document.createElement('canvas');
      c.width = 200;
      c.height = 300;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 200, 300);
      ctx.strokeStyle = '#ede9dd';
      ctx.lineWidth = 4;
      ctx.strokeRect(14, 14, 172, 272);
      ctx.fillStyle = '#ede9dd';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText(label.slice(0, 14), 24, 148);
      ctx.fillStyle = '#c7a9f2';
      ctx.fillRect(24, 170, 96, 6);
      return new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/webp', 0.8));
    };

    const now = Date.now();
    const coverBlobs: Array<{ key: string; blob: Blob }> = [];
    const items: Record<string, unknown>[] = [];
    const progressRows: Record<string, unknown>[] = [];

    // 20-volume Manga series with recorded folder + mixed unread/reading/read states
    for (let v = 1; v <= 20; v++) {
      const id = `coastal-${v}`;
      const ck = `cover-${id}`;
      coverBlobs.push({ key: ck, blob: await makeCover(`COASTAL ${v}`, palette[v % palette.length]) });
      items.push({
        id,
        progressKey: `local:${id}`,
        title: `Coastal Tales Vol ${v}`,
        series: 'Coastal Tales',
        seriesKey: 'coastal-tales',
        number: String(v),
        volume: String(v),
        author: 'A. Rao',
        fileName: `coastal_${String(v).padStart(2, '0')}.cbz`,
        fileSize: 4 * 1024 * 1024,
        format: 'cbz',
        detectionConfidence: 'high',
        detectionReason: 'Seeded test volume',
        isHeuristic: false,
        section: 'comics',
        sectionManualOverride: false,
        isManga: true,
        isWebtoon: false,
        defaultDirection: 'rtl',
        pageCount: 160 + v,
        coverPageIndex: 0,
        coverBlobKey: ck,
        spineColor: palette[v % palette.length],
        accentColor: '#c7a9f2',
        hasCover: true,
        sourceKind: 'local',
        sourceFolder: 'Manga/Coastal',
        sourceRelativePath: `Manga/Coastal/coastal_${String(v).padStart(2, '0')}.cbz`,
        sourceFolderStatus: 'recorded',
        offlineState: 'available-offline',
        blobStorage: 'idb',
        collectionIds: ['shelf-manga'],
        tags: ['manga'],
        addedAt: now + v,
        lastAccessAt: now + v,
      });
      if (v <= 4) {
        progressRows.push({
          progressKey: `local:${id}`,
          itemId: id,
          pageIndex: 159,
          totalPages: 160,
          scrollOffsetRatio: 0,
          zoom: 1,
          percent: 1,
          updatedAt: now - (20 - v) * 1000,
          finished: true,
        });
      } else if (v === 5) {
        progressRows.push({
          progressKey: `local:${id}`,
          itemId: id,
          pageIndex: 64,
          totalPages: 165,
          scrollOffsetRatio: 0,
          zoom: 1,
          percent: 0.42,
          updatedAt: now + 50000,
          finished: false,
        });
      }
    }

    // Hindi, Marathi, Japanese, Older (unrecorded), Browser-unshared, and Cloud entries
    const specials = [
      {
        id: 'hi-1',
        title: 'मायाजाल',
        series: 'हिंदी कॉमिक्स',
        seriesKey: 'hindi-comics',
        author: 'आर. शर्मा',
        fileName: 'mayajaal_01.cbz',
        format: 'cbz',
        section: 'comics',
        col: 'shelf-comics',
        sourceKind: 'local',
        sourceFolder: 'संग्रह/हिंदी',
        sourceRelativePath: 'संग्रह/हिंदी/mayajaal_01.cbz',
        sourceFolderStatus: 'recorded',
        color: '#8c3b2f',
      },
      {
        id: 'mr-1',
        title: 'गडद रात्र',
        series: 'मराठी कथा',
        seriesKey: 'marathi-katha',
        author: 'स. देशमुख',
        fileName: 'gadad_ratra.epub',
        format: 'epub',
        section: 'books',
        col: 'shelf-books',
        sourceKind: 'local',
        sourceFolder: 'पुस्तके/मराठी',
        sourceRelativePath: 'पुस्तके/मराठी/gadad_ratra.epub',
        sourceFolderStatus: 'recorded',
        color: '#475941',
      },
      {
        id: 'ja-1',
        title: '星の旅人',
        series: '宇宙漫画',
        seriesKey: 'uchu-manga',
        author: '佐藤健',
        fileName: 'hoshi_01.cbz',
        format: 'cbz',
        section: 'comics',
        col: 'shelf-manga',
        isManga: true,
        sourceKind: 'local',
        sourceFolder: '漫画/SF',
        sourceRelativePath: '漫画/SF/hoshi_01.cbz',
        sourceFolderStatus: 'recorded',
        color: '#17294a',
      },
      {
        id: 'old-1',
        title: 'Old Archive Issue',
        series: 'Legacy Runs',
        seriesKey: 'legacy-runs',
        fileName: 'legacy_01.pdf',
        format: 'pdf',
        section: 'documents',
        col: 'shelf-documents',
        sourceKind: 'local',
        sourceFolder: undefined,
        sourceFolderStatus: undefined,
        color: '#6f5e3e',
      },
      {
        id: 'unshared-1',
        title: 'Browser Picked Note',
        series: 'Field Notes',
        seriesKey: 'field-notes',
        fileName: 'picked.txt',
        format: 'txt',
        section: 'books',
        col: 'shelf-books',
        sourceKind: 'local',
        sourceFolder: undefined,
        sourceFolderStatus: 'not-shared-by-browser',
        color: '#2b4570',
      },
      {
        id: 'cloud-1',
        title: 'Drive Manual',
        series: 'Reference Manuals',
        seriesKey: 'ref-manuals',
        fileName: 'manual.pdf',
        format: 'pdf',
        section: 'documents',
        col: 'shelf-documents',
        sourceKind: 'cloud',
        sourceFolder: 'My Drive / Manuals',
        sourceFolderStatus: 'cloud',
        cloudRef: {
          providerId: 'google-drive',
          accountId: 'google-drive:test',
          fileId: 'gd-123',
          folderName: 'My Drive / Manuals',
        },
        offlineState: 'cloud-only',
        color: '#2f5d62',
      },
    ];

    for (let i = 0; i < specials.length; i++) {
      const sp = specials[i];
      const ck = `cover-${sp.id}`;
      coverBlobs.push({ key: ck, blob: await makeCover(sp.title, sp.color) });
      items.push({
        id: sp.id,
        progressKey: sp.sourceKind === 'cloud' ? `cloud:google-drive:gd-123` : `local:${sp.id}`,
        title: sp.title,
        series: sp.series,
        seriesKey: sp.seriesKey,
        number: '1',
        volume: '1',
        author: sp.author,
        fileName: sp.fileName,
        fileSize: 2 * 1024 * 1024,
        format: sp.format,
        detectionConfidence: 'high',
        detectionReason: 'Seeded test book',
        isHeuristic: false,
        section: sp.section,
        sectionManualOverride: false,
        isManga: Boolean(sp.isManga),
        isWebtoon: false,
        defaultDirection: sp.isManga ? 'rtl' : 'ltr',
        pageCount: 48,
        coverPageIndex: 0,
        coverBlobKey: ck,
        spineColor: sp.color,
        accentColor: '#c7a9f2',
        hasCover: true,
        sourceKind: sp.sourceKind,
        sourceFolder: sp.sourceFolder,
        sourceRelativePath: sp.sourceRelativePath,
        sourceFolderStatus: sp.sourceFolderStatus,
        cloudRef: sp.cloudRef,
        offlineState: sp.offlineState ?? 'available-offline',
        blobStorage: sp.sourceKind === 'cloud' ? 'none' : 'idb',
        collectionIds: [sp.col],
        tags: [],
        addedAt: now + 100 + i,
        lastAccessAt: now + 100 + i,
      });
    }

    const tx = db.transaction(['items', 'blobs', 'progress'], 'readwrite');
    tx.objectStore('items').clear();
    tx.objectStore('progress').clear();
    for (const c of coverBlobs) {
      tx.objectStore('blobs').put({ key: c.key, blob: c.blob, size: c.blob.size, updatedAt: now });
    }
    for (const it of items) tx.objectStore('items').put(it);
    for (const p of progressRows) tx.objectStore('progress').put(p);
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.shelf2d-virtual-root', { timeout: 15000 });
}

test('2D-only empty screen, no 3D controls or requests, footer intact', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors: string[] = [];
  const badReqs: string[] = [];
  trackErrors(page, errors, badReqs);

  await clearDb(page);
  await expect(page.getByText('Your shelf is empty')).toBeVisible();
  await expect(page.locator('.empty-figure-svg')).toBeVisible();
  await expect(page.getByText('Developed by zoro')).toBeVisible();
  await expect(page.locator('.shelf3d-wrap, .toggle-3d')).toHaveCount(0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-desktop-empty.png') });

  // Open Settings and confirm 3D settings are gone
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await expect(page.getByText(/3D wooden bookshelf/i)).toHaveCount(0);
  await expect(page.getByText(/Show room decorations/i)).toHaveCount(0);
  await expect(page.getByText(/Phone tilt depth/i)).toHaveCount(0);
  await expect(page.getByText(/Shelf material/i)).toHaveCount(0);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-desktop-settings.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);

  expect(badReqs).toEqual([]);
  expect(errors).toEqual([]);
});

test('2D shelves with labels below, GlobalSearch (/, Ctrl+K, HI/MR/JA, Show in series, empty), folders & Set folder', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors: string[] = [];
  const badReqs: string[] = [];
  trackErrors(page, errors, badReqs);

  await clearDb(page);
  await seedMultilingualAndSeriesLibrary(page);

  // Confirm labels sit BELOW shelf rails AND rows never overlap tabs bar or each other
  const layoutCheck = await page.evaluate(() => {
    const rail = document.querySelector('.shelf2d-rail');
    const plate = document.querySelector('.shelf-label-plate');
    const bar = document.querySelector('.section-bar');
    const firstRow = document.querySelector('.shelf2d-row-wrap');
    const rows = Array.from(document.querySelectorAll('.shelf2d-row-wrap'));
    const labelBelow = Boolean(rail && plate && plate.getBoundingClientRect().top >= rail.getBoundingClientRect().bottom - 1);
    const clearsBar = Boolean(bar && firstRow && firstRow.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 1);
    let noRowOverlap = true;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].getBoundingClientRect().top < rows[i - 1].getBoundingClientRect().bottom - 1) {
        noRowOverlap = false;
      }
    }
    return { labelBelow, clearsBar, noRowOverlap };
  });
  expect(layoutCheck).toEqual({ labelBelow: true, clearsBar: true, noRowOverlap: true });
  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-desktop-home.png') });

  // Filter by folder
  await page.getByRole('button', { name: 'Show filters' }).click();
  await page.getByLabel('Folder').selectOption('संग्रह/हिंदी');
  await expect(page.locator('[data-total-books="1"]')).toBeVisible();
  await expect(page.getByText('मायाजाल')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();

  // Check Book Info for older book ("Folder not recorded" + "Set folder") via Documents tab
  await page.getByRole('button', { name: /Documents 2/i }).click();
  await page.getByRole('button', { name: 'Info for Old Archive Issue' }).click();
  const dlg = page.getByRole('dialog', { name: /Info for Old Archive Issue/i });
  await expect(dlg.getByText('Folder not recorded')).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Set folder' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-desktop-details.png') });
  await dlg.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: /All 26/i }).click();

  // Test GlobalSearch with "/" shortcut, Hindi/Marathi/Japanese, No books found, Arrow keys & Show in series
  await page.keyboard.press('/');
  const searchDlg = page.getByRole('dialog', { name: 'Search books' });
  await expect(searchDlg).toBeVisible();
  const input = searchDlg.getByRole('combobox');

  await input.fill('मायाजाल');
  await expect(searchDlg.getByText('संग्रह/हिंदी')).toBeVisible();

  await input.fill('मराठी');
  await expect(searchDlg.getByText('गडद रात्र')).toBeVisible();

  await input.fill('星の旅人');
  await expect(searchDlg.getByText('漫画/SF')).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-desktop-search.png') });

  await input.fill('zzzznotabook');
  await expect(searchDlg.getByText('No books found')).toBeVisible();
  await expect(searchDlg.locator('.empty-figure-svg')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(searchDlg).toHaveCount(0);

  // Reopen with Ctrl+K and click "Show in series" on Coastal Tales Vol 14
  await page.keyboard.press('Control+k');
  await expect(searchDlg).toBeVisible();
  await searchDlg.getByRole('combobox').fill('coastal 14');
  await searchDlg.getByRole('button', { name: 'Show in series' }).first().click();

  // Now on Series page with Coastal Tales selected and ~7 strips rendered around Vol 14
  await expect(page.getByRole('heading', { name: 'Coastal Tales', exact: true })).toBeVisible();
  const stripCount = await page.locator('.accordion-strip').count();
  expect(stripCount).toBeLessThanOrEqual(7);
  await expect(page.locator('.accordion-strip.active')).toHaveAttribute('data-volume-index', '13');

  // Test Go to volume box (jump to 5) & invalid input error
  await page.getByLabel('Go to volume').fill('99');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('not in this series');

  await page.getByLabel('Go to volume').fill('5');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(page.locator('.accordion-strip.active')).toHaveAttribute('data-volume-index', '4');

  // Verify unread / reading / read volume cells exist
  await expect(page.locator('.vol-cell.state-read')).toHaveCount(4);
  await expect(page.locator('.vol-cell.state-reading')).toHaveCount(1);
  await expect(page.locator('.vol-cell.state-unread')).toHaveCount(15);

  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-desktop-series.png') });

  // Reload and confirm last series & volume are remembered when navigating back to Series
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Series' }).click();
  await expect(page.getByRole('heading', { name: 'Coastal Tales', exact: true })).toBeVisible();
  await expect(page.locator('.accordion-strip.active')).toHaveAttribute('data-volume-index', '4');

  // Phone screenshots & dropdown test
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.series-dropdown-trigger')).toBeVisible();
  await page.locator('.series-dropdown-trigger').click();
  await expect(page.locator('#series-mobile-menu')).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-phone-series.png') });
  await page.locator('.series-dropdown-trigger').click();

  await page.getByRole('button', { name: 'Library' }).click();
  await page.waitForSelector('.shelf2d-virtual-root');
  const phoneOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(phoneOverflow).toBe(false);
  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-phone-home.png') });

  await page.getByRole('button', { name: 'Search books' }).click();
  await page.getByRole('dialog', { name: 'Search books' }).getByRole('combobox').fill('coastal');
  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-phone-search.png') });
  await page.keyboard.press('Escape');

  expect(badReqs).toEqual([]);
  expect(errors).toEqual([]);
});

test('1,000 books stay virtualized and smooth on 2D shelves', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors: string[] = [];
  const badReqs: string[] = [];
  trackErrors(page, errors, badReqs);

  await clearDb(page);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('panelshelf-db', 3);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const colors = ['#8c3b2f', '#2f5d62', '#17294a', '#6f5e3e', '#2b4570'];
    const tx = db.transaction(['items'], 'readwrite');
    const store = tx.objectStore('items');
    store.clear();
    const now = Date.now();
    for (let i = 0; i < 1000; i++) {
      const id = `bulk-${i + 1}`;
      const isComics = i < 700;
      store.put({
        id,
        progressKey: `local:${id}`,
        title: `Series Run #${i + 1}`,
        series: isComics ? 'Bulk Comics' : 'Bulk Books',
        seriesKey: isComics ? 'bulk-comics' : 'bulk-books',
        number: String(i + 1),
        volume: String(i + 1),
        fileName: `run_${i + 1}.cbz`,
        fileSize: 1024 * 1024,
        format: isComics ? 'cbz' : 'epub',
        detectionConfidence: 'high',
        detectionReason: 'Scale test',
        isHeuristic: false,
        section: isComics ? 'comics' : 'books',
        sectionManualOverride: false,
        isManga: false,
        isWebtoon: false,
        defaultDirection: 'ltr',
        pageCount: 24 + (i % 200),
        coverPageIndex: 0,
        spineColor: colors[i % colors.length],
        accentColor: '#c7a9f2',
        hasCover: false,
        sourceKind: 'local',
        sourceFolder: isComics ? 'Comics/Bulk' : 'Books/Bulk',
        sourceFolderStatus: 'recorded',
        offlineState: 'available-offline',
        blobStorage: 'none',
        collectionIds: [isComics ? 'shelf-comics' : 'shelf-books'],
        tags: [],
        addedAt: now + i,
        lastAccessAt: now + i,
      });
    }
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.shelf2d-virtual-root', { timeout: 15000 });

  const metrics = await page.evaluate(() => {
    const root = document.querySelector('.shelf2d-virtual-root') as HTMLElement;
    return {
      total: Number(root.dataset.totalBooks),
      rendered: Number(root.dataset.renderedBooks),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  expect(metrics.total).toBe(1000);
  expect(metrics.rendered).toBeGreaterThan(0);
  expect(metrics.rendered).toBeLessThan(120);
  expect(metrics.overflow).toBe(false);

  // Scroll deep and verify virtualization stays bounded
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight * 0.5));
  await page.waitForTimeout(200);
  const midRendered = await page.evaluate(() =>
    Number((document.querySelector('.shelf2d-virtual-root') as HTMLElement).dataset.renderedBooks),
  );
  expect(midRendered).toBeGreaterThan(0);
  expect(midRendered).toBeLessThan(120);

  await page.screenshot({ path: path.join(SHOT_DIR, 'v4-desktop-1000-books.png') });
  expect(badReqs).toEqual([]);
  expect(errors).toEqual([]);
});

test('Real single-file import records "Folder not shared by the browser" honestly', async ({ page }) => {
  const sample = path.join(FIXTURES, 'sample-book.txt');
  test.skip(!fs.existsSync(sample), 'No sample-book.txt fixture found');

  await page.setViewportSize({ width: 1280, height: 800 });
  await clearDb(page);
  await page.getByRole('button', { name: 'Add books' }).first().click();
  const fileInput = page.locator('input[type="file"]').first();
  await fileInput.setInputFiles(sample);
  await page.waitForSelector('.shelf2d-book', { timeout: 15000 });
  await page.locator('.shelf2d-info-btn').first().click();
  await expect(page.getByText('Folder not shared by the browser')).toBeVisible();
});
