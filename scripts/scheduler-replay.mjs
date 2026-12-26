import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { allocate, Scheduler } from './scheduler.mjs';
import { summarize } from './statistics.mjs';

const input = JSON.parse(await readFile('reports/prediction.json', 'utf8'));
const engines = ['chromium', 'firefox', 'webkit'];
const units = 120;

/** Align the original round indices, excluding warmup and keeping missing JS scores out of training. */
function session(phase, browser) {
  const projects = input.projects.filter(p => p.phase === phase && p.browser === browser);
  assert.equal(projects.length, 1);
  const rows = projects[0].rows.filter(row => row.i >= 0);
  assert.equal(rows.length, input.blocks * 5);
  for (const [i, row] of rows.entries()) assert.equal(row.i, i);
  return rows;
}

const train = engines.map(browser => session('train', browser));
const test = engines.map(browser => session('test', browser));
const scores = train.map(rows => summarize(rows
  .filter(row => row.js.status === 'measured').map(row => row.js.value.median)).median ?? null);

/** Model parallel execution with one barrier, linear service time and no dispatch overhead. */
function elapsed(allocation, rates) {
  assert.equal(allocation.length, engines.length);
  assert(allocation.every(n => Number.isSafeInteger(n) && n >= 0));
  assert.equal(allocation.reduce((a, b) => a + b), units);
  return allocation.map((n, i) => n * 1000 / rates[i]);
}

/** Compare matched rounds and include the shared cold start in totals. */
function compare(rows, baseline) {
  const ratios = rows.map(row => row.ms.adaptive / row.ms[baseline]);
  const total = key => rows.reduce((sum, row) => sum + row.ms[key], 0);
  const wins = ratios.filter(x => x < 1).length;
  const losses = ratios.filter(x => x > 1).length;
  return { wins, losses, ties: ratios.length - wins - losses,
    totalRatio: total('adaptive') / total(baseline), roundRatios: summarize(ratios),
    worstRatio: Math.max(...ratios), worstRound: ratios.indexOf(Math.max(...ratios)) };
}

/** A fresh scheduler per workload can learn only from its own completed rounds. */
function replay(task) {
  const scheduler = new Scheduler(scores.slice());
  const fixed = {
    static: allocate(units, scores),
    equal: allocate(units, engines.map(() => 1)),
    historical: allocate(units, train.map(rows => summarize(rows.map(row => row.rates[task])).median)),
  };
  const rows = test[0].map(({ i, demand }) => {
    const allocation = scheduler.allocate(units);
    if (!i) assert.deepEqual(allocation, fixed.static);
    const rates = test.map(trace => {
      assert.equal(trace[i].demand, demand);
      const rate = trace[i].rates[task];
      assert(Number.isFinite(rate) && rate > 0);
      return rate;
    });
    const ms = {};
    for (const [key, split] of Object.entries(fixed)) ms[key] = Math.max(...elapsed(split, rates));
    const times = elapsed(allocation, rates);
    ms.adaptive = Math.max(...times);
    times.forEach((time, j) => scheduler.observe(j, allocation[j], time));
    return { i, demand, rates, allocation, ms };
  });
  const comparisons = Object.fromEntries(Object.keys(fixed).map(key => [key, compare(rows, key)]));
  const totalsMs = Object.fromEntries(Object.keys(rows[0].ms).map(key =>
    [key, rows.reduce((sum, row) => sum + row.ms[key], 0)]));
  return { fixed, totalsMs, comparisons, rows };
}

const tasks = Object.fromEntries(['matrix', 'hash', 'gzip'].map(task => [task, replay(task)]));
const report = {
  source: 'reports/prediction.json', bundle: input.bundle, cpu: input.cpu, engines, scores,
  units, unit: { matrix: '96x96 products', hash: 'MiB', gzip: 'MiB' },
  model: 'Median measured training JS scores including warnings. Same-index test rounds. Linear scaling, parallel workers, no network or dispatch overhead. Ratios below one favor adaptive.',
  tasks,
};
await writeFile('reports/scheduler-replay.json', JSON.stringify(report, null, 2) + '\n');
for (const [key, task] of Object.entries(tasks)) console.log(key, task.totalsMs, task.comparisons.static);
