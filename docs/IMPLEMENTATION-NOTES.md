# Implementation notes

## Selected components

[wasm-feature-detect 1.10.1](https://github.com/GoogleChromeLabs/wasm-feature-detect) provides the bundled SIMD and threads validation probes. Threads require both cross-origin isolation and an affirmative binary probe. Native Web APIs provide WebGPU adapter limits, logical processors, coarse memory and storage estimates, Compute Pressure, and optional page-memory measurements. The package avoids browser-specific user-agent parsing.

The library builds deterministic scalar and SIMD integer affine kernels from [WAT source](../src/) using pinned WABT. The JavaScript baseline uses the same elements and arithmetic. Worker code and the two small WASM binaries are embedded into the only JavaScript file with esbuild. TypeScript emits standalone public declarations. There are no runtime imports, WASM or worker asset URLs to configure, or network requests.

## Measurement and resource ownership

- CPU and memory benchmarks time three equal batches. In benchmark v1 a slow cold batch could end calibration while later batches took less than one tick. In v2, below the round cap a second warmup at the same size must also reach 4 ms. A shorter confirmation increases the batch size. At the cap calibration always ends. GPU and storage keep their fixed pass counts. All rates share the same interval filtering and [timing warnings](../README.md#timing-warnings). The worker checks first and last results against an independent scalar recurrence. The same 16 KiB working set is used on each backend at default budgets. Each WASM instance is restricted to one 64 KiB linear-memory page. Worker startup is included in total profile duration. The CPU stage's `setupMs` records JS working-set allocation.
- The memory worker fully writes its typed array and verifies a word per cache line. It counts bytes written. Cache effects, time spent checking the buffer, browser process RSS and memory reclamation affect interpretation. It does not grow allocations to find a ceiling.
- WebGPU uses a dedicated device, two copy/storage buffers up to 1 MiB each and an 8-byte readback buffer. Each batch copies 16 payloads or dispatches four bounded FP32 passes. GPU copy rates count one payload per copy. Throughput is based on CPU-side wall time through queue completion, including encoding and submission; adapter timestamp-query availability is reported independently. Readback checks both ends of each measured range. FP16 support is detected separately.
- OPFS uses a uniquely named temporary file at the origin root. A dedicated worker opens a synchronous handle, performs three batches of writes with flush and immediate reads, validates the byte pattern, and closes the handle. The caller terminates the worker, revokes its blob URL, and removes the entry. Cancellation during creation attaches a late-removal handler. Removal retries are bounded, and failures after a completed measurement appear in `storage.value.cleanup`. No permission to persist storage is requested.
- Heavy stages run in order, and compatible copies on an extensible global object queue their benchmark stages. A queued call can independently cancel or expire. File and worker cleanup occurs through ownership boundaries. GPU loss resolves the stage as unavailable and triggers buffer/device cleanup. A device arriving after cancellation is destroyed. Native calls that do not support AbortSignal can finish independently after the library stops waiting.
- Monitoring performs no benchmark work. It uses a single timer per subscriber, resets it on visibility changes, disconnects Compute Pressure on stop, and ignores late memory estimates. Timer delay describes callback scheduling on the page, including throttling and activity unrelated to CPU pressure. Browser pressure readings and page-memory estimates can be missing or privacy-throttled.

The URL of the demo and its worker logic work without cross-origin isolation. Serve with compatible COOP/COEP headers if your own app needs shared-memory WASM threads. This package reports that feature and benchmarks single-worker kernels. It does not install a service worker or modify security headers.

## Verification

```sh
npm ci
npx playwright install --with-deps chromium firefox webkit
npm test
npm run build:example
```

On Windows or macOS, use `npx playwright install chromium firefox webkit`. [GitHub Actions](../.github/workflows/test.yml) covers all three operating systems and runs the explicit SwiftShader project on Linux. [Verification notes](../tests/README.md) list the browser versions, test criteria, recovery measurements and hardware procedure. OPFS may be denied in ephemeral WebKit contexts. If creation fails, there is no handle to clean up. If the worker fails, the stage retains that failure even if removal also fails. See the independent [storageCleanup snapshot](api.md#recovery-and-migration-from-01) for all outcomes. See [the recorded research results](../research/results.json) for browser builds and run details. The suite validates repeated profiles, browser-restricted APIs, isolation, timer precision handling, cancellation, monitoring cleanup, GPU loss, and JavaScript/TypeScript consumer installation.

Linux Chromium SwiftShader measurements are software GPU evidence. Actual adapter/driver throughput and shipping Safari compatibility require physical verification. For comparable measurements, keep the same benchmark version, backend, working-set size, and browser conditions. Run benchmark stages with the tab visible and perform multiple runs. Profiles are signals for validation on a target device. A scheduler still needs representative workload timings and its own allocation policies.
