# Device Profiler

Device Profiler is a browser-first TypeScript/JavaScript library for local capability detection, bounded performance measurements, and runtime resource observations. It has no production dependencies or required service. It never uploads measurements. Each profile is JSON-serializable.

[Documentation](docs/README.md) · [API](docs/api.md) · [Privacy](docs/privacy.md) · [Releases](docs/releases.md) · [MIT](LICENSE)

## Install from GitHub

For production, download the [v1.0.0 release](https://github.com/hydra-mesh/device-profiler/releases/tag/v1.0.0) tarball and SHA256SUMS. Follow the [verification instructions](docs/releases.md) before installation.

For a source build, use Node.js 24 and npm. The example resolves the release tag once.

```sh
revision=$(git ls-remote https://github.com/hydra-mesh/device-profiler.git refs/tags/v1.0.0 | cut -f1)
: "${revision:?Release tag unavailable}"
npm install "git+https://github.com/hydra-mesh/device-profiler.git#$revision"
```

npm builds the package from the checked-out source during `prepare`. If your package manager blocks dependency build scripts, allow this package's build or build it from a checkout with `npm ci`, run `npm pack`, and install the resulting tarball. The browser only needs the built ES module. The package is intended for use in a browser and can be imported in Node.js or during SSR. Browser-only probes return unavailable in those contexts.

## Quick start

**TypeScript**

```ts
import { profileDevice, type DeviceProfile } from '@hydra-mesh/device-profiler';

const profile: DeviceProfile = await profileDevice();
if (profile.cpu.status === 'measured') {
  console.log(profile.cpu.value.wasmSimd);
}
```

**JavaScript**

```js
import { profileDevice } from '@hydra-mesh/device-profiler';

const profile = await profileDevice();
console.log(profile);
```

For direct browser use without a bundler, copy the installed package's `dist/index.js` to your static assets and import it by relative URL from a module script. The module embeds its own worker and WASM kernel bytes.

## Browser example

The [laptop tester](https://hydra-mesh.github.io/device-profiler/laptop.html) runs one warmup followed by three quick or thirty extended profiles. Keep the tab visible. Use normal browser settings and record the WebGPU diagnostic and active adapter separately. Review the local JSON before sharing it. The summary uses per-round medians from completed profiles with no warnings for that metric. Missing values stay null. User observations do not override the profiler's adapter classification. Software results and unverified adapters cannot establish physical performance.

The [GitHub Pages demo](https://hydra-mesh.github.io/device-profiler/) uses the public API from the same package build as npm consumers. Open it in your browser on Windows, Linux, or macOS and choose **Run benchmark**. **Export JSON** saves a local file with the version and revision. Keep the tab visible and compare a few runs with the same browser build, benchmark version, working-set size, and power settings. For a hardware WebGPU check, compare the export with the browser's GPU diagnostics, such as `chrome://gpu`, `edge://gpu`, or Firefox's `about:support` Graphics section.

The deployed page completed a benchmark in Chromium, Firefox, and Playwright WebKit. The verified WebGPU run used SwiftShader.

To run the example from a checkout:

```sh
npm ci
npm run build:example
npm run serve:example
```

Open [the local demo](http://127.0.0.1:3000/) in that computer's browser. The Pages and local demos use a regular secure context. Shared-memory WASM threads require cross-origin isolation, which Pages does not currently supply. The example's main measurements run either way.

## Public API

| Function | Behavior |
| --- | --- |
| `await detectDevice()` | Queries available capabilities and origin quota. It issues no benchmark work and creates no GPU device or files. |
| `await profileDevice(options?)` | Adds bounded measurements to capabilities. Completed stages survive cancellation and timeouts. Compatible module copies on the same extensible global object serialize benchmark work. |
| `monitorDevice(callback, options?)` | Delivers periodic observations and returns an idempotent stop function. The first update arrives after one interval. Call stop or abort the supplied signal when monitoring ends. |

### JavaScript input errors

Pass an options object or omit it. Use real AbortSignals, functions for callbacks and booleans for switches. With invalid arguments such as `{ gpu: 'false' }`, `profileDevice` rejects with a `TypeError` and `monitorDevice` throws synchronously before subscribing. Missing or non-finite numeric options use their defaults. Only `mode: 'extended'` selects the larger budgets.

A browser refusing an optional capability can still produce a partial profile. If a worker disappears silently, the profile deadline ends the wait. Closing the tab or losing the entire browser process also destroys the caller. Start a new profile in a new page after recovery. See the [fault and restart tests](tests/README.md#fault-injection-and-browser-restart).

### Profile options

| Option | Default | Behavior |
| --- | --- | --- |
| `signal` | — | AbortSignal. Returns a partial profile with status `cancelled`. |
| `mode` | `'quick'` | `'extended'` raises the default time and memory budgets, memory working set, and temporary OPFS file size. |
| `timeBudgetMs` | 2,500 quick, 4,500 extended | Clamped to 1–15,000 ms. Includes detection and any wait behind another profile. Native work cancellation and best-effort file cleanup may complete after the deadline. |
| `maxTemporaryBytes` | 4 MiB quick, 16 MiB extended | Clamped to 0–32 MiB. Applies to explicit working allocations per stage. Browser and driver overhead are implementation-dependent. |
| `gpu`, `storage` | `true` | Set either to `false` to skip that performance probe. Capability detection still checks the corresponding APIs. |
| `onProgress(stage)` | — | Fire-and-forget. Handler exceptions and rejected promises are contained. Receives `detect`, `cpu`, `memory`, `gpu`, or `storage` as enabled stages start. |

### Monitor options

`intervalMs` defaults to 2,000 ms and is clamped to 250–60,000 ms. `signal` stops monitoring. `pageMemory: true` opts into browser page-memory estimates at most once every 30 seconds when available. `onError(error)` receives exceptions thrown by the callback and monitoring stops. A returned promise delays the next tick. A rejection stops monitoring and reaches onError unless already stopped. CPU pressure waits for fresh data after resume. Updates include visibility, timer delay, Compute Pressure CPU state, and optional page-memory estimates. Hidden-tab measurements are marked unavailable. When a tab becomes visible again, monitoring ignores late page-memory estimates from before the transition. The 30-second limit still applies.

```js
import { monitorDevice } from '@hydra-mesh/device-profiler';

const stop = monitorDevice(update => {
  console.log(update.cpuPressure, update.eventLoopDelayMs);
});

// Call stop() when your app no longer needs observations.
```

## Reading a profile

`schemaVersion` identifies the result structure. `benchmarkVersion` identifies the workloads and timing methodology. Each result records its provenance with `status: 'reported'`, `'estimated'`, `'measured'`, or `'unavailable'`. An unavailable result carries a reason. A profile status of `complete` means the pipeline reached the end and can contain unavailable stages.

| Field | Scope |
| --- | --- |
| `capabilities` | Browser-visible logical processors, rounded device memory where exposed, WASM validation/SIMD/threads, WebGPU adapter features and limits, origin quota estimates, and exposed monitoring/storage APIs. A WebGPU adapter alone establishes capability. The benchmark separately checks device creation, execution, and readback. |
| `cpu` | Single-worker integer affine updates in JavaScript, scalar WASM, and WASM SIMD, in elements/s for the same working set. Threads capability is reported separately. |
| `memory` | A verified write-and-touch test for a 2 MiB quick or up to 32 MiB extended working set, subject to the supplied cap. It measures the tested buffer only. |
| `gpu` | End-to-end queue copy in bytes/s and FP32 update rate in elements/s. Includes submission and queue completion, with device/pipeline setup timed separately. Adapter fallback metadata or a recognizable software renderer produces `acceleration: 'software'`. Other adapters produce `'unknown'`. |
| `storageCleanup` | Independent [cleanup snapshot](docs/api.md#recovery-and-migration-from-01), including cancellation and failure. Older profiles omit this field. |
| `storage` | Batched writes with flush and immediate warm reads of a temporary 256 KiB quick or 1 MiB extended OPFS file, subject to the cap. This measures origin storage behavior, which can include browser and OS caching. |

**Read the individual observation.** A completed CPU stage can have a missing SIMD rate. For example, after the JavaScript quick start:

```js
if (profile.cpu.status === 'measured') {
  const rate = profile.cpu.value.wasmSimd;
  if (rate.status === 'measured') console.log(rate.value.median, rate.value.unit);
  if (rate.status === 'unavailable') console.log(rate.reason);
}
const origin = profile.capabilities.storage.origin;
if (origin.status === 'estimated') console.log(origin.value.usageBytes);
```

Zero estimated usage is valid. An unavailable observation has no value. A missing WebGPU API gives `unsupported`, a null adapter gives `no-adapter`, and skipping GPU work gives `disabled`. CPU, memory and storage can still complete. When every sample falls below timer resolution the rate is unavailable with reason `timer-resolution`.

Speed observations include raw positive samples, units, median, minimum, and maximum. Missing samples can reflect timer coarsening. Results characterize these specific workloads. Browser APIs do not expose trustworthy system-wide CPU utilization, free RAM, VRAM capacity, or physical disk bandwidth.

For scheduling, validate against the task you plan to distribute. In a [controlled CPU contention experiment](scripts/PREDICTION.md), doubling the JavaScript rate did not reliably double matrix, hashing or compression throughput.
See the [adaptive scheduler prototype](https://github.com/hydra-mesh/workload-scheduler/blob/main/scripts/SCHEDULER.md) for a live comparison using three concurrent browser workers.

### Timing warnings

Inspect `rate.value.warnings` on measured rates. Older profiles may lack this field.
An `incomplete` series lost one or more intervals, `short-interval` means a positive
batch took under 1 ms, and `high-spread` means the highest rate exceeded twice the
lowest. Keep the samples for diagnosis and repeat before using such a rate for
scheduling. An empty list cannot rule out timer rounding or systematic bias.

Benchmark version 2 confirms the CPU and memory batch size after warmup. Version 3
calibrates OPFS writes and warm reads separately after file allocation. Compare
rates within the same benchmark version. A measured storage rate includes
`quality` (`clean` or `warning`), `passes` per batch and three raw `elapsedMs`
intervals. A clean series passed the checks above. It can still reflect caching.
Check the stage and rate statuses first. Older exports lack these fields.

```js
if (profile.storage.status === 'measured') {
  const read = profile.storage.value.warmRead;
  if (read.status === 'measured' && read.value.quality === 'clean') {
    console.log(read.value.median, read.value.unit);
  }
}
```

See the [stress suites](scripts/README.md)
for replay, statistical checks and long-running tests.

If a page becomes hidden during a benchmark, active work stops and uncompleted enabled stages report `background`. A profile can still be `complete` with these unavailable stages. Earlier results survive. Start another profile in the visible tab for fresh rates.

## Browser coverage and constraints

The [test plan and repeated cancellation measurements](tests/README.md) cover recovery and physical verification. The [test suite](tests/) exercises Playwright Chromium with WebGPU disabled and with SwiftShader, Firefox, and WebKit. [Implementation notes](docs/IMPLEMENTATION-NOTES.md) describe the verified coverage and setup. SwiftShader is a CPU software renderer. Playwright WebKit coverage is distinct from shipping Safari and does not establish physical GPU coverage.

Use HTTPS or loopback for WebGPU and OPFS. Origin policy, private browsing, or browser settings may limit availability. Worker-based probes require `worker-src blob:` under a restrictive Content Security Policy. WASM execution can require `'wasm-unsafe-eval'`. Other measurements still resolve when an API is restricted. Cleanup normally completes before the profile resolves, with retries for transient OPFS lock release. Browser shutdown can interrupt cleanup.

See the [research report](docs/RESEARCH.md) for alternatives, benchmark comparisons, and reproduction commands.
