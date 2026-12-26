import { test } from 'node:test';
import assert from 'node:assert/strict';
import { series } from '../src/common.ts';
import { summarize, correlation } from '../scripts/statistics.mjs';

test('rates retain acquisition order and warning thresholds are strict', () => {
  const ms = [1, 2, 1.25];
  assert.deepEqual(series('elements/s', 3, ms), {
    status: 'measured', value: {
      unit: 'elements/s', samples: [3000, 1500, 2400], min: 1500, median: 2400, max: 3000, warnings: [],
    },
  });
  assert.deepEqual(ms, [1, 2, 1.25]);
});

test('missing ticks are excluded from the median and short-interval check', () => {
  assert.deepEqual(series('bytes/s', 2, [0, 2, 1]), {
    status: 'measured', value: {
      unit: 'bytes/s', samples: [1000, 2000], min: 1000, median: 1500, max: 2000, warnings: ['incomplete'],
    },
  });
  assert.deepEqual(series('bytes/s', 2, [0.5, 1.25, 0]).value.warnings,
    ['incomplete', 'short-interval', 'high-spread']);
  for (const ms of [[], [0, 0, 0], [NaN, Infinity, -1]]) {
    assert.deepEqual(series('bytes/s', 2, ms), { status: 'unavailable', reason: 'timer-resolution' });
  }
});

test('constant decimal readings cannot produce a correlation or a positive deviation', () => {
  assert.equal(summarize([0, 0]).cv, null);
  assert.equal(summarize([0.1, 0.1, 0.1]).sd, 0);
  assert.deepEqual(correlation([[0.1, 0.2], [0.1, 0.2], [0.1, 0.2]]), { count: 3, r: null });
});

test('Pearson correlation stays bounded and respects unequal scales', () => {
  assert.equal(correlation([[1, 1], [4, 4]]).r, 1);
  assert.equal(correlation([[1, 4], [4, 1]]).r, -1);
  assert.equal(correlation([[1, 2], [2, 6], [3, 4]]).r, 0.5);
});
