import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shareText } from '../scripts/share.js';
import { defaultScores } from '../scripts/storage.js';

const pieces = /** @type {const} */ (['K', 'Q', 'R', 'B', 'N', 'P']);

/**
 * Fresh scores with these pieces solved in each mode.
 * @param {string} min
 * @param {string} max
 */
function solved(min, max) {
  const scores = structuredClone(defaultScores);
  for (const piece of pieces) {
    if (min.includes(piece)) scores.MIN[piece].pb = scores.MIN[piece].wr;
    if (max.includes(piece)) scores.MAX[piece].pb = scores.MAX[piece].wr;
  }
  return scores;
}

void test('every puzzle, some, and the first one solved read as expected', () => {
  assert.equal(shareText(solved('KQRBNP', 'KQRBNP'), 'MAX', 'Pawn'), `Chess Domination · Most pawns
🟩🟩🟩🟩🟩🟩
🟩🟩🟩🟩🟩🟩
12 of 12 solved
https://domination.ihtfy.com`);
  assert.equal(shareText(solved('KQR', 'QRBN'), 'MIN', 'Rook'), `Chess Domination · Fewest rooks
🟩🟩🟩⬛⬛⬛
⬛🟩🟩🟩🟩⬛
7 of 12 solved
https://domination.ihtfy.com`);
  assert.equal(shareText(solved('Q', ''), 'MIN', 'Queen'), `Chess Domination · Fewest queens
⬛🟩⬛⬛⬛⬛
⬛⬛⬛⬛⬛⬛
1 of 12 solved
https://domination.ihtfy.com`);
});

void test('a best that is close to perfect is not solved yet', () => {
  const scores = solved('Q', '');
  scores.MIN.K.pb = scores.MIN.K.wr + 1;
  scores.MAX.Q.pb = scores.MAX.Q.wr - 1;
  assert.equal(shareText(scores, 'MIN', 'Queen'), shareText(solved('Q', ''), 'MIN', 'Queen'));
});

void test('every result uses only emoji any phone draws in color, and fits one post', () => {
  for (let code = 0; code < 4 ** 6; code++) {
    const min = pieces.filter((_, i) => code >> i & 1).join('');
    const max = pieces.filter((_, i) => code >> i + 6 & 1).join('');
    const text = shareText(solved(min, max), 'MIN', 'Knight');
    const symbols = text.match(/[^\x20-\x7e\n·]/gu) ?? [];
    assert.equal(symbols.length, 12);
    for (const symbol of symbols) assert.match(symbol, /^\p{Emoji_Presentation}$/u);
    // A post counts an emoji as 2 characters and a link as 23. `length` counts 1 or 2 per emoji.
    assert.ok(text.replace(/https:\S+/, '').length + symbols.length + 23 < 280);
  }
});
