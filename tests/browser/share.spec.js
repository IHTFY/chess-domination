import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const eightQueens = ['a1', 'b5', 'c8', 'd6', 'e3', 'f7', 'g2', 'h4'];
// The same solution seen in a mirror.
const mirrored = ['h1', 'g5', 'f8', 'e6', 'd3', 'c7', 'b2', 'a4'];

/** @typedef {'opens' | 'closed' | 'busy' | 'fails' | 'missing'} Sheet */
/** @typedef {{ touch: boolean, sheet: Sheet }} Options */

/**
 * Replaces the share sheet and the clipboard, and keeps what each one was given.
 * @param {import('@playwright/test').Page} page
 * @param {Options} options
 */
const stub = (page, options) =>
  page.addInitScript(({ touch, sheet }) => {
    const realMatch = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      query === '(pointer: coarse)' ? /** @type {MediaQueryList} */ ({ matches: touch }) : realMatch(query);
    /** @param {string} name @param {unknown} value */
    const log = (name, value) => (document.documentElement.dataset[name] = JSON.stringify(value));
    /** @type {Partial<Record<Sheet, string>>} */
    const errors = { closed: 'AbortError', busy: 'InvalidStateError', fails: 'NotAllowedError' };
    const error = errors[sheet];
    /** @param {ShareData} data */
    const opened = (data) => {
      log('shared', data);
      return error ? Promise.reject(new DOMException('', error)) : Promise.resolve();
    };
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: sheet === 'missing' ? undefined : opened,
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (/** @type {string} */ text) => {
          log('copied', text);
          return Promise.resolve();
        },
      },
    });
  }, options);

/**
 * Solves the queens, then shares the result.
 * @param {import('@playwright/test').Page} page
 * @param {Options} options
 */
async function shareAResult(page, options, solution = eightQueens) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  await stub(page, options);
  await page.goto('/');
  for (const square of solution)
    await page.getByRole('button', { name: `${square.charAt(0)} ${square.charAt(1)}, empty`, exact: true }).click();
  await page.locator('#shareBtn').click();
}

const RESULT = /^Chess Domination\n8 queens, none attacking\n👑{8}\n1 of 12 boards solved\nhttps:\/\/domination\.ihtfy\.com$/u;

/** @param {import('@playwright/test').Page} page @param {'shared' | 'copied'} name */
async function logged(page, name) {
  /** @type {unknown} */
  const value = JSON.parse((await page.locator('html').getAttribute(`data-${name}`)) ?? 'null');
  return value;
}

test('with a mouse the result is copied and the button says so', async ({ page }) => {
  await shareAResult(page, { touch: false, sheet: 'opens' });
  await expect(page.locator('#shareBtn')).toHaveText('Copied');
  await expect(page.locator('#shareStatus')).toHaveText('Copied');
  expect(await logged(page, 'copied')).toMatch(RESULT);
  expect(await logged(page, 'shared')).toBeNull();
  await expect(page.locator('#shareBtn')).toHaveText('Share');
  await expect(page.locator('#shareStatus')).toBeEmpty();
});

test('on a touch device the share sheet gets everything as text', async ({ page }) => {
  await shareAResult(page, { touch: true, sheet: 'opens' });
  await expect(page.locator('html')).toHaveAttribute('data-shared');
  expect(await logged(page, 'shared')).toEqual({ text: expect.stringMatching(RESULT) });
  expect(await logged(page, 'copied')).toBeNull();
});

for (const sheet of /** @type {const} */ (['fails', 'missing']))
  test(`a share sheet that ${sheet === 'fails' ? 'fails' : 'is missing'} copies instead`, async ({ page }) => {
    await shareAResult(page, { touch: true, sheet });
    await expect(page.locator('#shareBtn')).toHaveText('Copied');
    expect(await logged(page, 'copied')).toMatch(RESULT);
  });

for (const sheet of /** @type {const} */ (['closed', 'busy']))
  test(`a share sheet that is ${sheet === 'closed' ? 'closed' : 'already open'} does nothing`, async ({ page }) => {
    await shareAResult(page, { touch: true, sheet });
    await expect(page.locator('html')).toHaveAttribute('data-shared');
    await expect(page.locator('#shareBtn')).toHaveText('Share');
    expect(await logged(page, 'copied')).toBeNull();
  });

for (const width of [320, 360])
  test(`the three buttons sit side by side with their words inside at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await shareAResult(page, { touch: false, sheet: 'opens' });
    const buttons = await page.locator('.results-actions button').evaluateAll((all) =>
      all.map((button) => ({
        top: button.getBoundingClientRect().top,
        fits: button.scrollWidth <= button.clientWidth,
      })),
    );
    expect(buttons).toHaveLength(3);
    expect(new Set(buttons.map(({ top }) => top)).size).toBe(1);
    expect(buttons.every(({ fits }) => fits)).toBe(true);
  });

test('two solutions of one puzzle send the same text', async ({ page }) => {
  await shareAResult(page, { touch: false, sheet: 'opens' }, mirrored);
  await expect(page.locator('html')).toHaveAttribute('data-copied');
  expect(await logged(page, 'copied')).toMatch(RESULT);
});

test('with large text the three buttons wrap and stay inside the window', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await shareAResult(page, { touch: false, sheet: 'opens' });
  await page.addStyleTag({ content: '.results-actions .action { font-size: 24px !important; }' });
  const buttons = await page.locator('.results-actions button').evaluateAll((all) =>
    all.map((button) => {
      const { left, right } = button.getBoundingClientRect();
      return left >= 0 && right <= innerWidth && button.scrollWidth <= button.clientWidth;
    }),
  );
  expect(buttons).toEqual([true, true, true]);
});

test('a page from before the Share button still starts', async ({ page }) => {
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, (route) => route.abort());
  await page.route('/', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    await route.fulfill({ response, body: html.replace(/<button[^>]*id="shareBtn"[\s\S]*?<\/button>/, '') });
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'a 1, empty', exact: true })).toBeVisible();
  await expect(page.locator('#shareBtn')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a cross-tab score reset while Results is open does not drop the shared solved count to 0', async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  await stub(page, { touch: false, sheet: 'opens' });
  await page.goto('/');
  for (const square of eightQueens)
    await page.getByRole('button', { name: `${square.charAt(0)} ${square.charAt(1)}, empty`, exact: true }).click();
  await expect(page.locator('#solvedPanel')).toBeVisible();

  // Wait for the solved record to be persisted, then simulate another tab resetting scores while Results stays open.
  await expect
    .poll(() =>
      page.evaluate(() => {
        /** @type {{ MAX?: { Q?: { pb?: number } } }} */
        const saved = /** @type {{ MAX?: { Q?: { pb?: number } } }} */ (
          /** @type {unknown} */ (JSON.parse(localStorage.getItem('scores') ?? '{}'))
        );
        return saved.MAX?.Q?.pb;
      }),
    )
    .toBe(8);
  await page.evaluate(() => {
    const raw = localStorage.getItem('scores');
    /** @type {{ resets?: number, generation?: string | null, MAX: Record<string, { pb: number, wr: number }>, MIN: Record<string, { pb: number, wr: number }> }} */
    const parsed = /** @type {{ resets?: number, generation?: string | null, MAX: Record<string, { pb: number, wr: number }>, MIN: Record<string, { pb: number, wr: number }> }} */ (
      /** @type {unknown} */ (JSON.parse(raw ?? '{}'))
    );
    const reset = structuredClone(parsed);
    for (const entry of Object.values(reset.MAX)) entry.pb = 0;
    for (const entry of Object.values(reset.MIN)) entry.pb = 64;
    reset.resets = (reset.resets ?? 0) + 1;
    reset.generation = 'remote-reset';
    const nextRaw = JSON.stringify(reset);
    localStorage.setItem('scores', nextRaw);
    window.dispatchEvent(new StorageEvent('storage', { key: 'scores', oldValue: raw, newValue: nextRaw }));
  });

  await page.locator('#shareBtn').click();
  await expect(page.locator('#shareBtn')).toHaveText('Copied');
  expect(await logged(page, 'copied')).toMatch(RESULT);
});

test('when Clipboard API rejects, Share copies the result through the textarea fallback', async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  await page.addInitScript(() => {
    const realMatch = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      query === '(pointer: coarse)' ? /** @type {MediaQueryList} */ ({ matches: false }) : realMatch(query);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('', 'NotAllowedError')) },
    });
    document.addEventListener('copy', () => {
      const active = document.activeElement;
      const copied = active instanceof HTMLTextAreaElement
        ? active.value.slice(active.selectionStart, active.selectionEnd)
        : (window.getSelection()?.toString() ?? '');
      document.documentElement.dataset.copied = JSON.stringify(copied);
    });
  });
  await page.goto('/');
  for (const square of eightQueens)
    await page.getByRole('button', { name: `${square.charAt(0)} ${square.charAt(1)}, empty`, exact: true }).click();
  await page.locator('#shareBtn').click();
  await expect(page.locator('#shareBtn')).toHaveText('Copied');
  expect(await logged(page, 'copied')).toMatch(RESULT);
});
