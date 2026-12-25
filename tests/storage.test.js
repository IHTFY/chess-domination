// @ts-nocheck -- existing strict-lint exception, tracked in #54
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { defaultScores, mergeScores, newGeneration, readScores, sameGeneration, readMode, readBoolean, writeStored } from '../scripts/storage.js';

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete globalThis.localStorage;
});

function storage(values = {}) {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => values[key] ?? null,
      setItem: (key, value) => { values[key] = value; },
    },
  });
  return values;
}

test('missing, malformed and wrong-shaped saved scores recover to defaults', () => {
  for (const scores of [undefined, '{', 'null', '[]', '42', '"text"', '{"MAX":null}']) {
    storage({ scores });
    assert.deepEqual(readScores(), defaultScores);
  }
});

test('valid personal bests survive partial data; perfect scores come from code', () => {
  storage({ scores: JSON.stringify({
    MAX: { Q: { pb: 7, wr: 99 }, N: { pb: 33 }, B: { pb: -1 } },
    MIN: { Q: { pb: 6 }, K: { pb: 8 }, R: { pb: 8.5 }, P: { pb: '32' } },
  }) });
  const expected = structuredClone(defaultScores);
  expected.MAX.Q.pb = 7;
  expected.MIN.Q.pb = 6;
  assert.deepEqual(readScores(), expected);
  const scores = readScores();
  scores.MAX.Q.pb = 0;
  assert.equal(readScores().MAX.Q.pb, 7);
  assert.equal(defaultScores.MAX.Q.pb, 0);
});

test('settings validate types and preserve explicit false and MIN', () => {
  const values = storage({ gameMode: 'MIN', soundMode: 'false', hilight: 'true' });
  assert.equal(readMode(), 'MIN');
  assert.equal(readBoolean('soundMode'), false);
  assert.equal(readBoolean('hilight'), true);
  values.gameMode = 'invalid';
  assert.equal(readMode(), 'MAX');
  for (const value of ['{', 'null', '0', '"false"']) {
    values.soundMode = value;
    assert.equal(readBoolean('soundMode'), true);
  }
  writeStored('soundMode', 'false');
  assert.equal(readBoolean('soundMode'), false);
});

test('blocked storage and failed writes do not prevent playing', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('Storage blocked'); },
  });
  // Unreadable storage is not the same as no saved scores, so the tab keeps its own.
  assert.equal(readScores(), null);
  assert.equal(readMode(), 'MAX');
  assert.equal(readBoolean('soundMode'), true);
  assert.equal(writeStored('scores', '{}'), false);
  storage();
  assert.equal(writeStored('scores', '{}'), true);
  globalThis.localStorage.setItem = () => { throw new Error('Quota exceeded'); };
  assert.equal(writeStored('scores', '{}'), false);
  globalThis.localStorage.getItem = () => { throw new Error('Storage blocked'); };
  assert.equal(readScores(), null);
});

test('merging two score sets keeps the better best for every piece and mode', () => {
  const a = structuredClone(defaultScores);
  const b = structuredClone(defaultScores);
  a.MAX.Q.pb = 5; b.MAX.Q.pb = 7;
  a.MIN.Q.pb = 6; b.MIN.Q.pb = 9;
  a.MIN.N.pb = 20;
  b.MAX.K.pb = 3;
  const merged = mergeScores(a, b);
  const expected = structuredClone(defaultScores);
  expected.MAX.Q.pb = 7;
  expected.MIN.Q.pb = 6;
  expected.MIN.N.pb = 20;
  expected.MAX.K.pb = 3;
  assert.deepEqual(merged, expected);
  assert.deepEqual(mergeScores(b, a), expected);
  assert.equal(a.MAX.Q.pb, 5);
  assert.equal(b.MAX.Q.pb, 7);
});

test('a score set from before a later reset gives way to the stored reset one', () => {
  const stale = structuredClone(defaultScores);
  stale.MAX.Q.pb = 7;
  stale.MIN.N.pb = 20;
  const cleared = structuredClone(defaultScores);
  cleared.resets = 1;
  cleared.MAX.R.pb = 2;
  assert.deepEqual(mergeScores(stale, cleared), cleared);
  const merged = mergeScores(stale, cleared);
  merged.MAX.R.pb = 5;
  assert.equal(cleared.MAX.R.pb, 2);
});

test('stored scores from after site data was cleared win over a tab holding a higher reset count', () => {
  const stale = structuredClone(defaultScores);
  stale.resets = 1;
  stale.generation = 'old';
  stale.MAX.Q.pb = 7;
  const restarted = structuredClone(defaultScores);
  restarted.MAX.R.pb = 1;
  assert.deepEqual(mergeScores(stale, restarted), restarted);
  restarted.generation = 'new';
  assert.deepEqual(mergeScores(stale, restarted), restarted);
});

test('the generation id decides when both sides have one, and the reset count otherwise', () => {
  const current = structuredClone(defaultScores);
  current.resets = 1;
  current.generation = 'a';
  current.MAX.Q.pb = 7;
  const stored = structuredClone(defaultScores);
  stored.resets = 1;
  stored.generation = 'b';
  stored.MAX.R.pb = 2;
  // Same count, different ids: storage was cleared and reset again while this tab was away.
  assert.deepEqual(mergeScores(current, stored), stored);
  stored.generation = 'a';
  const both = structuredClone(stored);
  both.MAX.Q.pb = 7;
  assert.deepEqual(mergeScores(current, stored), both);
  // The previous release saves without an id; a tab that has not saved yet has none.
  stored.generation = null;
  assert.deepEqual(mergeScores(current, stored), { ...both, generation: 'a' });
  stored.generation = 'a';
  assert.deepEqual(mergeScores({ ...current, generation: null }, stored), both);
  stored.generation = null;
  stored.resets = 2;
  assert.deepEqual(mergeScores(current, stored), stored);
});

test('the saved reset count survives a reload and bad counts read as none', () => {
  storage({ scores: JSON.stringify({ resets: 3, MAX: { Q: { pb: 7 } } }) });
  assert.equal(readScores().resets, 3);
  assert.equal(readScores().MAX.Q.pb, 7);
  for (const resets of [-1, 1.5, '2', null, 2 ** 53]) {
    storage({ scores: JSON.stringify({ resets }) });
    assert.equal(readScores().resets, 0);
  }
});

test('the saved generation id survives a reload and bad ids read as none', () => {
  storage({ scores: JSON.stringify({ resets: 1, generation: 'k3x9' }) });
  assert.equal(readScores().generation, 'k3x9');
  for (const generation of ['', 5, null, {}, ['a']]) {
    storage({ scores: JSON.stringify({ generation }) });
    assert.equal(readScores().generation, null);
  }
  assert.notEqual(newGeneration(), newGeneration());
  assert.match(newGeneration(), /^[0-9a-z]+$/);
});

test('cleared site data gives way to no tab that has an id, even one that never reset', () => {
  const stale = structuredClone(defaultScores);
  stale.generation = 'old';
  stale.MAX.Q.pb = 7;
  const values = storage({ scores: JSON.stringify(stale) });
  delete values.scores;
  const cleared = readScores();
  assert.equal(sameGeneration(stale, cleared), false);
  assert.deepEqual(mergeScores(stale, cleared), defaultScores);
  assert.equal(mergeScores(stale, cleared).MAX.Q.pb, 0);
  // A tab that has not saved yet has no id and keeps what it earned.
  const unsaved = { ...structuredClone(defaultScores), generation: null };
  unsaved.MAX.R.pb = 1;
  assert.equal(mergeScores(unsaved, cleared).MAX.R.pb, 1);
});

test('saves from before generation ids still read as the same generation by reset count', () => {
  const tab = structuredClone(defaultScores);
  tab.generation = 'a';
  storage({ scores: JSON.stringify({ MAX: { Q: { pb: 2 } } }) });
  const legacy = readScores();
  assert.equal(legacy.generation, null);
  assert.equal(sameGeneration(tab, legacy), true);
  assert.equal(mergeScores(tab, legacy).MAX.Q.pb, 2);
});

test('the cleared mark does not reach copies or saved text', () => {
  storage();
  const cleared = readScores();
  assert.deepEqual(cleared, defaultScores);
  assert.equal(Object.keys(cleared).includes('cleared'), false);
  assert.equal(JSON.stringify({ ...cleared }).includes('cleared'), false);
  assert.equal(structuredClone(cleared).cleared, undefined);
});

test('a legacy save without a generation id gives way to cleared storage', () => {
  const values = storage({ scores: JSON.stringify({ MAX: { Q: { pb: 3 } } }) });
  const legacy = readScores();
  assert.equal(legacy.generation, null);
  assert.equal(Object.keys(legacy).includes('legacy'), false);
  assert.equal(JSON.stringify({ ...legacy }).includes('legacy'), false);
  delete values.scores;
  const cleared = readScores();
  assert.equal(sameGeneration(legacy, cleared), false);
  const next = mergeScores(legacy, cleared);
  assert.equal(next.MAX.Q.pb, 0);
  assert.equal(next.cleared, true);
});

test('merging a cleared tab with the first persisted generation drops the cleared mark', () => {
  storage();
  const tab = readScores();
  tab.MAX.B.pb = 1;
  const first = structuredClone(defaultScores);
  first.generation = 'fresh';
  first.MAX.R.pb = 1;
  const merged = mergeScores(tab, first);
  assert.equal(merged.generation, 'fresh');
  assert.equal(merged.MAX.B.pb, 1);
  assert.equal(merged.MAX.R.pb, 1);
  assert.equal(merged.cleared, undefined);
});
