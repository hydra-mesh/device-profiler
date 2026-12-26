import { test, expect } from '@playwright/test';

test('hiding a page interrupts the current worker and preserves completed stages', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const Native = Worker;
    let hidden = false;
    let closed = 0;
    Object.defineProperty(document, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' });
    globalThis.Worker = class extends Native {
      postMessage(job) {
        super.postMessage(job);
        if (job.kind !== 'memory') return;
        hidden = true;
        document.dispatchEvent(new Event('visibilitychange'));
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
      }
      terminate() { closed++; super.terminate(); }
    };
    const interrupted = await profileDevice({ timeBudgetMs: 12000 });
    globalThis.Worker = Native;
    const after = await profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 });
    return { interrupted, closed, after: after.memory.status };
  });
  expect(result.interrupted.cpu.status).toBe('measured');
  for (const stage of ['memory', 'gpu', 'storage']) {
    expect(result.interrupted[stage]).toEqual({ status: 'unavailable', reason: 'background' });
  }
  expect(result.closed).toBe(2);
  expect(result.after).toBe('measured');
});

test('a late memory sample cannot appear as a fresh estimate after visibility changes', async ({ page }) => {
  await page.goto('/tests/');
  const samples = await page.evaluate(async () => {
    const { monitorDevice } = await import('/dist/index.js');
    const started = Promise.withResolvers();
    const memory = Promise.withResolvers();
    const done = Promise.withResolvers();
    let calls = 0, now = 0;
    performance.now = () => now;
    performance.measureUserAgentSpecificMemory = () => {
      if (++calls === 1) { started.resolve(); return memory.promise; }
      return Promise.resolve({ bytes: 84 });
    };
    let hidden = false;
    Object.defineProperty(document, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' });
    const updates = [];
    const stop = monitorDevice(update => {
      updates.push(update.pageMemoryBytes);
      if (updates.length === 2) now = 30000;
      if (updates.length === 4) {
        memory.resolve({ bytes: 42 });
      }
      if (updates.length === 5) done.resolve();
    }, { pageMemory: true, intervalMs: 250 });
    await started.promise;
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await done.promise;
    stop();
    return updates;
  });
  expect(samples.slice(0, 3)).toEqual(Array(3).fill({ status: 'unavailable', reason: 'pending' }));
  expect(samples.slice(3)).toEqual(Array(2).fill({ status: 'estimated', value: 84 }));
});

test('an already lost GPU device is released before any allocation', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    let destroyed = 0, allocations = 0;
    globalThis.Worker = undefined;
    globalThis.GPUBufferUsage ??= { COPY_SRC: 4, COPY_DST: 8 };
    const device = {
      lost: Promise.resolve({ reason: 'unknown' }),
      createBuffer() { allocations++; throw new Error('device already lost'); },
      destroy() { destroyed++; },
    };
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: async () => ({
      features: new Set(), limits: { maxBufferSize: 65536, maxStorageBufferBindingSize: 65536 },
      requestDevice: async () => device,
    }) } });
    const p = await profileDevice({ storage: false });
    return { gpu: p.gpu, allocations, destroyed };
  });
  expect(result).toEqual({ gpu: { status: 'unavailable', reason: 'device-lost' }, allocations: 0, destroyed: 1 });
});

test('observer registration can reject after stop and another monitor can start', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { monitorDevice } = await import('/dist/index.js');
    const pending = Promise.withResolvers();
    const done = Promise.withResolvers();
    let attempts = 0, late = 0;
    globalThis.PressureObserver = class {
      constructor(fn) { this.fn = fn; }
      observe() {
        if (++attempts === 1) return pending.promise;
        this.fn([{ state: 'nominal' }]);
      }
      disconnect() {}
    };
    monitorDevice(() => late++, { intervalMs: 250 })();
    const stop = monitorDevice(value => done.resolve(value.cpuPressure), { intervalMs: 250 });
    pending.reject(new DOMException('Disconnected', 'AbortError'));
    const reading = await done.promise;
    stop();
    return { late, attempts, reading };
  });
  expect(result).toEqual({ late: 0, attempts: 2, reading: { status: 'reported', value: 'nominal' } });
  expect(errors).toEqual([]);
});

test('browser permissions policy can deny pressure while timer monitoring works', async ({ page }) => {
  await page.route('**/tests/', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html>', headers: { 'Permissions-Policy': 'compute-pressure=()' },
  }));
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { monitorDevice } = await import('/dist/index.js');
    const policy = document.featurePolicy;
    const blocked = policy?.features().includes('compute-pressure') && !policy.allowsFeature('compute-pressure');
    const update = await new Promise(resolve => {
      const stop = monitorDevice(value => { stop(); resolve(value); }, { intervalMs: 250 });
    });
    return { blocked, available: typeof PressureObserver === 'function', update };
  });
  expect(result.update.eventLoopDelayMs.status).toBe('measured');
  if (result.blocked && result.available) expect(result.update.cpuPressure.reason).toBe('restricted');
  if (!result.available) expect(result.update.cpuPressure.reason).toBe('unsupported');
});

test('opaque sandbox origin cannot claim storage and the parent remains usable', async ({ page }) => {
  await page.goto('/tests/');
  const code = await page.evaluate(async () => {
    const source = await (await fetch('/dist/index.js')).text();
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts';
    frame.srcdoc = '<!doctype html>';
    const loaded = new Promise(resolve => { frame.onload = () => resolve(); });
    document.body.append(frame);
    await loaded;
    return 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source);
  });
  const result = await page.frames()[1].evaluate(async moduleURL => {
    const { profileDevice } = await import(moduleURL);
    const p = await profileDevice({ gpu: false, timeBudgetMs: 12000 });
    return { origin: globalThis.origin, status: p.status, storage: p.storage, quota: p.capabilities.storage.origin };
  }, code);
  expect(result.origin).toBe('null');
  expect(result.status).toBe('complete');
  expect(result.storage.status).toBe('unavailable');
  expect(result.quota.status).toBe('unavailable');
  expect(await page.evaluate(async () => {
    document.querySelector('iframe').remove();
    const { profileDevice } = await import('/dist/index.js');
    return (await profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 })).cpu.status;
  })).toBe('measured');
});
