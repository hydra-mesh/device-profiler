import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';
import config from '../playwright.config.mjs';

const bundle = await readFile('dist/index.js');
const software = config.projects.find(p => p.name === 'chromium-swiftshader').use.launchOptions;
const reports = [];
for (const mode of process.platform === 'linux' ? ['default', 'swiftshader'] : ['default']) {
  const browser = await chromium.launch({ channel: 'chromium', ...(mode === 'default' ? {} : software) });
  try {
    const page = await browser.newPage();
    await page.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
      ? route.fulfill({ contentType: 'text/javascript', body: bundle })
      : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto('http://localhost/');
    const probe = await page.evaluate(async () => {
      const { profileDevice } = await import('/index.js');
      const p = await profileDevice({ storage: false, timeBudgetMs: 15000 });
      return { status: p.status, adapter: p.capabilities.webgpu, gpu: p.gpu };
    });
    const report = { platform: process.platform, arch: process.arch, mode, browser: browser.version(), ...probe };
    reports.push(report);
    console.log('GPU_CHECK', JSON.stringify(report));
    assert.equal(probe.status, 'complete');
    if (mode === 'swiftshader') {
      assert.equal(probe.adapter.value?.acceleration, 'software');
      assert.equal(probe.gpu.status, 'measured');
    }
    if (probe.adapter.status === 'unavailable') assert.equal(probe.gpu.status, 'unavailable');
    if (probe.gpu.status === 'measured') {
      for (const rate of [probe.gpu.value.queueCopy, probe.gpu.value.fp32]) {
        if (rate.status === 'unavailable') assert.equal(rate.reason, 'timer-resolution');
        else assert(Number.isFinite(rate.value.median) && rate.value.median > 0);
      }
    }
  } finally { await browser.close(); }
}
await mkdir('reports', { recursive: true });
await writeFile('reports/gpu.json', JSON.stringify(reports, null, 2));
