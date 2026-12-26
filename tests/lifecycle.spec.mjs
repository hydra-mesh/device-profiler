import { test, expect } from '@playwright/test';

test('abort during worker construction prevents dispatch and releases the queue', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const controller = new AbortController();
    const events = [];
    const NativeWorker = Worker;
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { events.push('revoke'); revoke(url); };
    globalThis.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        controller.abort();
      }
      postMessage(job) { events.push(job.kind); super.postMessage(job); }
      terminate() { events.push('terminate'); super.terminate(); }
    };
    const cancelled = await profileDevice({ signal: controller.signal });
    globalThis.Worker = NativeWorker;
    URL.revokeObjectURL = revoke;
    const after = await profileDevice({ gpu: false, storage: false });
    return { events, cpu: cancelled.cpu, after: after.memory.status };
  });
  expect(result.events).toEqual(['terminate', 'revoke']);
  expect(result.cpu).toEqual({ status: 'unavailable', reason: 'cancelled' });
  expect(result.after).toBe('measured');
});

test('queued cancellation starts no workers and emits no stale progress', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const options = { gpu: false, storage: false };
    const events = [];
    const active = new AbortController();
    const queued = new AbortController();
    const NativeWorker = Worker;
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    globalThis.Worker = class extends NativeWorker {
      postMessage(job) { events.push(job.kind); started(); }
    };
    const first = profileDevice({ ...options, signal: active.signal });
    await ready;
    const pending = { ...options, signal: queued.signal, onProgress: stage => events.push(stage) };
    const second = profileDevice(pending);
    await new Promise(resolve => setTimeout(resolve, 20));
    queued.abort();
    const cancelled = await second;
    const preAborted = await profileDevice(pending);
    active.abort();
    await first;
    globalThis.Worker = NativeWorker;
    const after = await profileDevice(options);
    return { events, statuses: [cancelled.status, preAborted.status, after.status] };
  });
  expect(result.events).toEqual(['cpu', 'detect']);
  expect(result.statuses).toEqual(['cancelled', 'cancelled', 'complete']);
});

test('failed OPFS creation and failed worker never become measured during cleanup', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    let removals = 0;
    let denyCreation = true;
    const root = {
      async getFileHandle() {
        if (denyCreation) throw new DOMException('Denied', 'NotAllowedError');
        return { uncloneable() {} };
      },
      async removeEntry() { removals++; throw new DOMException('Denied', 'NotAllowedError'); },
    };
    Object.defineProperty(navigator.storage, 'getDirectory', { value: async () => root });
    const creation = await profileDevice({ gpu: false });
    const before = removals;
    denyCreation = false;
    const worker = await profileDevice({ gpu: false });
    return { creation: creation.storage, worker: worker.storage, before, removals, failed: worker.storageCleanup, denied: creation.storageCleanup };
  });
  expect(result.creation).toEqual({ status: 'unavailable', reason: 'restricted' });
  expect(result.before).toBe(0);
  expect(result.failed).toBe('failed');
  expect(result.denied).toBe('not-needed');
  expect(result.worker).toEqual({ status: 'unavailable', reason: 'failed' });
  expect(result.removals).toBeGreaterThan(0);
});

test('late OPFS creation is removed once after cancellation', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const controller = new AbortController();
    const removed = [];
    let created, finish;
    const root = {
      getFileHandle(name) {
        created = name;
        controller.abort();
        return new Promise(resolve => { finish = resolve; });
      },
      async removeEntry(name) { removed.push(name); },
    };
    Object.defineProperty(navigator.storage, 'getDirectory', { value: async () => root });
    const profile = await profileDevice({ gpu: false, signal: controller.signal });
    const before = removed.length;
    finish({});
    await new Promise(resolve => setTimeout(resolve, 0));
    return { before, created, removed, status: profile.status, cleanup: profile.storageCleanup };
  });
  expect(result.status).toBe('cancelled');
  expect(result.cleanup).toBe('pending');
  expect(result.before).toBe(0);
  expect(result.removed).toEqual([result.created]);
});

test('abort during worker result delivery releases the worker and URL once', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const controller = new AbortController();
    const revoke = URL.revokeObjectURL.bind(URL);
    let terminated = 0, revoked = 0;
    URL.revokeObjectURL = url => { revoked++; revoke(url); };
    globalThis.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', () => controller.abort(), { once: true });
      }
      terminate() { terminated++; super.terminate(); }
    };
    const p = await profileDevice({ signal: controller.signal, gpu: false, storage: false, timeBudgetMs: 12000 });
    return { status: p.status, cpu: p.cpu.reason, terminated, revoked };
  });
  expect(result).toEqual({ status: 'cancelled', cpu: 'cancelled', terminated: 1, revoked: 1 });
});

test('independent bundled copies share the same benchmark queue', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const copies = await Promise.all([import('/dist/index.js?a'), import('/dist/index.js?b')]);
    let peak = 0, active = 0;
    window.Worker = class extends Worker {
      constructor(...args) { super(...args); peak = Math.max(peak, ++active); }
      terminate() { active--; super.terminate(); }
    };
    const profiles = await Promise.all(copies.map(api =>
      api.profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 })));
    return { peak, active, cpu: profiles.map(p => p.cpu.status) };
  });
  expect(result).toEqual({ peak: 1, active: 0, cpu: ['measured', 'measured'] });
});

test('aborting storage preserves a separate failed cleanup status', async ({ page }) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const controller = new AbortController();
    let attempts = 0;
    Object.defineProperty(navigator.storage, 'getDirectory', { value: async () => ({
      async getFileHandle() { return {}; },
      async removeEntry() { attempts++; throw new DOMException('Denied', 'NotAllowedError'); },
    }) });
    window.Worker = class extends Worker {
      postMessage(job) {
        if (job.kind === 'storage') controller.abort();
        else super.postMessage(job);
      }
    };
    const p = await profileDevice({ gpu: false, signal: controller.signal, timeBudgetMs: 12000 });
    return [p.status, p.storage.reason, p.storageCleanup, attempts];
  });
  expect(result).toEqual(['cancelled', 'cancelled', 'failed', 4]);
});

test('same-origin tabs queue heavy stages and can abort or expire while waiting', async ({ context, page }) => {
  const other = await context.newPage();
  await Promise.all([page.goto('/tests/'), other.goto('/tests/')]);
  await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    window.ready = Promise.withResolvers();
    window.controller = new AbortController();
    window.Worker = class extends Worker { postMessage() { window.ready.resolve(); } };
    window.blocker = profileDevice({ signal: controller.signal, timeBudgetMs: 15000 });
    await ready.promise;
  });
  const result = await other.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const events = [];
    const onProgress = name => events.push(name);
    const expired = await profileDevice({ timeBudgetMs: 250, onProgress });
    const ctrl = new AbortController();
    const waiting = profileDevice({ signal: ctrl.signal, onProgress });
    setTimeout(() => ctrl.abort(), 150);
    return [expired.status, (await waiting).status, events];
  });
  expect(result).toEqual(['deadline', 'cancelled', ['detect', 'detect']]);
  await page.evaluate(async () => { controller.abort(); await blocker; });
  expect(await other.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    return (await profileDevice({ gpu: false, storage: false })).cpu.status;
  })).toBe('measured');
});

test('denied web locks fall back to the local queue', async ({ page }) => {
  await page.goto('/tests/');
  expect(await page.evaluate(async () => {
    Object.defineProperty(navigator, 'locks', { get() { throw new DOMException('Denied', 'SecurityError'); } });
    const { profileDevice } = await import('/dist/index.js');
    return (await profileDevice({ storage: false, gpu: false })).cpu.status;
  })).toBe('measured');
});

test('slow OPFS deletion stays single-flight and waits for confirmation', async ({page}) => {
  await page.goto('/tests/');
  const result = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    let attempts = 0;
    let active = 0;
    let peak = 0;
    Object.defineProperty(navigator.storage, 'getDirectory', { value: async () => ({
      async getFileHandle() { return { uncloneable() {} }; },
      async removeEntry() {
        attempts++;
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setTimeout(resolve, 500));
        active--;
      },
    }) });
    const p = await profileDevice({ gpu: false, timeBudgetMs: 12000 });
    return { attempts, active, peak, cleanup: p.storageCleanup, storage: p.storage.status };
  });
  expect(result).toEqual({ attempts: 1, active: 0, peak: 1, cleanup: 'removed', storage: 'unavailable' });
});
