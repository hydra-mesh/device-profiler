import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';

const { values } = parseArgs({ options: {
  seed: { type: 'string', default: '1701' },
  calls: { type: 'string', default: '1000' },
  tabs: { type: 'string', default: '20' },
} });
const seed = Number(values.seed);
const calls = Number(values.calls);
const tabs = Number(values.tabs);
assert(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff);
assert(Number.isInteger(calls) && calls >= 3 && calls <= 10000);
assert(Number.isInteger(tabs) && tabs >= 1 && tabs <= 50);
const bundle = await readFile('dist/index.js');
const rendererLimit = Number(process.env.CHAOS_RENDERER_LIMIT ?? 0);
assert(Number.isInteger(rendererLimit) && rendererLimit >= 0 && rendererLimit <= 50);
const args = ['--disable-webgpu'];
if (rendererLimit) args.push('--renderer-process-limit=' + rendererLimit);
console.log({ rendererLimit, tabs, calls, seed });
const browser = await chromium.launch({ args });
const report = { seed, calls, tabs, rendererLimit, chromium: browser.version(), errors: [], passed: false };
const start = Date.now();
const timeout = setTimeout(() => browser.close(), 120000);

try {
  const context = await browser.newContext();
  context.on('weberror', event => report.errors.push(event.error().message));
  await context.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
    ? route.fulfill({ contentType: 'text/javascript', body: bundle })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await context.addInitScript(() => {
    const workers = new Set();
    const urls = new Set();
    const stats = { created: 0, peak: 0, terminated: 0, revoked: 0 };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      const url = create(blob);
      urls.add(url);
      return url;
    };
    URL.revokeObjectURL = url => {
      urls.delete(url);
      stats.revoked++;
      revoke(url);
    };
    globalThis.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', () => globalThis.beforeResult?.(), { once: true });
        stats.created++;
        workers.add(this);
        stats.peak = Math.max(stats.peak, workers.size);
      }
      postMessage(...args) {
        if (globalThis.disrupt?.()) return;
        super.postMessage(...args);
      }
      terminate() {
        workers.delete(this);
        stats.terminated++;
        super.terminate();
      }
    };
    globalThis.resources = () => ({ ...stats, workers: workers.size, urls: urls.size });
  });
  const first = await context.newPage();
  await first.goto('http://localhost/');
  report.queue = await first.evaluate(async ({ calls, seed }) => {
    const { profileDevice } = await import('/index.js');
    const active = new AbortController();
    const gate = Promise.withResolvers();
    // Withhold the first worker's message until every contender has joined.
    globalThis.disrupt = () => { gate.resolve(); return true; };
    const held = profileDevice({ signal: active.signal, timeBudgetMs: 15000 });
    await gate.promise;
    globalThis.disrupt = undefined;
    const counts = { cancelled: 0, deadline: 0, complete: 0 };
    const order = [];
    const expected = [];
    const late = [];
    const pending = Array.from({ length: calls }, (_, index) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const draw = index < 3 ? [0, 60, 99][index] : seed % 100;
      const target = draw < 50 ? 'cancelled' : draw < 98 ? 'deadline' : 'complete';
      if (target === 'complete') expected.push(index);
      const controller = new AbortController();
      let done = false;
      const call = profileDevice({
        signal: controller.signal, timeBudgetMs: target === 'deadline' ? 1 : 15000,
        storage: false, gpu: false, maxTemporaryBytes: 1024,
        onProgress(stage) {
          if (done || controller.signal.aborted) late.push(index);
          if (stage === 'cpu') order.push(index);
          if (stage === 'detect' && index % 7 === 0) throw Error('Injected callback failure');
        },
      });
      if (target === 'cancelled') queueMicrotask(() => controller.abort());
      return call.then(profile => {
        done = true;
        const valid = target === 'complete'
          ? profile.cpu.status === 'measured' && profile.memory.status === 'measured'
          : profile.cpu.reason === target && profile.memory.reason === target;
        if (profile.status !== target || !valid) throw Error(JSON.stringify({ index, target, profile }));
        counts[target]++;
      });
    });
    const all = Promise.all(pending);
    await new Promise(resolve => setTimeout(resolve, 30));
    active.abort();
    const blocker = await held;
    if (blocker.status !== 'cancelled') throw Error('Blocker expired before cancellation');
    await all;
    if (late.length || JSON.stringify(order) !== JSON.stringify(expected)) {
      throw Error(JSON.stringify({ late, order, expected }));
    }
    return { counts, lateProgress: late.length, ...globalThis.resources() };
  }, { calls, seed });

  // Abort during native message delivery, before the profiler receives the result.
  report.race = await first.evaluate(async () => {
    const { profileDevice, monitorDevice } = await import('/index.js');
    const before = resources();
    const progress = [];
    let updates = 0;
    const stop = monitorDevice(() => updates++, { intervalMs: 250 });
    try {
      for (const stage of ['cpu', 'memory', 'storage']) {
        const controller = new AbortController();
        const result = await profileDevice({
          gpu: false, signal: controller.signal, timeBudgetMs: 15000,
          onProgress(name) {
            progress.push(name);
            globalThis.beforeResult = name === stage ? () => controller.abort() : undefined;
          },
        });
        if (result.status !== 'cancelled' || result[stage].reason !== 'cancelled' || progress.at(-1) !== stage) {
          throw Error(JSON.stringify({ stage, progress, result }));
        }
      }
    } finally {
      globalThis.beforeResult = undefined;
      stop();
    }
    const after = resources();
    return { progress, updates, created: after.created - before.created,
      terminated: after.terminated - before.terminated, revoked: after.revoked - before.revoked };
  });
  assert.equal(report.race.created, 6);
  assert.equal(report.race.terminated, report.race.created);
  assert.equal(report.race.revoked, report.race.created);

  const pages = [first, ...await Promise.all(Array.from({ length: tabs - 1 }, async () => {
    const page = await context.newPage();
    await page.goto('http://localhost/');
    return page;
  }))];
  // Each tab has an independent queue but shares the same OPFS directory.
  report.recovery = await Promise.all(pages.map((page, index) => page.evaluate(async fault => {
    const { profileDevice } = await import('/index.js');
    const controller = new AbortController();
    globalThis.disrupt = () => {
      if (fault === 'failed') throw new DOMException('Injected', 'DataCloneError');
      queueMicrotask(() => controller.abort());
      return false;
    };
    const interrupted = await profileDevice({ signal: controller.signal, storage: false, timeBudgetMs: 15000 });
    globalThis.disrupt = undefined;
    if (interrupted.cpu.reason !== fault || interrupted.memory.reason !== fault) {
      throw Error(JSON.stringify(interrupted));
    }
    const stages = [];
    const start = performance.now();
    const result = await profileDevice({
      timeBudgetMs: 15000,
      onProgress: stage => stages.push([stage, Math.round(performance.now() - start)]),
    });
    if (result.status !== 'complete' || result.cpu.status !== 'measured' ||
        result.memory.status !== 'measured' || result.storage.value?.cleanup !== 'removed') {
      throw Error(JSON.stringify({ result, stages, resources: globalThis.resources() }));
    }
    return { fault, stages, elapsedMs: result.durationMs, ...globalThis.resources() };
  }, (seed + index) % 2 ? 'failed' : 'cancelled')));
  report.maxRecoveryMs = Math.max(...report.recovery.map(r => r.elapsedMs));
  console.log('Recovery', { tabs: report.recovery.length, maxMs: report.maxRecoveryMs });
  report.files = await first.evaluate(async () => Array.fromAsync((await navigator.storage.getDirectory()).keys()));
  for (const stats of [report.queue, ...report.recovery]) {
    assert.equal(stats.peak, 1);
    assert.equal(stats.created, stats.terminated);
    assert.equal(stats.created, stats.revoked);
    assert.equal(stats.workers + stats.urls, 0);
  }
  assert.deepEqual(report.files, []);
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.errors.push(error.stack);
  throw error;
} finally {
  clearTimeout(timeout);
  await browser.close();
  report.elapsedMs = Date.now() - start;
  await mkdir('reports', { recursive: true });
  await writeFile('reports/chaos.json', JSON.stringify(report, null, 2) + '\n');
  console.log('reports/chaos.json', report.queue, report.passed, report.elapsedMs);
}
