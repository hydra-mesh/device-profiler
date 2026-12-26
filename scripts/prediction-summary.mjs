import { summarize, correlation } from './statistics.mjs';
import assert from 'node:assert/strict';

export const tasks = ['matrix', 'hash', 'gzip'];
const measured = row => row.i >= 0 && row.js.status === 'measured';
const score = row => row.js.value.median;

/** Fit only to earlier observations. Compare all models on identical complete pairs. */
export function evaluate(trainRows, testRows, key) {
  const train = trainRows.filter(measured);
  const test = testRows.filter(measured);
  assert(train.length && test.length, 'No measured JS scores');
  const target = row => row.rates[key];
  const baseline = summarize(train.map(target)).median;
  const scale = summarize(train.map(row => target(row) / score(row))).median;
  const x = summarize(train.map(score));
  const y = summarize(train.map(target));
  const r = correlation(train.map(row => [score(row), target(row)])).r;
  const slope = r === null ? 0 : r * y.sd / x.sd;
  const total = test.reduce((sum, row) => sum + target(row), 0);
  const error = predict => test.reduce((sum, row) => sum + Math.abs(target(row) - predict(row)), 0) / total;
  return {
    train: train.length, test: test.length,
    baseline: error(() => baseline),
    proportional: error(row => scale * score(row)),
    fitted: error(row => Math.max(0, y.mean + slope * (score(row) - x.mean))),
    correlation: correlation(test.map(row => [score(row), target(row)])).r,
  };
}

export function analyze({ projects, blocks }) {
  return projects.filter(p => p.phase === 'test').map(({ browser, rows }) => {
    const train = projects.find(p => p.browser === browser && p.phase === 'train').rows;
    const workloads = Object.fromEntries(tasks.map(key => [key, evaluate(train, rows, key)]));
    const load = [0, 25, 50, 75, 100].map(demand => {
      const group = rows.filter(row => row.i >= 0 && row.demand === demand);
      assert.equal(group.length, blocks);
      const scores = group.filter(measured);
      return {
        demand, cpuPct: summarize(group.map(row => row.cpuPct)).mean,
        measured: scores.length, warned: scores.filter(row => row.js.value.warnings.length).length,
        javascript: summarize(scores.map(score)).median ?? null,
        ...Object.fromEntries(tasks.map(key => [key, summarize(group.map(row => row.rates[key])).median])),
      };
    });
    return { browser, workloads, load };
  });
}
