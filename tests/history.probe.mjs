import { test, expect } from '@playwright/test';

test('a real history cache restore resumes one monitor and allows a new profile', async ({ page }) => {
  await page.goto('/tests/?first');
  await page.evaluate(async () => {
    const { monitorDevice } = await import('/dist/index.js');
    window.historyUpdates = 0;
    window.stopMonitoring = monitorDevice(() => window.historyUpdates++, { intervalMs: 250 });
    window.addEventListener('pagehide', () => { window.atHide = window.historyUpdates; });
    window.addEventListener('pageshow', event => {
      window.restored = event.persisted;
      window.atShow = window.historyUpdates;
    });
  });
  await page.waitForFunction(() => window.historyUpdates > 0);
  await page.goto('/tests/?second');
  await page.waitForTimeout(650);
  await page.goBack({ waitUntil: 'commit' });
  await page.waitForFunction(() => window.restored === true && window.historyUpdates > window.atShow);
  const state = await page.evaluate(async () => {
    window.stopMonitoring();
    const stopped = window.historyUpdates;
    const { profileDevice } = await import('/dist/index.js');
    const p = await profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 });
    await new Promise(resolve => setTimeout(resolve, 300));
    return { before: window.atHide, after: window.atShow, late: window.historyUpdates - stopped,
      status: p.status, cpu: p.cpu.status };
  });
  expect(state.after).toBe(state.before);
  expect(state.late).toBe(0);
  expect(state.status).toBe('complete');
  expect(state.cpu).toBe('measured');
});

test('native OPFS quota exhaustion releases files and recovers after quota reset', async ({ page }) => {
  await page.goto('/tests/');
  const session = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  const run = () => page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    const p = await profileDevice({ gpu: false, timeBudgetMs: 12000 });
    const files = await Array.fromAsync((await navigator.storage.getDirectory()).keys());
    return { status: p.status, storage: p.storage, files };
  });
  await session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1024 });
  try {
    expect(await run()).toEqual({
      status: 'complete', storage: { status: 'unavailable', reason: 'restricted' }, files: [],
    });
  } finally {
    await session.send('Storage.overrideQuotaForOrigin', { origin });
  }
  const recovered = await run();
  expect(recovered.storage.value.cleanup).toBe('removed');
  expect(recovered.files).toEqual([]);
});
