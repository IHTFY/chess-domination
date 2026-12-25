// @ts-nocheck -- existing strict-lint exception, tracked in #54
export const defaultScores = {
  // Counts the times the scores were cleared, so a tab that missed a clear doesn't save old records again.
  'resets': 0,
  // A random id for the saved scores since the last reset or since site data was cleared, so a tab can
  // tell those apart from a stale copy of its own. Saves from before this id existed have none.
  'generation': null,
  'MAX': {
    'K': { 'pb': 0, 'wr': 16 },
    'Q': { 'pb': 0, 'wr': 8 },
    'R': { 'pb': 0, 'wr': 8 },
    'B': { 'pb': 0, 'wr': 14 },
    'N': { 'pb': 0, 'wr': 32 },
    'P': { 'pb': 0, 'wr': 32 },
  },
  'MIN': {
    'K': { 'pb': 64, 'wr': 9 },
    'Q': { 'pb': 64, 'wr': 5 },
    'R': { 'pb': 64, 'wr': 8 },
    'B': { 'pb': 64, 'wr': 8 },
    'N': { 'pb': 64, 'wr': 12 },
    'P': { 'pb': 64, 'wr': 28 },
  },
};

// Storage may be unavailable, malformed, or from an older version of the app.
export const readStored = key => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

export const writeStored = (key, value) => {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    // Continue playing when browser storage is blocked or full.
    return false;
  }
};

const parseJSON = text => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const readJSON = key => parseJSON(readStored(key));

export const readBoolean = (key, fallback = true) => {
  const value = readJSON(key);
  return typeof value === 'boolean' ? value : fallback;
};

export const readMode = () => readStored('gameMode') === 'MIN' ? 'MIN' : 'MAX';

const mark = (scores, flag) => Object.defineProperty(scores, flag, { value: true });

export const clearedScores = () => mark(structuredClone(defaultScores), 'cleared');

// Returns null when storage can't be read, which differs from no saved scores (a clear of site data).
export const readScores = () => {
  let text;
  try {
    text = localStorage.getItem('scores');
  } catch {
    return null;
  }
  const saved = parseJSON(text);
  const scores = structuredClone(defaultScores);
  for (const mode of ['MAX', 'MIN']) {
    for (const piece of Object.keys(scores[mode])) {
      const pb = saved?.[mode]?.[piece]?.pb;
      const best = scores[mode][piece].wr;
      // MIN uses 64 as the initial unsolved score. Keep only plausible records.
      const valid = Number.isInteger(pb) && (mode === 'MAX'
        ? pb >= 0 && pb <= best
        : pb >= best && pb <= 64);
      if (valid) scores[mode][piece].pb = pb;
    }
  }
  if (Number.isSafeInteger(saved?.resets) && saved.resets > 0) scores.resets = saved.resets;
  if (typeof saved?.generation === 'string' && saved.generation) scores.generation = saved.generation;
  // Hidden origin markers (omitted from copies and saved text):
  // - cleared: no saved scores key existed (site data was cleared or never saved).
  // - legacy: a saved scores key existed without a generation id.
  if (text === null) mark(scores, 'cleared');
  else if (!scores.generation) mark(scores, 'legacy');
  return scores;
};

// The generation id in the text of a save, or undefined when it has none.
export const savedGeneration = text => parseJSON(text)?.generation;

export const newGeneration = () => Math.random().toString(36).slice(2);

// The reset count tells generations apart when either side has no id yet. Cleared storage is a new
// generation for any tab holding a persisted save (with an id or loaded from a legacy key), even one
// that never pressed Reset.
export const sameGeneration = (a, b) => a.generation && b.generation
  ? a.generation === b.generation
  : !((a.generation || a.legacy) && b.cleared) && a.resets === b.resets;

// Another tab may have saved a record since this one loaded, so keep the better best for each piece.
// Storage holds the current generation: a tab holding another one missed a reset or a clear of site data,
// so its records give way.
export const mergeScores = (current, stored) => {
  if (!sameGeneration(current, stored)) {
    const next = structuredClone(stored);
    if (stored.cleared) mark(next, 'cleared');
    else if (stored.legacy) mark(next, 'legacy');
    return next;
  }
  const merged = structuredClone(current);
  merged.generation ??= stored.generation;
  for (const mode of ['MAX', 'MIN']) {
    const better = mode === 'MAX' ? Math.max : Math.min;
    for (const piece of Object.keys(merged[mode])) {
      merged[mode][piece].pb = better(current[mode][piece].pb, stored[mode][piece].pb);
    }
  }
  if (!merged.generation) {
    if (current.cleared && stored.cleared) mark(merged, 'cleared');
    else if (current.legacy || stored.legacy) mark(merged, 'legacy');
  }
  return merged;
};

// Saves and resets must hold the same lock across the storage read and write.
export const withScoresLock = change => {
  if (!navigator.locks) return change();
  let started = false;
  return navigator.locks.request('chess-domination-scores', () => {
    started = true;
    return change();
  }).catch(error => {
    if (started) throw error;
    // A rejected lock request must not prevent saving.
    return change();
  });
};
