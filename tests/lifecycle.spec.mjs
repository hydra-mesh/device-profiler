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
    return { creation: creation.storage, worker: worker.storage, before, removals };
  });
  expect(result.creation).toEqual({ status: 'unavailable', reason: 'restricted' });
  expect(result.before).toBe(0);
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
    return { before, created, removed, status: profile.status };
  });
  expect(result.status).toBe('cancelled');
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
