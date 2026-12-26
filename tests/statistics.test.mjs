import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, correlation } from '../scripts/statistics.mjs';

test('nearest ranks, median and sample deviation retain observation order', () => {
  const values = [3, 1, 2];
  assert.deepEqual(summarize(values), { count: 3, mean: 2, median: 2, sd: 1, cv: 0.5, p05: 1, p95: 3, p99: 3 });
  assert.deepEqual(values, [3, 1, 2]);
  const all = summarize(Array.from({ length: 100 }, (_, i) => i + 1));
  assert.deepEqual([all.p05, all.median, all.p95, all.p99], [5, 50.5, 95, 99]);
  assert.deepEqual(summarize([]), { count: 0 });
  assert.equal(summarize([1]).sd, null);
});

test('paired correlation preserves sign and reports a constant series as unknown', () => {
  assert.equal(correlation([[1, 6], [2, 4], [3, 2]]).r, -1);
  assert.equal(correlation([[1, 2], [1, 4]]).r, null);
  assert.equal(correlation([]).r, null);
});
