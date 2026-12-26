import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as profiler from '../dist/index.js';

test('package exposes exactly three runtime functions and imports outside a browser', async () => {
  assert.deepEqual(Object.keys(profiler).sort(), ['detectDevice', 'monitorDevice', 'profileDevice']);
  const capabilities = await profiler.detectDevice();
  assert.equal(capabilities.workerApi, false);
  assert.deepEqual(capabilities.webgpu, { status: 'unavailable', reason: 'unsupported' });
});

test('already cancelled calls return a serializable partial profile', async () => {
  const profile = await profiler.profileDevice({ signal: AbortSignal.abort(new Error('private reason')) });
  assert.equal(profile.status, 'cancelled');
  for (const stage of ['cpu', 'memory', 'gpu', 'storage']) {
    assert.deepEqual(profile[stage], { status: 'unavailable', reason: 'cancelled' });
  }
  assert.deepEqual(JSON.parse(JSON.stringify(profile)), profile);
});

test('option normalization applies caps and handles non-finite numbers', async () => {
  const profile = await profiler.profileDevice({
    timeBudgetMs: Infinity, maxTemporaryBytes: -17, storage: false, gpu: false,
  });
  assert.equal(profile.timeBudgetMs, 2500);
  assert.equal(profile.maxTemporaryBytes, 0);
  assert.equal(profile.cpu.reason, 'budget-too-small');
  assert.equal(profile.memory.reason, 'budget-too-small');
  assert.equal(profile.storage.reason, 'disabled');
  const extended = await profiler.profileDevice({ mode: 'extended', timeBudgetMs: 20000, maxTemporaryBytes: 130e6 });
  assert.equal(extended.timeBudgetMs, 15000);
  assert.equal(extended.maxTemporaryBytes, 32 * 1024 ** 2);
});

test('monitor stops on callback failure and can be stopped more than once', async () => {
  const expected = new Error('test callback error');
  const error = Promise.withResolvers();
  let calls = 0;
  const stop = profiler.monitorDevice(() => {
    calls++;
    throw expected;
  }, { intervalMs: 1, onError: error.resolve });
  assert.equal(await error.promise, expected);
  await new Promise(resolve => setTimeout(resolve, 300));
  stop();
  stop();
  assert.equal(calls, 1);
});

test('a concurrent queued profile can time out while the active profile continues', async () => {
  const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  let finish;
  Object.defineProperty(navigator, 'gpu', {
    configurable: true,
    value: { requestAdapter: () => new Promise(resolve => { finish = resolve; }) },
  });
  try {
    const first = profiler.profileDevice({ timeBudgetMs: 1000 });
    const detectStarted = new Promise(resolve => {
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: { requestAdapter: async () => { resolve(); return null; } },
      });
    });
    const second = profiler.profileDevice({ timeBudgetMs: 30 });
    await detectStarted;
    assert.equal((await second).status, 'deadline');
    finish(null);
    assert.equal((await first).status, 'complete');
  } finally {
    if (gpu) Object.defineProperty(navigator, 'gpu', gpu);
    else delete navigator.gpu;
  }
});

/** Temporarily replace one browser property and restore its original descriptor. */
function override(t, object, key, descriptor) {
  const previous = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, { configurable: true, ...descriptor });
  t.after(() => {
    if (previous) Object.defineProperty(object, key, previous);
    else delete object[key];
  });
}

test('a denied storage getter leaves CPU reports and memory estimates accessible', async t => {
  override(t, navigator, 'hardwareConcurrency', { value: 4 });
  override(t, navigator, 'deviceMemory', { value: 0.5 });
  override(t, navigator, 'storage', { get() { throw new DOMException('Denied', 'SecurityError'); } });
  const result = await profiler.profileDevice();
  const { logicalProcessors, approximateDeviceMemoryBytes, storage } = result.capabilities;
  assert.equal(result.status, 'complete');
  assert.deepEqual(logicalProcessors, { status: 'reported', value: 4 });
  assert.deepEqual(approximateDeviceMemoryBytes, { status: 'estimated', value: 2 ** 29 });
  assert.deepEqual(storage.origin, { status: 'unavailable', reason: 'restricted' });
  assert.deepEqual(result.storage, storage.origin);
});

test('missing estimates remain unavailable and genuine zero usage survives JSON', async t => {
  override(t, navigator, 'deviceMemory', { value: NaN });
  let usage;
  override(t, navigator, 'storage', { value: { estimate: async () => ({ usage, quota: 1024 }) } });
  const missing = await profiler.detectDevice();
  assert.deepEqual(missing.approximateDeviceMemoryBytes, { status: 'unavailable', reason: 'unsupported' });
  assert.deepEqual(missing.storage.origin, { status: 'unavailable', reason: 'restricted' });
  usage = 0;
  const valid = JSON.parse(JSON.stringify(await profiler.detectDevice()));
  assert.deepEqual(valid.storage.origin, { status: 'estimated', value: { usageBytes: 0, quotaBytes: 1024 } });
});

test('missing, denied or incomplete adapters never start WebGPU work', async t => {
  let devices = 0;
  const incomplete = {
    features: new Set(), limits: { maxBufferSize: Infinity },
    requestDevice() { devices++; throw new Error('Unexpected request'); },
  };
  let gpu;
  override(t, navigator, 'gpu', { get: () => gpu });
  for (const [api, reason] of [
    [undefined, 'unsupported'],
    [{ requestAdapter: async () => null }, 'no-adapter'],
    [{ requestAdapter: async () => { throw new DOMException('Denied', 'NotAllowedError'); } }, 'restricted'],
    [{ requestAdapter: async () => incomplete }, 'failed'],
  ]) {
    gpu = api;
    const profile = await profiler.profileDevice();
    assert.equal(profile.status, 'complete');
    assert.deepEqual(profile.capabilities.webgpu, { status: 'unavailable', reason });
    assert.deepEqual(profile.gpu, profile.capabilities.webgpu);
  }
  assert.equal(devices, 0);
});

test('a missing page-memory sample replaces the previous estimate', async t => {
  const samples = [{ bytes: 0 }, {}];
  let now = 0;
  override(t, performance, 'now', { value: () => now });
  override(t, performance, 'measureUserAgentSpecificMemory', { value: async () => samples.shift() });
  const updates = [];
  const done = Promise.withResolvers();
  const stop = profiler.monitorDevice(update => {
    updates.push(update);
    now += 30000;
    if (updates.length === 3) done.resolve();
  }, { intervalMs: 250, pageMemory: true });
  await done.promise;
  stop();
  assert.equal(updates[0].eventLoopDelayMs.status, 'measured');
  assert.deepEqual(updates[1].pageMemoryBytes, { status: 'estimated', value: 0 });
  assert.deepEqual(updates[2].pageMemoryBytes, { status: 'unavailable', reason: 'failed' });
});

test('fractional counts and unsafe byte totals are not exposed as valid observations', async t => {
  override(t, navigator, 'hardwareConcurrency', { value: 0.9 });
  override(t, navigator, 'deviceMemory', { value: 0.9 });
  override(t, navigator, 'storage', { value: { estimate: async () => ({ usage: 1.5, quota: Number.MAX_VALUE }) } });
  const result = await profiler.detectDevice();
  for (const observation of [result.logicalProcessors, result.approximateDeviceMemoryBytes, result.storage.origin]) {
    assert.equal(observation.status, 'unavailable');
    assert.equal('value' in observation, false);
  }
});
