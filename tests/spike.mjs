/** Alternate bundle copies and cancel a burst behind a real active worker, then check recovery. */
export async function spike(sizes) {
  const copies = await Promise.all([import('/dist/index.js?a'), import('/dist/index.js?b')]);
  const options = { gpu: false, storage: false, timeBudgetMs: 15000 };
  let active = 0, peak = 0, created = 0, urls = 0;
  const Native = Worker, create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  const check = (condition, label) => { if (!condition) throw Error(label); };
  URL.createObjectURL = blob => { urls++; return create.call(URL, blob); };
  URL.revokeObjectURL = url => { urls--; revoke.call(URL, url); };
  window.Worker = class extends Native {
    constructor(...args) { super(...args); created++; peak = Math.max(peak, ++active); }
    terminate() { active--; super.terminate(); }
  };
  const bursts = [];
  try {
    for (const size of sizes) {
      const start = performance.now();
      const controller = new AbortController();
      let burst;
      const original = window.Worker;
      // Launch contenders while the first worker exists, before its first response.
      window.Worker = class extends original {
        postMessage(job) {
          super.postMessage(job);
          if (burst) return;
          burst = Array.from({ length: size }, (_, i) =>
            copies[i % 2].profileDevice({ ...options, signal: controller.signal, maxTemporaryBytes: 1024 }));
          controller.abort();
        }
      };
      const first = await copies[0].profileDevice(options);
      window.Worker = original;
      check(first.cpu.status === 'measured' && burst, 'initial dispatch ' + JSON.stringify(first.cpu));
      const cancelled = await Promise.all(burst);
      check(cancelled.every(p => p.status === 'cancelled' && p.cpu.reason === 'cancelled'), 'lost cancellation');
      const recovery = await copies[1].profileDevice(options);
      check(recovery.status === 'complete' && recovery.cpu.status === 'measured' &&
        recovery.memory.status === 'measured', 'recovery ' + JSON.stringify(recovery.cpu));
      check(peak === 1 && active === 0 && urls === 0, 'resource imbalance');
      bursts.push({ size, ms: Math.round(performance.now() - start) });
    }
    return { bursts, peak, active, created, urls, browser: navigator.userAgent };
  } finally {
    window.Worker = Native;
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
  }
}
