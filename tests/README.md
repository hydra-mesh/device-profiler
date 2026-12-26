# Verification and recovery

Run `npm ci`, `npx playwright install --with-deps chromium firefox webkit` on Linux
(omit `--with-deps` on Windows and macOS), then `npm test`. The build runs strict
TypeScript with unused-symbol checks. There is no separate lint command.
The package test installs the tarball in temporary JS and TS projects, runs both
in Node and loads the installed ES module via an import map in Chromium.
Set `DEVICE_PROFILER_GIT_SPEC` to a pinned Git install URL to check a remote revision.

## What should fail a build?

| Input | Required public result or observable effect |
| --- | --- |
| Two quick profiles in one page | Valid JSON, positive finite rates with consistent units and summaries, no active workers, URLs or files |
| Clock with 0, 2 and 4 ms samples | Only two positive rates survive, with their exact median |
| Frozen worker clock | Completed stage, nested rates unavailable with reason `timer-resolution` |
| Denied storage, absent quota usage, real zero usage | Preserve unrelated results, distinguish unavailable from an estimated zero |
| Missing WebGPU, null adapter, invalid limits | Explain the missing observation and request no device |
| Aborted queue, worker construction and late file creation | No stale progress or dispatch, release owned resources and allow restart |
| GPU setup cancellation or device loss | No further writes, destroy acquired buffers and even a late device |
| Missing page-memory sample | Replace any stale estimate, stop callbacks on abort |

The Test workflow runs on pushes and pull requests. Linux runs all four projects.
Windows and macOS run Chromium CPU, Firefox and WebKit. Each command has its own
exit check so a successful package test cannot mask a failed browser test in PowerShell.
The native device-loss test runs only on SwiftShader. The separate cancellation test
uses a fake device on every engine.

## Why the clock tests exist

On [main b9a518a](https://github.com/hydra-mesh/device-profiler/actions/runs/51836052398)
Windows and Ubuntu passed. GitHub never assigned a macOS runner. There was no
failed assertion in that run. The previous [Linux failure](https://github.com/hydra-mesh/device-profiler/actions/runs/51835553112/job/160254079627)
on a5a76f3 was WebKit's repeated-profile test at line 70. It required a measured
SIMD rate. The log showed unavailable but omitted the reason.

On that revision the native WebKit test passed locally. Holding the worker clock
constant from the second WebAssembly instantiation reproduced the assertion with
`timer-resolution`. With zero elapsed time all three quotients are non-finite.
The profiler correctly excludes them. The original assertion assumed every batch
spanned a clock tick. Main already handled this for Firefox and WebKit. Chromium
also returned this reason during repeated runs. We check the exact reason for each
miss, require positive results across both native Chromium profiles and exercise
both clock paths deterministically in every engine. No workload or schema changed.

Run `npm run test:browser -- --project webkit -g 'worker clocks|produces validated'`
to check both paths. The controlled clock changes only worker timestamps.
The native SwiftShader test still requires both real queue and compute rates.

## Repeated cancellation

Run `node scripts/soak.mjs 100` after building. An optional second argument selects
another built index.js. Run one bundle at a time. The script prints JSON to stdout.
It warms up once, then alternates a microtask abort immediately after CPU dispatch
with a full quick profile on the same page. Chromium has WebGPU disabled. Each
restart must finish with OPFS cleanup. Counts track Worker construction/termination
and URL creation/revocation, plus directory entries, not process RSS or garbage collection.
Percentiles use nearest ranks of completed profile durations. Total time also includes
cancellations and file checks, excluding warmup.

Debian 13 x86-64, AMD EPYC 9V74, four CPU quota, Node 24.22.3, Playwright 1.66.1,
Chromium 161.0.8219.4. One sequential trial per build with 100 pairs each.

| Bundle | Total | p50 | p95 | Missing JS / memory rates | Workers created / peak / remaining | Remaining URLs / files |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Git install b9a518a | 34.13 s | 306.4 ms | 548.2 ms | 0 / 0 | 403 / 1 / 0 | 0 / 0 |
| Reviewed build | 28.99 s | 270.4 ms | 421.0 ms | 1 / 0 | 403 / 1 / 0 | 0 / 0 |

These are recovery checks. Run-to-run variation precludes a speedup claim.
The WebGPU cancellation mock went from two writes after abort to zero.
Worker construction cancellation went from dispatching CPU work to zero dispatches.

## Hardware checks

Local Playwright used Chromium 161.0.8219.4 with WebGPU disabled and separately
with **SwiftShader software rendering**, Firefox 162.0.1 and WebKit 27.2.
This VM exposed no GPU device. No physical GPU or shipping Safari was measured.
For those checks run `npm run build:example && npm run serve:example` on the target
machine. Open http://127.0.0.1:3000 in Safari or a hardware-enabled browser, run twice
in a visible tab and export each JSON. Also cancel a run and restart. Expect completed
profiles after restart and explicit reasons for unsupported features. On WebGPU hardware,
verify both positive rates and compare the adapter against browser GPU diagnostics.
An unknown acceleration field alone cannot establish hardware execution.

## Fault injection and browser restart

After the installation steps above, run these from the repository root in a POSIX shell.

```sh
FUZZ_SEED=1701 FUZZ_CASES=1000 npx playwright test resilience
FUZZ_SEED=1701 FUZZ_CASES=1000 CHROMIUM_PATH=/usr/bin/chromium npx playwright test -c playwright.resilience.config.mjs
node scripts/browser-restart.mjs
```

Omit `CHROMIUM_PATH` to skip the separately installed browser. The opt-in config
also runs Chromium with V8 JIT disabled and Firefox with resistFingerprinting enabled.
The standard suite runs 80 cases per project. Increase the count or change the seed
for a longer sweep. Failure output gives the first index per error class. Repeat
with the same seed and at least that index plus one cases.

- The generator replaces one optional browser property at a time with an unexpected
  value or a getter throwing SecurityError. It varies budgets and mode, throws in
  the progress callback and checks bounds, serialization and recovery. Zero temporary
  bytes keep this loop focused on detection. A real CPU and memory run follows.
- Separate cases require TypeError for malformed arguments before subscriptions,
  continued monitoring when pressure access fails, and a deadline after silent
  worker termination. Closing a tab must close its worker and allow a fresh profile.
- The standalone restart script kills only the disposable Playwright processes
  it launches. The external caller must see disconnection during a profile.
  A new process must complete CPU and memory work. No JavaScript exception can
  be delivered to an already destroyed page. This test uses fresh browser data
  and does not check disk persistence across a crash.

On Debian 13, seed 1701 initially exposed six exception classes by API and error
name in 80 Chromium cases on 10f9bec. Denied logical CPU, device memory, worker,
page-memory or WASM access and malformed WASM could reject the whole profile.
Invalid arguments also started seven observer subscriptions in the original
argument corpus. The repaired checks require zero subscriptions. Browser restart
was verified on Chromium 161.0.8219.4, Firefox 162.0.1 and Playwright WebKit 27.2.

After repair, all 35 resilience checks passed on Linux with 1,000 generated
profiles per configuration (7,000 total, seed 1701). The four standard projects
were joined by JIT-disabled Chromium, Firefox with resistFingerprinting and
Debian Chromium 156.0.8078.79. These are fault tests, not GPU benchmarks.

## Page transitions, native restrictions and early device loss

Run `npx playwright test transitions` in the standard four projects. Run
`npx playwright test -c playwright.resilience.config.mjs --project history-cache`
for the two Chromium checks that need a full browser with the back/forward cache
enabled or the DevTools quota override. These also run in the Linux Test job.

- [Page visibility](https://developer.mozilla.org/en-US/docs/Web/API/Document/visibilitychange_event)
  and the [page lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)
  motivate hiding a tab mid-worker. A controlled visibility transition must stop
  work and prevent stale memory estimates. The separate [history cache](https://web.dev/articles/bfcache)
  test navigates away and back. It requires a real persisted pageshow event,
  a resumed monitor, no updates after stop and a successful new profile.
- The [Compute Pressure tests](https://github.com/web-platform-tests/wpt/tree/master/compute-pressure)
  cover immediate disconnection and Permissions Policy. We reject a pending
  registration after stop, then check a new subscription. A real response with
  `compute-pressure=()` must leave timer observations usable.
- The [opaque origin tests](https://github.com/web-platform-tests/wpt/blob/master/fs/opaque-origin.https.window.js)
  exercise storage in an iframe sandbox without same-origin permission. The
  parent must keep working. A separate Chromium test sets a 1 KiB quota and
  requires a restricted write, an empty directory and successful recovery after
  the override is removed. An estimated quota alone cannot guarantee a write.
- [GPUDevice.lost](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/lost)
  can already be settled when device creation resolves. A mock checks zero
  allocations and exactly one destroy in that case. The separate SwiftShader
  test covers loss after allocation.
