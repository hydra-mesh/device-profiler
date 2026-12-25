import { chromium, firefox, webkit } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const bundle = await readFile('dist/index.js');

/** Give each disposable process a fresh origin with only the built module. */
async function openPage(browser) {
  const page = await browser.newPage();
  await page.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
    ? route.fulfill({ contentType: 'text/javascript', body: bundle })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('http://localhost/');
  return page;
}

for (const engine of [chromium, firefox, webkit]) {
  const server = await engine.launchServer();
  try {
    const browser = await engine.connect(server.wsEndpoint());
    const page = await openPage(browser);
    const disconnected = new Promise(resolve => browser.once('disconnected', resolve));
    const started = page.waitForEvent('worker', { timeout: 10000 });
    const pending = page.evaluate(async () => {
      const { profileDevice } = await import('/index.js');
      return profileDevice({ mode: 'extended', gpu: false, storage: false });
    });
    const interrupted = assert.rejects(pending, /closed|disconnect|destroyed/i);
    await started;
    // Terminate only this test's Playwright server and its temporary browser.
    await server.kill();
    await Promise.all([interrupted, disconnected]);
    assert.equal(browser.isConnected(), false);
  } finally {
    await server.close();
  }

  const fresh = await engine.launch();
  try {
    const page = await openPage(fresh);
    const profile = await page.evaluate(async () => {
      const { profileDevice } = await import('/index.js');
      return profileDevice({ gpu: false, storage: false, timeBudgetMs: 12000 });
    });
    assert.equal(profile.status, 'complete');
    assert.equal(profile.cpu.status, 'measured');
    assert.equal(profile.memory.status, 'measured');
    console.log(engine.name(), fresh.version(), 'disconnected during profiling and restarted');
  } finally {
    await fresh.close();
  }
}
