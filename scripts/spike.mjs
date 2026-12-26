import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';
const browser = await chromium.launch({ args: ['--disable-webgpu'] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('http://localhost/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const source = path === '/dist/index.js' || path === '/tests/spike.mjs';
    await route.fulfill(source ? { contentType: 'text/javascript', body: await readFile('.' + path) }
      : { contentType: 'text/html', body: '<!doctype html>' });
  });
  await page.goto('http://localhost/');
  const report = await page.evaluate(async () => {
    const { spike } = await import('/tests/spike.mjs');
    return spike([1, 100, 1000, 5000, 10, 5000, 1]);
  });
  assert.deepEqual(errors, []);
  console.log(report);
  await mkdir('reports', { recursive: true });
  await writeFile('reports/spike.json', JSON.stringify(report) + '\n');
} finally { await browser.close(); }
