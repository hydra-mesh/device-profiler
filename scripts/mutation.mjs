import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Each edit targets one domain rule. Keep the original module and all tests isolated.
const series = 'src/common.ts';
const stats = 'scripts/statistics.mjs';
const mutations = [
  [series, 'units * 1000', 'units * 100'],
  [series, 'Number.isFinite(rate)', '!Number.isNaN(rate)'],
  [series, 'rate > 0', 'rate >= 0'],
  [series, "unavailable('timer-resolution')", "unavailable('failed')"],
  [series, '[...samples].sort', 'samples.sort'],
  [series, 'a - b', 'b - a'],
  [series, 'samples.length < elapsedMs.length', 'samples.length <= elapsedMs.length'],
  [series, 'ms > 0', 'ms >= 0'],
  [series, 'ms < 1', 'ms <= 1'],
  [series, 'max > min * 2', 'max >= min * 2'],
  [series, 'max > min * 2', 'max > min * 3'],
  [series, '? sorted[mid]', '? sorted[0]'],
  [series, 'sorted[mid - 1] / 2', 'sorted[mid] / 2'],
  [stats, 'Math.ceil(q * count)', 'Math.floor(q * count)'],
  [stats, 'rank(0.99)', 'rank(0.95)'],
  [stats, 'Math.floor(count / 2)', 'Math.ceil(count / 2)'],
  [stats, '/ (count - 1)', '/ count'],
  [stats, 'mean > 0', 'mean >= 0'],
  [stats, 'sd / mean', 'mean / sd'],
  [stats, '(b - y.mean)', '(a - x.mean)'],
  [stats, '!x.sd || !y.sd', '!x.sd && !y.sd'],
  [stats, 'x.sd * y.sd', 'x.sd * x.sd'],
];
const dir = await mkdtemp(join(tmpdir(), 'device-profiler-mutation-'));
const tests = ['tests/statistics.test.mjs', 'tests/measurement.test.mjs'];

/** Count only assertion failures as kills. Broken imports or crashes invalidate the run. */
function killed() {
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...tests],
    { cwd: dir, encoding: 'utf8', timeout: 15000 });
  if (run.status === 0) return false;
  if (run.status === 1 && run.stdout.includes('ERR_ASSERTION')) return true;
  throw run.error ?? Error(run.stdout + run.stderr);
}

try {
  const files = [series, stats, ...tests];
  const originals = new Map();
  for (const path of ['src', 'scripts', 'tests']) await mkdir(join(dir, path));
  for (const path of files) {
    originals.set(path, await readFile(path, 'utf8'));
    await writeFile(join(dir, path), originals.get(path));
  }
  if (killed()) throw Error('Unmodified fixtures failed');
  const results = [];
  for (const [path, from, to] of mutations) {
    const original = originals.get(path);
    if (original.split(from).length !== 2) throw Error(`Mutation target missing or ambiguous: ${from}`);
    await writeFile(join(dir, path), original.replace(from, to));
    results.push({ path, from, to, killed: killed() });
    await writeFile(join(dir, path), original);
  }
  const survivors = results.filter(result => !result.killed);
  const report = { total: results.length, killed: results.length - survivors.length, survivors, results };
  await mkdir('reports', { recursive: true });
  await writeFile('reports/mutation.json', JSON.stringify(report, null, 2) + '\n');
  console.log(`${report.killed}/${report.total} mutations detected`, survivors);
  if (survivors.length) process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
