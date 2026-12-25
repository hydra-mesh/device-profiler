import { chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';

const count = Number(process.argv[2] ?? 100);
assert(Number.isSafeInteger(count) && count > 0);
const bundle = await readFile(process.argv[3] ?? 'dist/index.js');
const browser = await chromium.launch({ args: ['--disable-webgpu'] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Serve the single consumer asset in a fresh loopback origin.
  await page.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
    ? route.fulfill({ contentType: 'text/javascript', body: bundle })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('http://localhost/');
  const report = await page.evaluate(async count => {
    const { profileDevice } = await import('/index.js');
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
    const warmup = await profileDevice();
    if (warmup.storage.value?.cleanup !== 'removed') throw Error(JSON.stringify(warmup));
    const durations = [];
    const missing = { javascript: 0, touch: 0 };
    function checkRate(key, rate) {
      if (rate?.status === 'unavailable' && rate.reason === 'timer-resolution') missing[key]++;
      else if (rate?.status !== 'measured' || !(rate.value.median > 0)) throw Error(JSON.stringify(rate));
    }
    const start = performance.now();
    for (let i = 0; i < count; i++) {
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
      durations.push(result.durationMs);
    }
    durations.sort((a, b) => a - b);
    return { count, missing, elapsedMs: performance.now() - start, p50Ms: durations[Math.ceil(count / 2) - 1],
      p95Ms: durations[Math.ceil(count * 0.95) - 1], created, peak, workers: workers.size, urls: urls.size };
  }, count);
  assert.deepEqual(errors, []);
  assert.equal(report.created, 3 + 4 * count);
  assert.equal(report.peak, 1);
  for (const n of Object.values(report.missing)) assert(n < count);
  console.log(JSON.stringify({ chromium: browser.version(), ...report }));
} finally {
  await browser.close();
}
