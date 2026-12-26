import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { detectDevice, monitorDevice, profileDevice } from '@hydra-mesh/device-profiler';

const { values } = parseArgs({ options: {
  seed: { type: 'string' }, cases: { type: 'string' }, replay: { type: 'string' },
} });
const seed = Number(values.seed ?? process.env.FUZZ_SEED ?? 1701);
const start = Number(values.replay ?? 0);
const count = values.replay === undefined ? Number(values.cases ?? process.env.FUZZ_CASES ?? 100000) : 1;
for (const n of [seed, start, count]) assert(Number.isInteger(n) && n >= 0 && n <= 0xffffffff);
assert(count > 0 && start + count <= 2 ** 32);

/** Each index starts a separate Mulberry32 stream so replay requires one case. */
function generate(index) {
  let state = seed + Math.imul(index, 0x9e3779b9);
  function random() {
    let n = state = (state + 0x6d2b79f5) | 0;
    n = Math.imul(n ^ n >>> 15, n | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    return ((n ^ n >>> 14) >>> 0) / 2 ** 32;
  }
  const pick = (...xs) => xs[Math.floor(random() * xs.length)];
  const number = () => pick(undefined, null, '1', NaN, Infinity, -Infinity, -1, 0, 0.9, 1,
    1023, 1024, 15000, 2 ** 25, Number.MAX_VALUE, random() * 20000, random() * 4e7);
  return {
    api: pick('profile', 'profile', 'profile', 'detect', 'monitor'),
    mode: pick(undefined, 'quick', 'extended', 'other', null),
    time: number(), bytes: number(), gpu: pick(true, false), storage: pick(true, false),
    stop: pick('before', 'detect', 'cpu', 'memory', 'gpu', 'storage', null, null),
    invalid: pick(null, null, null, null, 'array', 'flag', 'signal', 'callback'),
    throws: pick(true, false), cores: number(), memory: number(), usage: number(), quota: number(),
    adapter: pick('absent', 'denied', 'null', 'broken', 'rejected'),
    denied: pick('cores', 'memory', 'storage', null, null),
  };
}

const reason = { absent: 'unsupported', denied: 'restricted', null: 'no-adapter', broken: 'failed', rejected: 'restricted' };
function deny() { throw new DOMException('Denied', 'SecurityError'); }

/** Replace optional browser facilities only in this standalone Node process. */
function install(c) {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    get hardwareConcurrency() { return c.denied === 'cores' ? deny() : c.cores; },
    get deviceMemory() { return c.denied === 'memory' ? deny() : c.memory; },
    get storage() {
      if (c.denied === 'storage') deny();
      return { estimate: async () => ({ usage: c.usage, quota: c.quota }) };
    },
    get gpu() {
      if (c.adapter === 'denied') deny();
      if (!c.adapter || c.adapter === 'absent') return undefined;
      return { requestAdapter: async () => {
        if (c.adapter === 'rejected') deny();
        return c.adapter === 'broken' ? { limits: {} } : null;
      } };
    },
  } });
}

/** Check provenance against supplied data, including legitimate zero usage. */
function capabilities(c, result) {
  for (const [key, observation, status, scale] of [
    ['cores', result.logicalProcessors, 'reported', 1],
    ['memory', result.approximateDeviceMemoryBytes, 'estimated', 2 ** 30],
  ]) {
    if (c.denied === key) assert.equal(observation.reason, 'restricted', key);
    else if (typeof c[key] === 'number' && c[key] > 0 && Number.isSafeInteger(c[key] * scale)) {
      assert.deepEqual(observation, { status, value: c[key] * scale }, key);
    } else assert.deepEqual(observation, { status: 'unavailable', reason: 'unsupported' }, key);
  }
  assert.deepEqual(result.webgpu, { status: 'unavailable', reason: reason[c.adapter ?? 'absent'] }, 'webgpu');
  const valid = c.denied !== 'storage' && Number.isSafeInteger(c.usage) && c.usage >= 0 &&
    Number.isSafeInteger(c.quota) && c.quota > 0;
  assert.deepEqual(result.storage.origin, valid
    ? { status: 'estimated', value: { usageBytes: c.usage, quotaBytes: c.quota } }
    : { status: 'unavailable', reason: 'restricted' }, 'quota');
}

/** Check options, cancellation ordering, JSON round trips and subscription ownership. */
async function check(c) {
  install(c);
  if (c.api === 'detect') {
    const result = await detectDevice();
    capabilities(c, result);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'detect JSON');
    return 'detect';
  }
  const controller = new AbortController();
  if (c.stop === 'before') controller.abort();
  const { signal } = controller;
  const monitoring = c.api === 'monitor';
  const stages = [];
  const options = monitoring ? { signal, intervalMs: c.time, pageMemory: c.gpu } : {
    signal, mode: c.mode, timeBudgetMs: c.time, maxTemporaryBytes: c.bytes, gpu: c.gpu, storage: c.storage,
    onProgress(stage) {
      stages.push(stage);
      if (stage === c.stop) controller.abort();
      if (c.throws) throw Error('Progress failure');
    },
  };
  if (c.invalid === 'signal') options.signal = { aborted: false };
  if (c.invalid === 'flag') options[monitoring ? 'pageMemory' : 'gpu'] = 'false';
  if (c.invalid === 'callback') options[monitoring ? 'onError' : 'onProgress'] = null;
  const args = c.invalid === 'array' ? [] : options;
  try {
    if (c.invalid) {
      if (monitoring) assert.throws(() => monitorDevice(() => {}, args), TypeError);
      else await assert.rejects(profileDevice(args), TypeError);
      assert.equal(stages.length, 0, 'work before validation');
      return monitoring ? 'invalidMonitor' : 'invalidProfile';
    }
    if (monitoring) {
      const stop = monitorDevice(() => assert.fail('late callback'), args);
      if (c.throws) controller.abort();
      stop();
      stop();
      return 'monitor';
    }
    const p = await profileDevice(args);
    assert.deepEqual(JSON.parse(JSON.stringify(p)), p, 'profile JSON');
    const order = ['detect', 'cpu', 'memory'];
    if (c.gpu !== false) order.push('gpu');
    if (c.storage !== false) order.push('storage');
    const cutoff = c.stop === 'before' ? 0 : order.includes(c.stop) ? order.indexOf(c.stop) + 1 : order.length;
    assert.deepEqual(stages, order.slice(0, cutoff), 'progress order');
    assert.equal(p.status, c.stop === 'before' || order.includes(c.stop) ? 'cancelled' : 'complete', 'profile status');
    if (cutoff > 1) capabilities(c, p.capabilities);
    const extended = c.mode === 'extended';
    assert.equal(p.mode, extended ? 'extended' : 'quick', 'mode');
    for (const [input, actual, fallback, min, max] of [
      [c.time, p.timeBudgetMs, extended ? 4500 : 2500, 1, 15000],
      [c.bytes, p.maxTemporaryBytes, (extended ? 16 : 4) * 2 ** 20, 0, 2 ** 25],
    ]) {
      const expected = Number.isFinite(input) ? Math.min(max, Math.max(min, Math.floor(input))) : fallback;
      assert.equal(actual, expected, 'budget');
    }
    for (const name of ['cpu', 'memory', 'gpu', 'storage']) {
      const expected = !order.includes(name) ? 'disabled'
        : signal.aborted && order.indexOf(name) >= cutoff - 1 ? 'cancelled'
        : name === 'gpu' ? reason[c.adapter ?? 'absent']
        : p.maxTemporaryBytes < (name === 'storage' ? 2048 : 1024) ? 'budget-too-small'
        : name === 'storage' && c.denied === 'storage' ? 'restricted' : 'unsupported';
      assert.deepEqual(p[name], { status: 'unavailable', reason: expected }, name);
    }
    return p.status;
  } finally {
    assert.equal(getEventListeners(signal, 'abort').length, 0, 'abort listener leak');
  }
}

/** Greedily drop fields while preserving the original failure class and assertion. */
async function shrink(input, original) {
  let minimal = input;
  for (const key of Object.keys(input)) {
    const candidate = { ...minimal };
    delete candidate[key];
    try { await check(candidate); }
    catch (error) {
      if (error.name === original.name && error.message === original.message) minimal = candidate;
    }
  }
  return minimal;
}

const report = { seed, start, count, node: process.version, executed: 0, outcomes: {}, failures: [] };
const began = performance.now();
for (let index = start; index < start + count; index++) {
  const input = generate(index);
  report.executed++;
  try {
    const outcome = await check(input);
    report.outcomes[outcome] = (report.outcomes[outcome] ?? 0) + 1;
  } catch (error) {
    report.failures.push({ index, replay: `node scripts/fuzz.mjs --seed ${seed} --replay ${index}`,
      input, minimal: await shrink(input, error), error: error.stack, actual: error.actual, expected: error.expected });
    process.exitCode = 1;
    break;
  }
}
report.durationMs = performance.now() - began;
await mkdir('reports', { recursive: true });
const json = JSON.stringify(report, (_, v) => typeof v === 'number' && !Number.isFinite(v) ? String(v) : v, 2);
await writeFile('reports/fuzz.json', json + '\n');
console.log(json);
