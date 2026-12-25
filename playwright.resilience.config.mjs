import base from './playwright.config.mjs';

// Opt-in variants keep the standard CI matrix independent of local browser installs.
export default {
  ...base,
  testMatch: '**/resilience.spec.mjs',
  projects: [
    { name: 'jitless', use: { browserName: 'chromium', launchOptions: { args: ['--js-flags=--jitless'] } } },
    { name: 'resist-fingerprinting', use: { browserName: 'firefox',
      launchOptions: { firefoxUserPrefs: { 'privacy.resistFingerprinting': true } } } },
    ...(process.env.CHROMIUM_PATH ? [{ name: 'system-chromium', use: {
      browserName: 'chromium', launchOptions: { executablePath: process.env.CHROMIUM_PATH },
    } }] : []),
  ],
};
