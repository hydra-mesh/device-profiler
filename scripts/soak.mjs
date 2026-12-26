import { chromium } from '@playwright/test';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';

const count = Number(process.argv[2] ?? 100);
assert(Number.isSafeInteger(count) && count > 0);
const seconds = process.env.SOAK_SECONDS === undefined ? null : Number(process.env.SOAK_SECONDS);
assert(seconds === null || (Number.isInteger(seconds) && seconds >= 1 && seconds <= 86400),
  'SOAK_SECONDS must be an integer from 1 to 86400');
const bundle = await readFile(process.argv[3] ?? 'dist/index.js');
const browser = await chromium.launch({ args: ['--disable-webgpu'] });
const report = {
  status: 'running', startedAt: new Date().toISOString(), chromium: browser.version(),
  target: seconds ? { seconds } : { count }, checkpoints: [],
};

/** Replace the last complete snapshot only after the new JSON is ready. */
async function save() {
  await writeFile('reports/soak.json.tmp', JSON.stringify(report, null, 2) + '\n');
  await rename('reports/soak.json.tmp', 'reports/soak.json');
}

try {
  await mkdir('reports', { recursive: true });
  await save();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Serve the single consumer asset in a fresh loopback origin.
  await page.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
    ? route.fulfill({ contentType: 'text/javascript', body: bundle })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('http://localhost/');
  const cdp = await page.context().newCDPSession(page);
  // Keep the run's latency history outside the measured page.
  const durations = [];
  await page.exposeFunction('checkpoint', async (snapshot, batch) => {
    assert.deepEqual(errors, []);
    // Live and not-yet-collected page JS heap. Excludes GPU, worker and process RSS.
    const heap = await cdp.send('Runtime.getHeapUsage').catch(() => null);
    report.checkpoints.push({ ...snapshot, pageHeapUsedBytes: heap?.usedSize ?? null });
    console.log(snapshot.phase, snapshot.count, Math.round(snapshot.elapsedMs), 'ms', snapshot.updates, 'updates');
    for (const ms of batch) durations.push(ms);
    await save();
  });
  const result = await page.evaluate(async ({ count, seconds }) => {
    const { monitorDevice, profileDevice } = await import('/index.js');
    const root = await navigator.storage.getDirectory();
    const workers = new Set();
    const urls = new Set();
    let created = 0;
    let peak = 0;
    let cancel;
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      const url = create(blob);
      urls.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { urls.delete(url); revoke(url); };
    globalThis.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        created++;
        workers.add(this);
        peak = Math.max(peak, workers.size);
      }
      postMessage(...args) {
        super.postMessage(...args);
        if (cancel) queueMicrotask(cancel);
      }
      terminate() { workers.delete(this); super.terminate(); }
    };
    const listeners = new Set();
    const add = document.addEventListener.bind(document);
    const remove = document.removeEventListener.bind(document);
    document.addEventListener = (name, fn, ...args) => {
      if (name === 'visibilitychange') listeners.add(fn);
      add(name, fn, ...args);
    };
    document.removeEventListener = (name, fn, ...args) => {
      if (name === 'visibilitychange') listeners.delete(fn);
      remove(name, fn, ...args);
    };
    const batch = [];
    const missing = { javascript: 0, touch: 0 };
    function checkRate(key, rate) {
      if (rate?.status === 'unavailable' && rate.reason === 'timer-resolution') missing[key]++;
      else if (rate?.status !== 'measured' || !(rate.value.median > 0)) throw Error(JSON.stringify(rate));
    }
    let updates = 0;
    let completed = 0;
    let start;
    let lastUpdate = performance.now();
    let maxGapMs = 0;
    const stop = monitorDevice(() => {
      const now = performance.now();
      maxGapMs = Math.max(maxGapMs, now - lastUpdate);
      lastUpdate = now;
      updates++;
    }, { intervalMs: 250 });

    function resources() {
      return { created, peak, workers: workers.size, urls: urls.size, visibilityListeners: listeners.size,
        updates, maxGapMs };
    }

    async function snapshot(phase) {
      await checkpoint({ phase, count: completed, elapsedMs: performance.now() - start, ...resources() },
        batch.splice(0));
    }

    let elapsedMs;
    try {
      const warmup = await profileDevice();
      if (warmup.storage.value?.cleanup !== 'removed' || workers.size || urls.size) throw Error(JSON.stringify(warmup));
      start = performance.now();
      await snapshot('warmup');
      const stride = Math.max(1, Math.ceil(count / 100));
      const intervalMs = Math.max(1000, seconds * 10);
      let nextCheckpoint = start + intervalMs;
      for (let i = 0; seconds ? i === 0 || performance.now() - start < seconds * 1000 : i < count; i++) {
        const controller = new AbortController();
        cancel = () => controller.abort();
        const aborted = await profileDevice({ signal: controller.signal });
        cancel = undefined;
        if (aborted.status !== 'cancelled' || aborted.cpu.reason !== 'cancelled' || workers.size || urls.size) {
          throw Error('Cancellation failed at ' + i);
        }
        const result = await profileDevice();
        checkRate('javascript', result.cpu.value?.javascript);
        checkRate('touch', result.memory.value?.touch);
        if (result.status !== 'complete' || !['unsupported', 'no-adapter'].includes(result.gpu.reason) ||
            result.storage.value?.cleanup !== 'removed' || workers.size || urls.size) {
          throw Error(JSON.stringify({ i, result }));
        }
        for await (const name of root.keys()) throw Error('Leaked file ' + name);
        batch.push(result.durationMs);
        completed++;
        if (seconds ? performance.now() >= nextCheckpoint : completed % stride === 0) {
          await snapshot('running');
          nextCheckpoint = performance.now() + intervalMs;
        }
      }
      elapsedMs = performance.now() - start;
      if (!updates) await new Promise(resolve => setTimeout(resolve, 300));
      if (!updates || maxGapMs > 2000 || performance.now() - lastUpdate > 2000) throw Error('Monitor stalled');
    } finally {
      stop();
    }
    const before = updates;
    await new Promise(resolve => setTimeout(resolve, 350));
    await snapshot('stopped');
    if (before !== updates || listeners.size || workers.size || urls.size) throw Error('Teardown failed');
    return { count: completed, missing, elapsedMs, ...resources() };
  }, { count, seconds });
  assert.deepEqual(errors, []);
  assert.equal(result.created, 3 + 4 * result.count);
  assert.equal(result.peak, 1);
  assert.equal(result.count, durations.length);
  for (const n of Object.values(result.missing)) assert(n < result.count);
  durations.sort((a, b) => a - b);
  Object.assign(report, result, {
    status: 'passed',
    p50Ms: durations[Math.ceil(result.count / 2) - 1],
    p95Ms: durations[Math.ceil(result.count * 0.95) - 1],
  });
  await save();
  const { checkpoints, ...summary } = report;
  console.log(JSON.stringify({ ...summary, checkpoints: checkpoints.length }));
} catch (error) {
  report.status = 'failed';
  report.error = String(error);
  await save();
  throw error;
} finally {
  await browser.close();
}
