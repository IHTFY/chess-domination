// The result as text to send, and the way it is sent.

const LINK = 'https://domination.ihtfy.com';

/** @typedef {'MIN' | 'MAX'} Mode */
/** @typedef {Record<Mode, Record<string, { pb: number, wr: number }>>} Scores */

/**
 * The result as text: the puzzle just solved, a square for each piece (fewest pieces in the first
 * row, most in the second), how many are solved, and the link. It never shows the board.
 * @param {Scores} scores
 * @param {Mode} mode
 * @param {string} name the piece just solved, such as "Queen"
 */
export function shareText(scores, mode, name) {
  const rows = [scores.MIN, scores.MAX].map(row => Object.values(row).map(({ pb, wr }) => pb === wr));
  const all = rows.flat();
  return [
    `Chess Domination · ${mode === 'MIN' ? 'Fewest' : 'Most'} ${name.toLowerCase()}s`,
    ...rows.map(row => row.map(solved => solved ? '🟩' : '⬛').join('')),
    `${String(all.filter(Boolean).length)} of ${String(all.length)} solved`,
    LINK,
  ].join('\n');
}

/** A sheet the player closed, or a second tap while one is open. */
const CLOSED = ['AbortError', 'InvalidStateError'];

/**
 * Opens the share sheet with `text`.
 * @param {string} text
 * @returns {Promise<'shared' | 'closed' | 'failed'>}
 */
const openSheet = text => navigator.share({ text }).then(
  () => 'shared',
  (/** @type {unknown} */ error) =>
    error instanceof DOMException && CLOSED.includes(error.name) ? 'closed' : 'failed',
);

/**
 * @param {string} text
 * @returns {Promise<'copied' | 'failed'>}
 */
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
}

/**
 * Sends `text` with the share sheet on a touch device, and copies it anywhere else or when the
 * sheet fails.
 * @param {string} text
 */
export async function share(text) {
  const sheet = typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches;
  const outcome = sheet ? await openSheet(text) : 'failed';
  return outcome === 'failed' ? copy(text) : outcome;
}
