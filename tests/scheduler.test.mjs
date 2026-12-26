import test from 'node:test';
import assert from 'node:assert/strict';
import { allocate, Scheduler } from '../scripts/scheduler.mjs';

test('allocation validates work counts and distinguishes empty from missing scores', () => {
  for (const total of [-1, 0.1, NaN, Infinity, 2 ** 53, '2']) {
    assert.throws(() => allocate(total, [1]), RangeError);
  }
  assert.throws(() => allocate(1, null), TypeError);
  assert.throws(() => allocate(1, []), RangeError);
  assert.throws(() => new Scheduler([]), RangeError);
  assert.deepEqual(allocate(0, []), []);
  assert.deepEqual(allocate(0, [1, null]), [0, 0]);
  assert.deepEqual(allocate(2, [null, null, null]), [1, 1, 0]);
});

test('missing scores use the positive median and never cause a zero default', () => {
  const unknown = [null, undefined, NaN, Infinity, -1, 0, '10'];
  assert.deepEqual(allocate(14, unknown), Array(7).fill(2));
  for (const missing of unknown) {
    assert.deepEqual(allocate(12, [6, 2, missing]), [6, 2, 4]);
    assert.deepEqual(allocate(21, [11, missing, 4, 2]), [11, 4, 4, 2]);
  }
});

test('largest remainders use stable ties even for extreme common scales', () => {
  for (const scale of [Number.MIN_VALUE, 1, 2 ** 1020]) {
    assert.deepEqual(allocate(5, [scale, 7 * scale, 2 * scale]), [1, 3, 1]);
  }
  assert.deepEqual(allocate(5, [Number.MAX_VALUE, Number.MAX_VALUE]), [3, 2]);
  assert.deepEqual(allocate(Number.MAX_SAFE_INTEGER, [1, 1]), [2 ** 52, 2 ** 52 - 1]);
});

/** Compare small integer weights using exact numerator remainders, without float quotients. */
function reference(total, weights) {
  const denominator = weights.reduce((sum, w) => sum + w, 0);
  const residuals = weights.map(w => total * w % denominator);
  const base = weights.map((w, i) => (total * w - residuals[i]) / denominator);
  const extra = total - base.reduce((sum, units) => sum + units, 0);
  return base.map((units, i) => {
    const rank = residuals.filter((r, j) => r > residuals[i] || (r === residuals[i] && j < i)).length;
    return units + Number(rank < extra);
  });
}

test('5,000 deterministic allocations agree with exact remainders and static first rounds', () => {
  let seed = 1701;
  const draw = limit => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * limit / 2 ** 32);
  };
  for (let i = 0; i < 5000; i++) {
    const count = 1 + draw(64);
    const total = draw(i % 2 ? count : 100000);
    const weights = Object.freeze(Array.from({ length: count }, () => 1 + draw(32)));
    const expected = reference(total, weights);
    const context = JSON.stringify({ i, total, weights });
    assert.deepEqual(allocate(total, weights), expected, context);
    assert.deepEqual(new Scheduler(weights).allocate(total), expected, context);
  }
});

test('observations replace the profile scale and discount stale throughput after drift', () => {
  const scheduler = new Scheduler([10000, 30000]);
  assert.deepEqual(scheduler.allocate(100), [25, 75]);
  scheduler.observe(0, 25, 5);
  scheduler.observe(1, 75, 15);
  assert.deepEqual(scheduler.allocate(100), [50, 50]);
  scheduler.observe(0, 50, 10);
  scheduler.observe(1, 50, 50);
  // 5 vs 0.3 * 5 + 0.7 * 1 = 2.2 units/ms.
  assert.deepEqual(scheduler.allocate(72), [50, 22]);
  for (let i = 0; i < 20; i++) {
    scheduler.observe(0, 50, 10);
    scheduler.observe(1, 10, 10);
  }
  assert.deepEqual(scheduler.allocate(60), [50, 10]);
});

test('unmeasured workers use peer rates, invalid samples preserve prior state and tiny shares recover', () => {
  const scheduler = new Scheduler([99, 1, null]);
  scheduler.observe(0, 90, 10);
  scheduler.observe(1, 10, 10);
  assert.deepEqual(scheduler.allocate(15), [9, 1, 5]);
  for (const x of [0, -1, NaN, Infinity, null, '1']) {
    scheduler.observe(0, x, 3);
    scheduler.observe(1, 5, x);
  }
  scheduler.observe(3, 1000, 1);
  scheduler.observe(-1, 1000, 1);
  assert.deepEqual(scheduler.allocate(15), [9, 1, 5]);
  assert.deepEqual(scheduler.allocate(3), [1, 1, 1]);
});

test('2,000 rounds conserve work across stalls, load changes and reversed completion order', () => {
  const scores = [null, 100, 1, 200, 1, 4, 17, 7];
  const forward = new Scheduler(scores);
  const reverse = new Scheduler(scores);
  for (let round = 0; round < 2000; round++) {
    const total = (round * 193) % 512;
    const shares = forward.allocate(total);
    assert.deepEqual(reverse.allocate(total), shares);
    assert.equal(shares.reduce((sum, units) => sum + units, 0), total);
    const minimum = total >= scores.length ? 1 : 0;
    assert(shares.every(units => Number.isSafeInteger(units) && units >= minimum));
    const observations = shares.map((units, index) => {
      const stalled = (round + index) % 11 === 0;
      const rate = (Math.floor(round / 20) + index) % scores.length === 0 ? 100 : 1;
      return [index, units, stalled ? Infinity : units / rate];
    });
    for (const sample of observations) forward.observe(...sample);
    for (const sample of observations.reverse()) reverse.observe(...sample);
  }
});
