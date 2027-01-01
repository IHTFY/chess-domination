// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:8765(?:\/|$))/, route => route.abort());
});

async function drag(page, source, target) {
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
}

test('a drop whose dragged piece element is gone during the snap still ends the drag', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.sparePieces);
  const board = page.locator('#board');
  // Lit looks the element up on each read; once the drag state is cleared it is null.
  await board.evaluate(el => {
    window.snapEnds = 0;
    el.addEventListener('snap-end', () => window.snapEnds++);
    Object.defineProperty(el, '_draggedPieceElement', { configurable: true, get: () => null });
  });
  await drag(page, page.getByRole('button', { name: 'Place knight', exact: true }), page.getByRole('button', { name: 'd 4, empty', exact: true }));
  await expect.poll(() => board.evaluate(el => el._dragState)).toBeUndefined();
  expect(errors).toEqual([]);
  expect(await board.evaluate(el => el.position)).toEqual({ d4: 'wN' });
  expect(await page.evaluate(() => window.snapEnds)).toBe(1);
  // The board takes the next drag.
  await board.evaluate(el => delete el._draggedPieceElement);
  await drag(page, page.getByRole('button', { name: 'd 4, Knight', exact: true }), page.getByRole('button', { name: 'b 3, empty', exact: true }));
  await expect.poll(() => board.evaluate(el => el.position)).toEqual({ b3: 'wN' });
  expect(errors).toEqual([]);
});

test('a second finger moving or lifting does not cancel a primary tap on the board', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('#board')?.draggablePieces);
  await page.evaluate(() => {
    const board = document.querySelector('#board');
    const a1 = board.shadowRoot.querySelector('[data-square="a1"]');
    const h8 = board.shadowRoot.querySelector('[data-square="h8"]');
    const a1Rect = a1.getBoundingClientRect();
    const h8Rect = h8.getBoundingClientRect();
    const a1x = a1Rect.left + a1Rect.width / 2;
    const a1y = a1Rect.top + a1Rect.height / 2;
    const h8x = h8Rect.left + h8Rect.width / 2;
    const h8y = h8Rect.top + h8Rect.height / 2;

    a1.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, composed: true, pointerId: 1, isPrimary: true, button: 0, clientX: a1x, clientY: a1y,
    }));
    window.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, pointerId: 2, isPrimary: false, clientX: h8x, clientY: h8y,
    }));
    window.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, pointerId: 2, isPrimary: false, clientX: h8x, clientY: h8y,
    }));
    window.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, pointerId: 1, isPrimary: true, clientX: a1x, clientY: a1y,
    }));
  });
  await expect.poll(() => page.evaluate(() => document.querySelector('#board').position)).toEqual({ a1: 'wQ' });
});
