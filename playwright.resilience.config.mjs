import base from './playwright.config.mjs';

// Opt-in variants keep the standard CI matrix independent of local browser installs.
export default {
  ...base,
  testMatch: '**/resilience.spec.mjs',
  projects: [
    { name: 'history-cache', testMatch: '**/history.probe.mjs', use: { browserName: 'chromium',
      channel: 'chromium', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } } },
    { name: 'jitless', use: { browserName: 'chromium', launchOptions: { args: ['--js-flags=--jitless'] } } },
    { name: 'resist-fingerprinting', use: { browserName: 'firefox',
      launchOptions: { firefoxUserPrefs: { 'privacy.resistFingerprinting': true } } } },
    ...(process.env.CHROMIUM_PATH ? [{ name: 'system-chromium', use: {
      browserName: 'chromium', launchOptions: { executablePath: process.env.CHROMIUM_PATH },
    } }] : []),
  ],
};
