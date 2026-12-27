import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('laptop report separates user claims, raw observations and clean rates', async ({page}, info) => {
  test.setTimeout(90000);
  await page.goto('/site/laptop.html');
  await page.selectOption('#diagnostic', 'hardware');
  await page.click('#start');
  await expect(page.locator('#save')).toBeEnabled({timeout: 75000});
  const download = page.waitForEvent('download');
  await page.click('#save');
  const file = await download;
  const report = JSON.parse(await readFile(await file.path(), 'utf8'));
  expect(report.status).toBe('complete');
  expect(file.suggestedFilename()).toContain(report.revision.slice(0,7));
  expect(report.userReported.webgpu).toBe('hardware');
  expect(report.userAgent).toBeUndefined();
  expect(report.warmup.status).toBe('complete');
  expect(report.profiles).toHaveLength(3);
  await expect(page.locator('#diagnostics')).toContainText('Cache lezen');
  for (const key of ['warmRead', 'writeAndFlush']) {
    const summary = report.summary[key];
    const clean = report.profiles.filter(p => p.storage.value?.[key].value?.quality === 'clean');
    expect(summary.usable).toBe(clean.length);
    expect(summary.usable + Object.values(summary.excluded).reduce((a,b) => a+b, 0)).toBe(3);
    if (!clean.length) expect(summary.median).toBeNull();
  }
  const clean = report.profiles.map(p => p.cpu.value?.javascript)
    .filter(r => r?.status === 'measured' && !r.value.warnings?.length)
    .map(r => r.value.median).sort((a,b) => a-b);
  expect(report.summary.javascript.usable).toBe(clean.length);
  expect(report.summary.javascript.median).toBe(clean.length === 2 ? (clean[0]+clean[1])/2 : clean[Math.floor(clean.length/2)] ?? null);
  if (info.project.name === 'chromium-cpu') {
    expect(report.summary.fp32.median).toBeNull();
    expect(report.profiles.every(p => p.gpu.status === 'unavailable')).toBe(true);
  }
  if (info.project.name === 'chromium-swiftshader') {
    expect(report.profiles.every(p => p.capabilities.webgpu.value?.acceleration === 'software')).toBe(true);
    await expect(page.locator('#adapter')).toContainText('softwarematig');
  }
});

test('laptop stress allows stopping and exporting a partial report', async ({page}) => {
  await page.setViewportSize({width: 360, height: 720});
  await page.goto('/site/laptop.html');
  await page.selectOption('#rounds', '30');
  await page.check('#browser');
  await page.click('#start');
  await page.click('#stop');
  await expect(page.locator('#save')).toBeEnabled();
  const report = JSON.parse(await page.locator('#preview').textContent());
  expect(report.status).toBe('cancelled');
  expect(report.profiles.length).toBeLessThan(30);
  expect(report.userAgent).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
