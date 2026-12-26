import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { summarize } from './statistics.mjs';

const data = JSON.parse(await readFile('reports/scheduler-live.json'));
const { blocks, rounds, trials, sizes } = data;
const sum = xs => xs.reduce((a,b) => a+b, 0);
const duration = rows => sum(rows.map(r => r.totalMs));
const policies = ['P','A','E'];
const results = [];
for (const task of Object.keys(sizes)) {
  for (const shifted of [false,true]) {
    const group = trials.filter(t => t.task === task && (t.loadIndex !== null) === shifted);
    assert.deepEqual(group.map(t => t.block), Array.from({ length: blocks }, (_,i) => i));
    for (const { runs } of group) {
      assert.deepEqual(runs.P[0].counts, runs.A[0].counts);
      for (const policy of policies) {
        assert.equal(runs[policy].length, rounds);
        for (const row of runs[policy]) {
          assert.equal(sum(row.counts), sizes[task]);
          assert(row.totalMs >= row.ms && row.ms >= Math.max(...row.elapsed));
          assert(row.counts.every((n,i) => n === 0 || row.elapsed[i] > 0));
        }
      }
    }
    const totals = Object.fromEntries(policies.map(p => [p, sum(group.map(t => duration(t.runs[p])))]));
    const ratios = group.map(t => duration(t.runs.A)/duration(t.runs.P));
    // Fraction of the combined worker slot time spent waiting at the barrier.
    const waiting = Object.fromEntries(policies.map(p => {
      const rows = group.flatMap(t => t.runs[p]);
      return [p, 1 - sum(rows.map(r => sum(r.elapsed))) / sum(rows.map(r => r.ms * r.counts.length))];
    }));
    results.push({ task, shifted, totals, waiting, ratios, wins: ratios.filter(r => r < 1).length,
      medianChange: summarize(ratios).median - 1, totalChange: totals.A/totals.P - 1 });
  }
}
await writeFile('reports/scheduler-summary.json', JSON.stringify(results, null, 2) + '\n');
console.table(results.map(({ task, shifted, totals, wins, totalChange, medianChange, waiting }) => ({
  task, shifted, ...Object.fromEntries(policies.map(k => [k, Math.round(totals[k])])),
  wins, changePct: (totalChange*100).toFixed(1), pairedMedianPct: (medianChange*100).toFixed(1),
  waitP: waiting.P.toFixed(3), waitA: waiting.A.toFixed(3),
})));
