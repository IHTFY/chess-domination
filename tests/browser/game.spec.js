// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { test, expect } from '@playwright/test';

async function ready(page) {
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
}

test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
});

async function placeQueens(page, squares) {
  for (const square of squares) {
    await page.getByRole('button', { name: `${square[0]} ${square[1]}, empty`, exact: true }).click();
  }
}

test('solve, clear, mode, record persistence and reset work without errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Exercise rejected playback, including restoring the reset animation duration.
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = () => Promise.reject(new Error('Playback blocked'));
  });
  await ready(page);
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await page.click('#exampleBtn');
  await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(8);
  // The example is shown, not solved by the player, so it records nothing.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);
  await page.click('#clearBtn');
  await placeQueens(page, ['a1', 'b5', 'c8', 'd6', 'e3', 'f7', 'g2', 'h4']);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(8);
  await page.reload();
  await page.click('#statsBtn');
  await expect(page.locator('#queenBest')).toHaveText('8');
  await page.keyboard.press('Escape');
  await page.click('#dominationBtn');
  await expect(page.locator('#dominationBtn')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await page.click('#exampleBtn');
  await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(5);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MIN.Q.pb)).toBe(64);
  await page.click('#clearBtn');
  await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(0);
  await placeQueens(page, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MIN.Q.pb)).toBe(7);
  await page.click('#clearBtn');
  await page.click('#statsBtn');
  await page.click('#resetBtn');
  await expect(page.locator('#resetConfirm')).toBeVisible();
  await page.click('#confirmReset');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MIN.Q.pb)).toBe(64);
  await expect(page.locator('#statsPanel')).not.toHaveClass(/scores-resetting/);
  expect(errors).toEqual([]);
});

test('corrupted storage and blocked storage still allow solving', async ({ browser }) => {
  for (const blocked of [false, true]) {
    const context = await browser.newContext();
    await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
    await context.addInitScript(blocked => {
      if (blocked) {
        Object.defineProperty(window, 'localStorage', { get() { throw new Error('Blocked'); } });
      } else {
        localStorage.setItem('scores', '{');
        localStorage.setItem('gameMode', 'invalid');
        localStorage.setItem('soundMode', 'not JSON');
        localStorage.setItem('hilight', 'null');
      }
    }, blocked);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await ready(page);
    await page.getByRole('button', { name: 'Place rook', exact: true }).click();
    await page.click('#exampleBtn');
    await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(8);
    expect(errors).toEqual([]);
    await context.close();
  }
});

test('all solvers produce optimal valid positions with deterministic randomness', async ({ page }) => {
  await ready(page);
  const failures = await page.evaluate(async () => {
    const { solve } = await import('/scripts/solver.js');
    const { findIssues } = await import('/scripts/findIssues.js');
    const { fenToObj } = await import('/scripts/chessboard-element.bundled.js');
    const expected = { MAX: [16, 8, 8, 14, 32, 32], MIN: [9, 5, 8, 8, 12, 28] };
    const pieces = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'];
    const failures = [];
    const original = Math.random;
    let seed = 42;
    Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32);
    try {
      for (const mode of ['MAX', 'MIN']) {
        for (const [index, piece] of pieces.entries()) {
          for (let i = 0; i < 500; i++) {
            let position = solve(piece, mode);
            if (typeof position === 'string') position = fenToObj(position);
            if (Object.keys(position).length !== expected[mode][index] || findIssues(position, mode).length) {
              failures.push({ mode, piece, position });
              break;
            }
          }
        }
      }
    } finally {
      Math.random = original;
    }
    return failures;
  });
  expect(failures).toEqual([]);
});

test('validator handles knight moves, pawn direction, mixed pieces and empty boards', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const { findIssues } = await import('/scripts/findIssues.js');
    return {
      knight: findIssues({ a1: 'wN', b3: 'wN' }, 'MAX').sort(),
      knightSafe: findIssues({ a1: 'wN', b2: 'wN' }, 'MAX'),
      pawn: findIssues({ b2: 'wP', a1: 'wP' }, 'MAX'),
      pawnSafe: findIssues({ a1: 'wP', a2: 'wP' }, 'MAX'),
      mixed: findIssues({ a1: 'wQ', b3: 'wQ', c5: 'wN' }, 'MAX'),
      emptyMax: findIssues({}, 'MAX').length,
      emptyMin: findIssues({}, 'MIN').length,
    };
  });
  expect(result).toEqual({ knight: ['a1', 'b3'], knightSafe: [], pawn: ['a1'], pawnSafe: [], mixed: ['c5'], emptyMax: 0, emptyMin: 64 });
});

test('offline reload serves the game and activation preserves unrelated caches', async ({ page, context }) => {
  // Seed caches before first registration so activation must clean up only its own.
  await page.goto('/README.md');
  await page.evaluate(async () => {
    const scope = `${location.origin}/`;
    await caches.open('another-app-cache');
    await caches.open(`chess-domination-${scope}-v1`);
  });
  await ready(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  expect(await page.evaluate(() => caches.keys())).toContain('another-app-cache');
  expect(await page.evaluate(() => caches.keys())).not.toContain('chess-domination-http://127.0.0.1:8765/-v1');
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await page.click('#exampleBtn');
  await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(8);
  expect(await page.evaluate(async () => {
    const urls = ['scripts/storage.js', 'style/global.css', 'img/pieces/wQ.webp', 'sounds/beeps.mp3', 'manifest.json'];
    return Promise.all(urls.map(async url => (await fetch(url)).ok));
  })).toEqual([true, true, true, true, true]);
});

test('mode switch remains clickable on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await ready(page);
  await page.click('#dominationBtn');
  await expect(page.locator('#dominationBtn')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await page.click('#exampleBtn');
  await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(5);
});

const viewports = [
  [320, 568], [375, 667], [390, 844], [768, 1024], // portrait
  [568, 320], [667, 375], [844, 390], [1024, 768], // landscape
  [1366, 768], [1920, 1080], [2560, 1080], // desktop
];
for (const [width, height] of viewports) {
  test(`layout fits ${width}x${height} without scrolling or overlap`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await ready(page);
    await page.getByRole('button', { name: 'Place queen', exact: true }).click();
    await page.click('#exampleBtn');
    const layout = await page.evaluate(() => {
      const rect = (el, selector) => {
        const r = el.getBoundingClientRect();
        return r.width && r.height ? { selector, left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
      };
      const content = ['#topbar', '#board', '#options', '#statsPanel']
        .map(selector => rect(document.querySelector(selector), selector)).filter(Boolean);
      const controls = [...document.querySelectorAll('#topbar > *, #options button'), ...document.querySelector('#board').shadowRoot.querySelectorAll('[id^="spare-w"]')]
        .map(el => rect(el, el.id || el.className)).filter(Boolean);
      return {
        scroll: [document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight],
        content,
        controls,
      };
    });
    expect(layout.scroll).toEqual([width, height]);
    const inside = r => r.left >= -0.5 && r.top >= -0.5 && r.right <= width + 0.5 && r.bottom <= height + 0.5;
    expect(layout.content.filter(r => !inside(r))).toEqual([]);
    expect(layout.controls.filter(r => !inside(r))).toEqual([]);
    const overlaps = [];
    layout.content.forEach((a, i) => layout.content.slice(i + 1).forEach(b => {
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) {
        overlaps.push([a.selector, b.selector]);
      }
    }));
    expect(overlaps).toEqual([]);
    expect(layout.content.map(r => r.selector)).toContain('#options');
  });
}

test('scores open in a dismissible popup on short screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await ready(page);
  await expect(page.locator('#statsPanel')).toBeHidden();
  await page.click('#statsBtn');
  await expect(page.locator('#statsPanel')).toBeVisible();
  await page.click('#resetBtn');
  await page.keyboard.press('Escape');
  await expect(page.locator('#resetConfirm')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#statsPanel')).toBeHidden();
  await page.click('#statsBtn');
  await page.click('#statsClose');
  await expect(page.locator('#statsPanel')).toBeHidden();
});

const eightQueens = { a1: 'wQ', b5: 'wQ', c8: 'wQ', d6: 'wQ', e3: 'wQ', f7: 'wQ', g2: 'wQ', h4: 'wQ' };

test('a solved board opens the results screen once per solve; examples and first load request no ad', async ({ page }) => {
  const loads = [];
  await page.route('https://ihtfy.com/ads/v1.js', route => {
    loads.push(route.request().url());
    route.fulfill({ contentType: 'text/javascript', body: 'window.ihtfyAds = { show: (box, key) => (window.__shown ??= []).push(key) };' });
  });
  await ready(page);
  await page.waitForTimeout(600);
  expect(loads).toEqual([]);
  await page.click('#nonAttackingBtn');
  await page.click('#exampleBtn');
  await page.waitForTimeout(900);
  expect(loads).toEqual([]);
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.click('#clearBtn');
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect(page.locator('#solvedPanel')).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('#solvedPanel').closest('dialog'))).toBeNull();
  await expect(page.locator('#solvedPanel .ad p')).toHaveText('Advertisements');
  await expect(page.locator('#solvedPanel .ad a')).toHaveAttribute('href', 'https://ihtfy.com/privacy/');
  await expect(page.locator('#adBox')).toHaveAttribute('data-ad-slot', '6470163205');
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  expect(loads).toHaveLength(1);
  await expect(page.locator('#playAgainBtn')).toBeFocused();
  await expect(page.locator('.header-actions')).toHaveCSS('visibility', 'hidden');
  await page.keyboard.press('Escape');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await expect(page.locator('#adBox')).toBeEmpty();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);
  await page.click('#clearBtn');
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(2);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
});

// Each box as the loader fills it: a fixed-size unit of the size asked for.
const fillingLoader = 'window.ihtfyAds = { show(box) { const [w, h] = box.dataset.adSize.split("x"); const ad = document.createElement("ins"); ad.style.cssText = `display:inline-block;width:${w}px;height:${h}px`; box.append(ad); (window.__shown ??= []).push(box.dataset.adSize); } };';
// A third entry is the size a window too short for the stylesheet's size steps down to.
const resultsCases = [[360, 640], [390, 720], [390, 750], [412, 800], [1280, 800], [1440, 720], [375, 560], [360, 400], [1440, 620, '320x100']];
for (const [width, height, smaller] of resultsCases) {
  test(`at ${width}x${height} the results ad is in view, clear of every control, and does not shift the screen`, async ({ page }) => {
    await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: fillingLoader }));
    await page.setViewportSize({ width, height });
    await page.goto('/?adtest=on');
    await page.waitForFunction(() => document.querySelector('#board')?.sparePieces);
    await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
    await expect(page.locator('#solvedPanel')).toBeVisible();
    const measure = () => page.evaluate(() => {
      const rect = el => { const { left, top, right, bottom } = el.getBoundingClientRect(); return { left, top, right, bottom }; };
      const box = rect(document.querySelector('#adBox'));
      const controls = [...document.querySelectorAll('#app button, #app a')].filter(el => getComputedStyle(el).visibility !== 'hidden' && el.offsetParent);
      const gaps = controls.map(el => {
        const r = el.getBoundingClientRect();
        return Math.hypot(Math.max(0, r.left - box.right, box.left - r.right), Math.max(0, r.top - box.bottom, box.top - r.bottom));
      });
      const main = rect(document.querySelector('#playAgainBtn'));
      const text = rect(document.querySelector('#solved-title'));
      return { box, main, text, gaps, controls: controls.length, size: document.querySelector('#adBox').dataset.adSize, inView: [box, main, text].every(r => r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight), scroll: [document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight] };
    });
    const before = await measure();
    await expect.poll(() => page.evaluate(() => window.__shown)).toEqual([before.size]);
    const after = await measure();
    expect(after).toEqual(before);
    expect(before.size).toBe(smaller ?? (height >= 576 ? '300x250' : height >= 425 ? '320x100' : '320x50'));
    expect(before.inView).toBe(true);
    expect(before.scroll).toEqual([width, height]);
    expect(before.controls).toBeGreaterThanOrEqual(3);
    for (const gap of before.gaps) expect(gap).toBeGreaterThanOrEqual(50);
  });
}

// Where the results ad and the screen's text and buttons are, and whether the screen holds them all without scrolling.
const resultsLayout = page => page.evaluate(() => {
  const inView = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
  };
  const panel = document.querySelector('#solvedPanel');
  const box = document.querySelector('#adBox');
  const ad = box.getBoundingClientRect();
  const controls = [...document.querySelectorAll('#app button, #app a')].filter(el => getComputedStyle(el).visibility !== 'hidden' && el.offsetParent);
  const gaps = controls.map(el => {
    const r = el.getBoundingClientRect();
    return Math.hypot(Math.max(0, r.left - ad.right, ad.left - r.right), Math.max(0, r.top - ad.bottom, ad.top - r.bottom));
  });
  return {
    size: box.offsetWidth ? `${box.offsetWidth}x${box.offsetHeight}` : '',
    filled: box.children.length,
    boxInView: inView(box),
    labelInView: inView(document.querySelector('#solvedPanel .ad p')),
    textInView: ['#solved-title', '#solved-text', '#playAgainBtn', '#backBtn'].every(selector => inView(document.querySelector(selector))),
    panelScrolls: panel.scrollHeight > panel.clientHeight || panel.scrollWidth > panel.clientWidth,
    minGap: Math.min(...gaps),
  };
});

test('turning a phone with the results open keeps the ad and both buttons in the first screen', async ({ page }) => {
  await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: fillingLoader }));
  await page.setViewportSize({ width: 360, height: 760 });
  await ready(page);
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual(['300x250']);
  await page.setViewportSize({ width: 760, height: 360 });
  // The 300×250 box doesn't fit on its side; it goes at once, and a 320×50 one takes its place.
  await expect.poll(async () => (await resultsLayout(page)).size).toBe('320x50');
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual(['300x250', '320x50']);
  const turned = await resultsLayout(page);
  expect(turned).toMatchObject({ size: '320x50', filled: 1, boxInView: true, labelInView: true, textInView: true, panelScrolls: false });
  expect(turned.minGap).toBeGreaterThanOrEqual(50);
  // Turned back, the smaller ad still fits, so it stays and nothing new is asked for.
  await page.setViewportSize({ width: 360, height: 760 });
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__shown)).toEqual(['300x250', '320x50']);
  expect(await resultsLayout(page)).toMatchObject({ size: '320x50', filled: 1, boxInView: true, textInView: true, panelScrolls: false });
  // The next visit sizes its box from the window again, not from the last ad.
  await page.click('#playAgainBtn');
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual(['300x250', '320x50', '300x250']);
  expect((await resultsLayout(page)).size).toBe('300x250');
});

test('a window that grows just enough for the rosette keeps the results ad it has', async ({ page }) => {
  await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: fillingLoader }));
  await page.setViewportSize({ width: 1440, height: 719 });
  await ready(page);
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual(['300x250']);
  // At 720 px the stylesheet allows the rosette, but the ad and the rosette don't both fit.
  await page.setViewportSize({ width: 1440, height: 720 });
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__shown)).toEqual(['300x250']);
  expect(await resultsLayout(page)).toMatchObject({ size: '300x250', filled: 1, boxInView: true, textInView: true, panelScrolls: false });
});

test('a screen too short for any results ad leaves it out and keeps the result and buttons in view', async ({ page }) => {
  await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: fillingLoader }));
  await page.setViewportSize({ width: 568, height: 320 });
  await ready(page);
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect(page.locator('#solvedPanel')).toBeVisible();
  await expect(page.locator('#solvedPanel .ad')).toBeHidden();
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__shown)).toBeUndefined();
  expect(await resultsLayout(page)).toMatchObject({ size: '', textInView: true, panelScrolls: false });
  // Turned upright, the screen holds a box again and gets one.
  await page.setViewportSize({ width: 320, height: 568 });
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual(['320x100']);
  const upright = await resultsLayout(page);
  expect(upright).toMatchObject({ size: '320x100', boxInView: true, labelInView: true, textInView: true, panelScrolls: false });
  expect(upright.minGap).toBeGreaterThanOrEqual(50);
});

test('the results ad is one box that a new solve replaces, and the play screen and dialogs have none', async ({ page }) => {
  await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: fillingLoader }));
  await page.setViewportSize({ width: 390, height: 750 });
  await ready(page);
  await page.click('#statsBtn');
  await page.keyboard.press('Escape');
  await page.click('#aboutBtn');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-ad-slot]:visible')).toHaveCount(0);
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect(page.locator('#solvedPanel')).toBeVisible();
  await expect(page.locator('[data-ad-slot]:visible')).toHaveCount(1);
  await expect(page.locator('dialog [data-ad-slot]')).toHaveCount(0);
  await page.click('#backBtn');
  await expect(page.locator('#adBox')).toBeEmpty();
  await expect(page.locator('[data-ad-slot]:visible')).toHaveCount(0);
});

test('a buyer gets no results ad box and no space for one', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ihtfy-ad-free', 'token'));
  await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: `window.ihtfyAds = { adFree: async () => true, show() { window.__asked = true; } };` }));
  await page.setViewportSize({ width: 390, height: 750 });
  await ready(page);
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect(page.locator('#solvedPanel')).toBeVisible();
  await expect(page.locator('#solvedPanel .ad')).toBeHidden();
  expect(await page.locator('#adBox').evaluate(box => box.offsetHeight)).toBe(0);
  expect(await page.evaluate(() => window.__asked)).toBeUndefined();
});

const railCases = [
  [390, 844, ''], [1280, 800, ''], [1440, 900, ''], [1440, 850, '160x600'], [1440, 851, ''],
  [1366, 768, '160x600'], [1536, 864, '160x600'], [1920, 1080, '300x600'], [2560, 1080, '300x600'],
];
for (const [width, height, size] of railCases) {
  test(`at ${width}x${height} the ad beside the board is ${size || 'absent'} and the board keeps its size`, async ({ browser }) => {
    const boards = [];
    for (const buyer of [true, false]) {
      const context = await browser.newContext({ viewport: { width, height } });
      await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
      if (buyer) {
        await context.addInitScript(() => localStorage.setItem('ihtfy-ad-free', 'token'));
        await context.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: 'window.ihtfyAds = { adFree: async () => true, show() {} };' }));
      }
      const page = await context.newPage();
      await ready(page);
      if (buyer) await page.waitForFunction(() => window.ihtfyAds);
      const layout = await page.evaluate(() => {
        const board = document.querySelector('#board').getBoundingClientRect();
        const box = document.querySelector('#playAdBox');
        if (!box?.offsetWidth) return { board: [board.width, board.height], size: '' };
        const ad = box.getBoundingClientRect();
        const controls = [...document.querySelectorAll('#app button, #app a, #board'), ...document.querySelector('#board').shadowRoot.querySelectorAll('[id^="spare-w"]')];
        const gap = Math.min(...controls.map(el => {
          const r = el.getBoundingClientRect();
          return Math.hypot(Math.max(0, r.left - ad.right, ad.left - r.right), Math.max(0, r.top - ad.bottom, ad.top - r.bottom));
        }));
        return { board: [board.width, board.height], size: `${ad.width}x${ad.height}`, gap, inside: ad.right <= innerWidth && ad.bottom <= innerHeight && ad.top >= 0 };
      });
      layout.scroll = await page.evaluate(() => [document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight]);
      expect(layout.scroll).toEqual([width, height]);
      if (buyer) {
        await expect(page.locator('#playAd')).toBeHidden();
      } else {
        expect(layout.size).toBe(size);
        if (size) {
          expect(layout.gap).toBeGreaterThanOrEqual(150);
          expect(layout.inside).toBe(true);
          await expect(page.locator('#playAd p')).toHaveText('Advertisements');
          await expect(page.locator('#playAd a')).toHaveAttribute('href', 'https://ihtfy.com/privacy/');
        }
      }
      boards.push(layout.board);
      await context.close();
    }
    expect(boards[1]).toEqual(boards[0]);
  });
}

test('the ad beside the board steps aside while the results show their own, at any window size', async ({ page }) => {
  await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: fillingLoader }));
  await page.clock.install();
  await page.setViewportSize({ width: 1920, height: 850 });
  await ready(page);
  await page.locator('[data-square="e4"]').click();
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual(['300x600']);
  await page.locator('#board').evaluate((board, position) => board.setPosition(position, false), eightQueens);
  await expect(page.locator('#solvedPanel')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual(['300x600', '300x250']);
  const visibleAds = () => page.locator('ins:visible');
  await expect(page.locator('#playAd')).toBeHidden();
  // No ad stays on the page out of view.
  await expect(page.locator('#playAdBox')).toBeEmpty();
  await expect(visibleAds()).toHaveCount(1);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.setViewportSize({ width: 1920, height: 850 });
  await expect(page.locator('#playAd')).toBeHidden();
  await expect(visibleAds()).toHaveCount(1);
  // Back on the board within the last rail ad's minute, the rail returns empty, and stays so while
  // the board is left alone; the next new game after the minute brings its ad.
  await page.click('#backBtn');
  await expect(page.locator('#playAd')).toBeVisible();
  await page.clock.runFor(90_000);
  await expect(page.locator('#playAdBox')).toBeEmpty();
  expect(await page.evaluate(() => window.__shown)).toEqual(['300x600', '300x250']);
  await page.click('#clearBtn');
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual(['300x600', '300x250', '300x600']);
  await expect(visibleAds()).toHaveCount(1);
});

test('a buyer never sees the ad rail or a board shift while the page script is slow', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.addInitScript(() => {
    localStorage.setItem('ihtfy-ad-free', 'token');
    // One sample per frame until the delayed script has run.
    window.__samples = [];
    const sample = () => {
      const rail = document.querySelector('#playAd');
      const app = document.querySelector('.app');
      if (rail && app) {
        const { left, width } = app.getBoundingClientRect();
        window.__samples.push({ rail: getComputedStyle(rail).display, left, width });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.route('**/scripts/main.js', async route => {
    const response = await route.fetch();
    await new Promise(resolve => setTimeout(resolve, 1500));
    await route.fulfill({ response });
  });
  await ready(page);
  await page.waitForTimeout(300);
  const samples = await page.evaluate(() => window.__samples);
  expect(samples.length).toBeGreaterThan(30);
  expect(samples.filter(frame => frame.rail !== 'none')).toEqual([]);
  expect(new Set(samples.map(frame => `${frame.left},${frame.width}`)).size).toBe(1);
});

test('the ad beside the board loads only after the first tap, and dialogs stay 150px clear of it', async ({ page }) => {
  const loads = [];
  await page.route('https://ihtfy.com/ads/v1.js', route => {
    loads.push(route.request().url());
    route.fulfill({ contentType: 'text/javascript', body: 'window.ihtfyAds = { show: (box, key) => (window.__shown ??= []).push([box.dataset.adSize, key]) };' });
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await ready(page);
  await page.waitForTimeout(600);
  expect(loads).toEqual([]);
  await page.locator('[data-square="e4"]').click();
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual([['160x600', 'play/1']]);
  const adLeft = await page.locator('#playAdBox').evaluate(box => box.getBoundingClientRect().left);
  for (const [button, dialog] of [['#statsBtn', '#statsPanel'], ['#aboutBtn', '#instructions']]) {
    await page.click(button);
    const right = await page.locator(dialog).evaluate(el => Math.max(el.getBoundingClientRect().right, innerWidth - parseFloat(getComputedStyle(el, '::backdrop').right)));
    expect(adLeft - right).toBeGreaterThanOrEqual(150);
    await page.keyboard.press('Escape');
  }
});

test('the ad beside the board comes back when the ad-free token is not valid, and the board keeps its size', async ({ page }) => {
  await page.route('https://ihtfy.com/ads/v1.js', route => route.fulfill({ contentType: 'text/javascript', body: 'window.ihtfyAds = { adFree: async () => false, show: (box, key) => (window.__shown ??= []).push([box.dataset.adSize, key]) };' }));
  await page.addInitScript(() => localStorage.setItem('ihtfy-ad-free', 'not-a-token'));
  await page.setViewportSize({ width: 1366, height: 768 });
  const boardWidth = () => page.locator('#board').evaluate(board => board.getBoundingClientRect().width);
  await ready(page);
  const before = await boardWidth();
  await expect(page.locator('#playAdBox')).toHaveCSS('width', '160px');
  expect(await boardWidth()).toBe(before);
  await page.locator('[data-square="e4"]').click();
  await expect.poll(() => page.evaluate(() => window.__shown)).toEqual([['160x600', 'play/1']]);
});

test('an example position never records a personal best', async ({ page }) => {
  await ready(page);
  for (const mode of ['#nonAttackingBtn', '#dominationBtn']) {
    await page.click(mode);
    for (const piece of ['queen', 'rook', 'knight']) {
      await page.getByRole('button', { name: `Place ${piece}`, exact: true }).click();
      await page.click('#exampleBtn');
      await expect(page.locator('#exampleBtn')).toBeEnabled();
    }
  }
  // Saving gives the scores a random generation id; every record must still be the default.
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('scores')));
  expect(saved.generation).toEqual(expect.any(String));
  expect({ ...saved, generation: null }).toEqual(await page.evaluate(async () => (await import('/scripts/storage.js')).defaultScores));
});

test('rebuilding an example by hand after clearing the board records the best', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await page.click('#exampleBtn');
  await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(8);
  const squares = await page.evaluate(() => Object.keys(document.querySelector('#board').position));
  await page.click('#clearBtn');
  await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(0);
  await placeQueens(page, squares);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(8);
});

test('touching an example makes it the player\'s board', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await page.click('#exampleBtn');
  await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(8);
  const [first] = await page.evaluate(() => Object.keys(document.querySelector('#board').position));
  await page.getByRole('button', { name: `${first[0]} ${first[1]}, Queen`, exact: true }).click();
  await placeQueens(page, [first]);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(8);
});

test('reset asks first, and keeping the scores changes nothing', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await placeQueens(page, ['a1']);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
  await page.click('#statsBtn');
  await page.click('#resetBtn');
  await expect(page.locator('#resetConfirm')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
  await page.click('#cancelReset');
  await expect(page.locator('#resetConfirm')).toBeHidden();
  await expect(page.locator('#statsPanel')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
  await page.click('#resetBtn');
  await page.keyboard.press('Escape');
  await expect(page.locator('#resetConfirm')).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
  await page.click('#resetBtn');
  await page.click('#confirmReset');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);
});

test('toggling highlights after Reset scores does not re-record the solved board still showing', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await placeQueens(page, ['a1', 'b5', 'c8', 'd6', 'e3', 'f7', 'g2', 'h4']);
  await expect(page.locator('#solvedPanel')).toBeVisible();
  await page.locator('#backBtn').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.click('#statsBtn');
  await expect(page.locator('#queenBest')).toHaveText('8');
  await page.click('#resetBtn');
  await page.click('#confirmReset');
  await expect(page.locator('#queenBest')).toHaveText('–');
  await page.keyboard.press('Escape');
  await page.click('#highlightSwitch');
  await expect(page.locator('#highlightSwitch')).toHaveAttribute('aria-pressed', 'false');
  await page.click('#dominationBtn');
  await page.click('#nonAttackingBtn');
  // Wait past the 500 ms celebration delay so a regressed celebrate() would open Results.
  await page.waitForTimeout(600);
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.click('#statsBtn');
  await expect(page.locator('#queenBest')).toHaveText('–');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);
});

test('a reset in another tab or missed before pageshow is not undone by toggling highlights on a solved board', async ({ context }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  const first = await context.newPage();
  const second = await context.newPage();
  await ready(first);
  await ready(second);
  const queens = ['a1', 'b5', 'c8', 'd6', 'e3', 'f7', 'g2', 'h4'];
  const waitScoresLock = () => first.evaluate(() => navigator.locks.request('chess-domination-scores', () => {}));
  const solveAndReturn = async () => {
    await first.click('#clearBtn');
    await expect.poll(() => first.evaluate(() => Object.keys(document.querySelector('#board').position).length)).toBe(0);
    await first.getByRole('button', { name: 'Place queen', exact: true }).click();
    await placeQueens(first, queens);
    await expect(first.locator('#solvedPanel')).toBeVisible();
    await first.locator('#backBtn').focus();
    await first.keyboard.press('Enter');
    await expect(first.locator('#solvedPanel')).toBeHidden();
    await expect.poll(() => first.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(8);
  };
  const writeReset = (resets, generation) => first.evaluate(({ resets: count, generation: id }) => {
    localStorage.setItem('scores', JSON.stringify({
      resets: count,
      generation: id,
      MAX: { K: { pb: 0, wr: 16 }, Q: { pb: 0, wr: 8 }, R: { pb: 0, wr: 8 }, B: { pb: 0, wr: 14 }, N: { pb: 0, wr: 32 }, P: { pb: 0, wr: 32 } },
      MIN: { K: { pb: 64, wr: 9 }, Q: { pb: 64, wr: 5 }, R: { pb: 64, wr: 8 }, B: { pb: 64, wr: 8 }, N: { pb: 64, wr: 12 }, P: { pb: 64, wr: 28 } },
    }));
  }, { resets, generation });

  await solveAndReturn();
  await second.click('#statsBtn');
  await second.click('#resetBtn');
  await second.click('#confirmReset');
  await expect.poll(() => first.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);
  await first.click('#highlightSwitch');
  await expect(first.locator('#highlightSwitch')).toHaveAttribute('aria-pressed', 'false');
  await waitScoresLock();
  await first.click('#statsBtn');
  await expect(first.locator('#queenBest')).toHaveText('–');
  expect(await first.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);
  await first.keyboard.press('Escape');

  // Rebuild so the board is recorded again, then simulate a missed reset before toggling highlights.
  await solveAndReturn();
  await writeReset(2, 'missed-event');
  await first.click('#highlightSwitch');
  await expect(first.locator('#highlightSwitch')).toHaveAttribute('aria-pressed', 'true');
  await waitScoresLock();
  expect(await first.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);

  // Rebuild again, then simulate a reset before pageshow restore followed by a highlight toggle.
  await solveAndReturn();
  await writeReset(3, 'pageshow-reset');
  await first.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await first.click('#highlightSwitch');
  await expect(first.locator('#highlightSwitch')).toHaveAttribute('aria-pressed', 'false');
  await waitScoresLock();
  expect(await first.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);
});

test('queued saves and delayed Results stay suppressed across lock-held resets', async ({ page }) => {
  await ready(page);
  const queens = ['a1', 'b5', 'c8', 'd6', 'e3', 'f7', 'g2', 'h4'];
  const rooks = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8'];
  const holdLock = () => page.evaluate(() => new Promise(acquired => {
    navigator.locks.request('chess-domination-scores', () => new Promise(release => {
      window.__releaseScoresLock = release;
      acquired();
    }));
  }));
  const releaseLock = () => page.evaluate(async () => {
    window.__releaseScoresLock?.();
    delete window.__releaseScoresLock;
    await navigator.locks.request('chess-domination-scores', () => {});
  });
  const writeReset = (resets, generation) => page.evaluate(({ resets: count, generation: id }) => {
    localStorage.setItem('scores', JSON.stringify({
      resets: count,
      generation: id,
      MAX: { K: { pb: 0, wr: 16 }, Q: { pb: 0, wr: 8 }, R: { pb: 0, wr: 8 }, B: { pb: 0, wr: 14 }, N: { pb: 0, wr: 32 }, P: { pb: 0, wr: 32 } },
      MIN: { K: { pb: 64, wr: 9 }, Q: { pb: 64, wr: 5 }, R: { pb: 64, wr: 8 }, B: { pb: 64, wr: 8 }, N: { pb: 64, wr: 12 }, P: { pb: 64, wr: 28 } },
    }));
  }, { resets, generation });

  // 1. Place the solving queen and confirm Reset while the lock is held; toggling highlights must not restore the score.
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await placeQueens(page, queens.slice(0, 7));
  await holdLock();
  try {
    await page.evaluate(() => {
      const board = document.querySelector('#board');
      board.setPosition({ ...board.position, h4: 'wQ' }, false);
      document.querySelector('#statsBtn').click();
    });
    await page.click('#resetBtn');
    await page.click('#confirmReset');
  } finally {
    await releaseLock();
  }
  await page.keyboard.press('Escape');
  await page.click('#highlightSwitch');
  await page.evaluate(() => navigator.locks.request('chess-domination-scores', () => {}));
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);

  // 2. Missed cross-tab reset with two queued highlight toggles and a Clear while the lock is held.
  await page.click('#clearBtn');
  await placeQueens(page, queens);
  await expect(page.locator('#solvedPanel')).toBeVisible();
  await page.locator('#backBtn').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(8);
  await writeReset(2, 'missed-queued-toggles');
  await holdLock();
  try {
    await page.click('#highlightSwitch');
    await page.click('#highlightSwitch');
    await page.click('#clearBtn');
  } finally {
    await releaseLock();
  }
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);

  // 3. Missed cross-tab reset with a mode switch on 8 rooks while the lock is held past the 500 ms Results delay.
  await page.getByRole('button', { name: 'Place rook', exact: true }).click();
  await placeQueens(page, rooks);
  await expect(page.locator('#solvedPanel')).toBeVisible();
  await page.locator('#backBtn').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.R.pb)).toBe(8);
  await writeReset(3, 'missed-mode-switch');
  await holdLock();
  try {
    await page.click('#dominationBtn');
    await page.waitForTimeout(600);
    await expect(page.locator('#solvedPanel')).toBeHidden();
    // Delayed Results check also adopts the reset scores before the lock releases; check MAX where rooks had 8.
    await page.click('#nonAttackingBtn');
    await page.click('#statsBtn');
    await expect(page.locator('#rookBest')).toHaveText('–');
    await page.keyboard.press('Escape');
  } finally {
    await releaseLock();
  }
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MIN.R.pb)).toBe(64);

  // 4. Solve a board, open Scores before Results opens, miss a reset, then close Scores: Results stays hidden.
  await page.click('#clearBtn');
  await page.getByRole('button', { name: 'Place queen', exact: true }).click();
  await page.evaluate(() => {
    document.querySelector('#board').setPosition({
      a1: 'wQ', b5: 'wQ', c8: 'wQ', d6: 'wQ', e3: 'wQ', f7: 'wQ', g2: 'wQ', h4: 'wQ',
    }, false);
    document.querySelector('#statsBtn').click();
  });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(8);
  await page.waitForTimeout(600);
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await writeReset(4, 'missed-while-dialog-open');
  await page.keyboard.press('Escape');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.click('#statsBtn');
  await expect(page.locator('#queenBest')).toHaveText('–');
  await page.keyboard.press('Escape');

  // 5. Remote reset notice arriving while a post-reset solve is still queued keeps its Results and score.
  await page.click('#clearBtn');
  await holdLock();
  try {
    await page.evaluate(() => {
      document.querySelector('#board').setPosition({
        a1: 'wQ', b5: 'wQ', c8: 'wQ', d6: 'wQ', e3: 'wQ', f7: 'wQ', g2: 'wQ', h4: 'wQ',
      }, false);
    });
    await writeReset(5, 'reset-before-pending-solve');
    await page.evaluate(() => {
      const value = localStorage.getItem('scores');
      window.dispatchEvent(new StorageEvent('storage', { key: 'scores', newValue: value, storageArea: localStorage }));
    });
  } finally {
    await releaseLock();
  }
  await expect(page.locator('#solvedPanel')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(8);
});

test('two tabs keep each other\'s records, and a reset in one reaches the other', async ({ context }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('scores')));
  const first = await context.newPage();
  const second = await context.newPage();
  await ready(first);
  await ready(second);
  await first.getByRole('button', { name: 'Place queen', exact: true }).click();
  await placeQueens(first, ['a1']);
  await expect.poll(async () => (await stored(first)).MAX.Q.pb).toBe(1);
  // The second tab loaded before that record existed.
  await second.getByRole('button', { name: 'Place knight', exact: true }).click();
  await placeQueens(second, ['a1', 'a2']);
  await expect.poll(async () => (await stored(second)).MAX.N.pb).toBe(2);
  expect((await stored(second)).MAX.Q.pb).toBe(1);
  await first.click('#statsBtn');
  await first.click('#resetBtn');
  await first.click('#confirmReset');
  await expect.poll(async () => (await stored(first)).MAX.N.pb).toBe(0);
  await second.getByRole('button', { name: 'b 1, empty', exact: true }).click();
  await expect.poll(async () => (await stored(second)).MAX.N.pb).toBe(3);
  expect((await stored(second)).MAX.Q.pb).toBe(0);
});
