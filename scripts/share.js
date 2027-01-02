// The result as text to send, and the way it is sent.

const LINK = 'https://domination.ihtfy.com';

const PIECES = {
  K: { name: 'kings', emoji: '🤴' },
  Q: { name: 'queens', emoji: '👑' },
  R: { name: 'rooks', emoji: '🏰' },
  B: { name: 'bishops', emoji: '⛪' },
  N: { name: 'knights', emoji: '🐴' },
  P: { name: 'pawns', emoji: '💂' },
};
const ROW = 8;

/** @typedef {'MIN' | 'MAX'} Mode */
/** @typedef {keyof typeof PIECES} Piece */
/** @typedef {Record<Mode, Record<Piece, { pb: number, wr: number }>>} Scores */

/**
 * The result as text: the puzzle just solved, its pieces lined up in rows, how many boards are
 * solved, and the link. It never says where a piece stood.
 * @param {Scores} scores
 * @param {Mode} mode
 * @param {Piece} piece the piece just solved, such as "Q"
 */
export function shareText(scores, mode, piece) {
  const { name, emoji } = PIECES[piece];
  const count = scores[mode][piece].wr;
  const rows = Array.from({ length: Math.ceil(count / ROW) }, (_, row) =>
    emoji.repeat(Math.min(ROW, count - row * ROW)));
  const boards = [scores.MIN, scores.MAX].flatMap(row => Object.values(row));
  const solved = boards.filter(({ pb, wr }) => pb === wr).length;
  return [
    'Chess Domination',
    `${String(count)} ${name}, ${mode === 'MIN' ? 'every square covered' : 'none attacking'}`,
    ...rows,
    `${String(solved)} of ${String(boards.length)} boards solved`,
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
 * @returns {((commandId: string) => boolean) | null}
 */
function execCopyCommand() {
  if (typeof document === 'undefined') return null;
  const body = /** @type {HTMLElement | null} */ (document.body);
  if (!body) return null;
  const cmd = /** @type {unknown} */ (Reflect.get(document, 'execCommand'));
  return typeof cmd === 'function' ? /** @type {(commandId: string) => boolean} */ (cmd) : null;
}

/**
 * Fallback copy using a temporary readonly textarea when the Clipboard API is unavailable or rejected.
 * @param {string} text
 * @returns {'copied' | 'failed'}
 */
function copyWithTextarea(text) {
  const exec = execCopyCommand();
  if (!exec) return 'failed';
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const el = document.createElement('textarea');
  el.value = text;
  el.readOnly = true;
  el.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px;-webkit-user-select:text;user-select:text';
  document.body.appendChild(el);
  try {
    el.focus({ preventScroll: true });
    el.select();
    el.setSelectionRange(0, text.length);
    return exec.call(document, 'copy') ? 'copied' : 'failed';
  } catch {
    return 'failed';
  } finally {
    el.remove();
    if (prevFocus) prevFocus.focus({ preventScroll: true });
  }
}

/**
 * @param {string} text
 * @returns {Promise<'copied' | 'failed'>}
 */
async function copy(text) {
  try {
    const clipboard = /** @type {Clipboard | undefined} */ (navigator.clipboard);
    if (typeof clipboard?.writeText === 'function') {
      await clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    // Fall back to a temporary textarea when the Clipboard API is rejected or loses activation.
  }
  return copyWithTextarea(text);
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
