import { chromium, firefox, webkit } from '@playwright/test';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { cpus, availableParallelism, platform, arch } from 'node:os';
import { strict as assert } from 'node:assert';
import { summarize, correlation } from './statistics.mjs';
import config from '../playwright.config.mjs';

const count = Number(process.argv[2] ?? 100);
assert(Number.isSafeInteger(count) && count > 0 && count <= 10000);
const bundle = await readFile(process.argv[3] ?? 'dist/index.js');
const report = { startedAt: new Date().toISOString(), count, warmups: 3, node: process.version,
  cpu: cpus()[0]?.model, parallelism: availableParallelism(), platform: platform(), arch: arch(), projects: [] };
const metrics = {
  cpu: ['javascript', 'wasmScalar', 'wasmSimd'], memory: ['touch'],
  storage: ['warmRead', 'writeAndFlush'], gpu: ['queueCopy', 'fp32'],
};

/** Verify every summary from raw public samples, including one- and two-sample series. */
function observations(profile) {
  const result = {};
  for (const [stage, keys] of Object.entries(metrics)) {
    for (const key of keys) {
      const rate = profile[stage].value?.[key] ?? profile[stage];
      result[key] = rate;
      if (rate.status === 'unavailable') {
        assert(rate.reason && !('value' in rate));
        continue;
      }
      assert.equal(rate.status, 'measured');
      const { samples, min, max, median, unit, warnings } = rate.value;
      assert.equal(unit, stage === 'cpu' || key === 'fp32' ? 'elements/s' : 'bytes/s');
      assert(samples.length >= 1 && samples.length <= 3 && samples.every(n => Number.isFinite(n) && n > 0));
      assert.equal(min, Math.min(...samples));
      assert.equal(max, Math.max(...samples));
      assert.equal(median, summarize(samples).median);
      assert.equal(warnings.includes('incomplete'), samples.length < 3);
      assert.equal(warnings.includes('high-spread'), max > min * 2);
    }
  }
  return result;
}

/** Preserve ordering for drift checks and pair only rates from the same trial. */
function aggregate(rows, key) {
  const rates = rows.map(row => row.rates[key]);
  const medians = xs => xs.flatMap(x => x.value ? [x.value.median] : []);
  const window = Math.max(1, Math.floor(rows.length / 4));
  const reasons = {};
  for (const x of rates) {
    for (const reason of x.value?.warnings ?? [x.reason]) reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  return { ...summarize(medians(rates)), reasons, clean: summarize(medians(rates.filter(x => !x.value?.warnings.length))),
    firstQuarter: summarize(medians(rates.slice(0, window))).median ?? null,
    lastQuarter: summarize(medians(rates.slice(-window))).median ?? null };
}

/** Independent fixed-size JS matrix proxy. Check the sum via column sums times row sums. */
function matrix() {
  const n = 96;
  const a = Float64Array.from({ length: n * n }, (_, i) => i % 17);
  const b = Float64Array.from({ length: n * n }, (_, i) => i % 19);
  const c = new Float64Array(n * n);
  let expected = 0;
  for (let k = 0; k < n; k++) {
    let col = 0, row = 0;
    for (let i = 0; i < n; i++) { col += a[i * n + k]; row += b[k * n + i]; }
    expected += col * row;
  }
  const start = performance.now();
  let checksum = 0;
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        let v = 0;
        for (let k = 0; k < n; k++) v += a[i * n + k] * b[k * n + j];
        c[i * n + j] = v;
      }
    }
    checksum += c.reduce((sum, value) => sum + value, 0);
  }
  const ms = performance.now() - start;
  if (checksum !== expected * 8) throw Error('Matrix checksum');
  return ms > 0 ? 8000 / ms : null;
}

/** Replay three known 4.5 ms batches against quantized clocks, independent of host speed. */
async function clocks(page, version) {
  const trials = [];
  for (const tick of [1, 10, 100, 1000]) {
    const rate = await page.evaluate(async ({ tick, version }) => {
      const { profileDevice } = await import('/index.js');
      const create = URL.createObjectURL;
      const warmup = Math.ceil(5 / tick) * tick;
      const calibration = version === 1 ? [0, warmup] : [0, warmup, warmup, 2 * warmup];
      const edges = [0, 4.5, 4.5, 9, 9, 13.5].map(t => calibration.at(-1) + Math.floor(t / tick) * tick);
      const prefix = `const ticks = ${JSON.stringify([0, 0, ...calibration, ...edges])};
        let now = 2000; performance.now = () => ticks.shift() ?? (now += 5);\n`;
      URL.createObjectURL = blob => create.call(URL, new Blob([prefix, blob], { type: blob.type }));
      try {
        const profile = await profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 });
        return profile.cpu.value.javascript;
      } finally { URL.createObjectURL = create; }
    }, { tick, version });
    const reference = 4096 * 16 * 1000 / 4.5;
    if (tick >= 100) assert.deepEqual(rate, { status: 'unavailable', reason: 'timer-resolution' });
    else {
      assert.equal(rate.value.median, 65536000 / (tick === 1 ? 4 : 10));
      assert.deepEqual(rate.value.warnings, tick === 1 ? [] : ['incomplete']);
    }
    trials.push({ tick, reference, rate, relativeError: rate.value ? rate.value.median / reference - 1 : null });
  }
  return trials;
}

await mkdir('reports', { recursive: true });
for (const project of config.projects) {
  const { browserName, launchOptions, channel } = project.use;
  const browser = await ({ chromium, firefox, webkit })[browserName].launch({ ...launchOptions, channel });
  const result = { name: project.name, version: browser.version(), rows: [], errors: [] };
  report.projects.push(result);
  try {
    const page = await browser.newPage();
    page.on('pageerror', e => result.errors.push(e.message));
    await page.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
      ? route.fulfill({ contentType: 'text/javascript', body: bundle })
      : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto('http://localhost/');
    await page.evaluate(async () => { globalThis.api = await import('/index.js'); });
    for (let i = -report.warmups; i < count; i++) {
      const p = await page.evaluate(() => api.profileDevice({ timeBudgetMs: 12000 }));
      assert.equal(p.status, 'complete');
      assert.equal(p.cpu.status, 'measured');
      assert.equal(p.memory.status, 'measured');
      if (project.name === 'chromium-swiftshader') {
        assert.equal(p.capabilities.webgpu.value.acceleration, 'software');
        assert.equal(p.gpu.status, 'measured');
      }
      result.rows.push({ i, durationMs: p.durationMs, rates: observations(p), matrixPerSecond: await page.evaluate(matrix) });
      result.benchmarkVersion = p.benchmarkVersion;
      result.gpu = p.capabilities.webgpu;
    }
    const rows = result.rows.slice(report.warmups);
    result.durationMs = summarize(rows.map(r => r.durationMs));
    result.metrics = Object.fromEntries(Object.keys(rows[0].rates).map(k => [k, aggregate(rows, k)]));
    for (const key of ['javascript', 'touch']) assert(result.metrics[key].count > 0, 'No usable ' + key);
    result.matrixPerSecond = summarize(rows.flatMap(r => r.matrixPerSecond ? [r.matrixPerSecond] : []));
    result.jsVsMatrix = correlation(rows.flatMap(r => r.rates.javascript.value && r.matrixPerSecond
      ? [[r.rates.javascript.value.median, r.matrixPerSecond]] : []));
    result.clocks = await clocks(page, result.benchmarkVersion);
    assert.deepEqual(result.errors, []);
    console.log(project.name, result.durationMs, result.metrics.javascript, result.jsVsMatrix);
  } catch (error) {
    result.errors.push(error.stack);
    throw error;
  } finally {
    await browser.close();
    await writeFile('reports/accuracy.json', JSON.stringify(report) + '\n');
  }
}
