import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.mjs',
  fullyParallel: false,
  workers: 1,
  timeout: 20000,
  use: { baseURL: 'http://127.0.0.1:4173' },
  webServer: {
    command: 'npm run build:example && node scripts/serve.mjs . 4173',
    url: 'http://127.0.0.1:4173/tests/',
  },
  projects: [
    { name: 'chromium-cpu', use: { browserName: 'chromium', launchOptions: { args: ['--disable-webgpu'] } } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
    {
      name: 'chromium-swiftshader',
      use: {
        browserName: 'chromium',
        channel: 'chromium',
        launchOptions: { args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader'] },
      },
    },
  ],
});
