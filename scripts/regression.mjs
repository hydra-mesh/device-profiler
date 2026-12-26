import { chromium } from '@playwright/test';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, tmpdir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { summarize } from './statistics.mjs';

const trials = Number(process.argv[2] ?? 100);
assert(Number.isSafeInteger(trials) && trials > 0);
const revisions = process.argv.length > 3 ? process.argv.slice(3) : ['b9a518a', '2c6d0f1', '98e2b55', 'ab8de2e'];
const options = { mode: 'quick', timeBudgetMs: 12000, maxTemporaryBytes: 4194304 };
const warmups = 3;

/** Build a trusted revision in isolation, reusing only the identical locked dependencies. */
async function build(ref) {
  const sha = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], { encoding: 'utf8' }).trim();
  const cwd = await mkdtemp(join(tmpdir(), 'profiler-'));
  try {
    const input = execFileSync('git', ['archive', sha, 'src', 'scripts', 'tsconfig.json', 'package.json', 'package-lock.json']);
    execFileSync('tar', ['-xf', '-'], { cwd, input });
    assert((await readFile('package-lock.json')).equals(await readFile(join(cwd, 'package-lock.json'))), 'Different lockfiles');
    await symlink(resolve('node_modules'), join(cwd, 'node_modules'), 'junction');
    execFileSync(process.execPath, ['scripts/build.mjs'], { cwd });
    return { sha, bundle: await readFile(join(cwd, 'dist/index.js')) };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const builds = [];
for (const ref of revisions) builds.push(await build(ref));
const browser = await chromium.launch({ args: ['--disable-webgpu'] });
const report = { startedAt: new Date().toISOString(), chromium: browser.version(), node: process.version,
  cpu: cpus()[0]?.model, platform: platform(), parallelism: availableParallelism(), trials, options, warmups,
  runs: builds.map(({ sha, bundle }) => ({ sha, bytes: bundle.length, rows: [] })) };
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://localhost/**', route => {
    const match = route.request().url().match(/\/(\d+)\.js$/);
    return route.fulfill(match ? { contentType: 'text/javascript', body: builds[match[1]].bundle }
      : { contentType: 'text/html', body: '<!doctype html>' });
  });
  await page.goto('http://localhost/');
  // Rotate the starting bundle to distribute both slow drift and within-round ordering effects.
  for (let round = -warmups; round < trials; round++) {
    for (let position = 0; position < builds.length; position++) {
      const index = (round + warmups + position) % builds.length;
      const profile = await page.evaluate(async ({ index, options }) => {
        const { profileDevice } = await import('/' + index + '.js');
        return profileDevice(options);
      }, { index, options });
      assert.equal(profile.status, 'complete');
      assert(['unsupported', 'no-adapter'].includes(profile.gpu.reason));
      assert.equal(profile.storage.value?.cleanup, 'removed');
      assert.equal(profile.cpu.value.workingSetBytes, 16384);
      assert.equal(profile.memory.value.bytes, 2097152);
      assert.equal(profile.storage.value.fileBytes, 262144);
      const { javascript, wasmScalar, wasmSimd } = profile.cpu.value;
      const { writeAndFlush, warmRead } = profile.storage.value;
      const rates = { javascript, wasmScalar, wasmSimd, touch: profile.memory.value.touch, writeAndFlush, warmRead };
      for (const rate of Object.values(rates)) {
        if (rate.status === 'unavailable') assert.equal(rate.reason, 'timer-resolution');
        else {
          assert.equal(rate.status, 'measured');
          assert(rate.value.samples.every(n => Number.isFinite(n) && n > 0));
          assert.equal(rate.value.median, summarize(rate.value.samples).median);
        }
      }
      const run = report.runs[index];
      run.benchmarkVersion = profile.benchmarkVersion;
      run.rows.push({ round, position, durationMs: profile.durationMs, rates });
    }
    if ((round + 1) % 10 === 0) console.error('Completed round', round + 1);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

for (const [index, run] of report.runs.entries()) {
  const rows = run.rows.slice(warmups);
  run.durationMs = summarize(rows.map(row => row.durationMs));
  const previous = report.runs[index - 1]?.rows.slice(warmups);
  if (previous) run.pairedDeltaMs = summarize(rows.map((row, i) => row.durationMs - previous[i].durationMs));
  run.metrics = {};
  for (const key of Object.keys(rows[0].rates)) {
    const values = rows.flatMap(row => row.rates[key].value ?? []);
    run.metrics[key] = { ...summarize(values.map(v => v.median)), missing: trials - values.length,
      incomplete: values.filter(v => v.samples.length < 3).length };
  }
  console.log(run.sha, run.durationMs, run.metrics.javascript, run.pairedDeltaMs);
}
report.finishedAt = new Date().toISOString();
await mkdir('reports', { recursive: true });
await writeFile('reports/regression.json', JSON.stringify(report) + '\n');
