// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const rootDir = fileURLToPath(new URL('../../', import.meta.url));
const workerPath = new URL('../../service-worker.js', import.meta.url);
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.xml': 'application/xml',
};

async function startVersionedServer() {
  let version = 'v1';
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const full = resolve(rootDir, rel);
    if (!full.startsWith(rootDir)) {
      res.writeHead(403).end();
      return;
    }
    try {
      let body = readFileSync(full);
      const ext = extname(full);
      if (rel === 'index.html') {
        body = Buffer.from(body.toString('utf8').replace('<html ', `<html data-app-version="${version}" `));
      } else if (rel === 'scripts/utils.js') {
        body = Buffer.from(`${body.toString('utf8')}\nglobalThis.__SCRIPT_VERSION = '${version}';\n`);
      } else if (rel === 'service-worker.js') {
        body = Buffer.from(body.toString('utf8').replace(/const VERSION = '[^']*';/, `const VERSION = 'test-${version}';`));
      }
      res.writeHead(200, { 'Content-Type': mimeTypes[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    setVersion: next => { version = next; },
    close: () => new Promise(resolveClose => server.close(resolveClose)),
  };
}

test('manifest parses and declares decodable icons with accurate sizes and safe masks', async ({ page, context }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const session = await context.newCDPSession(page);
  const parsed = await session.send('Page.getAppManifest');
  expect(parsed.errors).toEqual([]);
  const manifest = JSON.parse(parsed.data);
  expect(manifest.id).toBe('./index.html');
  expect(manifest.start_url).toBe('./index.html');
  expect(manifest.scope).toBe('./');
  expect(manifest.display).toBe('standalone');
  expect(await page.locator('meta[name="theme-color"]').getAttribute('content')).toBe(manifest.theme_color);
  expect(manifest.icons.filter(icon => icon.purpose === 'maskable').map(icon => icon.sizes)).toEqual(['192x192', '512x512']);
  expect(manifest.icons.filter(icon => icon.type === 'image/png' && icon.purpose === 'any').map(icon => icon.sizes)).toEqual(['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const result = await page.evaluate(async icon => {
      const image = new Image();
      image.src = icon.src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let transparent = false;
      let outsideSafeZone = false;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const offset = (y * canvas.width + x) * 4;
          if (data[offset + 3] !== 255) transparent = true;
          if (Math.hypot(x + 0.5 - canvas.width / 2, y + 0.5 - canvas.height / 2) > canvas.width * 0.4 &&
            (data[offset] !== 252 || data[offset + 1] !== 241 || data[offset + 2] !== 224)) outsideSafeZone = true;
        }
      }
      return { width: image.naturalWidth, height: image.naturalHeight, transparent, outsideSafeZone };
    }, icon);
    expect(result.transparent).toBe(false);
    if (icon.sizes !== 'any') expect(`${result.width}x${result.height}`).toBe(icon.sizes);
    if (icon.purpose === 'maskable') expect(result.outsideSafeZone).toBe(false);
  }
  const installability = await session.send('Page.getInstallabilityErrors');
  expect(installability.installabilityErrors).toEqual([]);
});

test('manifest, install artwork and favicon fallbacks remain available offline', async ({ page, context }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  await context.setOffline(true);
  const results = await page.evaluate(async () => {
    const response = await fetch('manifest.json');
    const manifest = await response.json();
    const urls = [...manifest.icons.map(icon => icon.src),
      'favicons/apple-touch-icon.png', 'favicons/favicon.ico', 'favicons/favicon-16x16.png',
      'favicons/favicon-32x32.png', 'favicons/browserconfig.xml', 'favicons/mstile-150x150.png'];
    return Promise.all(urls.map(async url => ({ url, ok: (await fetch(url)).ok })));
  });
  expect(results.filter(result => !result.ok)).toEqual([]);
});

test('a changed service worker waits, prompts, and reloads only when the user accepts', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  // Playwright cannot intercept worker script fetches, so change the file itself.
  const original = readFileSync(workerPath, 'utf8');
  try {
    writeFileSync(workerPath, `${original}\n// test update\n`);
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then(reg => reg.update()));
  const action = page.locator('.toast .toast-action');
  await expect(action).toBeVisible();
  expect(await page.evaluate(() => navigator.serviceWorker.getRegistration().then(reg => Boolean(reg.waiting)))).toBe(true);
  const reloaded = page.waitForEvent('load');
  await action.click();
  await reloaded;
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  } finally {
    writeFileSync(workerPath, original);
  }
});

test('the Solved screen adds no element for the rosette, so a stale cached stylesheet lays it out as before', async ({ browser }) => {
  // A returning player's old service worker can serve the previous stylesheet with this page once.
  // That stylesheet lays the results out as a grid with a 12 px gap between children.
  const context = await browser.newContext({ viewport: { width: 568, height: 365 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
  await page.route('**/style/global.css', route => route.fulfill({ contentType: 'text/css', body: '.results { display: grid; gap: 12px; }' }));
  await page.goto('/');
  // The page's results must be as tall as the result, the ad and the buttons alone.
  const extra = await page.evaluate(() => {
    const panel = document.querySelector('#solvedPanel');
    panel.hidden = false;
    const before = panel.scrollHeight;
    for (const element of [...panel.children]) if (!element.matches('#solved-title, #solved-text, aside.ad, .results-actions')) element.remove();
    return before - panel.scrollHeight;
  });
  expect(extra).toBe(0);
  await context.close();
});

test('reloading after a deploy keeps HTML and scripts on the same version until Update is pressed', async ({ browser }) => {
  const srv = await startVersionedServer();
  const context = await browser.newContext();
  try {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?(?:\/|$))/, route => route.abort());
    const page = await context.newPage();
    await page.goto(`${srv.origin}/`);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    const initial = await page.evaluate(() => ({
      html: document.documentElement.dataset.appVersion,
      script: globalThis.__SCRIPT_VERSION,
    }));
    expect(initial).toEqual({ html: 'v1', script: 'v1' });

    srv.setVersion('v2');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
    const reloaded = await page.evaluate(() => ({
      html: document.documentElement.dataset.appVersion,
      script: globalThis.__SCRIPT_VERSION,
    }));
    expect(reloaded).toEqual({ html: 'v1', script: 'v1' });

    const action = page.locator('.toast .toast-action');
    await expect(action).toBeVisible();
    const updated = page.waitForEvent('load');
    await action.click();
    await updated;
    await page.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
    const afterUpdate = await page.evaluate(() => ({
      html: document.documentElement.dataset.appVersion,
      script: globalThis.__SCRIPT_VERSION,
    }));
    expect(afterUpdate).toEqual({ html: 'v2', script: 'v2' });
  } finally {
    await context.close();
    await srv.close();
  }
});

test('pressing Update in one tab reloads only that tab and preserves another tab board', async ({ browser }) => {
  const srv = await startVersionedServer();
  const context = await browser.newContext();
  try {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1(?::\d+)?(?:\/|$))/, route => route.abort());
    const tabA = await context.newPage();
    await tabA.goto(`${srv.origin}/`);
    await tabA.waitForFunction(() => navigator.serviceWorker.controller);
    await tabA.waitForFunction(() => document.querySelector('#board')?.draggablePieces);

    const tabB = await context.newPage();
    await tabB.goto(`${srv.origin}/`);
    await tabB.waitForFunction(() => navigator.serviceWorker.controller);
    await tabB.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
    await tabB.getByRole('button', { name: 'a 1, empty', exact: true }).click();
    await expect.poll(() => tabB.evaluate(() => document.querySelector('#board').position)).toEqual({ a1: 'wQ' });

    let tabBReloaded = false;
    tabB.on('load', () => { tabBReloaded = true; });

    srv.setVersion('v2');
    await tabA.evaluate(() => navigator.serviceWorker.getRegistration().then(reg => reg.update()));
    const actionA = tabA.locator('.toast .toast-action');
    await expect(actionA).toBeVisible();
    const reloadedA = tabA.waitForEvent('load');
    await actionA.click();
    await reloadedA;
    await tabA.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
    expect(await tabA.evaluate(() => document.documentElement.dataset.appVersion)).toBe('v2');

    // Tab B keeps its board and does not reload on Tab A's Update click.
    await expect.poll(() => tabB.evaluate(() => ({
      pos: document.querySelector('#board').position,
      ver: document.documentElement.dataset.appVersion,
    }))).toEqual({ pos: { a1: 'wQ' }, ver: 'v1' });
    expect(tabBReloaded).toBe(false);

    // Tab B can still reload to the new version when the player accepts Update there.
    const actionB = tabB.locator('.toast .toast-action');
    await expect(actionB).toBeVisible();
    const reloadedB = tabB.waitForEvent('load');
    await actionB.click();
    await reloadedB;
    await tabB.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
    expect(await tabB.evaluate(() => document.documentElement.dataset.appVersion)).toBe('v2');
  } finally {
    await context.close();
    await srv.close();
  }
});
