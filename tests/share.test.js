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

void test('the most, the fewest, and the first board solved read as expected', () => {
  assert.equal(shareText(solved('KQRBNP', 'KQRBNP'), 'MAX', 'P'), `Chess Domination
32 pawns, none attacking
💂💂💂💂💂💂💂💂
💂💂💂💂💂💂💂💂
💂💂💂💂💂💂💂💂
💂💂💂💂💂💂💂💂
12 of 12 boards solved
https://domination.ihtfy.com`);
  assert.equal(shareText(solved('KQR', 'QRBN'), 'MIN', 'K'), `Chess Domination
9 kings, every square covered
🤴🤴🤴🤴🤴🤴🤴🤴
🤴
7 of 12 boards solved
https://domination.ihtfy.com`);
  assert.equal(shareText(solved('', 'Q'), 'MAX', 'Q'), `Chess Domination
8 queens, none attacking
👑👑👑👑👑👑👑👑
1 of 12 boards solved
https://domination.ihtfy.com`);
});

void test('each piece has its own emoji and name', () => {
  const lines = pieces.map(piece => shareText(solved('', ''), 'MIN', piece).split('\n').slice(1, 3));
  assert.deepEqual(lines, [
    ['9 kings, every square covered', '🤴🤴🤴🤴🤴🤴🤴🤴'],
    ['5 queens, every square covered', '👑👑👑👑👑'],
    ['8 rooks, every square covered', '🏰🏰🏰🏰🏰🏰🏰🏰'],
    ['8 bishops, every square covered', '⛪⛪⛪⛪⛪⛪⛪⛪'],
    ['12 knights, every square covered', '🐴🐴🐴🐴🐴🐴🐴🐴'],
    ['28 pawns, every square covered', '💂💂💂💂💂💂💂💂'],
  ]);
});

void test('a best that is close to perfect is not solved yet', () => {
  const scores = solved('Q', '');
  scores.MIN.K.pb = scores.MIN.K.wr + 1;
  scores.MAX.Q.pb = scores.MAX.Q.wr - 1;
  assert.equal(shareText(scores, 'MIN', 'Q'), shareText(solved('Q', ''), 'MIN', 'Q'));
});

void test('every result uses only emoji any phone draws in color, and fits one post', () => {
  const scores = solved('KQRBNP', 'KQRBNP');
  const modes = /** @type {const} */ (['MIN', 'MAX']);
  for (const { mode, piece } of modes.flatMap(mode => pieces.map(piece => ({ mode, piece })))) {
    const text = shareText(scores, mode, piece);
    const symbols = text.match(/[^\x20-\x7e\n]/gu) ?? [];
    assert.equal(symbols.length, scores[mode][piece].wr);
    for (const symbol of symbols) assert.match(symbol, /^\p{Emoji_Presentation}$/u);
    // A post counts an emoji as 2 characters and a link as 23. `length` counts 1 or 2 per emoji.
    assert.ok(text.replace(/https:\S+/, '').length + symbols.length + 23 < 280);
  }
});
