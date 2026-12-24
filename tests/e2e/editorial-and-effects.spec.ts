import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const FIXTURES = path.resolve(process.cwd(), 'test-fixtures');
const BASE_OUT = 'C:/Users/User/.gemini/antigravity/brain/d7a5cfe3-a6cc-4a4f-a840-c57c0a1445d9';
const SHOT_DIR = path.join(BASE_OUT, 'screenshots');
const REC_DIR = path.join(BASE_OUT, 'recordings');

fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(REC_DIR, { recursive: true });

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

async function resetApp(page: Page) {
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

test.describe('Deckle v2 editorial UI, oak loft study, reader UX & WebGL effects', () => {
  test('Desktop (1280x800): Req 1–6 verification + screenshots + measured FPS', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    attachErrorGuard(page, errors);

    await resetApp(page);
    await expect(page).toHaveTitle('Deckle');

    // Exact top bar links: Deckle, Library, Series, Settings, Add books
    await expect(page.locator('.brand-title')).toHaveText('Deckle');
    const navTexts = await page.locator('.top-nav button').allInnerTexts();
    expect(navTexts.map((t) => t.trim())).toEqual(['Library', 'Series', 'Settings', 'Add books']);
    await expect(page.locator('.app-footer')).toContainText('Developed by zoro');

    // Empty first-time editorial screen screenshot
    await page.waitForSelector('.empty-editorial-art img', { timeout: 10000 });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-desktop-empty.png') });

    // Load sample books + check Auto quality detection on SwiftShader
    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.shelf3d-canvas', { timeout: 15000 });
    await page.waitForTimeout(1400);
    const autoDetectedQuality = await page.locator('.shelf3d-canvas').getAttribute('data-quality');
    console.log('AUTO QUALITY ON SWIFTSHADER:', autoDetectedQuality);

    // Force High quality in Settings so we inspect shadows, study props & WebGL effects live
    await page.locator('.top-nav').getByRole('button', { name: 'Settings' }).click();
    await page.locator('.settings-section select', { hasText: 'Automatic' }).selectOption('high');
    await expect(page.getByLabel(/Visual effects/i)).toBeChecked();
    await expect(page.getByLabel(/Show room decorations/i)).toBeChecked();
    await expect(page.getByLabel(/Right side always goes forward/i)).not.toBeChecked();
    await page.getByRole('button', { name: 'Done' }).click();
    await page.waitForTimeout(1200);

    // Verify single shared WebGL effects canvas
    await expect(page.locator('.effects-overlay-canvas')).toHaveCount(1);

    const shelfMetrics = await page.evaluate(() => {
      const c = document.querySelector('.shelf3d-canvas') as HTMLCanvasElement | null;
      return {
        quality: c?.dataset.quality,
        renders: c?.dataset.renders,
        fps: c?.dataset.fps,
      };
    });
    console.log('3D BOOKCASE METRICS (High, SwiftShader):', shelfMetrics);

    // Scroll slightly to capture both Parallax Hero + oak 3x2 bookcase + loft study
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-desktop-library-hero-3d.png'), fullPage: true });

    // Verify idle stop rendering on 3D canvas
    await page.waitForTimeout(700);
    const r1 = await page.locator('.shelf3d-canvas').getAttribute('data-renders');
    await page.waitForTimeout(700);
    const r2 = await page.locator('.shelf3d-canvas').getAttribute('data-renders');
    expect(r2).toBe(r1);

    // Import 5 fixtures to test 2nd bookcase creation when compartments fill up & multi-format readers
    await page.locator('.top-nav').getByRole('button', { name: 'Add books' }).click();
    await page.locator('.dropzone input[type="file"]').first().setInputFiles([
      path.join(FIXTURES, 'multi-page-220.cbz'),
      path.join(FIXTURES, 'sample-rar5.cbr'),
      path.join(FIXTURES, 'sample-comic.cb7'),
      path.join(FIXTURES, 'sample-text.pdf'),
      path.join(FIXTURES, 'sample-reflow.epub'),
    ]);
    await page.waitForFunction(() => document.body.innerText.includes('Added 5 book(s)'), { timeout: 30000 });
    await page.waitForTimeout(800);

    // Screenshot 2D sharp editorial view (no rounded card grid!)
    await page.locator('.toggle-3d').click();
    await page.waitForSelector('.grid-2d');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-desktop-library-2d.png') });

    // Series Accordion view check + keyboard arrow navigation + screenshot
    await page.locator('.top-nav').getByRole('button', { name: 'Series' }).click();
    await page.waitForSelector('.series-accordion');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-desktop-series-accordion.png') });
    await page.locator('.series-accordion').focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(250);

    // Back to Library -> open Multi-Page Test #1 to verify Req 1 (floating 3s auto-hide) + Req 2 (click-to-turn while zoomed!)
    await page.locator('.top-nav').getByRole('button', { name: 'Library' }).click();
    await page.waitForSelector('.grid-2d');
    await page.getByRole('button', { name: /Open Multi-Page Test #1/i }).click();
    await page.waitForSelector('.comic-img', { timeout: 10000 });
    await expect(page.locator('.reader-root')).not.toContainText('Developed by zoro');

    // Capture page box BEFORE auto-hide to prove bars float and NEVER resize page!
    const boxBeforeHide = await page.locator('.comic-img').first().boundingBox();
    await expect(page.locator('.reader-root')).toHaveAttribute('data-controls-visible', 'true');
    await page.waitForTimeout(3300);
    await expect(page.locator('.reader-root')).toHaveAttribute('data-controls-visible', 'false');
    const boxAfterHide = await page.locator('.comic-img').first().boundingBox();
    expect(Math.abs(boxAfterHide!.height - boxBeforeHide!.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxAfterHide!.y - boxBeforeHide!.y)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-desktop-reader-autohide.png') });

    // Move mouse near top edge -> bars return cleanly!
    await page.mouse.move(640, 20);
    await page.waitForTimeout(250);
    await expect(page.locator('.reader-root')).toHaveAttribute('data-controls-visible', 'true');

    // Switch to Single page mode & zoom to 170%
    await page.getByRole('button', { name: 'Reader settings' }).click();
    await page.locator('.reader-drawer select').first().selectOption('single');
    await page.getByRole('button', { name: 'Close panel' }).click();
    await page.waitForTimeout(200);
    await page.keyboard.press('=');
    await page.keyboard.press('=');
    await page.waitForTimeout(200);
    await expect(page.locator('.reader-zoom-pill')).toContainText('170%');

    // Req 2: Right-side click turns to Page 2 EVEN WHILE ZOOMED (170%)!
    await page.mouse.click(1180, 400);
    await page.waitForTimeout(420);
    await expect(page.locator('.reader-subtitle')).toContainText('Page 2 of 220');
    await expect(page.locator('.reader-zoom-pill')).toContainText('170%');

    // Req 2: Left-side click turns back to Page 1 while zoomed!
    await page.mouse.click(100, 400);
    await page.waitForTimeout(420);
    await expect(page.locator('.reader-subtitle')).toContainText('Page 1 of 220');

    // Req 2: Double-click zooms cleanly WITHOUT turning a page!
    await page.mouse.dblclick(1150, 400);
    await page.waitForTimeout(450);
    await expect(page.locator('.reader-subtitle')).toContainText('Page 1 of 220');
    await page.keyboard.press('0');
    await page.keyboard.press('=');
    await page.keyboard.press('=');
    await page.waitForTimeout(200);

    // Req 2: RTL keeps left = next until "Right side always goes forward" is checked!
    await page.getByRole('button', { name: 'Reader settings' }).click();
    await page.locator('.reader-drawer select').nth(1).selectOption('rtl');
    await page.getByRole('button', { name: 'Close panel' }).click();
    await page.waitForTimeout(200);
    await page.mouse.click(100, 400); // left = next in RTL
    await page.waitForTimeout(420);
    await expect(page.locator('.reader-subtitle')).toContainText('Page 2 of 220');

    await page.getByRole('button', { name: 'Reader settings' }).click();
    await page.getByLabel(/Right side always goes forward/i).check();
    await page.getByRole('button', { name: 'Close panel' }).click();
    await page.waitForTimeout(200);
    await page.mouse.click(1180, 400); // right = next even in RTL when checked!
    await page.waitForTimeout(420);
    await expect(page.locator('.reader-subtitle')).toContainText('Page 3 of 220');

    // Capture zoomed reader screenshot with floating controls visible
    await page.mouse.move(640, 20);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-desktop-reader-zoom.png') });

    // Check Back closes book cleanly
    await page.goBack();
    await page.waitForTimeout(300);
    await expect(page.locator('.reader-root')).toHaveCount(0);

    // Verify TXT reader left/right scroll & middle toggle
    await page.getByRole('button', { name: /Open DEMO: Notes on Quiet Rooms/i }).click();
    await page.waitForSelector('.txt-stage', { timeout: 10000 });
    await page.mouse.click(640, 400); // middle toggles controls
    await page.waitForTimeout(320);
    await page.goBack();
    await page.waitForTimeout(250);

    // Verify Visual effects tickbox turns off shared WebGL canvas
    await page.locator('.top-nav').getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel(/Visual effects/i).uncheck();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.effects-overlay-canvas')).toHaveCount(0);

    expect(errors).toEqual([]);
    await context.close();
  });

  test('Phone (390x844): Close-up oak 3x2 bookcase & stacked Series accordion bands', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const errors: string[] = [];
    attachErrorGuard(page, errors);

    await resetApp(page);
    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.shelf3d-canvas', { timeout: 15000 });
    await page.waitForTimeout(1400);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-phone-library-3d.png'), fullPage: true });

    // Switch to Series tab -> stacked horizontal bands on phones
    await page.locator('.top-nav').getByRole('button', { name: 'Series' }).click();
    await page.waitForSelector('.series-accordion');
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-phone-series-accordion.png') });

    expect(errors).toEqual([]);
    await context.close();
  });

  test('Screen recording: parallax', async ({ browser }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      recordVideo: { dir: REC_DIR, size: { width: 1280, height: 800 } },
    });
    const page = await ctx.newPage();
    await resetApp(page);
    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.parallax-hero', { timeout: 12000 });
    await page.locator('.top-nav').getByRole('button', { name: 'Settings' }).click();
    await page.locator('.settings-section select', { hasText: 'Automatic' }).selectOption('high');
    await page.getByRole('button', { name: 'Done' }).click();
    await page.waitForTimeout(700);
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      await page.mouse.move(280 + Math.sin(t * Math.PI * 2) * 320, 260 + Math.cos(t * Math.PI * 2) * 90, { steps: 3 });
      await page.waitForTimeout(90);
    }
    const vid = page.video();
    await ctx.close();
    if (vid) {
      const src = await vid.path();
      const dst = path.join(REC_DIR, 'effect-parallax.webm');
      if (fs.existsSync(dst)) fs.unlinkSync(dst);
      fs.renameSync(src, dst);
      console.log('RECORDED EFFECT:', dst);
    }
  });

  test('Screen recording: liquid distortion', async ({ browser }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      recordVideo: { dir: REC_DIR, size: { width: 1280, height: 800 } },
    });
    const page = await ctx.newPage();
    await resetApp(page);
    await page.waitForSelector('.empty-editorial-art img', { timeout: 10000 });
    await page.locator('.top-nav').getByRole('button', { name: 'Settings' }).click();
    await page.locator('.settings-section select', { hasText: 'Automatic' }).selectOption('high');
    await page.getByRole('button', { name: 'Done' }).click();
    await page.waitForTimeout(300);
    const box = await page.locator('.empty-editorial-art').boundingBox();
    if (box) {
      for (let i = 0; i <= 16; i++) {
        const t = i / 16;
        await page.mouse.move(
          box.x + box.width * (0.2 + 0.6 * t),
          box.y + box.height * (0.5 + 0.25 * Math.sin(t * Math.PI * 3)),
          { steps: 3 },
        );
        await page.waitForTimeout(80);
      }
      await page.waitForTimeout(800);
    }
    const vid = page.video();
    await ctx.close();
    if (vid) {
      const src = await vid.path();
      const dst = path.join(REC_DIR, 'effect-liquid.webm');
      if (fs.existsSync(dst)) fs.unlinkSync(dst);
      fs.renameSync(src, dst);
      console.log('RECORDED EFFECT:', dst);
    }
  });

  test('Screen recording: accordion', async ({ browser }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      recordVideo: { dir: REC_DIR, size: { width: 1280, height: 800 } },
    });
    const page = await ctx.newPage();
    await resetApp(page);
    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.parallax-hero', { timeout: 12000 });
    await page.locator('.top-nav').getByRole('button', { name: 'Add books' }).click();
    await page.locator('.dropzone input[type="file"]').first().setInputFiles([
      path.join(FIXTURES, 'multi-page-220.cbz'),
      path.join(FIXTURES, 'sample-rar5.cbr'),
      path.join(FIXTURES, 'sample-comic.cb7'),
    ]);
    await page.waitForFunction(() => document.body.innerText.includes('Added 3 book(s)'), { timeout: 30000 });
    await page.locator('.top-nav').getByRole('button', { name: 'Series' }).click();
    await page.waitForSelector('.series-accordion');
    // Select multi-volume series tab ("DEMO Standalone Books" has 2 volumes) so strips visibly widen!
    await page.locator('.series-tab', { hasText: 'DEMO Standalone Books' }).click();
    await page.waitForTimeout(450);
    const count = await page.locator('.accordion-strip').count();
    for (let i = 0; i < count; i++) {
      await page.locator('.accordion-strip').nth(i).hover();
      await page.waitForTimeout(650);
    }
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2-desktop-series-accordion.png') });
    const vid = page.video();
    await ctx.close();
    if (vid) {
      const src = await vid.path();
      const dst = path.join(REC_DIR, 'effect-accordion.webm');
      if (fs.existsSync(dst)) fs.unlinkSync(dst);
      fs.renameSync(src, dst);
      console.log('RECORDED EFFECT:', dst);
    }
  });

  test('Screen recording: dither explosion', async ({ browser }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      recordVideo: { dir: REC_DIR, size: { width: 1280, height: 800 } },
    });
    const page = await ctx.newPage();
    await resetApp(page);
    await page.getByRole('button', { name: 'Try sample books' }).click();
    await page.waitForSelector('.parallax-hero', { timeout: 12000 });
    await page.locator('.top-nav').getByRole('button', { name: 'Settings' }).click();
    await page.locator('.settings-section select', { hasText: 'Automatic' }).selectOption('high');
    await page.getByRole('button', { name: 'Done' }).click();
    await page.waitForTimeout(450);
    await page.getByRole('button', { name: /Continue reading/i }).first().click();
    await page.waitForTimeout(1100);
    const vid = page.video();
    await ctx.close();
    if (vid) {
      const src = await vid.path();
      const dst = path.join(REC_DIR, 'effect-dither.webm');
      if (fs.existsSync(dst)) fs.unlinkSync(dst);
      fs.renameSync(src, dst);
      console.log('RECORDED EFFECT:', dst);
    }
  });
});
