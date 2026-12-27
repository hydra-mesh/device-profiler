import { test, expect } from '@playwright/test';

const moduleURL = '/dist/index.js';
const isSoftware = info => info.project.name === 'chromium-swiftshader';

function checkSeries(observation, unit) {
  expect(observation.status).toBe('measured');
  const { samples, median, min, max } = observation.value;
  expect(observation.value.unit).toBe(unit);
  expect(samples.length).toBeGreaterThan(0);
  expect(samples.length).toBeLessThanOrEqual(3);
  for (const sample of samples) {
    expect(Number.isFinite(sample)).toBe(true);
    expect(sample).toBeGreaterThan(0);
  }
  expect(min).toBe(Math.min(...samples));
  expect(max).toBe(Math.max(...samples));
  expect(median).toBeGreaterThanOrEqual(min);
  expect(median).toBeLessThanOrEqual(max);
}

function checkTimedOrCoarsened(observation, unit) {
  if (observation.status === 'unavailable') {
    expect(observation.reason).toBe('timer-resolution');
    return;
  }
  checkSeries(observation, unit);
}

test('produces validated JSON, cleans up and can run repeatedly', async ({ page }, info) => {
  const unexpected = [];
  page.on('pageerror', error => unexpected.push(error.message));
  await page.goto('/tests/');
  const [capabilities, first, second, resources] = await page.evaluate(async url => {
    const { detectDevice, profileDevice } = await import(url);
    const active = new Set();
    const urls = new Set();
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      const url = create(blob);
      urls.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { urls.delete(url); revoke(url); };
    globalThis.Worker = class extends Worker {
      constructor(...args) { super(...args); active.add(this); }
      terminate() { active.delete(this); super.terminate(); }
    };
    const io = [];
    // Preserve native promise identity and capture both cold starts and delayed closes.
    for (const [proto, key] of [[globalThis.StorageManager?.prototype, 'estimate'],
      [globalThis.FileSystemDirectoryHandle?.prototype, 'removeEntry']]) {
      const native = proto?.[key];
      if (!native) continue;
      proto[key] = function (...args) {
        const start = performance.now();
        const entry = { key, outcome: 'pending' };
        io.push(entry);
        const request = native.apply(this, args);
        const done = outcome => Object.assign(entry, { outcome, ms: Math.round(performance.now() - start) });
        request.then(() => done('ok'), error => done(error.name));
        return request;
      };
    }
    const baseline = await detectDevice();
    const first = await profileDevice({ timeBudgetMs: 12000 });
    const second = await profileDevice({ timeBudgetMs: 12000, gpu: false });
    const files = [];
    let rootError = null;
    try {
      const root = await navigator.storage.getDirectory();
      for await (const name of root.keys()) files.push(name);
    } catch (error) {
      rootError = error.name;
    }
    return [baseline, JSON.parse(JSON.stringify(first)), second, {
      io, files, rootError, workers: active.size, urls: urls.size,
    }];
  }, moduleURL);
  if (process.platform === 'win32' && info.project.name === 'firefox') {
    console.log('WINDOWS_IO', JSON.stringify({ io: resources.io, files: resources.files.length,
      origin: capabilities.storage.origin.reason, cleanup: [first.storageCleanup, second.storageCleanup] }));
  }
  expect(capabilities.secureContext).toBe(true);
  expect(capabilities.wasm.available).toBe(true);
  expect(capabilities.wasm.threads).toBe(false);
  expect(capabilities.storage.origin.status).toBe('estimated');
  for (const profile of [first, second]) {
    expect(profile.status).toBe('complete');
    expect(profile.schemaVersion).toBe(1);
    expect(profile.benchmarkVersion).toBe(3);
    expect(Date.parse(profile.startedAt)).toBeGreaterThan(0);
    expect(profile.durationMs).toBeGreaterThan(0);
    expect(profile.cpu.status).toBe('measured');
    checkTimedOrCoarsened(profile.cpu.value.javascript, 'elements/s');
    checkTimedOrCoarsened(profile.cpu.value.wasmScalar, 'elements/s');
    if (profile.capabilities.wasm.simd) {
      checkTimedOrCoarsened(profile.cpu.value.wasmSimd, 'elements/s');
    }
    expect(profile.memory.value.bytes).toBe(2 * 1024 ** 2);
    checkTimedOrCoarsened(profile.memory.value.touch, 'bytes/s');
    if (resources.rootError === null) {
      expect(profile.storage.value.cleanup).toBe('removed');
      checkTimedOrCoarsened(profile.storage.value.writeAndFlush, 'bytes/s');
      checkTimedOrCoarsened(profile.storage.value.warmRead, 'bytes/s');
      const { writeAndFlush, warmRead, fileBytes } = profile.storage.value;
      for (const [rate, limit] of [[writeAndFlush, 24], [warmRead, 512]]) {
        if (rate.status !== 'measured') continue;
        const { quality, passes, warnings, elapsedMs, samples } = rate.value;
        expect(quality).toBe(warnings.length ? 'warning' : 'clean');
        expect(Number.isInteger(passes) && passes >= 1 && passes <= limit).toBe(true);
        expect(elapsedMs).toHaveLength(3);
        expect(samples).toEqual(elapsedMs.filter(ms => ms > 0).map(ms => fileBytes * passes * 1000 / ms));
      }
    } else {
      expect(info.project.name).toBe('webkit');
      expect(profile.storage.status).toBe('unavailable');
      expect(['restricted', 'failed']).toContain(profile.storage.reason);
    }
  }
  // A single short batch can miss every clock tick even on Chromium.
  // Keep a positive measurement requirement across the two native runs.
  if (info.project.name.startsWith('chromium')) {
    for (const [stage, key] of [['cpu', 'javascript'], ['cpu', 'wasmScalar'], ['cpu', 'wasmSimd'],
      ['memory', 'touch'], ['storage', 'writeAndFlush']]) {
      if (key === 'wasmSimd' && !capabilities.wasm.simd) continue;
      expect([first, second].map(p => p[stage].value[key].status), key).toContain('measured');
    }
  }
  if (isSoftware(info)) {
    expect(first.capabilities.webgpu.value.acceleration).toBe('software');
    expect(first.gpu.status).toBe('measured');
    checkSeries(first.gpu.value.queueCopy, 'bytes/s');
    checkSeries(first.gpu.value.fp32, 'elements/s');
  } else if (info.project.name === 'chromium-cpu') {
    expect(['unsupported', 'no-adapter']).toContain(first.gpu.reason);
    expect(first.gpu).toEqual(first.capabilities.webgpu);
  }
  expect(second.gpu).toEqual({ status: 'unavailable', reason: 'disabled' });
  expect(resources.files).toEqual([]);
  expect(resources.workers).toBe(0);
  expect(resources.urls).toBe(0);
  expect(unexpected).toEqual([]);
});

test('reports restricted APIs, CSP and tight caps as partial outcomes', async ({ page }) => {
  await page.goto('/tests/?restrict');
  const output = await page.evaluate(async url => {
    const { profileDevice } = await import(url);
    Object.defineProperty(navigator, 'gpu', { value: undefined });
    Object.defineProperty(navigator.storage, 'estimate', {
      value: () => Promise.reject(new DOMException('Denied', 'SecurityError')),
    });
    Object.defineProperty(navigator.storage, 'getDirectory', {
      value: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')),
    });
    return [
      await profileDevice(),
      await profileDevice({ maxTemporaryBytes: 512 }),
    ];
  }, moduleURL);
  expect(output[0].capabilities.storage.origin.reason).toBe('restricted');
  expect(output[0].gpu.reason).toBe('unsupported');
  expect(output[0].storage.reason).toBe('restricted');
  expect(output[0].cpu.reason).toBe('restricted');
  expect(output[0].memory.reason).toBe('restricted');
  expect(output[1].cpu.reason).toBe('budget-too-small');
  expect(output[1].memory.reason).toBe('budget-too-small');
});

test('cancels a running worker, cleans its URL and recovers', async ({ page }) => {
  await page.goto('/tests/');
  const output = await page.evaluate(async url => {
    const { profileDevice } = await import(url);
    const controller = new AbortController();
    const counts = { created: 0, terminated: 0, revoked: 0 };
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { counts.revoked++; revoke(url); };
    globalThis.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        counts.created++;
        if (counts.created === 1) queueMicrotask(() => controller.abort('caller reason'));
      }
      terminate() { counts.terminated++; super.terminate(); }
    };
    const cancelled = await profileDevice({ signal: controller.signal });
    const after = await profileDevice({ gpu: false, storage: false });
    return { cancelled, after, counts };
  }, moduleURL);
  expect(output.cancelled.status).toBe('cancelled');
  expect(output.cancelled.cpu.reason).toBe('cancelled');
  expect(output.cancelled.memory.reason).toBe('cancelled');
  expect(output.after.memory.status).toBe('measured');
  expect(output.counts).toEqual({ created: 3, terminated: 3, revoked: 3 });
});

test('storage cancellation removes the entry and preserves completed stages', async ({ page }) => {
  await page.goto('/tests/');
  const output = await page.evaluate(async url => {
    const { profileDevice } = await import(url);
    const controller = new AbortController();
    // WebKit can deny OPFS in an ephemeral browser context.
    let root;
    let native = true;
    try {
      root = await navigator.storage.getDirectory();
    } catch {
      native = false;
      const entries = new Set();
      root = {
        async getFileHandle(name) { entries.add(name); return {}; },
        async removeEntry(name) { entries.delete(name); },
        keys: () => entries.keys(),
      };
      Object.defineProperty(navigator.storage, 'getDirectory', { value: async () => root });
    }
    globalThis.Worker = class extends Worker {
      postMessage(job) {
        if (job.kind === 'storage') queueMicrotask(() => controller.abort());
        return super.postMessage(job);
      }
    };
    const profile = await profileDevice({ gpu: false, signal: controller.signal });
    const files = [];
    for await (const name of root.keys()) files.push(name);
    return { profile, files, native };
  }, moduleURL);
  if (!output.native) expect(test.info().project.name).toBe('webkit');
  expect(output.profile.status).toBe('cancelled');
  expect(output.profile.cpu.status).toBe('measured');
  expect(output.profile.storage.reason).toBe('cancelled');
  expect(output.files).toEqual([]);
});

test('detects WASM isolation and respects a stalled browser API deadline', async ({ page }) => {
  await page.goto('/tests/?isolated');
  const output = await page.evaluate(async url => {
    const { detectDevice, profileDevice } = await import(url);
    const capabilities = await detectDevice();
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: () => new Promise(() => {}) } });
    const profile = await profileDevice({ timeBudgetMs: 50 });
    return { capabilities, profile };
  }, moduleURL);
  expect(output.capabilities.crossOriginIsolated).toBe(true);
  expect(output.capabilities.wasm.threads).toBe(true);
  expect(output.profile.status).toBe('deadline');
  expect(output.profile.capabilities.webgpu.reason).toBe('deadline');
  expect(output.profile.durationMs).toBeLessThan(1500);
});

test('monitoring reports timer delay, supports abort, and disconnects observers', async ({ page }) => {
  await page.goto('/tests/');
  const output = await page.evaluate(async url => {
    const { monitorDevice } = await import(url);
    let disconnected = 0;
    let memoryCalls = 0;
    const controller = new AbortController();
    const updates = [];
    globalThis.PressureObserver = class {
      constructor(callback) { this.callback = callback; }
      async observe() { this.callback([{ state: 'fair' }]); }
      disconnect() { disconnected++; }
    };
    performance.measureUserAgentSpecificMemory = async () => ({ bytes: ++memoryCalls * 1024 });
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const stop = monitorDevice(update => {
      updates.push(update);
      if (updates.length === 2) controller.abort();
    }, { intervalMs: 250, signal: controller.signal, pageMemory: true });
    await wait(900);
    stop();
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(300);
    return { disconnected, memoryCalls, updates };
  }, moduleURL);
  expect(output.disconnected).toBe(1);
  expect(output.memoryCalls).toBe(1);
  expect(output.updates).toHaveLength(2);
  expect(output.updates[0].cpuPressure).toEqual({ status: 'reported', value: 'fair' });
  expect(output.updates[0].eventLoopDelayMs.value).toBeGreaterThanOrEqual(0);
  expect(output.updates[1].pageMemoryBytes).toEqual({ status: 'estimated', value: 1024 });
});

test('WebGPU device loss destroys every allocated GPU buffer', async ({ page }, info) => {
  test.skip(!isSoftware(info), 'Requires the explicit WebGPU software project');
  await page.goto('/tests/');
  const output = await page.evaluate(async url => {
    const { profileDevice } = await import(url);
    let destroyedBuffers = 0;
    let deviceDestroyed = 0;
    let allocated = 0;
    const gpu = navigator.gpu;
    const adapter = await gpu.requestAdapter();
    const request = adapter.requestDevice.bind(adapter);
    Object.defineProperty(gpu, 'requestAdapter', { value: async () => adapter });
    Object.defineProperty(adapter, 'requestDevice', { value: async () => {
      const device = await request();
      const create = device.createBuffer.bind(device);
      const destroy = device.destroy.bind(device);
      device.createBuffer = (...args) => {
        allocated++;
        const buffer = create(...args);
        const destroyBuffer = buffer.destroy.bind(buffer);
        buffer.destroy = () => { destroyedBuffers++; destroyBuffer(); };
        return buffer;
      };
      device.destroy = () => { deviceDestroyed++; destroy(); };
      device.createComputePipelineAsync = () => {
        destroy();
        return new Promise(() => {});
      };
      return device;
    } });
    const profile = await profileDevice({ storage: false });
    return { profile, allocated, destroyedBuffers, deviceDestroyed };
  }, moduleURL);
  expect(output.profile.gpu.reason).toBe('device-lost');
  expect(output.allocated).toBe(3);
  expect(output.destroyedBuffers).toBe(3);
  expect(output.deviceDestroyed).toBe(1);
});

test('example runs from a project-relative path and exports a profile', async ({ page }) => {
  await page.goto('/site/');
  await page.getByRole('button', { name: 'Detect capabilities' }).click();
  await expect(page.getByRole('status')).toHaveText('Detection complete');
  await page.getByRole('button', { name: 'Run benchmark' }).click();
  await expect(page.getByRole('status')).toHaveText('Benchmark finished', { timeout: 6000 });
  const result = JSON.parse(await page.locator('#result').innerText());
  expect(result.cpu.status).toBe('measured');
  expect(result.memory.status).toBe('measured');
  const downloadWait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON' }).click();
  const download = await downloadWait;
  expect(download.suggestedFilename()).toBe('device-profile.json');
  const stream = await download.createReadStream();
  let payload = '';
  for await (const chunk of stream) payload += chunk.toString();
  expect(JSON.parse(payload).result).toEqual(result);
});

test('native monitoring gracefully handles unsupported or restricted pressure', async ({ page }) => {
  await page.goto('/tests/');
  const update = await page.evaluate(async url => {
    const { monitorDevice } = await import(url);
    return new Promise(resolve => {
      const stop = monitorDevice(value => {
        stop();
        resolve(value);
      }, { intervalMs: 250 });
    });
  }, moduleURL);
  expect(update.eventLoopDelayMs.status).toBe('measured');
  expect(update.pageMemoryBytes).toEqual({ status: 'unavailable', reason: 'disabled' });
  expect(['unavailable', 'reported']).toContain(update.cpuPressure.status);
});

test('worker clocks preserve usable samples and explain missing rates', async ({ page }) => {
  await page.goto('/tests/');
  const profiles = await page.evaluate(async url => {
    const { profileDevice } = await import(url);
    const create = URL.createObjectURL.bind(URL);
    // Keep real work and validation. Only replace the worker clock.
    async function run(times, step = 0) {
      const clock = `const ticks = ${JSON.stringify(times)};
        let now = 20;
        performance.now = () => ticks.shift() ?? (now += ${step});\n`;
      URL.createObjectURL = blob => create(new Blob([clock, blob], { type: blob.type }));
      return JSON.parse(JSON.stringify(await profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 })));
    }
    // CPU setup, warmup plus confirmation, then three timed batches lasting 0, 2 and 4 ms.
    const mixed = await run([0, 0, 0, 5, 5, 10, 10, 10, 10, 12, 12, 16], 5);
    // A cold 12 ms batch followed by zero ticks must trigger recalibration.
    const cold = await run([0, 0, 0, 12, 12, 12, 12, 17, 17, 22, 22, 27, 27, 32, 32, 37], 5);
    const frozen = await run([]);
    return { mixed, frozen, cold };
  }, moduleURL);
  const missing = { status: 'unavailable', reason: 'timer-resolution' };
  const { mixed, frozen } = profiles;
  expect(mixed.status).toBe('complete');
  const js = mixed.cpu.value.javascript;
  checkSeries(js, 'elements/s');
  expect(js.value.samples).toEqual([32768000, 16384000]);
  expect(js.value.median).toBe(24576000);
  checkSeries(mixed.cpu.value.wasmScalar, 'elements/s');
  if (mixed.capabilities.wasm.simd) checkSeries(mixed.cpu.value.wasmSimd, 'elements/s');
  checkSeries(mixed.memory.value.touch, 'bytes/s');
  expect(profiles.cold.cpu.value.javascript.value.samples).toEqual(Array(3).fill(4096 * 128 * 1000 / 5));
  expect(frozen.status).toBe('complete');
  expect(frozen.cpu.value.javascript).toEqual(missing);
  expect(frozen.cpu.value.wasmScalar).toEqual(missing);
  if (frozen.capabilities.wasm.simd) expect(frozen.cpu.value.wasmSimd).toEqual(missing);
  expect(frozen.memory.value.touch).toEqual(missing);
});

test('rates report dropped ticks, sub-millisecond intervals and outliers', async ({ page }) => {
  await page.goto('/tests/');
  const rates = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const create = URL.createObjectURL.bind(URL);
    const results = [];
    // The setup and warmup ticks fix JS at 16 rounds of 4096 elements.
    for (const ticks of [[10, 10, 10, 20, 20, 20], [10, 10.5, 11, 11.5, 12, 12.5],
      [10, 15, 15, 115, 115, 120], [10, 15, 15, 20, 20, 25]]) {
      const prefix = `const times = ${JSON.stringify([0, 0, 0, 5, 5, 10, ...ticks])};
        let now = 120; performance.now = () => times.shift() ?? (now += 5);\n`;
      URL.createObjectURL = blob => create(new Blob([prefix, blob], { type: blob.type }));
      const p = await profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 });
      results.push(p.cpu.value.javascript.value);
    }
    return results;
  });
  expect(rates[0].samples).toEqual([6553600]);
  expect(rates[0].warnings).toEqual(['incomplete']);
  expect(rates[1].warnings).toEqual(['short-interval']);
  expect(rates[2].warnings).toEqual(['high-spread']);
  expect(rates[2].median).toBe(13107200);
  expect(rates[3].warnings).toEqual([]);
});
