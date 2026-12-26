import { chromium, firefox, webkit } from '@playwright/test';
import { readFile, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { allocate, Scheduler } from './scheduler.mjs';

const blocks = Number(process.argv[2] ?? 6);
const cores = (process.argv[3] ?? '0,1,2').split(',').map(Number);
assert(Number.isInteger(blocks) && blocks >= 1 && blocks <= 100);
assert(cores.length === 3 && new Set(cores).size === 3 && cores.every(c => Number.isInteger(c) && c >= 0));
const bundle = await readFile('dist/index.js');
const rounds = 8;
const sizes = { matrix: 96, hash: 120, gzip: 48 };
const orders = ['PAE', 'AEP', 'EPA', 'EAP', 'APE', 'PEA'];
const report = { blocks, cores, rounds, sizes, browsers: [], trials: [] };
const browsers = [];
const dir = await mkdtemp(join(tmpdir(), 'scheduler-'));

// One long-lived dedicated worker per browser. The same IDs always produce the same inputs.
function workerMain() {
  const n = 96;
  const a = new Float64Array(n * n);
  const b = Float64Array.from(a, (_, i) => i % 19);
  const data = new Uint8Array(1024 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  async function work(task, id) {
    if (task === 'matrix') {
      for (let i = 0; i < a.length; i++) a[i] = i % 17 + id;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          let cell = 0;
          for (let k = 0; k < n; k++) cell += a[i*n+k] * b[k*n+j];
          sum += cell;
        }
      }
      return sum;
    }
    data[0] = id;
    let bytes = data;
    if (task === 'gzip') {
      const stream = new Blob([data.subarray(0, 262144)]).stream()
        .pipeThrough(new CompressionStream('gzip')).pipeThrough(new DecompressionStream('gzip'));
      bytes = await new Response(stream).arrayBuffer();
    }
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
  }
  self.onmessage = async ({ data: { task, start, count } }) => {
    try {
      const values = [];
      for (let i = 0; i < count; i++) values.push(await work(task, start + i));
      self.postMessage({ values });
    } catch (error) { self.postMessage({ error: String(error) }); }
  };
}

function reference(task, id) {
  if (task === 'matrix') {
    let sum = 0;
    for (let k = 0; k < 96; k++) {
      let col = 0, row = 0;
      for (let i = 0; i < 96; i++) {
        col += (96*i+k) % 17 + id;
        row += (96*k+i) % 19;
      }
      sum += col * row;
    }
    return sum;
  }
  const bytes = Buffer.alloc(task === 'hash' ? 1048576 : 262144);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  bytes[0] = id;
  return createHash('sha256').update(bytes).digest('hex');
}
const expected = Object.fromEntries(Object.entries(sizes).map(([task, size]) =>
  [task, Array.from({ length: size }, (_, id) => reference(task, id))]));

async function open(engine, cpu) {
  const wrapper = join(dir, engine.name());
  await writeFile(wrapper, '#!/bin/sh\nexec taskset -c ' + cpu + ' "$ENGINE_PATH" "$@"\n', { mode: 0o700 });
  const browser = await engine.launch({ executablePath: wrapper, env: { ...process.env, ENGINE_PATH: engine.executablePath() } });
  browsers.push(browser);
  report.browsers.push([engine.name(), browser.version()]);
  const page = await browser.newPage();
  await page.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
    ? route.fulfill({ contentType: 'text/javascript', body: bundle })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('http://localhost/');
  await page.evaluate(async source => {
    globalThis.api = await import('/index.js');
    globalThis.spawn = code => {
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      try { return new Worker(url); } finally { URL.revokeObjectURL(url); }
    };
    globalThis.worker = spawn(source);
  }, '(' + workerMain.toString() + ')()');
  return page;
}

async function batch(pages, task, counts) {
  const start = performance.now();
  const results = await Promise.all(pages.map(async (page, i) => {
    if (!counts[i]) return { values: [], ms: 0 };
    const values = await page.evaluate(job => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Worker deadline')), 15000);
      worker.onerror = event => reject(Error(event.message));
      worker.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data.error) reject(Error(data.error));
        else resolve(data.values);
      };
      worker.postMessage(job);
    }), { task, start: counts.slice(0, i).reduce((a,b) => a+b, 0), count: counts[i] });
    return { values, ms: performance.now() - start };
  }));
  const ms = performance.now() - start;
  assert.deepEqual(results.flatMap(r => r.values), expected[task]);
  return { counts, elapsed: results.map(r => r.ms), ms };
}

async function compete(page, on) {
  await page.evaluate(async on => {
    if (!on) return globalThis.load?.terminate();
    globalThis.load = spawn('const until = Date.now() + 90000; postMessage(true); while (Date.now() < until) {}');
    await new Promise((resolve, reject) => {
      load.onmessage = resolve;
      load.onerror = () => reject(Error('Load worker failed'));
    });
  }, on);
}

try {
  const pages = [];
  for (const [i, engine] of [chromium, firefox, webkit].entries()) pages.push(await open(engine, cores[i]));
  await mkdir('reports', { recursive: true });
  for (const [task, size] of Object.entries(sizes)) {
    const equal = allocate(size, [1,1,1]);
    for (let i = 0; i < 2; i++) await batch(pages, task, equal);
    for (let block = 0; block < blocks; block++) {
      const profiles = await Promise.all(pages.map(page => page.evaluate(async () => {
        const profile = await api.profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 });
        if (profile.status !== 'complete') throw Error(profile.status);
        return profile.cpu.value?.javascript ?? profile.cpu;
      })));
      const scores = profiles.map(p => p.value?.median ?? null);
      const fixed = allocate(size, scores);
      for (const shift of block % 2 ? [true,false] : [false,true]) {
        const target = block % 3;
        const trial = { task, block, profiles, loadIndex: shift ? target : null, runs: {} };
        for (const policy of orders[block % orders.length]) {
          const scheduler = new Scheduler(scores);
          const rows = [];
          for (let round = 0; round < rounds; round++) {
            if (shift && round === rounds / 2) await compete(pages[target], true);
            const start = performance.now();
            const counts = policy === 'A' ? scheduler.allocate(size) : policy === 'P' ? fixed : equal;
            if (round === 0 && policy === 'A') assert.deepEqual(counts, fixed);
            const row = await batch(pages, task, counts);
            if (policy === 'A') counts.forEach((units,i) => scheduler.observe(i, units, row.elapsed[i]));
            rows.push({ ...row, totalMs: performance.now() - start });
          }
          if (shift) await compete(pages[target], false);
          trial.runs[policy] = rows;
        }
        report.trials.push(trial);
        await writeFile('reports/scheduler-live.json', JSON.stringify(report) + '\n');
        console.log(task, block, shift, ...['P','A','E'].map(k => Math.round(trial.runs[k].reduce((s,r) => s+r.totalMs,0))));
      }
    }
  }
} finally {
  await Promise.allSettled(browsers.map(browser => browser.close()));
  await rm(dir, { recursive: true, force: true });
}
