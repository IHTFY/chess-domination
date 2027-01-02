// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { clearedScores, defaultScores, mergeScores, newGeneration, readBoolean, readMode, readScores, readStored, sameGeneration, savedGeneration, withScoresLock, writeStored } from './storage.js';
import { share, shareText } from './share.js';
import { full, countPieces, isEmpty } from './utils.js';
import { solve } from './solver.js';
import { findIssues } from './findIssues.js';
import { highlight } from './highlighter.js';
import { fenToObj, objToFen } from './chessboard-element.bundled.js';

// ads:start
// The ads on the results screen and beside the board come from the shared IHTFY
// loader, which ihtfy.com serves for all the games (its source is in the
// IHTFY/com.ihtfy repo). Nothing ad-related loads before the player's first
// tap or key press: the loader arrives then if the window is wide enough for
// the ad beside the board, otherwise at the first solved board, and AdSense
// after it at browser idle. A visitor who may have bought ad-free gets no box
// and the loader at startup instead (loadForBuyer), so it can hide the ad box
// before the results screen shows.
//
// On a phone the results screen is the only screen with an ad. The play screen
// never has one, and the scores and instructions are dialogs, which never do.
const LOADER = 'https://ihtfy.com/ads/v1.js';

// The shared 300×250 display unit for the games' result screens.
const AD_SLOT = '6470163205';

// The games-play unit: 300×600 in AdSense; the 160×600 box uses it too.
const PLAY_AD_SLOT = '7239875855';

// A new game replaces the ad beside the board only once it has shown this long.
const PLAY_AD_MIN_MS = 60 * 1000;

let loader = null;

const load = () =>
  (loader ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.async = true;
    script.src = LOADER;
    script.addEventListener('load', resolve);
    script.addEventListener('error', () => {
      script.remove();
      loader = null;
      reject(new Error('The ad loader did not load'));
    });
    document.head.appendChild(script);
  }));

/** Whether this browser holds an ad-free token, unchecked; the loader checks it. */
function mayBeAdFree() {
  let found = false;
  try {
    found = Boolean(localStorage.getItem('ihtfy-ad-free'));
  } catch {
    // Storage off: the cookie may still hold the token.
  }
  try {
    found ||= /(?:^|;\s*)ihtfy-ad-free=/.test(document.cookie);
  } catch {
    // Cookies off too: there is no token to find.
  }
  return found;
}

/** Loads the loader now if this browser holds an ad-free token. */
function loadForBuyer() {
  if (mayBeAdFree()) load().catch(() => {});
}

/**
 * Fills `box` with an ad for the game over named `key`; offline, on failure, or when the box isn't
 * showing once the loader has arrived, it stays empty. Resolves to whether the loader was asked to place it.
 */
function showAd(box, key) {
  if (!navigator.onLine) return Promise.resolve(false);
  return load().then(
    () => {
      // Off the page or hidden by the stylesheet, the box has no width. The loader itself checks
      // only that the box is on the page, so a box that stops showing is also swapped out (freshBox).
      if (!box.offsetWidth) return false;
      // A blocker can answer with an empty script.
      if (!window.ihtfyAds?.show) return false;
      // First, since AdSense must load with what a full-screen ad needs.
      prepareBreaks();
      window.ihtfyAds.show(box, key);
      return true;
    },
    () => false,
  );
}

// Full-screen ads between puzzles. The loader keeps them at least three minutes apart,
// the first three minutes after this tab's first ad, and shows none to a buyer.
let soundOn = true;
let preparing = false;

function prepareBreaks() {
  preparing = true;
  window.ihtfyAds?.prepareBreaks?.({ sound: soundOn });
}

/** Tells the ads whether the game's sound is on, so a muted game gets no loud ad. */
function setAdSound(on) {
  soundOn = on;
  if (preparing) prepareBreaks();
}

/** Whether a full-screen ad may come before the next puzzle. */
const breakDue = () => Boolean(window.ihtfyAds?.adBreak && window.ihtfyAds.breakReady?.());

// An ad blocker can hide the ad once it has started, leaving the game in view and waiting.
// A press of a game button this long after the start shows that.
const AD_COVERS_MS = 2000;
let onBreak = false;

/**
 * Whether `button` is on top at its center, so no ad covers it. A tap or mouse click lands on
 * whatever is on top, so its target is; a key press (no `detail`) reaches the focused button
 * even under an ad, so look.
 */
function onTop(button, event) {
  if (event.detail > 0) return true;
  const { left, top, width, height } = button.getBoundingClientRect();
  return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

/**
 * Shows a full-screen ad, if one is ready, and then calls `go`; with none it calls it at once.
 * `pause` runs as the ad starts and `resume` as it ends. If the player has left by then
 * (`here` is false), the ad is refused, or `go` is skipped. Until the ad covers the game, the
 * game takes no clicks. If it turns out not to cover it, the next press of a button the ad
 * doesn't cover ends the wait and does its own work instead of `go`.
 */
function breakThen({ here, pause, resume, go }) {
  if (onBreak) return;
  if (!breakDue()) return go();
  onBreak = true;
  let over = false;
  let started;
  const end = (moveOn = true) => {
    if (over) return;
    over = true;
    onBreak = false;
    removeEventListener('click', onClick, { capture: true });
    if (started !== undefined) resume();
    if (moveOn && here()) go();
  };
  const onClick = event => {
    const target = event.target;
    if (!target?.closest?.('#app')) return;
    // The player already left the results screen: let their current screen work at once.
    if (!here()) return;
    const button = target.closest('button');
    if (started === undefined || performance.now() - started < AD_COVERS_MS || (button && !onTop(button, event))) {
      event.stopPropagation();
      event.preventDefault();
    } else if (button) end(false);
  };
  addEventListener('click', onClick, { capture: true });
  Promise.resolve(window.ihtfyAds.adBreak({
    type: 'next',
    name: 'play-again',
    beforeAd() {
      if (!here()) return false;
      started = performance.now();
      pause();
    },
    afterAd: () => end(),
  })).then(() => end(), () => end());
}

// The screen that carries an ad on a phone.
const AD_SCREEN = 'results';

// The loader won't fill a box twice, so each ad gets a new, empty box.
function freshBox(box) {
  const next = box.cloneNode(false);
  box.replaceWith(next);
  return next;
}

// A window that changes size (a phone turning, a desktop window dragged) asks for the results
// screen's next ad once it has held still this long, so one turn or drag asks once.
const REFIT_MS = 200;

// The sizes the results screen offers the loader, largest first (style/global.css).
const SCREEN_SIZES = ['300x250', '320x100', '320x50'];

// The game over the results screen shows, while it shows; how many boxes it has had; the sizes
// already asked for on this visit; and the request waiting for the window to settle.
let screenKey = null;
let screenBoxes = 0;
let screenAsked = new Set();
let screenTimer;
let screenAsk = null;

// The results screen that opened while the visitor may have bought ad-free, still waiting for
// the loader to check the token; it gets its ad if the loader finds the token isn't valid.
let waitingScreen = null;

// Whether the result, the box and the buttons all show without scrolling the screen.
const fits = screen => screen.scrollHeight <= screen.clientHeight && screen.scrollWidth <= screen.clientWidth;

// Whether the screen fits with its rosette, or else without it: the rosette gives way before the ad steps down a size.
function fitsWithRosette(screen) {
  screen.classList.remove('rosette-left-out');
  if (fits(screen)) return true;
  screen.classList.add('rosette-left-out');
  return fits(screen);
}

function cancelScreenAsk() {
  clearTimeout(screenTimer);
  screenAsk = null;
}

/** Runs `ask` once the window has held still for REFIT_MS; another call before then starts the wait again. */
function askOnceSettled(ask) {
  cancelScreenAsk();
  screenAsk = ask;
  screenTimer = setTimeout(() => {
    screenAsk = null;
    ask();
  }, REFIT_MS);
}

/**
 * Puts a new box on `screen` at the size the stylesheet gives it in this window, or else the first
 * other size the screen can hold beside the result and buttons, and asks for its ad, at once or
 * (`later`) once the window has settled. Each size is asked for once per visit, so a window
 * turned back and forth doesn't keep asking. Where no size is left that fits, the ad is left out,
 * with its label and links.
 */
function placeScreenAd(screen, later) {
  const box = freshBox(screen.querySelector('.ad-box'));
  box.removeAttribute('style'); // The last box's size.
  delete box.dataset.adSize;
  screen.classList.remove('ad-left-out');
  cancelScreenAsk();
  const preferred = sizeOf(box); // Empty where the stylesheet hides the box.
  // The loader's unit keeps the box's size, so the box keeps it too while the window changes.
  const size = SCREEN_SIZES.includes(preferred) && [preferred, ...SCREEN_SIZES].find(candidate => {
    if (screenAsked.has(candidate)) return false;
    const [width, height] = candidate.split('x');
    Object.assign(box.style, { width: `${width}px`, height: `${height}px`, minHeight: `${height}px` });
    return fitsWithRosette(screen);
  });
  if (!size) {
    box.removeAttribute('style');
    screen.classList.add('ad-left-out');
    fitsWithRosette(screen);
    return;
  }
  box.dataset.adSize = size;
  // The loader places one ad per key, so each later box on this visit gets a key of its own.
  const key = screenBoxes++ ? `${screenKey}/${screenBoxes}` : screenKey;
  // A request that couldn't go out (offline, or the loader failed) leaves the size free to try again.
  const asked = screenAsked;
  const ask = () => showAd(box, key).then(placed => {
    if (placed) asked.add(size);
  });
  if (later) askOnceSettled(ask);
  else ask();
}

/**
 * Puts a new box on the screen named `name` (whose element is `screen`, already
 * showing, so the stylesheet has sized the box) and fills it for the game over
 * named `key`. Any other screen gets nothing, and so does a screen where a
 * full-screen ad may follow (`breakNext`), or a visitor who may have bought
 * ad-free unless the loader finds the token isn't valid (setUpPlayAd).
 */
function showScreenAd(name, screen, key, { breakNext = false } = {}) {
  if (name !== AD_SCREEN) return;
  if (breakNext) {
    waitingScreen = null;
    screenKey = null;
    cancelScreenAsk();
    const box = freshBox(screen.querySelector('.ad-box'));
    box.removeAttribute('style');
    delete box.dataset.adSize;
    screen.classList.add('ad-left-out');
    fitsWithRosette(screen);
    return;
  }
  if (document.documentElement.classList.contains('ad-free')) {
    waitingScreen = { screen, key };
    return;
  }
  waitingScreen = null;
  screenKey = key;
  screenBoxes = 0;
  screenAsked = new Set();
  placeScreenAd(screen, false);
}

/**
 * After the window changes size: an ad that no longer fits `screen`, even without the rosette (a phone turned on its side),
 * gives way at once to a box the screen can hold, or to none. One that still fits stays, and if
 * its request is still waiting, the wait starts again.
 */
function refitScreenAd(screen) {
  if (screenKey === null) return;
  if (screen.classList.contains('ad-left-out') || !fitsWithRosette(screen)) placeScreenAd(screen, true);
  else if (screenAsk) askOnceSettled(screenAsk);
}

/** Swaps the box on a screen that is going away for an empty one, so no ad stays on the page out of view. */
function clearScreenAd(screen) {
  screenKey = null;
  waitingScreen = null;
  cancelScreenAsk();
  freshBox(screen.querySelector('.ad-box'));
}

// The player's first tap, key press, or screen-reader click, including one that skipped the installed app's launch.
const firstInput = new Promise(resolve => {
  if (window.launchSkipped) resolve();
  for (const type of ['pointerdown', 'keydown', 'click']) addEventListener(type, resolve, { once: true, capture: true });
});

let playBox = null;
let playSize = '';
let playKeys = 0;
// When the ad beside the board was placed; Infinity while its request is pending.
let playPlacedAt = -Infinity;

// The box's size as the stylesheet sets it, such as "160x600"; empty where the ad doesn't fit.
const sizeOf = box => (box.offsetWidth ? `${box.offsetWidth}x${box.offsetHeight}` : '');

// The loader won't fill a box twice, so each ad gets a new box. The old one
// goes even when the new one is hidden, so no ad stays on the page out of view.
function renewPlayAd(ask = true) {
  // A request still waiting for the loader can't fill the box that leaves now, so it doesn't count.
  if (playPlacedAt === Infinity) playPlacedAt = -Infinity;
  const box = playBox.cloneNode(false);
  playBox.replaceWith(box);
  playBox = box;
  playSize = sizeOf(box);
  if (!playSize) return;
  box.dataset.adSize = playSize;
  if (!ask) return;
  playPlacedAt = Infinity;
  // The minute starts once the loader has been asked to place the ad; a failed
  // request frees the next game to try again.
  showAd(box, `play/${++playKeys}`).then(placed => {
    if (box === playBox) playPlacedAt = placed ? Date.now() : -Infinity;
  });
}

/**
 * Gives the ad beside the board a new box when the stylesheet has changed its size: the window
 * crossed into another ad size, or the results screen hid the rail or brought it back. A rail
 * brought back by the results closing (`afterResults`) gets an ad only if the last one has had
 * its minute; otherwise its box stays empty until a new game asks (newPlayAd).
 */
function fitPlayAd(afterResults = false) {
  if (!playBox || sizeOf(playBox) === playSize) return;
  renewPlayAd(!afterResults || Date.now() - playPlacedAt >= PLAY_AD_MIN_MS);
}

/** Fills `box`, beside the board, after the first tap or key press, and again whenever the window crosses into another ad size. */
function startPlayAd(box) {
  box.dataset.adSlot = PLAY_AD_SLOT;
  firstInput.then(() => {
    playBox = box;
    renewPlayAd();
    addEventListener('resize', () => fitPlayAd());
  });
}

/** A new game gets a new ad beside the board once the current one has shown for a minute. */
function newPlayAd() {
  if (playBox && Date.now() - playPlacedAt >= PLAY_AD_MIN_MS) renewPlayAd();
}

/**
 * Starts the ad beside the board. A visitor who may have bought ad-free starts
 * without it: the page's head script has already hidden the rail (the `ad-free`
 * class), so a buyer's game keeps the whole window from the first frame. The rail
 * comes back if the loader finds no valid token.
 */
function setUpPlayAd(rail) {
  const box = rail.querySelector('.play-ad-box');
  // The head script ran earlier; the token may have come or gone since.
  const buyer = mayBeAdFree();
  document.documentElement.classList.toggle('ad-free', buyer);
  if (!buyer) return startPlayAd(box);
  load()
    .then(() => window.ihtfyAds.adFree())
    .then(
      free => {
        if (free) return;
        document.documentElement.classList.remove('ad-free');
        startPlayAd(box);
        if (waitingScreen) showScreenAd(AD_SCREEN, waitingScreen.screen, waitingScreen.key);
      },
      () => {}, // The loader didn't arrive, so no ad could show either.
    );
}
// ads:end

// A full-screen ad adds #google_vignette to the address while it shows and steps Back off it as it
// closes. A reload or a restored tab can bring that mark back with no ad up; drop it, or the next
// ad's Back would leave this page.
if (location.hash === '#google_vignette') {
  history.replaceState(history.state, '', location.pathname + location.search);
}

setUpPlayAd(document.getElementById('playAd'));

const $ = id => document.getElementById(id);
const names = { K: 'King', Q: 'Queen', R: 'Rook', B: 'Bishop', N: 'Knight', P: 'Pawn' };
const pieces = Object.keys(names);
let selected = 'Q';
let gameMode = readMode();
let scores = readScores() ?? structuredClone(defaultScores);
// The stored scores a reset this tab could not write replaced. While storage still holds them, the reset stands.
let resetBase = null;
// True when this tab found storage empty by reading it, so the storage event for that clear may still be on its way.
let clearNoticeDue = false;
let sound = readBoolean('soundMode');
setAdSound(sound);
let hints = readBoolean('hilight');
let latestPosition = {};
let latestFen = objToFen(latestPosition);
let boardVersion = 0;
let localResetVersion = -1;
let remoteResetVersion = -1;
const pendingBoardSaves = new Set();
let focusedSquare = 'a1';
let gesture = null;
let dragging = false;
let cancelDrop = false;
let solvedBoard = null;
let completionTimer;
let stopWaitingForDialog = null;
let exampleFen = null;
let solves = 0;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const numberStates = new WeakMap();

function animateNumber(element, target, prefix = '') {
  let state = numberStates.get(element);
  if (state?.target === target && state.prefix === prefix) return;
  if (state) clearTimeout(state.timer);
  const start = state?.value;
  state = { value: start ?? target, target, prefix };
  numberStates.set(element, state);
  const immediate = !Number.isInteger(start) || !Number.isInteger(target) || reducedMotion.matches;
  const step = immediate ? 0 : Math.sign(target - start);
  const interval = Math.min(28, 280 / Math.max(1, Math.abs(target - start)));
  const tick = () => {
    state.value = step ? state.value + step : target;
    element.textContent = prefix + state.value;
    if (state.value !== target) state.timer = setTimeout(tick, interval);
  };
  if (immediate || start === target) tick();
  else state.timer = setTimeout(tick, interval);
}

reducedMotion.addEventListener('change', () => {
  if (!reducedMotion.matches) return;
  for (const element of document.querySelectorAll('[data-quantity], #pieceCount, #optimalCount, #coveredCount, #totalCount')) {
    const state = numberStates.get(element);
    if (!state) continue;
    clearTimeout(state.timer);
    state.value = state.target;
    element.textContent = state.prefix + state.target;
  }
});
const clicks = Array.from({ length: 7 }, (_, i) => new Audio(`sounds/click${i + 1}.mp3`));
const beeps = new Audio('sounds/beeps.mp3');
beeps.volume = 0.3;
let soundIndex = 0;
let adShowing = false;

function silenceForAd(showing) {
  adShowing = showing;
  if (showing) {
    for (const audio of [...clicks, beeps]) audio.pause();
  }
}

function playSound(audio, onFailure = () => {}) {
  if (!sound || adShowing) return;
  audio.currentTime = 0;
  audio.play().catch(onFailure);
}

const board = $('board');
await customElements.whenDefined('chess-board');
await board.updateComplete;
board.draggablePieces = true;
board.sparePieces = true;
board.dropOffBoard = 'trash';
// Only white pieces are played; the component's hidden black shelf reuses the same files.
board.pieceTheme = piece => `img/pieces/w${piece[1]}.webp`;
await board.updateComplete;

// Place the component's native spare-piece shelf in the control panel.
const boardStyle = document.createElement('style');
boardStyle.textContent = `
  #dragged-pieces { position: absolute; top: 0; left: 0; pointer-events: none; z-index: 30; }
  :host [part='spare-pieces'] { display: none; }
  [part='board'] + [part='spare-pieces'] {
    display: grid; position: fixed; left: var(--tray-left); top: var(--tray-top);
    width: var(--tray-width); height: var(--tray-height); padding: 0;
    grid-template-columns: repeat(6, minmax(0, 1fr)); grid-template-rows: minmax(0, 1fr); gap: 6px; z-index: 2;
  }
  [part='spare-pieces'] > div:not([id]) { display: none; }
  [id^='spare-w'] {
    box-sizing: border-box; display: grid; place-items: center; min-width: 0; min-height: 0;
    border: 1.5px solid var(--line); background: var(--panel); border-radius: 8px;
    padding: 6px; touch-action: none; cursor: grab;
  }
  [id^='spare-w'][aria-pressed='true'] {
    background: var(--hatch);
    box-shadow: inset 0 0 0 1px var(--line), 0 2px 0 var(--line);
  }
  [id^='spare-w'] [part~='piece'] { width: 100%; height: 100%; max-width: 32px; max-height: 32px; }
  [part~='piece'] img { -webkit-user-drag: none; }
  [data-square] { cursor: pointer; }
  [data-square]:has([piece]) { cursor: grab; }
  [data-square]:focus-visible { outline: 3px solid var(--ink); outline-offset: -3px; }
  [id^='spare-w']:focus-visible { outline: 3px solid var(--line); outline-offset: -3px; }
`;
board.shadowRoot.append(boardStyle);

function positionTray() {
  const rect = $('pieceTray').getBoundingClientRect();
  for (const [key, value] of Object.entries({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })) {
    board.style.setProperty(`--tray-${key}`, `${value}px`);
  }
}
new ResizeObserver(positionTray).observe($('app'));
new ResizeObserver(positionTray).observe($('pieceTray'));
window.addEventListener('resize', positionTray);
positionTray();

function decorateBoard() {
  for (const piece of pieces) {
    const el = board.shadowRoot.getElementById(`spare-w${piece}`);
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', `Place ${names[piece].toLowerCase()}`);
    el.setAttribute('aria-pressed', String(piece === selected));
    el.title = names[piece];
    for (const img of el.querySelectorAll('img')) img.alt = '';
  }
  for (const el of board.shadowRoot.querySelectorAll('[data-square]')) {
    const square = el.dataset.square;
    const piece = latestPosition[square]?.[1];
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', square === focusedSquare ? '0' : '-1');
    el.setAttribute('aria-label', `${square[0]} ${square[1]}` + (piece ? `, ${names[piece]}` : ', empty'));
  }
}

function renderScores(pos) {
  const counts = countPieces(pos);
  $('score-goal').textContent = gameMode === 'MIN' ? 'Minimum' : 'Maximum';
  if (!$('score-body').children.length) $('score-body').innerHTML = pieces.map(piece => `
    <tr data-score-piece="${piece}"><th scope="row">${names[piece]}</th>
    <td id="${full(piece)}Count" data-quantity></td>
    <td class="best-value"><span id="${full(piece)}Best" data-quantity></span><span class="score-difference" data-quantity></span></td>
    <td class="score-optimal" data-quantity></td></tr>`).join('');
  for (const piece of pieces) {
    const row = document.querySelector(`[data-score-piece="${piece}"]`);
    const { pb, wr } = scores[gameMode][piece];
    const hasRecord = gameMode === 'MIN' ? pb !== 64 : pb !== 0;
    const gap = hasRecord ? Math.abs(pb - wr) : 0;
    const description = !hasRecord ? 'No valid board recorded' : gap === 0 ? 'Matches optimal' : gameMode === 'MIN'
      ? `${gap} extra piece${gap === 1 ? '' : 's'} above the minimum`
      : `${gap} piece${gap === 1 ? '' : 's'} below the maximum`;
    row.classList.toggle('active-score', piece === selected);
    const best = row.querySelector('.best-value');
    best.classList.toggle('off-optimal', gap > 0);
    best.title = description;
    const diff = row.querySelector('.score-difference');
    diff.hidden = gap === 0;
    diff.setAttribute('aria-label', description);
    animateNumber(diff, gap, gameMode === 'MIN' ? '+' : '−');
    animateNumber($(`${full(piece)}Count`), counts[piece]);
    animateNumber($(`${full(piece)}Best`), hasRecord ? pb : '–');
    animateNumber(row.querySelector('.score-optimal'), wr);
  }
  $('scores-note').textContent = 'Valid boards only. ' + (gameMode === 'MIN'
    ? '+ means extra pieces above the minimum.' : '− means missing pieces below the maximum.');
}

function markLocalReset() {
  localResetVersion = boardVersion;
  cancelCompletion();
  solvedBoard = null;
}

function markRemoteReset(version = boardVersion) {
  // Any board-changing save still waiting to enter the lock will run after this remote reset
  // and belongs to the new generation, so only suppress versions before the earliest pending save.
  let cutoff = version;
  for (const pending of pendingBoardSaves) cutoff = Math.min(cutoff, pending - 1);
  remoteResetVersion = Math.max(remoteResetVersion, cutoff);
  if (cutoff === boardVersion) {
    cancelCompletion();
    solvedBoard = null;
  }
}

function isSuppressed(version, boardChanged) {
  return version <= localResetVersion || (!boardChanged && version <= remoteResetVersion);
}

function takeScores(next) {
  if (next.cleared && !scores.cleared) clearNoticeDue = true;
  scores = next;
}

// Returns what other tabs saved, or null when there is nothing to take in: storage can't be read,
// or it still holds the scores from before a reset this tab could not write.
function readNewerScores() {
  const stored = readScores();
  if (!stored || resetBase && sameGeneration(resetBase, stored)) return null;
  resetBase = null;
  return stored;
}

function saveScores(record, { boardChanged, version }) {
  if (boardChanged) pendingBoardSaves.add(version);
  return withScoresLock(() => {
    if (boardChanged) pendingBoardSaves.delete(version);
    const stored = readNewerScores();
    if (stored) {
      // A missed reset or site-data clear must not be undone by a non-board-change update (such as toggling highlights).
      if (!boardChanged && !sameGeneration(scores, stored)) {
        markRemoteReset(version);
        record = null;
      }
      takeScores(mergeScores(scores, stored));
    }
    if (record && !isSuppressed(version, boardChanged)) {
      const { mode, piece, count } = record;
      scores[mode][piece].pb = Math[mode.toLowerCase()](scores[mode][piece].pb, count);
    }
    // Take on a new generation id only once it is in storage, so another tab can't pick a different one meanwhile.
    const generation = scores.generation ?? newGeneration();
    if (writeStored('scores', JSON.stringify({ ...scores, generation }))) {
      scores = { ...scores, generation };
      resetBase = null;
    }
    renderScores(board.position);
  });
}

function updateStats(pos) {
  const fen = objToFen(pos);
  const boardChanged = fen !== latestFen;
  latestPosition = pos;
  latestFen = fen;
  if (boardChanged) boardVersion++;
  const version = boardVersion;
  const counts = countPieces(pos);
  const types = pieces.filter(piece => counts[piece] > 0);
  const issues = findIssues(pos, gameMode);
  const valid = types.length === 1 && issues.length === 0;
  const count = Object.keys(pos).length;
  const target = scores[gameMode][selected].wr;
  // The example board stays unrecorded only until the board differs from it.
  if (fen !== exampleFen) exampleFen = null;
  // An example or a board already showing during Reset scores never records a best.
  const isUnrecorded = isSuppressed(version, boardChanged) || fen === exampleFen;
  const record = valid && !isEmpty(pos) && !isUnrecorded
    ? { mode: gameMode, piece: types[0], count: counts[types[0]] } : null;
  saveScores(record, { boardChanged, version });
  writeStored('gameMode', gameMode);
  animateNumber($('pieceCount'), count);
  animateNumber($('optimalCount'), target);
  $('goal-label').textContent = gameMode === 'MIN' ? 'Minimum' : 'Maximum';
  const value = gameMode === 'MIN' ? (types.length > 1 ? 0 : 64 - issues.length) : count - issues.length;
  const total = gameMode === 'MIN' ? 64 : count;
  animateNumber($('coveredCount'), value);
  animateNumber($('totalCount'), total);
  $('coverage-label').textContent = gameMode === 'MIN' ? 'Covered' : 'Safe pieces';
  $('progress').style.width = `${total ? value / total * 100 : 0}%`;
  $('selected-name').textContent = names[selected];
  $('dominationBtn').setAttribute('aria-pressed', String(gameMode === 'MIN'));
  $('nonAttackingBtn').setAttribute('aria-pressed', String(gameMode === 'MAX'));
  document.querySelector('.mode').dataset.mode = gameMode;
  $('highlightSwitch').setAttribute('aria-pressed', String(hints));
  $('highlightSwitch').setAttribute('aria-label', `${$('coverage-label').textContent} ${value} / ${total}, ${gameMode === 'MIN' ? 'highlight uncovered squares' : 'highlight attacking pieces'}`);
  if (types.length > 1) $('hint').textContent = 'Use one piece type at a time.';
  else if (valid && count === target) $('hint').textContent = gameMode === 'MIN'
    ? 'Optimal solution. Every square is covered.' : 'Optimal solution. No pieces attack each other.';
  else if (valid && gameMode === 'MIN') $('hint').textContent = 'Every square is covered. Try using fewer pieces.';
  else if (gameMode === 'MAX' && issues.length) $('hint').textContent = 'Some pieces are attacking. Tap a piece to remove it.';
  else $('hint').textContent = `Tap or drag to place a ${names[selected].toLowerCase()}. Tap again to remove it.`;
  highlight(hints ? issues : [], gameMode);
  const solved = valid && count === target && !isUnrecorded;
  const nextSolvedBoard = solved ? `${gameMode}-${selected}-${fen}` : null;
  if (nextSolvedBoard !== solvedBoard) {
    cancelCompletion();
    solvedBoard = nextSolvedBoard;
    if (solved) celebrate({ count, piece: selected, mode: gameMode, fen, version, boardChanged });
  }
  renderScores(pos);
  queueMicrotask(() => board.updateComplete.then(decorateBoard));
}

function cancelCompletion() {
  clearTimeout(completionTimer);
  stopWaitingForDialog?.();
  stopWaitingForDialog = null;
}

// A board the player solved opens the results screen that carries the ad. Examples don't.
// While a dialog is open the results wait for it to close, if the board is still the solved one.
function celebrate({ count, piece, mode, fen, version, boardChanged }) {
  const key = `${mode}-${piece}-${count}-${++solves}`;
  const open = () => {
    stopWaitingForDialog = null;
    if (gameMode !== mode || selected !== piece || boardVersion !== version || isSuppressed(version, boardChanged) || fen === exampleFen) return;
    if (!pendingBoardSaves.has(version)) {
      const stored = readNewerScores();
      if (stored && !sameGeneration(scores, stored)) {
        markRemoteReset(version);
        takeScores(mergeScores(scores, stored));
        renderScores(board.position);
        return;
      }
    }
    if (!results.hidden) return;
    const dialog = document.querySelector('dialog[open]');
    if (dialog) {
      dialog.addEventListener('close', open, { once: true });
      stopWaitingForDialog = () => dialog.removeEventListener('close', open);
      return;
    }
    const name = names[piece].toLowerCase();
    $('solved-text').textContent = mode === 'MIN'
      ? `${count} ${name}s cover every square. That is the minimum.`
      : `${count} ${name}s and none attack another. That is the maximum.`;
    cancelDrag();
    // Snapshot solved progress as Results opens so a later cross-tab reset or pending lock
    // write cannot change the shared count behind the open Results screen.
    const snapshot = structuredClone(scores);
    snapshot[mode][piece].pb = snapshot[mode][piece].wr;
    openResults(key, shareText(snapshot, mode, piece));
  };
  completionTimer = setTimeout(open, 500);
}

const results = $('solvedPanel');
let focusBeforeResults = null;
let resultsKey = null;
let resultsShareText = '';
let breakNext = false;

// Dismissing Results reveals the board, piece tray, and Clear right under the button.
// Hold pointer taps on the play layout briefly so the second tap of a double-tap
// cannot change the piece, place a piece, or clear a solved board.
const RESULTS_TAP_GUARD_MS = 400;
let resultsGuard = null;

function clearResultsTapGuard() {
  if (!resultsGuard) return;
  clearTimeout(resultsGuard.timer);
  resultsGuard.controller.abort();
  resultsGuard = null;
}

function startResultsTapGuard() {
  clearResultsTapGuard();
  const controller = new AbortController();
  const { signal } = controller;
  const guard = {
    controller,
    until: performance.now() + RESULTS_TAP_GUARD_MS,
    swallowedPointerId: null,
    timer: 0,
  };
  const armCleanup = ms => {
    clearTimeout(guard.timer);
    guard.timer = setTimeout(clearResultsTapGuard, Math.max(0, ms));
  };
  armCleanup(RESULTS_TAP_GUARD_MS);
  resultsGuard = guard;

  const onLayout = event => event.target instanceof Element && Boolean(event.target.closest('.layout'));
  const swallow = event => {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  };

  addEventListener('pointerdown', event => {
    if (performance.now() < guard.until) {
      if (!onLayout(event)) return;
      swallow(event);
      if (event.isPrimary && event.button === 0) {
        guard.swallowedPointerId = event.pointerId;
        // Keep eating the matching click even if the press lifts just after the window.
        armCleanup(guard.until - performance.now() + 1000);
      }
      return;
    }
    clearResultsTapGuard();
  }, { capture: true, signal });

  addEventListener('mousedown', event => {
    if (performance.now() < guard.until && onLayout(event)) swallow(event);
  }, { capture: true, signal });

  addEventListener('touchstart', event => {
    if (performance.now() < guard.until && onLayout(event)) swallow(event);
  }, { capture: true, passive: false, signal });

  addEventListener('pointerup', event => {
    if (guard.swallowedPointerId !== event.pointerId) return;
    armCleanup(Math.max(300, guard.until - performance.now()));
  }, { capture: true, signal });

  addEventListener('pointercancel', event => {
    if (guard.swallowedPointerId !== event.pointerId) return;
    guard.swallowedPointerId = null;
    const remaining = guard.until - performance.now();
    if (remaining <= 0) clearResultsTapGuard();
    else armCleanup(remaining);
  }, { capture: true, signal });

  addEventListener('click', event => {
    // Keyboard (Enter/Space) and assistive clicks carry detail 0 and pass straight through.
    if (!event.detail) return;
    const active = performance.now() < guard.until;
    const fromSwallowed = guard.swallowedPointerId !== null
      && (event.pointerId === undefined || event.pointerId === guard.swallowedPointerId);
    if (!active && !fromSwallowed) return;
    if (!onLayout(event)) return;
    swallow(event);
    if (fromSwallowed) {
      guard.swallowedPointerId = null;
      if (active) armCleanup(guard.until - performance.now());
      else clearResultsTapGuard();
    }
  }, { capture: true, signal });
}

// The results replace the board and its controls, so the ad has no pop-up or backdrop around it
// and nothing to cover it. The header buttons, the update toast and the ad beside the board are
// out of sight meanwhile.
function openResults(key, shared = '') {
  clearResultsTapGuard();
  focusBeforeResults = board.shadowRoot?.activeElement ?? document.activeElement;
  resultsKey = key;
  resultsShareText = shared;
  document.querySelector('.layout').hidden = true;
  results.hidden = false;
  $('app').classList.add('on-results');
  fitPlayAd();
  // Decide once per results visit whether a full-screen ad may follow Play again:
  // when one is due, this screen leaves out its own ad; when it shows one, no break follows.
  breakNext = !document.documentElement.classList.contains('ad-free') && breakDue();
  showScreenAd(AD_SCREEN, results, key, { breakNext });
  $('playAgainBtn').focus();
}

function closeResults({ guard = false } = {}) {
  if (results.hidden) return;
  resultsKey = null;
  resultsShareText = '';
  breakNext = false;
  clearScreenAd(results);
  results.hidden = true;
  document.querySelector('.layout').hidden = false;
  $('app').classList.remove('on-results');
  fitPlayAd(true);
  if (guard) startResultsTapGuard();
  else clearResultsTapGuard();
  focusBeforeResults?.focus();
}

addEventListener('resize', () => refitScreenAd(results));

board.addEventListener('change', event => {
  playSound(clicks[soundIndex++ % clicks.length]);
  updateStats(event.detail.value);
});

function selectPiece(piece, clear = true) {
  if (selected === piece) return;
  selected = piece;
  if (clear) {
    board.clear(false);
    newPlayAd();
  }
  updateStats(board.position);
}

function tapSquare(square) {
  const next = { ...board.position };
  if (next[square]) delete next[square];
  else next[square] = `w${selected}`;
  board.setPosition(next, false);
}

board.shadowRoot.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0) return;
  const cell = event.target.closest('[data-square], [id^="spare-w"]');
  if (!cell) return;
  gesture = {
    pointerId: event.pointerId,
    element: cell,
    x: event.clientX,
    y: event.clientY,
    square: cell.dataset.square,
    occupied: Boolean(board.position[cell.dataset.square]),
    moved: false,
  };
});
window.addEventListener('pointermove', event => {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 6) return;
  gesture.moved = true;
  if (!dragging && (gesture.occupied || gesture.element.id.startsWith('spare-w'))) {
    gesture.element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: gesture.x, clientY: gesture.y }));
  }
}, { passive: true });
window.addEventListener('pointerup', event => {
  if (!gesture || dragging || event.pointerId !== gesture.pointerId) return;
  const el = board.shadowRoot.elementFromPoint(event.clientX, event.clientY)?.closest('[data-square]');
  if (!gesture.moved) {
    if (gesture.element.id.startsWith('spare-w')) selectPiece(gesture.element.id.slice(-1));
    else if (el?.dataset.square === gesture.square) tapSquare(gesture.square);
  }
  gesture = null;
});
window.addEventListener('pointercancel', event => {
  if (gesture ? event.pointerId === gesture.pointerId : dragging) cancelDrag();
});
board.addEventListener('drag-start', event => {
  if (gesture && !gesture.moved) event.preventDefault();
  else dragging = true;
});
board.addEventListener('drop', event => {
  const { source, target, piece, setAction } = event.detail;
  if (cancelDrop) { setAction('snapback'); cancelDrop = false; }

  else if (source === 'spare' && target !== 'offboard' && piece[1] !== selected) selectPiece(piece[1]);
  dragging = false;
  gesture = null;
});

function cancelDrag() {
  if (!dragging) { gesture = null; return; }
  cancelDrop = true;
  // End the gesture through the component's existing drop/snapback path.
  window.dispatchEvent(new MouseEvent('mouseup', { clientX: gesture?.x ?? 0, clientY: gesture?.y ?? 0 }));
}
window.addEventListener('blur', cancelDrag);
window.addEventListener('keydown', event => { if (event.key === 'Escape') cancelDrag(); });

board.shadowRoot.addEventListener('keydown', event => {
  const spare = event.target.closest('[id^="spare-w"]');
  const cell = event.target.closest('[data-square]');
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (spare) selectPiece(spare.id.slice(-1));
    else if (cell) tapSquare(cell.dataset.square);
  } else if (cell) {
    const offset = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
    if (!offset) return;
    event.preventDefault();
    const file = cell.dataset.square.charCodeAt(0) + offset[0];
    const rank = Number(cell.dataset.square[1]) + offset[1];
    if (file < 97 || file > 104 || rank < 1 || rank > 8) return;
    focusedSquare = String.fromCharCode(file) + rank;
    decorateBoard();
    board.shadowRoot.getElementById(`square-${focusedSquare}`).focus();
  }
});

$('exampleBtn').addEventListener('click', () => {
  cancelDrag();
  let next;
  for (let attempt = 0; attempt < 24; attempt++) {
    const generated = solve(full(selected), gameMode);
    next = typeof generated === 'string' ? fenToObj(generated) : generated;
    if (objToFen(next) !== board.fen()) break;
  }
  exampleFen = objToFen(next);
  board.setPosition(next, !reducedMotion.matches);
  $('exampleBtn').disabled = true;
  setTimeout(() => { $('exampleBtn').disabled = false; }, reducedMotion.matches ? 0 : 240);
});
const clearBoard = () => { cancelDrag(); board.clear(false); newPlayAd(); };
$('clearBtn').addEventListener('click', clearBoard);
$('playAgainBtn').addEventListener('click', event => {
  const fromPointer = event.detail > 0;
  let adStarted = false;
  const go = () => {
    closeResults({ guard: fromPointer && !adStarted });
    clearBoard();
  };
  if (!breakNext) return go();
  const key = resultsKey;
  breakThen({
    here: () => !results.hidden && resultsKey === key,
    pause: () => {
      adStarted = true;
      silenceForAd(true);
      // So no key press reaches the button under the ad.
      document.activeElement?.blur();
    },
    resume: () => silenceForAd(false),
    go,
  });
});

const SHARE_LABEL_MS = 2000;
let shareLabelTimer = 0;
async function shareResult() {
  const outcome = await share(resultsShareText || shareText(scores, gameMode, selected));
  if (outcome !== 'copied' && outcome !== 'failed') return;
  $('shareBtn').textContent = outcome === 'copied' ? 'Copied' : 'Failed';
  $('shareStatus').textContent = outcome === 'copied' ? 'Copied' : "Couldn't copy";
  clearTimeout(shareLabelTimer);
  shareLabelTimer = setTimeout(() => {
    $('shareBtn').textContent = 'Share';
    $('shareStatus').textContent = '';
  }, SHARE_LABEL_MS);
}
// A page cached from before this button existed doesn't have it.
$('shareBtn')?.addEventListener('click', () => void shareResult());
$('backBtn').addEventListener('click', event => closeResults({ guard: event.detail > 0 }));
addEventListener('keydown', event => { if (event.key === 'Escape' && !adShowing) closeResults(); });
for (const [id, mode] of [['dominationBtn', 'MIN'], ['nonAttackingBtn', 'MAX']]) {
  $(id).addEventListener('click', () => {
    if (gameMode === mode) return;
    cancelDrag(); gameMode = mode; updateStats(board.position); newPlayAd();
    if (!reducedMotion.matches) for (const el of [$('goal-label'), $('coverage-label'), $('hint'), $('boardPanel')]) {
      el.getAnimations().forEach(animation => animation.cancel());
      el.animate([{ opacity: .45 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
    }
  });
}
$('highlightSwitch').addEventListener('click', () => {
  hints = !hints;
  writeStored('hilight', JSON.stringify(hints));
  updateStats(board.position);
});
function syncSound() {
  $('soundSwitch').setAttribute('aria-pressed', String(sound));
  $('soundSwitch').title = sound ? 'Sound on' : 'Sound off';
  setAdSound(sound);
}
$('soundSwitch').addEventListener('click', () => {
  sound = !sound;
  writeStored('soundMode', JSON.stringify(sound));
  syncSound();
  if (sound) playSound(clicks[soundIndex++ % clicks.length]);
});
function syncTheme() {
  const light = document.documentElement.dataset.theme === 'light';
  $('themeSwitch').setAttribute('aria-label', light ? 'Use dark theme' : 'Use light theme');
  $('themeSwitch').title = light ? 'Dark theme' : 'Light theme';
}
$('themeSwitch').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  writeStored('theme', theme);
  window.setTheme(theme);
  syncTheme();
});
// Another tab switched the theme, or cleared the site data.
addEventListener('storage', event => {
  if (event.key !== 'theme' && event.key !== null) return;
  window.setTheme(readStored('theme'));
  syncTheme();
});
$('statsBtn').addEventListener('click', () => {
  cancelDrag(); renderScores(board.position); $('statsPanel').showModal(); $('statsBtn').setAttribute('aria-expanded', 'true');
});
$('statsPanel').addEventListener('close', () => $('statsBtn').setAttribute('aria-expanded', 'false'));
$('aboutBtn').addEventListener('click', () => { cancelDrag(); $('instructions').showModal(); });
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
});
let resetTimer;
function finishResetSound() { clearTimeout(resetTimer); $('statsPanel').classList.remove('scores-resetting'); }
beeps.addEventListener('ended', finishResetSound);
$('resetBtn').addEventListener('click', () => $('resetConfirm').showModal());
$('cancelReset').addEventListener('click', () => $('resetConfirm').close());
$('confirmReset').addEventListener('click', () => {
  $('resetConfirm').close();
  markLocalReset();
  withScoresLock(() => {
    const base = readScores() ?? resetBase ?? scores;
    const resets = Math.max(scores.resets, base.resets) + 1;
    const next = { ...structuredClone(defaultScores), resets, generation: newGeneration() };
    const written = writeStored('scores', JSON.stringify(next));
    // With storage empty, as far as this tab knows, there are no stored scores to replace later, so a failed write
    // leaves nothing pending.
    resetBase = written || base.cleared ? null : base;
    takeScores(!written && base.cleared ? clearedScores() : next);
    renderScores(board.position);
  });
  if (sound) {
    $('statsPanel').classList.add('scores-resetting');
    resetTimer = setTimeout(finishResetSound, 2500);
    playSound(beeps, finishResetSound);
  }
});
// Another tab saved, reset, or cleared the scores: show them here, so a stale copy doesn't bring old records back.
// A best this tab could not write survives a save of its own generation and the first one saved after a clear it
// knows of. Anything else replaces the scores: without an id this tab can't tell a newer save from one made after a clear.
addEventListener('storage', event => {
  if (event.key !== 'scores' && event.key !== null) return;
  const isClear = event.newValue === null;
  const current = readScores();
  const isCurrentSave = Boolean(current?.generation) && savedGeneration(event.newValue) === current.generation;
  if (scores.cleared && clearNoticeDue && !isCurrentSave) {
    // Events up to the notice of a clear this tab already found are older than the bests it earned since.
    if (isClear) clearNoticeDue = false;
    return;
  }
  if (isClear && (!current || current.cleared)) {
    // While storage can't be read, it may still hold the scores from before a reset, so that reset stays pending.
    if (current) resetBase = null;
    markRemoteReset();
    scores = clearedScores();
    clearNoticeDue = false;
  } else {
    const stored = readNewerScores();
    if (!stored) return;
    const merges = scores.generation
      ? scores.generation === stored.generation
      : scores.cleared && isCurrentSave;
    if (!merges || !sameGeneration(scores, stored)) markRemoteReset();
    takeScores(merges ? mergeScores(scores, stored) : stored);
  }
  renderScores(board.position);
});
// A tab restored from the page cache missed any storage events while it was away.
addEventListener('pageshow', event => {
  if (!event.persisted) return;
  const stored = readNewerScores();
  if (stored) {
    if (!sameGeneration(scores, stored)) markRemoteReset();
    takeScores(mergeScores(scores, stored));
  }
  renderScores(board.position);
  // With storage blocked, this tab keeps the theme it has.
  try { window.setTheme(localStorage.getItem('theme')); } catch { return; }
  syncTheme();
});
for (const [id, occupied] of [['coverage-demo', [[1, 2]]], ['safe-demo', [[0, 3], [2, 0]]]]) {
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const cell = document.createElement('span');
    if ((x + y) % 2) cell.classList.add('dark');
    if (occupied.some(([a, b]) => a === x && b === y)) {
      cell.classList.add('example-piece');
      const img = document.createElement('img'); img.src = 'img/pieces/wQ.webp'; img.alt = ''; cell.append(img);
    } else if (id === 'coverage-demo' && (x === 1 || y === 2 || Math.abs(x - 1) === Math.abs(y - 2))) cell.classList.add('controlled');
    $(id).append(cell);
  }
}
const safeDemo = $('safe-demo');
const svgNS = 'http://www.w3.org/2000/svg';
const rays = document.createElementNS(svgNS, 'svg');
rays.setAttribute('viewBox', '0 0 4 4');
rays.classList.add('attack-rays');
rays.innerHTML = '<defs>' + ['blue', 'red'].map(color => `<marker id="ray-${color}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0 10 5 0 10Z" style="fill:${color === 'blue' ? 'var(--ink)' : 'var(--coral)'}"/></marker>`).join('') + '</defs>';
for (const [index, [x, y]] of [[0, 3], [2, 0]].entries()) {
  const color = index === 0 ? 'blue' : 'red';
  safeDemo.children[y * 4 + x].classList.add(`queen-${color}`);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    const cx = x + .5, cy = y + .5;
    const distance = Math.min(dx > 0 ? (3.88 - cx) / dx : dx < 0 ? (.12 - cx) / dx : Infinity,
      dy > 0 ? (3.88 - cy) / dy : dy < 0 ? (.12 - cy) / dy : Infinity);
    if (distance < .6) continue;
    const line = document.createElementNS(svgNS, 'line');
    for (const [name, value] of Object.entries({ x1: cx + dx * .35, y1: cy + dy * .35, x2: cx + dx * distance, y2: cy + dy * distance, style: `stroke:${color === 'blue' ? 'var(--ink)' : 'var(--coral)'}`, 'marker-end': `url(#ray-${color})` })) line.setAttribute(name, value);
    rays.append(line);
  }
}
safeDemo.append(rays);
$('adBox').dataset.adSlot = AD_SLOT;
loadForBuyer();
syncSound();
syncTheme();
updateStats(board.position);
decorateBoard();
