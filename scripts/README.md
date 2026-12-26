# Stress and measurement checks

Use Node 24, `npm ci` and `npx playwright install --with-deps chromium firefox webkit`
on Linux. Prefer one suite at a time per machine. The commands below write
JSON under `reports/`. Keep a copy before rerunning. The normal CI tests
include the scripted clock regressions and statistical fixtures.

| Command | Default work | Evidence |
| --- | --- | --- |
| `npm run test:fuzz` | 100,000 generated Node calls | Outcome counts, seed, first failure and reduced input |
| `npm run test:chaos` | 1,000 contenders and 20 Chromium tabs | FIFO order, deadlines, cancellation, recovery, balanced worker and URL counts |
| `npm run test:soak -- 10000` | 10,000 cancellation/restart pairs on one Chromium page | Heap snapshots, listener and worker ownership, monitor gaps, p50 and p95 |
| `npm run test:accuracy` | Three warmups then 100 quick profiles per Playwright project | Raw samples, warnings, availability, spread, drift and paired matrix throughput |
| `npm run test:mutation` | 22 targeted edits to measurement and statistics code in temporary copies | Assertion failures and surviving edits |
| `taskset -c 2 npm run test:regression` | 100 interleaved calls per Git revision | [Version comparison](REGRESSION.md) |
| `taskset -c 4 npm run test:prediction` | Two fresh sessions per engine, five levels of CPU competition | [Workload prediction](PREDICTION.md) |

For the two pinned Linux runs, substitute an available CPU number.
The mutation suite runs the focused measurement and statistics fixtures only.
On the same corrected sources, the original statistics tests detected 7 of 22 edits.
The expanded set detected 22 of 22. This covers the selected rules only.
The unit suite also checks scaling, independent API denials and recovery through the public API.

In Actions, run [Stress and measurement checks](../.github/workflows/qualification.yml)
for one suite or all three short jobs on separate runners. Use [Soak](../.github/workflows/soak.yml)
for a cycle count. Download JSON from **Artifacts** on the run summary.
A failed invariant exits nonzero. A green run means the invariants held. Review
the distribution and missing values before treating any rate as representative.

## Reproducing faults

Both randomized suites use seed 1701 unless overridden with `-- --seed 42`.
The fuzzer derives its input independently for each zero-based index. Reproduce
one with `npm run test:fuzz -- --seed 1701 --replay 2`. It removes fields while
the assertion still fails. Cases use simulated navigator data in Node, so no
real CPU workers or GPU devices run there. See the [browser faults](../tests/README.md#fault-injection-and-browser-restart)
for real engines.

Chaos blocks one worker, queues callers, aborts some, lets others expire, then
releases the queue. The surviving small profiles must start in order. Separate
tabs share an origin. Each gets a dispatch failure or abort and must then
complete a full profile with OPFS cleanup. The first tab's resource counts
include the queue phase. Override scale with `-- --calls 1000 --tabs 20`.

## Sustained monitoring

Without arguments soak runs 100 pairs. For wall time, use
`SOAK_SECONDS=86400 npm run test:soak` on a machine that stays awake for a day.
A hosted GitHub job cannot run for 24 hours. Timed runs complete the current
pair before stopping. Keep the same page open throughout. Each pass must leave
no workers, blob URLs or OPFS files. A 250 ms monitor must keep updating
without gaps over two seconds and stop without late calls or visibility listeners.
The script saves about 100 checkpoints and samples Chromium's page JS heap
without forcing garbage collection. It cannot infer worker, GPU or process memory
from that reading. Compare trends across many checkpoints, allowing for GC.

## Reading the accuracy report

The four configurations come from [Playwright](../playwright.config.mjs). Runs
are serial in fresh browsers. Each uses a 12 s deadline to retain slow samples.
The first three rows have negative indices and are excluded from summaries.
Each profile contributes at most one median per metric. Inspect count, missing
reasons, warning counts (which may overlap), sample standard deviation, coefficient
of variation (SD / mean), nearest-rank p05, p95 and p99 and first/last quarter
medians. The clean subset excludes warnings and can be biased. Missing values
never contribute zeros. Comparing quarters can reveal drift but cannot identify
thermal throttling without external telemetry.

The script separately replays three ideal 4.5 ms JS intervals at a fixed batch
size on quantized worker clocks. Rounding down to 1 ms gives 4, 5 and 4 ms,
so even three valid samples overstate the median rate by 12.5%. At 10 ms only
one interval survives and the error is −55%. At 100 and 1,000 ms there is
no rate. These are known-input checks, separate from native timings.

Each profile is paired with eight 96 × 96 JS matrix multiplications, including
checksum work. The checksum uses an independent sum identity. Pearson r compares
JS element rate and matrices/s within one browser on this host. Both can respond
to unrelated load. A correlation on one host cannot validate ranking different
devices or predict production Hydra Mesh throughput. Use target workload traces
and hardware telemetry for that decision.

For comparisons use `npm run test:accuracy -- 100 path/to/index.js` with the
instrumented v1 bundle from 2c6d0f1 or a v2 build. Use the same browser builds
and machine, and keep the two reports separate. Do not mix benchmark versions
in one performance distribution.

## Local qualification results

Debian 13 x86-64 VM, AMD EPYC 9V74, four CPUs of quota, Node 24.22.3,
Playwright 1.66.1. We ran v1 (2c6d0f1) first and then v2 on the same host.
Each configuration had 100 measured profiles per version. This is a comparison
of repeatability, not evidence that the hardware became faster.

| Browser | JS missing v1 → v2 | JS with 1–2 samples | JS CV | Median full profile, ms |
| --- | ---: | ---: | ---: | ---: |
| Chromium 161.0.8219.4, WebGPU off | 2 → 0 | 32 → 1 | 44.6% → 26.2% | 309 → 396 |
| Firefox 162.0.1 | 11 → 1 | 6 → 1 | 36.8% → 25.5% | 292 → 318 |
| Playwright WebKit 27.2 | 10 → 0 | 49 → 6 | 83.0% → 36.0% | 125 → 176 |
| Chromium 161.0.8219.4, SwiftShader | 3 → 0 | 28 → 1 | 48.4% → 24.1% | 399 → 487 |

The extra calibration increased typical profile duration. JS had all three samples
in 390 of 400 v2 profiles, up from 259. One Firefox profile had no JS rate.
The JS-to-matrix correlations in the same row order were 0.27, 0.18, 0.18 and
0.13 in v2. These weak associations do not justify substituting one kernel for the
other in a scheduler. On WebKit, native OPFS was unavailable throughout.
SwiftShader ran in software. Its median queue copy rate was 5.41 GB/s and FP32
rate was about 14 million elements/s, with 52% CV on FP32. We had no physical
GPU, shipping Safari, thermal sensors or production workload trace.

Seed 1701 completed 100,000 generated calls. The stricter byte-count check
reproduced an invalid quota at index 2 before the fix. Chaos had 497 queued
cancellations, 484 deadlines and 19 FIFO completions. All 20 tabs recovered.
Aborting inside the worker message event for CPU, memory and storage initially
caused nine termination and URL revocation calls for six workers. The repaired
run recorded six of each and no residual files, workers or URLs.

## Spike and device stress

Run `npm run test:spike` after building. Two module URLs share one active
Chromium worker while bursts of 1, 100, 1,000, 5,000, 10, 5,000 and 1 queued
calls are cancelled. Each burst must recover with measured CPU and memory,
one peak worker and no outstanding worker or blob URL. See reports/spike.json.

Dispatch [Stress](../.github/workflows/stress.yml) on main for Linux, Windows
and Apple Silicon (Node must report arm64). Each runs 500,000 generated inputs,
the spike suite, 1,500 queued contenders with 20 recovery tabs and 200 soak
cycles. Download stress-* artifacts for seeds, timings and resource counts.
For a longer soak use the separate Soak workflow.

The Android job builds a disposable test-only WebView host with SDK 35,
installs it on an Android 15 x86_64 emulator and forwards loopback via adb.
It runs the same spike logic with bursts of 1, 100, 500, 1,000 and 10.
The android-webview log must contain SPIKE_OK and the WebView user agent.
This covers virtualized Android, not a physical phone or mobile GPU.

Twenty simultaneous worker starts previously exceeded the 15 s deadline in
Windows CI. Stress now repeats the original load with three seeds and default
Chromium renderer settings on every desktop runner. Compare maxRecoveryMs in
the three chaos reports. To reproduce, run
`npm run test:chaos -- --calls 1500 --tabs 20 --seed 1701`.

`node scripts/check-gpu.mjs` probes Chromium defaults on each desktop and
also forces SwiftShader on Linux. Compare reports/gpu.json with the runner's
display inventory. A successful compute probe alone cannot establish physical
acceleration, even when the host uses Apple Silicon.
