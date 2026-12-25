// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('simultaneous score writes from two tabs preserve both records', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const first = await context.newPage();
  const second = await context.newPage();
  for (const page of [first, second]) {
    await page.goto('/');
    await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  }
  // Pause the first renderer after its storage read and before its storage write.
  // The second renderer can continue, as it can in a real two-tab race.
  const source = readFileSync(new URL('../../scripts/main.js', import.meta.url), 'utf8');
  const lineNumber = source.split('\n').findIndex(line => line.includes("writeStored('scores', JSON.stringify({ ...scores, generation }))"));
  expect(lineNumber).toBeGreaterThan(0);
  const debuggerSession = await context.newCDPSession(first);
  await debuggerSession.send('Debugger.enable');
  const { breakpointId } = await debuggerSession.send('Debugger.setBreakpointByUrl', {
    url: `${baseURL}/scripts/main.js`, lineNumber,
  });
  const paused = new Promise(resolve => debuggerSession.once('Debugger.paused', resolve));
  const placingFirst = first.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ' }, false));
  await paused;
  try {
    await second.evaluate(() => {
      document.querySelector('#board').shadowRoot.querySelector('#spare-wN').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      document.querySelector('#board').setPosition({ a1: 'wN', a2: 'wN' }, false);
    });
    expect(await second.locator('#board').evaluate(board => board.position)).toEqual({ a1: 'wN', a2: 'wN' });
  } finally {
    await debuggerSession.send('Debugger.removeBreakpoint', { breakpointId });
    await debuggerSession.send('Debugger.resume');
    await placingFirst;
  }
  await expect.poll(async () => {
    const saved = await second.evaluate(() => JSON.parse(localStorage.getItem('scores')));
    return { queen: saved.MAX.Q.pb, knight: saved.MAX.N.pb };
  }, { message: 'The first tab overwrote the second tab\'s saved knight record' }).toEqual({ queen: 1, knight: 2 });
});

for (const resetFirst of [false, true]) {
  test(`a queued reset ${resetFirst ? 'before' : 'after'} a save clears older records`, async ({ context, baseURL }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    const first = await context.newPage();
    const second = await context.newPage();
    for (const page of [first, second]) {
      await page.goto('/');
      await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
    }
    await first.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ' }, false));
    await expect.poll(() => first.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
    await first.click('#statsBtn');
    await first.click('#resetBtn');
    // Hold the real shared lock so both operations are queued in a known order.
    await first.evaluate(() => {
      window.scoreLock = navigator.locks.request('chess-domination-scores', () => new Promise(resolve => {
        window.releaseScoreLock = resolve;
      }));
    });
    await first.waitForFunction(() => window.releaseScoreLock);
    const reset = () => first.click('#confirmReset');
    const save = () => second.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
    await (resetFirst ? reset() : save());
    await expect.poll(() => first.evaluate(async () => (await navigator.locks.query()).pending.length)).toBe(1);
    await (resetFirst ? save() : reset());
    await expect.poll(() => first.evaluate(async () => (await navigator.locks.query()).pending.length)).toBe(2);
    await first.evaluate(() => window.releaseScoreLock());
    await expect.poll(() => second.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('scores'));
      return { queen: saved.MAX.Q.pb, rook: saved.MAX.R.pb };
    })).toEqual({ queen: 0, rook: resetFirst ? 1 : 0 });
    await second.click('#statsBtn');
    await expect(second.locator('#queenBest')).toHaveText('–');
    await expect(second.locator('#rookBest')).toHaveText(resetFirst ? '1' : '–');
  });
}

for (const restored of [false, true]) {
  test(`a tab that missed a reset ${restored ? 'and came back from the page cache ' : ''}does not bring cleared records back`, async ({ context, baseURL }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    const stale = await context.newPage();
    const other = await context.newPage();
    // The stale tab never hears about the reset, as when its storage event is late or it sat in the page cache.
    await stale.addInitScript(() => addEventListener('storage', event => event.stopImmediatePropagation(), true));
    for (const page of [stale, other]) {
      await page.goto('/');
      await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
    }
    await stale.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false));
    await expect.poll(() => stale.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
    await other.click('#statsBtn');
    await other.click('#resetBtn');
    await other.click('#confirmReset');
    await expect.poll(() => other.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);
    if (restored) {
      await stale.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await stale.click('#statsBtn');
      await expect(stale.locator('#queenBest')).toHaveText('–');
      await stale.keyboard.press('Escape');
    }
    // Any board change saves; a valid rook board also records a new best after the reset.
    await stale.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
    await expect.poll(() => stale.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('scores'));
      return { queen: saved.MAX.Q.pb, rook: saved.MAX.R.pb };
    })).toEqual({ queen: 0, rook: 1 });
    await stale.click('#statsBtn');
    await expect(stale.locator('#queenBest')).toHaveText('–');
    await expect(stale.locator('#rookBest')).toHaveText('1');
  });
}

for (const locks of ['unavailable', 'blocked']) {
  test(`scores still save and reset when the lock API is ${locks}`, async ({ page, context, baseURL }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.addInitScript(locks => Object.defineProperty(navigator, 'locks', {
      value: locks === 'unavailable' ? undefined : {
        request: () => Promise.reject(new DOMException('Storage blocked', 'SecurityError')),
      },
    }), locks);
    await page.goto('/');
    await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
    await page.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ' }, false));
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
    await page.click('#statsBtn');
    await page.click('#resetBtn');
    await page.click('#confirmReset');
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(0);
    expect(errors).toEqual([]);
  });
}

test('a failed write keeps the in-session best when pieces are removed', async ({ page, context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await page.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ' }, false));
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'scores') throw new DOMException('Storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
    document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false);
  });
  await expect(page.locator('#queenBest')).toHaveText('3');
  await page.evaluate(async () => {
    document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ' }, false);
    await navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect(page.locator('#queenBest')).toHaveText('3');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
});

test('an inactive document lock rejection still saves the best without an unhandled error', async ({ page, context, baseURL }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'locks', {
      value: { request: () => Promise.reject(new DOMException('Document inactive', 'InvalidStateError')) },
    });
    document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false);
  });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
  expect(errors).toEqual([]);
});

test('an error inside a locked change is reported without running the change again', async ({ page, context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { withScoresLock } = await import('/scripts/storage.js');
    let calls = 0;
    try {
      await withScoresLock(() => {
        calls++;
        throw new DOMException('Change failed', 'SecurityError');
      });
    } catch (error) {
      return { calls, name: error.name, message: error.message };
    }
  });
  expect(result).toEqual({ calls: 1, name: 'SecurityError', message: 'Change failed' });
});

// A suspended tab misses storage events, and clearing site data starts the stored scores over.
for (const [resetBefore, restored] of [[true, true], [true, false], [false, false]]) {
  test(`a tab that missed a clear of site data${resetBefore ? ' after a reset' : ''}${restored ? ' and came back from the page cache' : ''} keeps the records earned since`, async ({ context, baseURL }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    const stale = await context.newPage();
    const fresh = await context.newPage();
    await stale.addInitScript(() => addEventListener('storage', event => event.stopImmediatePropagation(), true));
    await stale.goto('/');
    await stale.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
    if (resetBefore) {
      await stale.click('#statsBtn');
      await stale.click('#resetBtn');
      await stale.click('#confirmReset');
      await stale.keyboard.press('Escape');
    }
    await stale.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false));
    await expect.poll(() => stale.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
    await fresh.goto('/');
    await fresh.evaluate(() => localStorage.clear());
    await fresh.reload();
    await fresh.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
    await fresh.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
    await expect.poll(() => fresh.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.R.pb)).toBe(1);
    if (restored) await stale.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await stale.evaluate(() => document.querySelector('#board').setPosition({}, false));
    await stale.evaluate(() => navigator.locks.request('chess-domination-scores', () => {}));
    await fresh.reload();
    await fresh.click('#statsBtn');
    await expect(fresh.locator('#rookBest')).toHaveText('1');
    await expect(fresh.locator('#queenBest')).toHaveText('–');
  });
}

test('a reset this tab could not write stays in place when the next save succeeds', async ({ page, context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await page.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false));
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    window.restoreSetItem = () => { Storage.prototype.setItem = setItem; };
    Storage.prototype.setItem = function (key, value) {
      if (key === 'scores') throw new DOMException('Storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await page.click('#statsBtn');
  await page.click('#resetBtn');
  await page.click('#confirmReset');
  await expect(page.locator('#queenBest')).toHaveText('–');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
  await page.evaluate(() => {
    window.restoreSetItem();
    document.querySelector('#board').setPosition({ a1: 'wR' }, false);
  });
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { queen: saved.MAX.Q.pb, rook: saved.MAX.R.pb };
  })).toEqual({ queen: 0, rook: 1 });
});

const failScoreWrites = page => page.evaluate(() => {
  const setItem = Storage.prototype.setItem;
  window.restoreSetItem = () => { Storage.prototype.setItem = setItem; };
  Storage.prototype.setItem = function (key, value) {
    if (key === 'scores') throw new DOMException('Storage full', 'QuotaExceededError');
    return setItem.call(this, key, value);
  };
});

test('a reset this tab could not write gives way to a reset another tab saved while it was away', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const stale = await context.newPage();
  const other = await context.newPage();
  await stale.addInitScript(() => addEventListener('storage', event => event.stopImmediatePropagation(), true));
  await stale.goto('/');
  await stale.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await stale.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false));
  await expect.poll(() => stale.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
  await failScoreWrites(stale);
  await stale.click('#statsBtn');
  await stale.click('#resetBtn');
  await stale.click('#confirmReset');
  await expect(stale.locator('#queenBest')).toHaveText('–');
  await stale.keyboard.press('Escape');
  await other.goto('/');
  await other.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await other.click('#statsBtn');
  await other.click('#resetBtn');
  await other.click('#confirmReset');
  await other.keyboard.press('Escape');
  await other.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
  await expect.poll(() => other.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.R.pb)).toBe(1);
  await stale.evaluate(() => {
    window.restoreSetItem();
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    document.querySelector('#board').setPosition({}, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  expect(await stale.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.R.pb)).toBe(1);
  await stale.click('#statsBtn');
  await expect(stale.locator('#rookBest')).toHaveText('1');
});

test('a save from before a reset this tab could not write does not undo it', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const resetting = await context.newPage();
  const other = await context.newPage();
  for (const page of [resetting, other]) {
    await page.goto('/');
    await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  }
  await resetting.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false));
  await expect.poll(() => resetting.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
  await failScoreWrites(resetting);
  await resetting.click('#statsBtn');
  await resetting.click('#resetBtn');
  await resetting.click('#confirmReset');
  await expect(resetting.locator('#queenBest')).toHaveText('–');
  await resetting.evaluate(() => {
    window.nextStorageEvent = new Promise(resolve => addEventListener('storage', resolve, { once: true }));
  });
  // The other tab still holds the scores from before the reset and saves them.
  await other.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wN', a2: 'wN' }, false));
  await resetting.evaluate(() => window.nextStorageEvent);
  await expect(resetting.locator('#queenBest')).toHaveText('–');
  await resetting.keyboard.press('Escape');
  await resetting.evaluate(() => {
    window.restoreSetItem();
    document.querySelector('#board').setPosition({ a1: 'wR' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  expect(await resetting.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { queen: saved.MAX.Q.pb, rook: saved.MAX.R.pb };
  })).toEqual({ queen: 0, rook: 1 });
});

test('a best earned while writes fail survives another tab upgrading the same older save', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const failing = await context.newPage();
  const other = await context.newPage();
  // A save from the release before generation ids, in a tab that can't write and misses storage events.
  await failing.addInitScript(() => {
    if (!localStorage.getItem('scores')) localStorage.setItem('scores', JSON.stringify({ resets: 1, MAX: { Q: { pb: 2 } } }));
    addEventListener('storage', event => event.stopImmediatePropagation(), true);
    const setItem = Storage.prototype.setItem;
    window.restoreSetItem = () => { Storage.prototype.setItem = setItem; };
    Storage.prototype.setItem = function (key, value) {
      if (key === 'scores') throw new DOMException('Storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await failing.goto('/');
  await failing.waitForFunction(() => document.querySelector('#board')?.sparePieces);
  await failing.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
  await expect(failing.locator('#rookBest')).toHaveText('1');
  expect(await failing.evaluate(() => JSON.parse(localStorage.getItem('scores')).generation)).toBeUndefined();
  await other.goto('/');
  await other.waitForFunction(() => document.querySelector('#board')?.sparePieces && JSON.parse(localStorage.getItem('scores')).generation);
  await failing.evaluate(() => {
    window.restoreSetItem();
    document.querySelector('#board').setPosition({}, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  expect(await failing.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { queen: saved.MAX.Q.pb, rook: saved.MAX.R.pb };
  })).toEqual({ queen: 2, rook: 1 });
});

test('bests earned after storage reads start failing stay in memory', async ({ page, context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await page.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ' }, false));
  await page.click('#statsBtn');
  await page.click('#resetBtn');
  await page.click('#confirmReset');
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.R.pb)).toBe(1);
  await page.evaluate(() => {
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'scores') throw new DOMException('Storage blocked', 'SecurityError');
      return getItem.call(this, key);
    };
    document.querySelector('#board').setPosition({ a1: 'wN', a2: 'wN' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await page.click('#statsBtn');
  await expect(page.locator('#knightBest')).toHaveText('2');
  await expect(page.locator('#rookBest')).toHaveText('1');
});

test('a best this tab could not write survives another tab saving the same generation', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForFunction(() => document.querySelector('#board')?.sparePieces && JSON.parse(localStorage.getItem('scores'))?.generation);
  const failing = await context.newPage();
  await failing.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'scores') throw new DOMException('Storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await failing.goto('/');
  await failing.waitForFunction(() => document.querySelector('#board')?.sparePieces);
  await failing.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
  await expect(failing.locator('#rookBest')).toHaveText('1');
  await other.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ' }, false));
  await expect.poll(() => other.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(1);
  await expect(failing.locator('#queenBest')).toHaveText('1');
  await expect(failing.locator('#rookBest')).toHaveText('1');
});

test('a tab holding an older save without an id takes a save made after a clear it missed', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const fresh = await context.newPage();
  await fresh.goto('/');
  await fresh.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  // A save from the release before generation ids, which the stale tab can't upgrade because its writes fail.
  await fresh.evaluate(() => localStorage.setItem('scores', JSON.stringify({ MAX: { Q: { pb: 2 } } })));
  const stale = await context.newPage();
  await stale.addInitScript(() => {
    addEventListener('storage', event => { if (window.missEvents) event.stopImmediatePropagation(); }, true);
    const setItem = Storage.prototype.setItem;
    window.restoreSetItem = () => { Storage.prototype.setItem = setItem; };
    Storage.prototype.setItem = function (key, value) {
      if (key === 'scores') throw new DOMException('Storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await stale.goto('/');
  await stale.waitForFunction(() => document.querySelector('#board')?.sparePieces);
  await expect(stale.locator('#queenBest')).toHaveText('2');
  await stale.evaluate(() => { window.restoreSetItem(); window.missEvents = true; });
  await fresh.evaluate(() => localStorage.clear());
  await fresh.reload();
  await fresh.waitForFunction(() => document.querySelector('#board')?.sparePieces && JSON.parse(localStorage.getItem('scores'))?.generation);
  await stale.evaluate(() => { window.missEvents = false; });
  await fresh.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
  await expect(stale.locator('#rookBest')).toHaveText('1');
  await stale.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wB' }, false));
  await expect.poll(() => stale.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.B.pb)).toBe(1);
  expect(await stale.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { queen: saved.MAX.Q.pb, rook: saved.MAX.R.pb };
  })).toEqual({ queen: 0, rook: 1 });
});

test('a suspended tab with no resets does not bring cleared bests back when it wakes before a new tab loads', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const stale = await context.newPage();
  const clearer = await context.newPage();
  await stale.addInitScript(() => addEventListener('storage', event => event.stopImmediatePropagation(), true));
  await stale.goto('/');
  await stale.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await stale.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false));
  await expect.poll(() => stale.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
  // Another tab clears site data and closes before any new tab writes a fresh save.
  await clearer.goto('/');
  await clearer.evaluate(() => localStorage.clear());
  await clearer.close();
  await stale.evaluate(() => {
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    document.querySelector('#board').setPosition({ a1: 'wR' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  const fresh = await context.newPage();
  await fresh.goto('/');
  await fresh.waitForFunction(() => document.querySelector('#board')?.sparePieces);
  await fresh.click('#statsBtn');
  await expect(fresh.locator('#rookBest')).toHaveText('1');
  await expect(fresh.locator('#queenBest')).toHaveText('–');
});

test('a tab whose reset could not be written does not bring cleared bests back when site data is cleared', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const tab = await context.newPage();
  const other = await context.newPage();
  await tab.goto('/');
  await tab.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await tab.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wQ', b3: 'wQ', c5: 'wQ' }, false));
  await expect.poll(() => tab.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.Q.pb)).toBe(3);
  await failScoreWrites(tab);
  await tab.click('#statsBtn');
  await tab.click('#resetBtn');
  await tab.click('#confirmReset');
  await tab.keyboard.press('Escape');
  await tab.evaluate(() => document.querySelector('#board').setPosition({ a1: 'wR' }, false));
  await expect(tab.locator('#rookBest')).toHaveText('1');
  await tab.evaluate(() => {
    window.clearEvent = new Promise(resolve => addEventListener('storage', resolve, { once: true }));
  });
  await other.goto('/');
  await other.evaluate(() => localStorage.clear());
  await tab.evaluate(() => window.clearEvent);
  await tab.evaluate(() => {
    window.restoreSetItem();
    document.querySelector('#board').setPosition({}, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await other.reload();
  await other.waitForFunction(() => document.querySelector('#board')?.sparePieces);
  await other.click('#statsBtn');
  await expect(other.locator('#rookBest')).toHaveText('–');
  await expect(other.locator('#queenBest')).toHaveText('–');
});

test('a legacy tab whose upgrade write failed keeps cleared bests out of storage', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const legacy = await context.newPage();
  const clearer = await context.newPage();
  await legacy.addInitScript(() => {
    addEventListener('storage', event => event.stopImmediatePropagation(), true);
    if (!localStorage.getItem('scores')) {
      localStorage.setItem('scores', JSON.stringify({ resets: 0, MAX: { Q: { pb: 3 } } }));
    }
    const setItem = Storage.prototype.setItem;
    window.restoreSetItem = () => { Storage.prototype.setItem = setItem; };
    Storage.prototype.setItem = function (key, value) {
      if (key === 'scores') throw new DOMException('Storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await legacy.goto('/');
  await legacy.waitForFunction(() => document.querySelector('#board')?.sparePieces);
  await clearer.goto('/');
  await clearer.evaluate(() => localStorage.clear());
  await clearer.close();
  await legacy.evaluate(() => {
    window.restoreSetItem();
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    document.querySelector('#board').setPosition({ a1: 'wB' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect.poll(() => legacy.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { queen: saved.MAX.Q.pb, bishop: saved.MAX.B.pb };
  })).toEqual({ queen: 0, bishop: 1 });
});

test('a post-clear best earned during a failed write survives the first save from another tab', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const first = await context.newPage();
  const second = await context.newPage();
  const clearer = await context.newPage();
  for (const page of [first, second]) {
    await page.goto('/');
    await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
    await page.evaluate(() => {
      window.nextStorage = () => new Promise(resolve => addEventListener('storage', resolve, { once: true }));
      window.clearSeen = window.nextStorage();
    });
  }
  await clearer.goto('/');
  await clearer.evaluate(() => localStorage.clear());
  await clearer.close();
  for (const page of [first, second]) await page.evaluate(() => window.clearSeen);
  await failScoreWrites(first);
  await first.evaluate(() => {
    window.saveSeen = window.nextStorage();
    document.querySelector('#board').setPosition({ a1: 'wB' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect(first.locator('#bishopBest')).toHaveText('1');
  await second.evaluate(() => {
    document.querySelector('#board').setPosition({ a1: 'wR' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await first.evaluate(() => window.saveSeen);
  await first.evaluate(() => {
    window.restoreSetItem();
    document.querySelector('#board').setPosition({}, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect.poll(() => first.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { rook: saved.MAX.R.pb, bishop: saved.MAX.B.pb };
  })).toEqual({ rook: 1, bishop: 1 });
});

test('a reset that failed against cleared storage keeps a best written later by another tab', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const tab = await context.newPage();
  const other = await context.newPage();
  const clearer = await context.newPage();
  await tab.addInitScript(() => addEventListener('storage', event => { if (window.missEvents) event.stopImmediatePropagation(); }, true));
  for (const page of [tab, other]) {
    await page.goto('/');
    await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
    await page.evaluate(() => {
      window.clearSeen = new Promise(resolve => addEventListener('storage', resolve, { once: true }));
    });
  }
  await clearer.goto('/');
  await clearer.evaluate(() => localStorage.clear());
  await clearer.close();
  for (const page of [tab, other]) await page.evaluate(() => window.clearSeen);
  await failScoreWrites(tab);
  await tab.evaluate(() => { window.missEvents = true; });
  await tab.click('#statsBtn');
  await tab.click('#resetBtn');
  await tab.click('#confirmReset');
  await tab.keyboard.press('Escape');
  await other.evaluate(() => {
    document.querySelector('#board').setPosition({ a1: 'wR' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect.poll(() => other.evaluate(() => JSON.parse(localStorage.getItem('scores')).MAX.R.pb)).toBe(1);
  await tab.evaluate(() => {
    window.restoreSetItem();
    document.querySelector('#board').setPosition({ a1: 'wB' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect.poll(() => tab.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { rook: saved.MAX.R.pb, bishop: saved.MAX.B.pb };
  })).toEqual({ rook: 1, bishop: 1 });
});

test('a delayed first-save storage event does not merge an unwritten best past a second clear', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const first = await context.newPage();
  const second = await context.newPage();
  await first.goto('/');
  await first.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await first.evaluate(() => {
    window.clearSeen = new Promise(resolve => addEventListener('storage', resolve, { once: true }));
  });
  await second.goto('/');
  await second.evaluate(() => localStorage.clear());
  await first.evaluate(() => window.clearSeen);
  await failScoreWrites(first);
  await first.evaluate(() => {
    document.querySelector('#board').setPosition({ a1: 'wB' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect(first.locator('#bishopBest')).toHaveText('1');
  // Simulate storage moving to a newer post-clear generation before the first save event runs:
  // writing in this tab changes storage without firing a competing storage event, then we
  // dispatch the delayed first-save event carrying the earlier generation id.
  await first.evaluate(() => {
    window.restoreSetItem();
    localStorage.setItem('scores', JSON.stringify({
      resets: 0,
      generation: 'second-clear-gen',
      MAX: { K: { pb: 0, wr: 16 }, Q: { pb: 0, wr: 8 }, R: { pb: 1, wr: 8 }, B: { pb: 0, wr: 14 }, N: { pb: 0, wr: 32 }, P: { pb: 0, wr: 32 } },
      MIN: { K: { pb: 64, wr: 9 }, Q: { pb: 64, wr: 5 }, R: { pb: 64, wr: 8 }, B: { pb: 64, wr: 8 }, N: { pb: 64, wr: 12 }, P: { pb: 64, wr: 28 } },
    }));
    dispatchEvent(new StorageEvent('storage', {
      key: 'scores',
      oldValue: null,
      newValue: JSON.stringify({ resets: 0, generation: 'first-gen-before-second-clear' }),
    }));
    document.querySelector('#board').setPosition({}, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect.poll(() => first.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { rook: saved.MAX.R.pb, bishop: saved.MAX.B.pb, generation: saved.generation };
  })).toEqual({ rook: 1, bishop: 0, generation: 'second-clear-gen' });
});

test('a clear storage event still clears unwritten scores when reading storage fails', async ({ context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const tab = await context.newPage();
  const other = await context.newPage();
  await tab.goto('/');
  await tab.waitForFunction(() => document.querySelector('#board')?.sparePieces && localStorage.getItem('scores'));
  await tab.evaluate(() => {
    window.clearSeen = new Promise(resolve => addEventListener('storage', resolve, { once: true }));
  });
  await other.goto('/');
  await other.evaluate(() => localStorage.clear());
  await tab.evaluate(() => window.clearSeen);
  await failScoreWrites(tab);
  await tab.evaluate(() => {
    document.querySelector('#board').setPosition({ a1: 'wB' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect(tab.locator('#bishopBest')).toHaveText('1');
  // Block getItem when a second clear event arrives, then restore both and let other save Rook 1.
  await tab.evaluate(() => {
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'scores') throw new DOMException('Storage blocked', 'SecurityError');
      return getItem.call(this, key);
    };
    dispatchEvent(new StorageEvent('storage', { key: null, oldValue: null, newValue: null }));
    Storage.prototype.getItem = getItem;
    window.saveSeen = new Promise(resolve => addEventListener('storage', resolve, { once: true }));
  });
  await expect(tab.locator('#bishopBest')).toHaveText('–');
  await other.evaluate(() => {
    document.querySelector('#board').setPosition({ a1: 'wR' }, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await tab.evaluate(() => window.saveSeen);
  await tab.evaluate(() => {
    window.restoreSetItem();
    document.querySelector('#board').setPosition({}, false);
    return navigator.locks.request('chess-domination-scores', () => {});
  });
  await expect.poll(() => tab.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('scores'));
    return { rook: saved.MAX.R.pb, bishop: saved.MAX.B.pb };
  })).toEqual({ rook: 1, bishop: 0 });
});

// Opens one tab whose storage and storage events the test drives by hand. A browser gives no way to hold back a
// storage event, so these tests change storage from the tab itself (which sends it no event) and deliver the
// event when the case calls for it.
const openLab = async ({ page, context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.sparePieces && JSON.parse(localStorage.getItem('scores'))?.generation);
  await page.evaluate(() => {
    const { getItem, setItem } = Storage.prototype;
    let readsFail = false;
    let writesFail = false;
    Storage.prototype.getItem = function (key) {
      if (readsFail && key === 'scores') throw new DOMException('Storage blocked', 'SecurityError');
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (writesFail && key === 'scores') throw new DOMException('Storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
    window.lab = {
      failReads: on => { readsFail = on; },
      failWrites: on => { writesFail = on; },
      place: position => {
        document.querySelector('#board').setPosition(position, false);
        return navigator.locks.request('chess-domination-scores', () => {});
      },
      // Another tab's save. Returns the event it sends, to deliver now or later.
      otherSaves: (generation, MAX, resets = 0) => {
        const oldValue = getItem.call(localStorage, 'scores');
        const newValue = JSON.stringify({ resets, generation, MAX });
        setItem.call(localStorage, 'scores', newValue);
        return { key: 'scores', oldValue, newValue, storageArea: localStorage };
      },
      otherClears: () => {
        localStorage.clear();
        return { key: null, oldValue: null, newValue: null, storageArea: localStorage };
      },
      hear: event => dispatchEvent(new StorageEvent('storage', event)),
      saved: () => {
        const { MAX } = JSON.parse(getItem.call(localStorage, 'scores'));
        return Object.fromEntries(Object.entries(MAX).filter(([, { pb }]) => pb).map(([piece, { pb }]) => [piece, pb]));
      },
    };
  });
};

const resetScores = async page => {
  await page.click('#statsBtn');
  await page.click('#resetBtn');
  await page.click('#confirmReset');
  await page.evaluate(() => navigator.locks.request('chess-domination-scores', () => {}));
  await page.keyboard.press('Escape');
};

const expectBests = async (page, bests) => {
  for (const piece of ['queen', 'rook', 'bishop', 'knight']) {
    await expect(page.locator(`#${piece}Best`), piece).toHaveText(String(bests[piece] ?? '–'));
  }
};

// The tab learns that storage is empty from its own read, before the notice of that clear arrives.
for (const reset of [false, true]) {
  test(`a late notice of a clear this tab already found keeps a best earned since${reset ? ' a failed reset' : ''}`, async ({ page, context, baseURL }) => {
    await openLab({ page, context, baseURL });
    await page.evaluate(async () => {
      await window.lab.place({ a1: 'wQ', b3: 'wQ', c5: 'wQ' });
      window.lab.failWrites(true);
      window.lateNotice = window.lab.otherClears();
    });
    if (reset) await resetScores(page);
    await page.evaluate(async () => {
      await window.lab.place({ a1: 'wB' });
      window.lab.hear(window.lateNotice);
    });
    await expectBests(page, { bishop: 1 });
    // Another tab's first save after the clear joins it, and it reaches storage once writes work again.
    await page.evaluate(() => window.lab.hear(window.lab.otherSaves('after', { R: { pb: 1 } })));
    await expectBests(page, { rook: 1, bishop: 1 });
    await page.evaluate(() => { window.lab.failWrites(false); return window.lab.place({}); });
    expect(await page.evaluate(() => window.lab.saved())).toEqual({ R: 1, B: 1 });
  });

  test(`a second clear removes a best earned since the first${reset ? ' and a failed reset' : ''}`, async ({ page, context, baseURL }) => {
    await openLab({ page, context, baseURL });
    await page.evaluate(async () => {
      await window.lab.place({ a1: 'wQ', b3: 'wQ', c5: 'wQ' });
      window.lab.failWrites(true);
      window.lab.hear(window.lab.otherClears());
    });
    if (reset) await resetScores(page);
    await page.evaluate(() => window.lab.place({ a1: 'wB' }));
    await expectBests(page, { bishop: 1 });
    await page.evaluate(() => window.lab.hear(window.lab.otherClears()));
    await expectBests(page, {});
    await page.evaluate(() => { window.lab.failWrites(false); return window.lab.place({}); });
    expect(await page.evaluate(() => window.lab.saved())).toEqual({});
  });
}

test('late events from before a clear this tab already found keep a best earned since', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  await page.evaluate(async () => {
    const { lab } = window;
    lab.failWrites(true);
    const late = [lab.otherSaves('before', { Q: { pb: 3 } }), lab.otherClears()];
    await lab.place({ a1: 'wB' });
    late.push(lab.otherSaves('after', { R: { pb: 1 } }));
    for (const event of late) lab.hear(event);
  });
  await expectBests(page, { rook: 1, bishop: 1 });
});

test('a best earned after a failed reset and an unreadable clear survives the first save from another tab', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  await page.evaluate(async () => {
    await window.lab.place({ a1: 'wQ', b3: 'wQ', c5: 'wQ' });
    window.lab.failWrites(true);
  });
  await resetScores(page);
  await page.evaluate(async () => {
    const { lab } = window;
    await lab.place({ a1: 'wN', a2: 'wN' });
    lab.failReads(true);
    lab.hear(lab.otherClears());
    await lab.place({ a1: 'wB' });
    lab.failReads(false);
    lab.hear(lab.otherSaves('after', { R: { pb: 1 } }));
  });
  // The knights were on the board before the clear, so only the bishop and the other tab's rook count.
  await expectBests(page, { rook: 1, bishop: 1 });
  await page.evaluate(() => { window.lab.failWrites(false); return window.lab.place({}); });
  expect(await page.evaluate(() => window.lab.saved())).toEqual({ R: 1, B: 1 });
});

test('a late clear notice during unreadable storage does not undo a failed reset', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  // The clear came before the save the reset is about, but its notice arrives after the reset.
  await page.evaluate(() => {
    window.lateNotice = window.lab.otherClears();
    window.lab.hear(window.lab.otherSaves('after', { Q: { pb: 3 } }));
    window.lab.failWrites(true);
  });
  await expectBests(page, { queen: 3 });
  await resetScores(page);
  await page.evaluate(async () => {
    const { lab } = window;
    lab.failReads(true);
    lab.hear(window.lateNotice);
    lab.failReads(false);
    lab.failWrites(false);
    await lab.place({ a1: 'wB' });
  });
  await expectBests(page, { bishop: 1 });
  expect(await page.evaluate(() => window.lab.saved())).toEqual({ B: 1 });
});

test('a save made after a clear whose notice was lost joins a best earned since', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  await page.evaluate(async () => {
    const { lab } = window;
    lab.failWrites(true);
    lab.otherClears();
    await lab.place({ a1: 'wB' });
    lab.hear(lab.otherSaves('after', { R: { pb: 1 } }));
  });
  await expectBests(page, { rook: 1, bishop: 1 });
});

test('a clear notice that arrives after this tab saved is not held against the next clear', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  await page.evaluate(async () => {
    const { lab } = window;
    const lateNotice = lab.otherClears();
    await lab.place({ a1: 'wR' });
    lab.hear(lateNotice);
    lab.failWrites(true);
    lab.hear(lab.otherClears());
    await lab.place({ a1: 'wB' });
    lab.hear(lab.otherClears());
  });
  await expectBests(page, {});
});

test('a clear settles a failed reset over a save without an id', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  await page.evaluate(() => {
    const { lab } = window;
    lab.failWrites(true);
    lab.hear(lab.otherSaves(undefined, { Q: { pb: 3 } }));
  });
  await expectBests(page, { queen: 3 });
  await resetScores(page);
  await page.evaluate(async () => {
    const { lab } = window;
    lab.hear(lab.otherClears());
    lab.hear(lab.otherSaves('after', { R: { pb: 1 } }));
    await lab.place({ a1: 'wB' });
  });
  await expectBests(page, { rook: 1, bishop: 1 });
});

test('accepted limit: a tab that never got the notice of one clear keeps an unsaved best through the next', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  await page.evaluate(async () => {
    const { lab } = window;
    lab.failWrites(true);
    // The tab finds storage empty by reading; the notice is lost, as it is while a tab is suspended.
    lab.otherClears();
    await lab.place({ a1: 'wB' });
    // The next clear's notice looks exactly like the lost one arriving late, so the best stays.
    lab.hear(lab.otherClears());
  });
  await expectBests(page, { bishop: 1 });
  // A clear after that is certain to be a new one. Until then, the best would be saved once writes work again.
  await page.evaluate(() => window.lab.hear(window.lab.otherClears()));
  await expectBests(page, {});
});

test('accepted limit: a late clear notice during unreadable storage drops a best that was never saved', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  await page.evaluate(async () => {
    const { lab } = window;
    const lateNotice = lab.otherClears();
    lab.hear(lab.otherSaves('after', { R: { pb: 1 } }));
    lab.failWrites(true);
    await lab.place({ a1: 'wB' });
    // Without a look at storage the tab can't tell that the clear came before the rook was saved.
    lab.failReads(true);
    lab.hear(lateNotice);
  });
  await expectBests(page, {});
  // What was saved comes back as soon as storage can be read.
  await page.evaluate(() => { window.lab.failReads(false); return window.lab.place({}); });
  await expectBests(page, { rook: 1 });
});

test('accepted limit: a reset that fails while storage is unreadable after a clear gives way to what is stored', async ({ page, context, baseURL }) => {
  await openLab({ page, context, baseURL });
  await page.evaluate(() => {
    const { lab } = window;
    lab.hear(lab.otherClears());
    lab.failReads(true);
    lab.failWrites(true);
    // The tab can't read this save, so it can't tell later whether the save came before or after the reset.
    lab.hear(lab.otherSaves('after', { R: { pb: 1 } }));
  });
  await resetScores(page);
  await page.evaluate(async () => {
    const { lab } = window;
    lab.failReads(false);
    lab.failWrites(false);
    await lab.place({ a1: 'wB' });
  });
  // Bringing the rook back can be undone with another Reset. Erasing it could not.
  expect(await page.evaluate(() => window.lab.saved())).toEqual({ R: 1, B: 1 });
});

test('accepted limit: an unsaved best outlives a reset another tab could not write to empty storage', async ({ context, baseURL }) => {
  const [holder, resetter] = [await context.newPage(), await context.newPage()];
  for (const page of [holder, resetter]) await openLab({ page, context, baseURL });
  await holder.evaluate(async () => {
    const { lab } = window;
    lab.failWrites(true);
    lab.hear(lab.otherClears());
    await lab.place({ a1: 'wB' });
  });
  await resetter.evaluate(() => window.lab.failWrites(true));
  await expect.poll(() => resetter.evaluate(() => localStorage.getItem('scores'))).toBeNull();
  await resetScores(resetter);
  await resetter.evaluate(() => { window.lab.failWrites(false); return window.lab.place({ a1: 'wR' }); });
  // The reset left no trace, so the rook's save looks like any first save after the clear.
  await expectBests(holder, { rook: 1, bishop: 1 });
});
