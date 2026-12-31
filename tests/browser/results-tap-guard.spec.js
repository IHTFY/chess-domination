// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { test, expect } from '@playwright/test';

const eightQueens = { a1: 'wQ', b5: 'wQ', c8: 'wQ', d6: 'wQ', e3: 'wQ', f7: 'wQ', g2: 'wQ', h4: 'wQ' };

async function setup(page, { viewport, adsBody } = {}) {
  if (viewport) await page.setViewportSize(viewport);
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: adsBody ?? 'window.ihtfyAds = { show() {} };',
  }));
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.sparePieces);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
}

async function solveQueens(page) {
  await page.locator('#board').evaluate((board, pos) => board.setPosition(pos, false), eightQueens);
  await page.clock.runFor(500);
  await expect(page.locator('#solvedPanel')).toBeVisible();
}

async function pointIn(page, selector, fx = 0.5, fy = 0.5) {
  const box = await page.locator(selector).boundingBox();
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}

for (const [width, height] of [[390, 844], [360, 640], [667, 375]]) {
  test(`double-tapping Back to board at ${width}x${height} keeps the solved board intact, then allows taps after the guard`, async ({ page }) => {
    await setup(page, { viewport: { width, height } });
    await solveQueens(page);

    // On landscape 667x375 only the right side of Back to board sits over Clear.
    const { x, y } = await pointIn(page, '#backBtn', width < height ? 0.5 : 0.75);
    await page.mouse.click(x, y);
    await expect(page.locator('#solvedPanel')).toBeHidden();

    // Natural 150-300 ms second tap lands directly on the piece tray or Clear underneath.
    await page.clock.runFor(200);
    await page.mouse.click(x, y);
    expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);
    await expect(page.locator('#selected-name')).toHaveText('Queen');

    // Once the guard window expires, tapping the same spot acts normally (clears the solved board).
    await page.clock.runFor(250);
    await page.mouse.click(x, y);
    expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
  });

  test(`double-tapping Play again at ${width}x${height} does not change piece or place on the new board, then allows taps after the guard`, async ({ page }) => {
    await setup(page, { viewport: { width, height } });
    await solveQueens(page);

    // On portrait viewports the left side of Play again sits over spare-wK (not Queen);
    // on landscape 667x375 the center sits directly over a board square.
    const fx = width < height ? 0.2 : 0.5;
    const { x, y } = await pointIn(page, '#playAgainBtn', fx, 0.5);
    await page.mouse.click(x, y);
    await expect(page.locator('#solvedPanel')).toBeHidden();

    await page.clock.runFor(200);
    await page.mouse.click(x, y);
    expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
    await expect(page.locator('#selected-name')).toHaveText('Queen');

    // After the guard expires, tapping the same spot selects the tray piece or places on the board.
    await page.clock.runFor(250);
    await page.mouse.click(x, y);
    const state = await page.evaluate(() => ({
      selected: document.querySelector('#selected-name').textContent,
      pieces: Object.keys(document.querySelector('#board').position).length,
    }));
    expect(state.selected !== 'Queen' || state.pieces === 1).toBe(true);
  });
}

test.describe('touch double-tap', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });

  test('touch double-tapping Back to board and Play again is guarded without starting a drag', async ({ page }) => {
    await setup(page);
    await solveQueens(page);

    const back = await pointIn(page, '#backBtn');
    await page.touchscreen.tap(back.x, back.y);
    await expect(page.locator('#solvedPanel')).toBeHidden();

    await page.clock.runFor(200);
    await page.touchscreen.tap(back.x, back.y);
    expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);
    expect(await page.locator('#board').evaluate(board => board._dragState)).toBeUndefined();

    // After the guard expires, tapping works normally.
    await page.clock.runFor(250);
    await page.touchscreen.tap(back.x, back.y);
    expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});

    // Now test Play again on touch over a non-Queen spare piece.
    await page.getByRole('button', { name: 'Place queen', exact: true }).tap();
    await solveQueens(page);
    const again = await pointIn(page, '#playAgainBtn', 0.2, 0.5);
    await page.touchscreen.tap(again.x, again.y);
    await expect(page.locator('#solvedPanel')).toBeHidden();

    await page.clock.runFor(200);
    await page.touchscreen.tap(again.x, again.y);
    expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
    await expect(page.locator('#selected-name')).toHaveText('Queen');
    expect(await page.locator('#board').evaluate(board => board._dragState)).toBeUndefined();

    await page.clock.runFor(250);
    await page.touchscreen.tap(again.x, again.y);
    await expect(page.locator('#selected-name')).not.toHaveText('Queen');
  });
});

test('Play again still guards rapid double-taps when adBreak resolves false without showing an ad', async ({ page }) => {
  const adsBody = `window.ihtfyAds = {
    show() {},
    prepareBreaks() {},
    breakReady: () => Boolean(window.__ready),
    adBreak() {
      window.__ready = false;
      window.__asked = (window.__asked ?? 0) + 1;
      return Promise.resolve(false);
    },
  };`;
  await setup(page, { viewport: { width: 667, height: 375 }, adsBody });
  await solveQueens(page);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.clock.runFor(450);

  // Trigger a second solve with a break due that resolves false (no full-screen ad shown).
  await page.evaluate(() => { window.__ready = true; });
  await solveQueens(page);
  const { x, y } = await pointIn(page, '#playAgainBtn');
  await page.mouse.click(x, y);
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.evaluate(() => window.__asked)).toBe(1);

  await page.clock.runFor(200);
  await page.mouse.click(x, y);
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});

  await page.clock.runFor(250);
  await page.mouse.click(x, y);
  expect(Object.keys(await page.locator('#board').evaluate(board => board.position))).toHaveLength(1);
});

test('a tap started during the guard and released just after it still does not activate Clear', async ({ page }) => {
  await setup(page, { viewport: { width: 667, height: 375 } });
  await solveQueens(page);

  const { x, y } = await pointIn(page, '#backBtn', 0.75);
  await page.mouse.click(x, y);
  await expect(page.locator('#solvedPanel')).toBeHidden();

  // Press down before 400 ms, release after 400 ms.
  await page.clock.runFor(320);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.clock.runFor(120);
  await page.mouse.up();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);

  // The very next deliberate click works immediately.
  await page.mouse.click(x, y);
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
});

test('keyboard dismissal does not arm the guard, and keyboard input stays responsive during a pointer guard', async ({ page }) => {
  await setup(page, { viewport: { width: 667, height: 375 } });
  await solveQueens(page);

  // Keyboard Enter on Play again does not block an immediate pointer tap on the new board.
  await expect(page.locator('#playAgainBtn')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.getByRole('button', { name: 'a 1, empty', exact: true }).click();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({ a1: 'wQ' });

  // Keyboard Enter on Back to board does not block an immediate click on Clear.
  await solveQueens(page);
  await page.locator('#backBtn').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.click('#clearBtn');
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});

  // Keyboard Escape on Results does not block an immediate click on Clear.
  await solveQueens(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.click('#clearBtn');
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});

  // Pointer dismissal still allows keyboard board input and keyboard button clicks during the guard window.
  await solveQueens(page);
  const { x, y } = await pointIn(page, '#playAgainBtn');
  await page.mouse.click(x, y);
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.clock.runFor(100);
  await page.evaluate(() => {
    const sq = document.querySelector('#board').shadowRoot.querySelector('[data-square="a1"]');
    sq.focus();
    sq.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({ a1: 'wQ' });
  await page.locator('#clearBtn').focus();
  await page.keyboard.press('Enter');
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
});

test('re-entering Results resets the tap guard cleanly for the next dismissal', async ({ page }) => {
  await setup(page, { viewport: { width: 667, height: 375 } });
  await solveQueens(page);

  const { x, y } = await pointIn(page, '#playAgainBtn');
  await page.mouse.click(x, y);
  await expect(page.locator('#solvedPanel')).toBeHidden();

  // Re-solve before the previous guard window is long past, then dismiss again.
  await page.clock.runFor(200);
  await solveQueens(page);
  await page.mouse.click(x, y);
  await expect(page.locator('#solvedPanel')).toBeHidden();

  // Second dismissal gets its own full guard window.
  await page.clock.runFor(250);
  await page.mouse.click(x, y);
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});

  await page.clock.runFor(200);
  await page.mouse.click(x, y);
  expect(Object.keys(await page.locator('#board').evaluate(board => board.position))).toHaveLength(1);
});
