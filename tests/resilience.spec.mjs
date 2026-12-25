import { test, expect } from '@playwright/test';

test('seeded public API fuzzing isolates broken browser features', async ({ page }) => {
  const count = Number(process.env.FUZZ_CASES ?? 80);
  const seed = Number(process.env.FUZZ_SEED ?? 1701);
  expect(Number.isInteger(count) && count > 0 && Number.isSafeInteger(seed)).toBe(true);
  test.setTimeout(120000);
  await page.goto('/tests/');
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const result = await page.evaluate(async ({ count, seed }) => {
    const { profileDevice } = await import('/dist/index.js');
    let state = seed;
    const pick = values => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return values[Math.floor(state / 2 ** 32 * values.length)];
    };
    const values = [undefined, null, false, '0', {}, [], Symbol(), 1n, NaN, -Infinity, Infinity,
      -1, 0, 0.1, 1, 1023, 1024, 65536, Number.MAX_VALUE];
    const faults = [[navigator, 'hardwareConcurrency'], [navigator, 'deviceMemory'],
      [navigator, 'gpu'], [navigator, 'storage'], [performance, 'measureUserAgentSpecificMemory'],
      [globalThis, 'WebAssembly'], [globalThis, 'Worker']];
    const failures = {};
    const record = (key, i) => { failures[key] ??= i; };
    for (let i = 0; i < count; i++) {
      const [object, key] = pick(faults);
      const old = Object.getOwnPropertyDescriptor(object, key);
      const value = pick(values);
      const denied = pick([true, false]);
      Object.defineProperty(object, key, { configurable: true, get() {
        if (denied) throw new DOMException('Denied', 'SecurityError');
        return value;
      } });
      try {
        const profile = await profileDevice({ maxTemporaryBytes: 0, timeBudgetMs: pick(values),
          mode: pick(values), onProgress() { throw Error('consumer'); } });
        const json = JSON.stringify(profile, (_, v) => {
          if (typeof v === 'number' && !Number.isFinite(v)) throw Error('non-finite');
          return v;
        });
        if (!json || !(profile.timeBudgetMs >= 1 && profile.timeBudgetMs <= 15000) ||
            profile.maxTemporaryBytes !== 0 || !['deadline', 'complete'].includes(profile.status)) {
          record(key + ':bounds', i);
        }
        if (denied && key === 'hardwareConcurrency' && profile.capabilities.logicalProcessors.reason !== 'restricted') {
          record(key + ':reason', i);
        }
      } catch (e) {
        record(key + ':' + e.name, i);
      } finally {
        if (old) Object.defineProperty(object, key, old);
        else delete object[key];
      }
    }
    const after = await profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 });
    return { failures, after: after.memory.status };
  }, { count, seed });
  expect(result.failures, 'first failing indices for seed ' + seed).toEqual({});
  expect(result.after).toBe('measured');
  expect(errors).toEqual([]);
});

test('invalid arguments fail before observers or listeners are allocated', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice, monitorDevice } = await import('/dist/index.js');
    let subscriptions = 0;
    globalThis.PressureObserver = class {
      observe() { subscriptions++; }
      disconnect() {}
    };
    const failures = [];
    const fakeSignal = { aborted: false, addEventListener() {}, removeEventListener() {} };
    for (const bad of [null, 42, true, 'bad', [], { signal: fakeSignal }, { signal: {} }]) {
      try { await profileDevice(bad); failures.push('profile'); }
      catch (e) { if (!(e instanceof TypeError)) failures.push(e.name); }
      try { monitorDevice(() => {}, bad)(); failures.push('monitor'); }
      catch (e) { if (!(e instanceof TypeError)) failures.push(e.name); }
    }
    for (const bad of [{ gpu: 'false' }, { storage: 0 }, { onProgress: true }]) {
      try { await profileDevice({ ...bad, maxTemporaryBytes: 0 }); failures.push('profile option'); }
      catch (e) { if (!(e instanceof TypeError)) failures.push(e.name); }
    }
    for (const bad of [{ pageMemory: 'false' }, { onError: 1 }]) {
      try { monitorDevice(() => {}, bad)(); failures.push('monitor option'); }
      catch (e) { if (!(e instanceof TypeError)) failures.push(e.name); }
    }
    try { monitorDevice(null)(); failures.push('callback'); }
    catch (e) { if (!(e instanceof TypeError)) failures.push(e.name); }
    return { failures, subscriptions };
  });
  expect(result).toEqual({ failures: [], subscriptions: 0 });
});

test('a silently terminated worker expires and the next profile restarts', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    // Keep slow native detection out of the deliberate worker deadline.
    Object.defineProperty(navigator, 'gpu', { value: undefined });
    Object.defineProperty(navigator, 'storage', { value: undefined });
    const Native = Worker;
    let killed = 0;
    let revoked = 0;
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { revoked++; revoke(url); };
    globalThis.Worker = class extends Native {
      postMessage(job) { super.postMessage(job); super.terminate(); killed++; }
    };
    const profile = await profileDevice({ timeBudgetMs: 500, gpu: false, storage: false });
    globalThis.Worker = Native;
    URL.revokeObjectURL = revoke;
    const after = await profileDevice({ timeBudgetMs: 12000, gpu: false, storage: false });
    return { killed, revoked, status: profile.status, cpu: profile.cpu.reason, after: after.cpu.status };
  });
  expect(result).toEqual({ killed: 1, revoked: 1, status: 'deadline', cpu: 'deadline', after: 'measured' });
});

test('closing a page during CPU dispatch allows a fresh page to profile', async ({ page, context }) => {
  await page.goto('/tests/');
  const dispatch = page.waitForEvent('worker');
  await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    void profileDevice({ mode: 'extended', gpu: false, storage: false });
  });
  const worker = await dispatch;
  const closed = new Promise(resolve => worker.once('close', resolve));
  await page.close();
  await closed;
  const fresh = await context.newPage();
  await fresh.goto('/tests/');
  const result = await fresh.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const p = await profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 });
    return [p.status, p.cpu.status, p.memory.status];
  });
  expect(result).toEqual(['complete', 'measured', 'measured']);
});

test('denied pressure API and failed observer teardown do not break monitoring', async ({ page }) => {
  await page.goto('/tests/');
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const result = await page.evaluate(async () => {
    const { monitorDevice } = await import('/dist/index.js');
    const denied = () => { throw new DOMException('Denied', 'SecurityError'); };
    const results = [];
    for (const get of [denied, () => class {
      observe() { return Promise.reject(new DOMException('Denied', 'SecurityError')); }
      disconnect() { throw new Error('Already disconnected'); }
    }]) {
      Object.defineProperty(globalThis, 'PressureObserver', { configurable: true, get });
      await new Promise(resolve => {
        const stop = monitorDevice(update => {
          results.push(update.cpuPressure.reason);
          stop();
          resolve();
        }, { intervalMs: 250 });
      });
    }
    return results;
  });
  expect(result).toEqual(['restricted', 'restricted']);
  expect(errors).toEqual([]);
});
