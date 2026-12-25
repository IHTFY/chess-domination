// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { test, expect } from '@playwright/test';

const DARK = { theme: 'dark', background: 'rgb(26, 16, 22)', bar: '#1a1016' };
const LIGHT = { theme: 'light', background: 'rgb(252, 241, 224)', bar: '#fcf1e0' };

const shown = page => page.evaluate(() => ({
  theme: document.documentElement.dataset.theme,
  background: getComputedStyle(document.body).backgroundColor,
  bar: document.querySelector('meta[name="theme-color"]').content,
}));

async function ready(page) {
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.sparePieces);
}

test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
});

test('the game opens dark on a device set to light, and a picked theme survives a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await ready(page);
  expect(await shown(page)).toEqual(DARK);
  await page.getByRole('button', { name: 'Use light theme' }).click();
  expect(await shown(page)).toEqual(LIGHT);
  await page.reload();
  expect(await shown(page)).toEqual(LIGHT);
  await page.getByRole('button', { name: 'Use dark theme' }).click();
  expect(await shown(page)).toEqual(DARK);
  await page.reload();
  expect(await shown(page)).toEqual(DARK);
});

test('the piece tray inside the board component follows the theme', async ({ page }) => {
  await ready(page);
  const tray = page.getByRole('button', { name: 'Place king', exact: true });
  await expect(tray).toHaveCSS('background-color', 'rgb(36, 24, 32)');
  await page.locator('#themeSwitch').click();
  await expect(tray).toHaveCSS('background-color', LIGHT.background);
});

test('a theme picked in one tab shows in another, and clearing site data brings dark back', async ({ page, context }) => {
  await ready(page);
  const other = await context.newPage();
  await ready(other);
  await page.locator('#themeSwitch').click();
  await expect.poll(() => shown(other)).toEqual(LIGHT);
  await expect(other.locator('#themeSwitch')).toHaveAttribute('aria-label', 'Use dark theme');
  await page.evaluate(() => localStorage.clear());
  await expect.poll(() => shown(other)).toEqual(DARK);
});

test('a tab back from the page cache takes the theme picked while it was away', async ({ page }) => {
  await ready(page);
  // A write from this tab fires no storage event here, like a pick the cached tab missed.
  await page.evaluate(() => {
    localStorage.setItem('theme', 'light');
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  expect(await shown(page)).toEqual(LIGHT);
  await expect(page.locator('#themeSwitch')).toHaveAttribute('aria-label', 'Use dark theme');
});

test('the theme still switches when storage is blocked', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }));
  await ready(page);
  expect(await shown(page)).toEqual(DARK);
  await page.locator('#themeSwitch').click();
  expect(await shown(page)).toEqual(LIGHT);
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  expect(await shown(page)).toEqual(LIGHT);
});

test('the header fits the narrowest phone with every button', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await ready(page);
  await expect(page.locator('.header-actions button:visible')).toHaveCount(4);
  const title = await page.locator('.brand h1').boundingBox();
  const actions = await page.locator('.header-actions').boundingBox();
  expect(title.x + title.width).toBeLessThan(actions.x);
  expect(actions.x + actions.width).toBeLessThanOrEqual(310);
});
