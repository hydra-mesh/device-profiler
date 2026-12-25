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
