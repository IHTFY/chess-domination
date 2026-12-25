// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });

const eightQueens = { a1: 'wQ', b5: 'wQ', c8: 'wQ', d6: 'wQ', e3: 'wQ', f7: 'wQ', g2: 'wQ', h4: 'wQ' };

/**
 * Stand-in shared loader with full-screen ad break support.
 * Mirrors the real loader's buyer check: a browser holding `ihtfy-ad-free` gets no display ad
 * and no full-screen break request (adBreak resolves false without calling beforeAd/afterAd).
 */
const withBreaks = (page, { buyer = false } = {}) =>
  page.route('https://ihtfy.com/ads/v1.js', route =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `window.ihtfyAds = {
        async adFree() { return ${buyer} || Boolean(localStorage.getItem('ihtfy-ad-free')); },
        show(box, key) {
          if (${buyer} || localStorage.getItem('ihtfy-ad-free')) return;
          (window.__shown ??= []).push([box.dataset.adSize, key]);
          const [w, h] = (box.dataset.adSize || '300x250').split('x');
          const ad = document.createElement('ins');
          ad.style.cssText = 'display:inline-block;width:' + w + 'px;height:' + h + 'px';
          box.append(ad);
        },
        prepareBreaks(options) {
          (window.__prepared ??= []).push(options);
        },
        breakReady: () => Boolean(window.__ready),
        adBreak(options) {
          window.__ready = false;
          if (${buyer} || localStorage.getItem('ihtfy-ad-free')) {
            return Promise.resolve(false);
          }
          window.__asked = (window.__asked ?? 0) + 1;
          window.__lastAsk = { type: options.type, name: options.name };
          return new Promise(resolve => {
            window.__break = {
              start: () => options.beforeAd(),
              end() { options.afterAd(); resolve(true); },
              none: () => resolve(false),
              // A real full-screen ad adds #google_vignette to the address as it shows, and
              // steps Back off it with history.back() when it closes. That Back can land
              // before or after the ad says it ended.
              vignette() { location.hash = 'google_vignette'; },
              async closeVignette(backFirst) {
                const landed = new Promise(done => addEventListener('popstate', done, { once: true }));
                history.back();
                if (backFirst) {
                  await landed;
                  window.__resultsHiddenAfterBack = document.querySelector('#solvedPanel').hidden;
                }
                options.afterAd();
                resolve(true);
                await landed;
              },
            };
          });
        },
      };`,
    })
  );

const breakDue = page => page.evaluate(() => { window.__ready = true; });
const breakCall = (page, step) => page.evaluate(s => window.__break[s](), step);

async function ready(page) {
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
}

async function solveQueens(page) {
  await page.locator('#board').evaluate((board, pos) => board.setPosition(pos, false), eightQueens);
  await expect(page.locator('#solvedPanel')).toBeVisible();
}

test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(url => url.origin !== origin, route => route.abort());
});

test('a full-screen ad comes between puzzles when due, never on top of a results display ad', async ({ page }) => {
  await withBreaks(page);
  await ready(page);

  await solveQueens(page);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  expect(await page.evaluate(() => window.__prepared)).toEqual([{ sound: true }]);

  // A break that comes due while this screen's own display ad is up waits for a later puzzle.
  await breakDue(page);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
  expect(await page.evaluate(() => window.__asked)).toBeUndefined();

  // Next solve with a break due skips the results display ad and runs the full-screen ad on Play again.
  await solveQueens(page);
  await expect(page.locator('#solvedPanel .ad')).toBeHidden();
  await expect(page.locator('#adBox')).toBeEmpty();
  // Resizing while results are open keeps the display ad out.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await expect(page.locator('#solvedPanel .ad')).toBeHidden();
  expect(await page.evaluate(() => window.__shown)).toHaveLength(1);

  const playAgain = page.locator('#playAgainBtn');
  await expect(playAgain).toBeFocused();
  await playAgain.click();
  await breakCall(page, 'start');
  await expect(playAgain).not.toBeFocused();
  await expect(page.locator('#solvedPanel')).toBeVisible();
  await breakCall(page, 'end');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
  expect(await page.evaluate(() => window.__asked)).toBe(1);
  expect(await page.evaluate(() => window.__lastAsk)).toEqual({ type: 'next', name: 'play-again' });
});

for (const backFirst of [false, true]) {
  test(`closing a #google_vignette ad starts the new puzzle and clears the hash (${backFirst ? 'Back lands first' : 'Back lands last'})`, async ({ page }) => {
    await withBreaks(page);
    await ready(page);

    await solveQueens(page);
    await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
    await page.click('#playAgainBtn');
    await expect(page.locator('#solvedPanel')).toBeHidden();

    await breakDue(page);
    await solveQueens(page);
    await expect(page.locator('#solvedPanel .ad')).toBeHidden();

    // Watch every screen transition from tapping Play again through ad close.
    await page.evaluate(() => {
      const panel = document.querySelector('#solvedPanel');
      window.__screenChanges = [];
      new MutationObserver(() => {
        window.__screenChanges.push(panel.hidden);
      }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    });

    await page.click('#playAgainBtn');
    await breakCall(page, 'start');
    await page.evaluate(() => window.__break.vignette());
    await expect(page).toHaveURL(/#google_vignette$/);
    await expect(page.locator('#solvedPanel')).toBeVisible();
    await expect(page.locator('.layout')).toBeHidden();
    // Escape while the ad is up must not close Results underneath it.
    await page.keyboard.press('Escape');
    await expect(page.locator('#solvedPanel')).toBeVisible();
    expect(await page.evaluate(() => window.__screenChanges)).toEqual([]);

    await page.evaluate(first => window.__break.closeVignette(first), backFirst);
    if (backFirst) {
      expect(await page.evaluate(() => window.__resultsHiddenAfterBack)).toBe(false);
    }

    await expect(page.locator('#solvedPanel')).toBeHidden();
    await expect(page.locator('.layout')).toBeVisible();
    expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
    await expect(page).not.toHaveURL(/#/);
    // Only the single close transition when the ad ended, never a disruption meanwhile.
    expect(await page.evaluate(() => window.__screenChanges)).toEqual([true]);

    // The new puzzle is playable immediately.
    await page.getByRole('button', { name: 'a 1, empty', exact: true }).click();
    expect(await page.locator('#board').evaluate(board => board.position)).toEqual({ a1: 'wQ' });
  });
}

test('a leftover #google_vignette mark is dropped, so the next ad\'s close stays on this page', async ({ page }) => {
  await withBreaks(page);
  await page.goto('/#google_vignette');
  await page.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
  await expect(page).not.toHaveURL(/#/);
  await page.evaluate(() => { window.__samePage = true; });

  await solveQueens(page);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  await page.click('#playAgainBtn');
  await breakDue(page);
  await solveQueens(page);

  await page.click('#playAgainBtn');
  await breakCall(page, 'start');
  await page.evaluate(() => window.__break.vignette());
  await expect(page).toHaveURL(/#google_vignette$/);
  await page.evaluate(() => window.__break.closeVignette(false));

  await expect(page.locator('#solvedPanel')).toBeHidden();
  await expect(page).not.toHaveURL(/#/);
  expect(await page.evaluate(() => window.__samePage)).toBe(true);
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
});

test('sound is paused and silenced during a full-screen ad, then restored to the player\'s setting', async ({ page }) => {
  await page.addInitScript(() => {
    window.__played = [];
    window.__paused = 0;
    const OriginalAudio = window.Audio;
    window.Audio = function (...args) {
      const audio = new OriginalAudio(...args);
      audio.play = () => {
        window.__played.push(audio.src);
        return Promise.resolve();
      };
      audio.pause = () => {
        window.__paused++;
      };
      return audio;
    };
  });
  await withBreaks(page);
  await ready(page);

  await solveQueens(page);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();

  // With sound on: beforeAd pauses audio and blocks playback; afterAd restores it.
  await breakDue(page);
  await solveQueens(page);
  await page.evaluate(() => { window.__played = []; window.__paused = 0; });
  await page.click('#playAgainBtn');
  await breakCall(page, 'start');
  expect(await page.evaluate(() => window.__paused)).toBeGreaterThan(0);

  // Any board change while the ad is up plays no sound.
  await page.locator('#board').evaluate(board => board.setPosition({ a1: 'wQ' }, false));
  expect(await page.evaluate(() => window.__played)).toEqual([]);

  await breakCall(page, 'end');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await page.evaluate(() => { window.__played = []; });
  await page.getByRole('button', { name: 'a 1, empty', exact: true }).click();
  expect(await page.evaluate(() => window.__played.length)).toBe(1);

  // With sound turned off: prepareBreaks receives sound: false, and sound stays off after an ad.
  await page.click('#soundSwitch');
  await expect(page.locator('#soundSwitch')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => window.__prepared.at(-1))).toEqual({ sound: false });

  await breakDue(page);
  await solveQueens(page);
  await page.click('#playAgainBtn');
  await breakCall(page, 'start');
  await breakCall(page, 'end');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  await expect(page.locator('#soundSwitch')).toHaveAttribute('aria-pressed', 'false');

  await page.evaluate(() => { window.__played = []; });
  await page.getByRole('button', { name: 'a 1, empty', exact: true }).click();
  expect(await page.evaluate(() => window.__played)).toEqual([]);
});

test('keys never reach a results button under a full-screen ad, but work once an ad blocker hides it', async ({ page }) => {
  await withBreaks(page);
  await ready(page);

  await solveQueens(page);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();

  await breakDue(page);
  await solveQueens(page);
  await page.click('#playAgainBtn');
  await breakCall(page, 'start');
  // The ad covers the whole page from outside #app, as the real one does.
  await page.evaluate(() => {
    const ad = document.createElement('div');
    ad.id = 'fake-ad';
    ad.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#000';
    document.body.append(ad);
  });
  await page.waitForTimeout(2100);

  for (const id of ['#backBtn', '#playAgainBtn']) {
    await page.locator(id).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
  }
  await expect(page.locator('#solvedPanel')).toBeVisible();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);

  // An ad blocker hides the ad and the loader never says it ended: the keyboard still gets out.
  await page.evaluate(() => { document.getElementById('fake-ad').style.display = 'none'; });
  await page.locator('#backBtn').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);
});

test('a tap on a results button still gets out once an ad blocker hides the ad', async ({ page }) => {
  await withBreaks(page);
  await ready(page);

  await solveQueens(page);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();

  await breakDue(page);
  await solveQueens(page);
  await page.click('#playAgainBtn');
  await breakCall(page, 'start');
  await page.waitForTimeout(2100);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
});

test('leaving results before the ad starts refuses the ad and leaves the solved board intact', async ({ page }) => {
  await withBreaks(page);
  await ready(page);

  await solveQueens(page);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();

  await breakDue(page);
  await solveQueens(page);
  await page.click('#playAgainBtn');
  await page.keyboard.press('Escape');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);

  // Google answers late: beforeAd refuses the ad, and finishing does not clear the board.
  expect(await breakCall(page, 'start')).toBe(false);
  await breakCall(page, 'none');
  await page.waitForTimeout(200);
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);
});

test('Back to board never asks for a full-screen ad even when a break is due', async ({ page }) => {
  await withBreaks(page);
  await ready(page);

  await solveQueens(page);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();

  await breakDue(page);
  await solveQueens(page);
  await expect(page.locator('#solvedPanel .ad')).toBeHidden();
  await page.click('#backBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual(eightQueens);
  expect(await page.evaluate(() => window.__asked)).toBeUndefined();
});

test('a buyer from startup gets no display ad, no prepareBreaks, and no break request', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ihtfy-ad-free', 'token'));
  await withBreaks(page, { buyer: true });
  await ready(page);
  await page.waitForFunction(() => window.ihtfyAds);
  // Even if breakReady were true, the game never prepares or requests a break for a buyer.
  await breakDue(page);

  await solveQueens(page);
  await expect(page.locator('#solvedPanel .ad')).toBeHidden();
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
  expect(await page.evaluate(() => ({
    prepared: window.__prepared,
    shown: window.__shown,
    asked: window.__asked,
  }))).toEqual({ prepared: undefined, shown: undefined, asked: undefined });
});

test('a player who buys ad-free mid-game gets no break and starts the next puzzle at once', async ({ page }) => {
  await withBreaks(page);
  await ready(page);

  await solveQueens(page);
  await expect.poll(() => page.evaluate(() => window.__shown?.length)).toBe(1);
  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();

  // Player buys ad-free in another tab while playing the next puzzle.
  await page.evaluate(() => localStorage.setItem('ihtfy-ad-free', 'token'));
  await breakDue(page);
  await solveQueens(page);
  await expect(page.locator('#solvedPanel .ad')).toBeHidden();

  await page.click('#playAgainBtn');
  await expect(page.locator('#solvedPanel')).toBeHidden();
  expect(await page.locator('#board').evaluate(board => board.position)).toEqual({});
  expect(await page.evaluate(() => window.__asked)).toBeUndefined();
  expect(await page.evaluate(() => window.__break)).toBeUndefined();
});
