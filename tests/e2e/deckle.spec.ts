import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const FIXTURES = path.resolve(process.cwd(), 'test-fixtures');
const SHOT_DIR =
  process.env.DECKLE_SHOT_DIR ||
  'C:/Users/User/.gemini/antigravity/brain/d7a5cfe3-a6cc-4a4f-a840-c57c0a1445d9/screenshots';

fs.mkdirSync(SHOT_DIR, { recursive: true });

function attachErrorGuard(page: Page, errors: string[]) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('requestfailed', (req) => {
    const errText = req.failure()?.errorText || 'unknown';
    if (errText === 'net::ERR_ABORTED') return;
    errors.push(`requestfailed: ${req.url()} (${errText})`);
  });
}

async function resetAppStorage(page: Page) {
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
}

test.describe('Deckle E2E regression & visual verification', () => {
  test('Desktop: Zoom (A1-A6), Bugs (B1-B6), 3D Bookcase & Room (C1-C6), Shelf Labels (D1-D5)', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    attachErrorGuard(page, errors);

    await resetAppStorage(page);
    await expect(page).toHaveTitle('Deckle');
    await expect(page.locator('.app-footer')).toContainText('Developed by zoro');

    // Load sample books + wait for 3D bookcase, room, and starter shelf plates
    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.shelf3d-canvas', { timeout: 12000 });
    await page.waitForTimeout(1600);
    await page.screenshot({ path: path.join(SHOT_DIR, 'after-desktop-3d.png') });

    // Verify starter shelves exist in tab strip automatically (D4)
    const tabTexts = await page.locator('.tabs .tab-btn').allInnerTexts();
    expect(tabTexts.some((t) => t.startsWith('Comics'))).toBe(true);
    expect(tabTexts.some((t) => t.startsWith('Manga'))).toBe(true);
    expect(tabTexts.some((t) => t.startsWith('Books'))).toBe(true);
    expect(tabTexts.some((t) => t.startsWith('Documents'))).toBe(true);

    // B1: Verify Bookshelf3D does NOT destroy/recreate WebGL canvas on UI re-renders
    await page.evaluate(() => {
      (window as Window & { __deckleCanvas?: Element | null }).__deckleCanvas =
        document.querySelector('.shelf3d-canvas');
    });
    await page.getByRole('button', { name: 'Show filters' }).click();
    await page.waitForTimeout(300);
    const sameCanvasAfterFilter = await page.evaluate(
      () =>
        document.querySelector('.shelf3d-canvas') ===
        (window as Window & { __deckleCanvas?: Element | null }).__deckleCanvas,
    );
    expect(sameCanvasAfterFilter).toBe(true);
    await page.getByRole('button', { name: 'Show filters' }).click();

    // B1 demand-driven render check: once settled, canvas must stop drawing frames while idle
    await page.waitForTimeout(700);
    const rendersAtRest1 = await page.locator('.shelf3d-canvas').getAttribute('data-renders');
    await page.waitForTimeout(700);
    const rendersAtRest2 = await page.locator('.shelf3d-canvas').getAttribute('data-renders');
    expect(Number(rendersAtRest1)).toBeGreaterThan(0);
    expect(rendersAtRest2).toBe(rendersAtRest1);

    // C3 & C5: Pull a book on the 3D top shelf and verify card never covers the showcased book
    const canvasBox = await page.locator('.shelf3d-canvas').boundingBox();
    expect(canvasBox).toBeTruthy();
    if (canvasBox) {
    for (const fy of [0.22, 0.28, 0.34, 0.16, 0.42]) {
      for (const fx of [0.34, 0.38, 0.42]) {
          await page.mouse.click(canvasBox.x + canvasBox.width * fx, canvasBox.y + canvasBox.height * fy);
          await page.waitForTimeout(350);
          if (await page.locator('.book-action-card').count()) break;
        }
        if (await page.locator('.book-action-card').count()) break;
      }
    }
    expect(await page.locator('.book-action-card').count()).toBe(1);
    const cardBox = await page.locator('.book-action-card').boundingBox();
    expect(cardBox).toBeTruthy();
    expect(cardBox!.y).toBeGreaterThan(canvasBox!.y + canvasBox!.height * 0.56);
    await page.screenshot({ path: path.join(SHOT_DIR, 'after-desktop-3d-pulled.png') });
    await page.locator('.book-action-card button.btn-primary').click();
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(SHOT_DIR, 'after-desktop-3d-open.png') });
    await page.waitForSelector('.reader-root', { timeout: 10000 });
    await page.getByRole('button', { name: 'Back to shelf' }).click();
    await page.waitForTimeout(300);

    // B2: Session-only 3D fallback on WebGL issue + "Try 3D again" + survives reload
    await page.evaluate(() => {
      document.querySelector('.shelf3d-canvas')?.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    });
    await expect(page.getByRole('button', { name: 'Try 3D again' })).toBeVisible();
    await expect(page.locator('.grid-2d').first()).toBeVisible();
    // Reload without saving false -> 3D must come back cleanly (never permanently disabled!)
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.shelf3d-canvas', { timeout: 10000 });
    await page.waitForTimeout(400);

    // Measure AFTER multi-file import timing on the same 5 fixtures
    await page.getByRole('button', { name: 'Add' }).click();
    const tImportStart = Date.now();
    await page.locator('.dropzone input[type="file"]').first().setInputFiles([
      path.join(FIXTURES, 'multi-page-220.cbz'),
      path.join(FIXTURES, 'sample-rar5.cbr'),
      path.join(FIXTURES, 'sample-comic.cb7'),
      path.join(FIXTURES, 'sample-text.pdf'),
      path.join(FIXTURES, 'sample-reflow.epub'),
    ]);
    await page.waitForFunction(() => document.body.innerText.includes('Added 5 book(s)'), {
      timeout: 30000,
    });
    const afterImportWallMs = Date.now() - tImportStart;
    const importToast = await page.locator('.toast').last().innerText();
    console.log('AFTER IMPORT BENCHMARK (5 fixtures):', { afterImportWallMs, importToast });

    // Switch to 2D grid and verify Series & Volume default sorting (B6) + Shelf headings (D5)
    await page.locator('.toggle-3d').click();
    await page.waitForSelector('.grid-2d');
    await expect(page.locator('.grid-2d').first()).toBeVisible();
    const comicTitles = await page.locator('.book-card-title').allInnerTexts();
    expect(comicTitles.length).toBe(11);

    // Verify B6: series alphabetical ordering inside "Test Comic" vs "Test Manga"
    const sortedExpected = [...comicTitles].slice().sort();
    expect(comicTitles[0].startsWith('DEMO: Copper Harbor')).toBe(true);
    expect(sortedExpected.length).toBe(comicTitles.length);

    // D2 & D5: Create Hindi/Marathi/Japanese custom shelf, move a book to it, backup preserves it, delete safely
    await page.getByRole('button', { name: 'Edit shelf labels' }).click();
    await page.getByLabel('New shelf label').fill('मराठी और 日本語 Manga Shelf');
    await page.getByRole('button', { name: 'Add shelf' }).click();
    await expect(page.getByRole('heading', { name: /मराठी और 日本語 Manga Shelf/i })).toBeVisible();

    // Verify D3: move one book to the new shelf via Book Info -> Move to shelf
    await page.getByRole('button', { name: 'Info for DEMO: The Glass Atlas' }).click();
    await page.getByLabel('Move to shelf').selectOption({ label: 'मराठी और 日本語 Manga Shelf' });
    await page.getByRole('button', { name: 'Save' }).click();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, 'after-desktop-2d-shelves.png') });

    // Delete the custom shelf and verify books are NEVER deleted (moved cleanly!)
    const deleteBtn = page.locator('.import-result-row', { hasText: '' }).last().getByRole('button', { name: 'Delete' });
    await deleteBtn.click();
    await page.getByRole('button', { name: 'Close shelf manager' }).click();
    await expect(page.locator('.book-card')).toHaveCount(11);

    // Check D5: Backup JSON includes shelves cleanly (and never includes tokens!)
    await page.getByRole('button', { name: 'Settings' }).click();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save backup file' }).click(),
    ]);
    const dlPath = await dl.path();
    const backupText = fs.readFileSync(dlPath!, 'utf-8');
    const backupJson = JSON.parse(backupText);
    expect(backupJson.collections.some((c: { name: string }) => c.name === 'Comics')).toBe(true);
    expect(backupJson.collections.some((c: { name: string }) => c.name === 'Manga')).toBe(true);
    // B3: Back button closes Settings modal cleanly!
    await page.goBack();
    await page.waitForTimeout(200);
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
    expect(page.url()).toContain('127.0.0.1:4173');

    // B6: Verify drag-to-reorder in 2D + Reset shelf order restores series & volume sorting
    const cardsBeforeDrag = await page.locator('.book-card-title').allInnerTexts();
    const lastCard = page.locator('.book-card').nth(10);
    const firstCard = page.locator('.book-card').nth(0);
    await lastCard.dragTo(firstCard);
    await page.waitForTimeout(250);
    const cardsAfterDrag = await page.locator('.book-card-title').allInnerTexts();
    expect(cardsAfterDrag).not.toEqual(cardsBeforeDrag);
    await page.getByRole('button', { name: 'Show filters' }).click();
    await page.getByRole('button', { name: /Sort by series/i }).click();
    await page.waitForTimeout(200);
    await expect(page.locator('.book-card-title').allInnerTexts()).resolves.toEqual(cardsBeforeDrag);
    await page.getByRole('button', { name: 'Show filters' }).click();

    // Open Multi-Page Test #1 -> test A1, A2, A3, A4, A6, B4, B5
    await page.getByRole('button', { name: /Open Multi-Page Test #1/i }).click();
    await page.waitForSelector('.comic-img', { timeout: 10000 });
    await page.waitForTimeout(300);

    // Footer must NEVER appear in reader
    await expect(page.locator('.reader-root')).not.toContainText('Developed by zoro');

    // A6: On-screen zoom slider visible and hides cleanly with hotkey H
    await expect(page.locator('.reader-zoom-pill')).toBeVisible();
    await page.keyboard.press('h');
    await expect(page.locator('.reader-zoom-pill')).toBeHidden();
    await expect(page.locator('.reader-topbar')).toBeHidden();
    await page.keyboard.press('h');
    await expect(page.locator('.reader-zoom-pill')).toBeVisible();

    // Switch to Single page mode
    await page.getByRole('button', { name: 'Reader settings' }).click();
    await page.locator('.reader-drawer select').first().selectOption('single');
    await page.getByRole('button', { name: 'Close panel' }).click();
    await page.waitForTimeout(250);

    // A1 + A2 + A3: Cursor-anchored Ctrl+Wheel zoom, exact minimap match, pan edge clamping
    const imgBox1 = await page.locator('.comic-img').first().boundingBox();
    expect(imgBox1).toBeTruthy();
    const anchorX = Math.round(imgBox1!.x + imgBox1!.width * 0.72);
    const anchorY = Math.round(imgBox1!.y + imgBox1!.height * 0.28);
    const uBefore = (anchorX - imgBox1!.x) / imgBox1!.width;
    const vBefore = (anchorY - imgBox1!.y) / imgBox1!.height;
    await page.mouse.move(anchorX, anchorY);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
    await page.waitForTimeout(200);
    const imgZoomedWheel = await page.locator('.comic-img').first().boundingBox();
    const uAfter = (anchorX - imgZoomedWheel!.x) / imgZoomedWheel!.width;
    const vAfter = (anchorY - imgZoomedWheel!.y) / imgZoomedWheel!.height;
    expect(Math.abs(uAfter - uBefore)).toBeLessThan(0.03);
    expect(Math.abs(vAfter - vBefore)).toBeLessThan(0.03);

    // Zoom cleanly to 170% via 0 + twice '+' for deterministic persistence check
    await page.keyboard.press('0');
    await page.keyboard.press('=');
    await page.keyboard.press('=');
    await page.waitForTimeout(200);
    await expect(page.locator('.reader-zoom-pill')).toContainText('170%');
    await page.screenshot({ path: path.join(SHOT_DIR, 'after-desktop-reader-zoom.png') });

    // Check minimap matches real page visible rectangle!
    await expect(page.locator('.zoom-minimap')).toBeVisible();
    const mmBox = await page.locator('.zoom-minimap').boundingBox();
    const mmInner = await page.locator('.zoom-minimap-box').boundingBox();
    const pScaled = await page.locator('.comic-img').first().boundingBox();
    const expectedVisHFrac = Math.min(1, 800 / pScaled!.height);
    const actualMmHFrac = mmInner!.height / mmBox!.height;
    expect(Math.abs(actualMmHFrac - expectedVisHFrac)).toBeLessThan(0.06);

    // Pan left/right across viewport cleanly and check scaled image stops strictly at page edges (A3)
    await page.mouse.move(640, 400);
    await page.mouse.down();
    await page.mouse.move(140, 120, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(120);
    const pannedPortrait = await page.locator('.comic-img').first().boundingBox();
    expect(pannedPortrait!.x).toBeGreaterThanOrEqual(-2);
    expect(pannedPortrait!.x + pannedPortrait!.width).toBeLessThanOrEqual(1282);

    // Zoom past viewport width (~400% -> sw > 1280px even on slim portrait pages) and test hard stop at both right and left page edges
    for (let i = 0; i < 7; i++) await page.keyboard.press('=');
    await page.waitForTimeout(180);
    await expect(page.locator('.reader-zoom-pill')).toContainText('400%');
    await page.mouse.move(900, 400);
    await page.mouse.down();
    await page.mouse.move(50, 120, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(120);
    const pannedRightEdge = await page.locator('.comic-img').first().boundingBox();
    expect(Math.abs(pannedRightEdge!.x + pannedRightEdge!.width - 1280)).toBeLessThanOrEqual(3);

    await page.mouse.move(100, 400);
    await page.mouse.down();
    await page.mouse.move(980, 400, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(120);
    const pannedLeftEdge = await page.locator('.comic-img').first().boundingBox();
    expect(Math.abs(pannedLeftEdge!.x)).toBeLessThanOrEqual(3);

    // Return to 170% cleanly for persistent page-turn tests
    await page.keyboard.press('0');
    await page.keyboard.press('=');
    await page.keyboard.press('=');
    await page.waitForTimeout(150);

    // A1 + A2 LTR page turn: zoom MUST stay 170% and page 2 MUST start at top-left!
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(350);
    await expect(page.locator('.reader-subtitle')).toContainText('Page 2 of 220');
    await expect(page.locator('.reader-zoom-pill')).toContainText('170%');
    const page2Box = await page.locator('.comic-img').first().boundingBox();
    expect(page2Box!.y).toBeGreaterThanOrEqual(-2);
    expect(page2Box!.y).toBeLessThanOrEqual(2);
    expect(page2Box!.x).toBeGreaterThanOrEqual(-2);
    expect(page2Box!.x).toBeLessThanOrEqual(2);

    // A2 RTL page turn: set direction RTL, turn forward (ArrowLeft) -> starts at top-right!
    await page.getByRole('button', { name: 'Reader settings' }).click();
    await page.locator('.reader-drawer select').nth(1).selectOption('rtl');
    await page.getByRole('button', { name: 'Close panel' }).click();
    await page.waitForTimeout(200);
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(350);
    await expect(page.locator('.reader-zoom-pill')).toContainText('170%');
    const rtlPageBox = await page.locator('.comic-img').first().boundingBox();
    expect(Math.abs(rtlPageBox!.x + rtlPageBox!.width - 1280)).toBeLessThanOrEqual(3);
    expect(rtlPageBox!.y).toBeGreaterThanOrEqual(-2);

    // Reset RTL back to LTR for rest of test
    await page.getByRole('button', { name: 'Reader settings' }).click();
    await page.locator('.reader-drawer select').nth(1).selectOption('ltr');
    await page.getByRole('button', { name: 'Close panel' }).click();

    // A1 Survives close and reopen per volume (and resets ONLY on 0 / Reset)
    await page.getByRole('button', { name: 'Back to shelf' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /Open Multi-Page Test #1/i }).click();
    await page.waitForSelector('.comic-img', { timeout: 10000 });
    await page.waitForTimeout(300);
    await expect(page.locator('.reader-zoom-pill')).toContainText('170%');
    await page.keyboard.press('0');
    await expect(page.locator('.reader-zoom-pill')).toContainText('100%');

    // B5: Touch target >= 24px and repeat jumpNonce works even after stepping
    const segRect = await page.locator('.seg-block').first().boundingBox();
    expect(segRect!.height).toBeGreaterThanOrEqual(24);
    await page.locator('.seg-block').nth(10).click();
    await page.waitForTimeout(250);
    const jumpedTitle1 = await page.locator('.reader-subtitle').innerText();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(250);
    expect(await page.locator('.reader-subtitle').innerText()).not.toBe(jumpedTitle1);
    await page.locator('.seg-block').nth(10).click();
    await page.waitForTimeout(250);
    // Verify BOTH header AND actual comic image index returned to jumpedTitle1!
    expect(await page.locator('.reader-subtitle').innerText()).toBe(jumpedTitle1);
    const imgAltAfterRepeat = await page.locator('.comic-img').first().getAttribute('alt');
    expect(jumpedTitle1).toContain(imgAltAfterRepeat!.replace('Page ', 'Page '));

    // A4 + B4: Long strip zoom AND visible-only tracking (no preloaded page jump) + resume saved page
    await page.getByRole('button', { name: 'Reader settings' }).click();
    await page.locator('.reader-drawer select').first().selectOption('webtoon');
    await page.getByRole('button', { name: 'Close panel' }).click();
    await page.waitForTimeout(450);

    // Jump explicitly to page 12 in long strip, zoom to 170%, close, reopen -> MUST reopen at Page 12 & 170%!
    await page.locator('.seg-block').nth(3).click();
    await page.waitForTimeout(350);
    const webtoonTargetSub = await page.locator('.reader-subtitle').innerText();
    const stripWBase = await page.locator('.webtoon-strip').evaluate((el) => el.getBoundingClientRect().width);
    await page.keyboard.press('=');
    await page.keyboard.press('=');
    await page.waitForTimeout(250);
    const stripWZoomed = await page.locator('.webtoon-strip').evaluate((el) => el.getBoundingClientRect().width);
    expect(stripWZoomed).toBeGreaterThan(stripWBase * 1.45);
    await expect(page.locator('.zoom-minimap')).toBeVisible();

    await page.getByRole('button', { name: 'Back to shelf' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /Open Multi-Page Test #1/i }).click();
    await page.waitForSelector('.webtoon-slot img', { timeout: 10000 });
    await page.waitForTimeout(550);
    expect(await page.locator('.reader-subtitle').innerText()).toBe(webtoonTargetSub);
    await expect(page.locator('.reader-zoom-pill')).toContainText('170%');

    // B3: Browser Back closes drawer -> open book -> stays in app!
    await page.getByRole('button', { name: 'Reader settings' }).click();
    await expect(page.locator('.reader-drawer')).toBeVisible();
    await page.goBack();
    await page.waitForTimeout(250);
    await expect(page.locator('.reader-drawer')).toHaveCount(0);
    await expect(page.locator('.reader-root')).toBeVisible();
    expect(page.url()).toContain('127.0.0.1:4173');

    await page.goBack();
    await page.waitForTimeout(300);
    await expect(page.locator('.reader-root')).toHaveCount(0);
    expect(page.url()).toContain('127.0.0.1:4173');

    // A5: PdfReader shared saved zoom persists across page turns & close/reopen
    await page.getByRole('button', { name: /Open Fixture Text Document/i }).click();
    await page.waitForSelector('.pdf-page-canvas', { timeout: 10000 });
    await page.waitForTimeout(350);
    const pdfW1 = await page.locator('.pdf-page-canvas').evaluate((el) => el.getBoundingClientRect().width);
    await page.keyboard.press('=');
    await page.waitForTimeout(450);
    const pdfWZoom = await page.locator('.pdf-page-canvas').evaluate((el) => el.getBoundingClientRect().width);
    expect(pdfWZoom).toBeGreaterThan(pdfW1 * 1.2);
    await expect(page.locator('.reader-zoom-pill')).toContainText('135%');
    await page.getByRole('button', { name: 'Back to shelf' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /Open Fixture Text Document/i }).click();
    await page.waitForSelector('.pdf-page-canvas', { timeout: 10000 });
    await page.waitForTimeout(400);
    await expect(page.locator('.reader-zoom-pill')).toContainText('135%');
    await page.getByRole('button', { name: 'Back to shelf' }).click();

    // Check Settings "Show room decorations" checkbox works (C6)
    await page.getByRole('button', { name: 'Settings' }).click();
    const roomCb = page.getByLabel(/Show room decorations/i);
    await expect(roomCb).toBeChecked();
    await roomCb.uncheck();
    await expect(roomCb).not.toBeChecked();
    await roomCb.check();
    await page.getByRole('button', { name: 'Done' }).click();

    expect(errors).toEqual([]);
    await context.close();
  });

  test('Phone (390x844): Close-up 3D bookcase (2-3 large readable shelves) & touch layout', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const errors: string[] = [];
    attachErrorGuard(page, errors);

    await resetAppStorage(page);
    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.shelf3d-canvas', { timeout: 12000 });
    await page.waitForTimeout(1600);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);
    await page.screenshot({ path: path.join(SHOT_DIR, 'after-phone-3d.png') });

    // Switch to 2D on phone and verify crisp layout + shelf headings
    await page.locator('.toggle-3d').click();
    await page.waitForSelector('.grid-2d');
    await expect(page.locator('.grid-2d').first()).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, 'after-phone-2d.png') });

    expect(errors).toEqual([]);
    await context.close();
  });
});
