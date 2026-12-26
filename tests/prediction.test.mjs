import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../scripts/prediction-summary.mjs';

const pair = (x, y, i = 0) => ({
  i, js: { status: 'measured', value: { median: x } }, rates: { matrix: y },
});

test('holdout does not recalibrate on test targets, warmups or unavailable scores', () => {
  const train = [pair(1, 2), pair(2, 4), pair(3, 6), pair(1, 100, -1)];
  const test = [pair(4, 16), pair(0, 999, -1), { i: 1, js: { status: 'unavailable' } }];
  assert.deepEqual(evaluate(train, test, 'matrix'), {
    train: 3, test: 1, baseline: 0.75, proportional: 0.5, fitted: 0.5, correlation: null,
  });
});

test('constant training scores predict the training mean with a zero slope', () => {
  const result = evaluate([pair(1, 2), pair(1, 4)], [pair(3, 3)], 'matrix');
  assert.equal(result.fitted, 0);
  assert.equal(result.proportional, 2);
});
