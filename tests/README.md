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
