import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { defaultScores, mergeScores, readScores, readMode, readBoolean, writeStored } from '../scripts/storage.js';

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
  assert.deepEqual(readScores(), defaultScores);
  assert.equal(readMode(), 'MAX');
  assert.equal(readBoolean('soundMode'), true);
  assert.doesNotThrow(() => writeStored('scores', '{}'));
  storage();
  globalThis.localStorage.setItem = () => { throw new Error('Quota exceeded'); };
  assert.doesNotThrow(() => writeStored('scores', '{}'));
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

test('a score set from before a later reset gives way to the reset one', () => {
  const stale = structuredClone(defaultScores);
  stale.MAX.Q.pb = 7;
  stale.MIN.N.pb = 20;
  const cleared = structuredClone(defaultScores);
  cleared.resets = 1;
  cleared.MAX.R.pb = 2;
  assert.deepEqual(mergeScores(stale, cleared), cleared);
  assert.deepEqual(mergeScores(cleared, stale), cleared);
  const merged = mergeScores(stale, cleared);
  merged.MAX.R.pb = 5;
  assert.equal(cleared.MAX.R.pb, 2);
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
