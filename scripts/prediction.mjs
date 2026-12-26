import { analyze } from './prediction-summary.mjs';
import { chromium, firefox, webkit } from '@playwright/test';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { availableParallelism, cpus } from 'node:os';
import { Worker } from 'node:worker_threads';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { matrix } from './matrix.mjs';

const blocks = Number(process.argv[2] ?? 10);
assert(Number.isInteger(blocks) && blocks >= 1 && blocks <= 100);
assert.equal(availableParallelism(), 1, 'Pin Node and descendants to one CPU with taskset -c N');
const bundle = await readFile('dist/index.js');
const digest = data => createHash('sha256').update(data).digest('hex');
const report = { blocks, cpu: cpus()[0].model, bundle: digest(bundle), projects: [] };
const input = Buffer.alloc(1024 ** 2);
for (let i = 0; i < input.length; i++) input[i] = i % 251;
const expected = digest(input);
await mkdir('reports', { recursive: true });

// Demand is the fraction of a 40 ms period spent competing with the browser.
// The OS apportions CPU time. Record actual thread usage separately.
const state = new Int32Array(new SharedArrayBuffer(8));
const load = new Worker(`
  const { workerData: state } = require('node:worker_threads');
  for (;;) {
    const start = performance.now();
    const demand = Atomics.load(state, 0);
    while (performance.now() - start < demand * 0.4) {}
    const { user, system } = process.threadCpuUsage();
    Atomics.store(state, 1, user + system);
    Atomics.wait(state, 0, demand, Math.max(0, 40 - (performance.now() - start)));
  }
`, { eval: true, workerData: state });

async function nativeTask({ name, expected }) {
  const data = new Uint8Array(1024 ** 2);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  const hash = bytes => crypto.subtle.digest('SHA-256', bytes);
  const check = bytes => {
    const hex = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
    if (hex !== expected) throw Error('Bad ' + name);
  };
  const transform = (bytes, codec) => new Response(new Blob([bytes]).stream().pipeThrough(codec)).arrayBuffer();
  const hashing = name === 'hash';
  const results = [];
  const start = performance.now();
  for (let i = 0; i < (hashing ? 24 : 4); i++) {
    results.push(hashing ? await hash(data) : await transform(data, new CompressionStream('gzip')));
  }
  const elapsed = performance.now() - start;
  for (const result of results) {
    check(hashing ? result : await hash(await transform(result, new DecompressionStream('gzip'))));
  }
  return elapsed > 0 ? 1000 * results.length / elapsed : null;
}

async function run(engine, phase) {
  const browser = await engine.launch();
  const result = { browser: engine.name(), version: browser.version(), phase, rows: [] };
  try {
    const page = await browser.newPage();
    await page.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
      ? route.fulfill({ contentType: 'text/javascript', body: bundle })
      : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto('http://localhost/');
    await page.evaluate(async () => { globalThis.api = await import('/index.js'); });
    for (let i = -3; i < blocks * 5; i++) {
      const demand = i < 0 ? 0 : ((2 * i + Math.floor(i / 5) + (phase === 'test' ? 3 : 0)) % 5) * 25;
      Atomics.store(state, 0, demand);
      Atomics.notify(state, 0);
      await sleep(80);
      const start = performance.now();
      const before = Atomics.load(state, 1);
      const p = await page.evaluate(() => api.profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 }));
      assert.equal(p.status, 'complete');
      const rates = {};
      for (let j = 0; j < 3; j++) {
        const name = ['matrix', 'hash', 'gzip'][(i + 3 + j) % 3];
        rates[name] = name === 'matrix' ? await page.evaluate(matrix) : await page.evaluate(nativeTask, { name, expected });
        assert(rates[name] > 0, 'Unresolved ' + name);
      }
      const cpuPct = (Atomics.load(state, 1) - before) / (performance.now() - start) / 10;
      result.rows.push({ i, demand, cpuPct, js: p.cpu.value?.javascript ?? p.cpu, rates, durationMs: p.durationMs });
    }
    console.log(result.browser, phase, result.rows.length);
    report.projects.push(result);
    await writeFile('reports/prediction.json', JSON.stringify(report) + '\n');
  } finally {
    Atomics.store(state, 0, 0);
    await browser.close();
  }
}

try {
  for (const phase of ['train', 'test']) {
    for (const engine of [chromium, firefox, webkit]) await run(engine, phase);
  }
} finally {
  await load.terminate();
}
report.summary = analyze(report);
await writeFile('reports/prediction.json', JSON.stringify(report) + '\n');
for (const project of report.summary) {
  console.log(project.browser);
  console.table(project.load);
  console.table(project.workloads);
}
