# Implementation notes — feasibility and design

The goal is a small importable library, not a benchmarking dashboard, a new inference engine or a scheduler. Keep the public API in the [README](../README.md) small and hide candidate dependencies behind internal adapters. TypeScript/ES modules are the intended first target. Prefer browser-safe open-source libraries, verify source/revisions/license, and do not implement from scratch what an existing suitable library already does. No runtime engine choice is committed at this stage.

## Suggested libraries to test — no selections yet

The following are candidate libraries or reference implementations, not approved dependencies. For each, the intended role and qualification test are listed. Test competing candidates and small native-API baselines where appropriate, then select the simplest reliable implementation for each role. Verify that code reuse is permitted before copying or importing it. Some entries are reference projects rather than importable packages.

| Area | Candidate | Qualification |
| --- | --- | --- |
| Capabilities | [LocalMode Core](https://localmode.dev/docs/core/capabilities), [wasm-feature-detect](https://github.com/GoogleChromeLabs/wasm-feature-detect) | Extract/use only relevant capability functions; compare native Web API probes, actual WASM features and WebGPU device creation. No need to import the rest of the AI framework. |
| Alternative capability profiling | [webtyp/device](https://github.com/webtyp/device) | Capability checks and pre-download runtime-kernel evaluation; assess its Go/WASM integration cost against the TypeScript options and native Web APIs. |
| GPU performance | [webgpu-bench-core](https://www.npmjs.com/package/webgpu-bench-core) (MIT), [Pooled's layer-placement benchmarks](https://pooled.run/docs/rooms/split) | Compare short subset of bandwidth/FP32/FP16/integer kernels, avoid long default suites and unnecessary shader compilation. Pooled times a 64 MB GPU copy as a lightweight reference. |
| GPU accounting | [webgpu-memory](https://github.com/greggman/webgpu-memory) (MIT) | Estimate own GPU allocations and peaks only if the relevant WebGPU context is instrumented; check worker/runtime integration, overhead, context loss and cleanup. Not a system VRAM meter. |
| CPU/WASM benchmarking | [Tinybench](https://github.com/tinylibs/tinybench), [Google Web AI Compute Benchmark](https://github.com/GoogleChrome/webai-compute-benchmark), [matmul-bench](https://github.com/concept-collection/matmul-bench) | Reuse suitably licensed small kernels/harnesses; test WASM SIMD, memory bandwidth and single/multi-worker scaling. Tinybench provides timing/statistics, not CPU kernels. |
| Practical AI validation | [LocalMode Bench](https://localmode.dev/docs/bench), [webai-compute-benchmark](https://github.com/GoogleChrome/webai-compute-benchmark) | Reference only; validate that short probes correlate with real workload speed on the same browser/hardware. Do not download models or publish results as part of this generic library. |
| Memory capacity | [webgpu-memory-benchmark](https://github.com/rjfwhite/webgpu-memory-benchmark) | Reference for staged allocation, not permission to probe until crash. Verify license and use safer bounded probes. |
| Storage | [StorageManager.estimate](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/estimate), [OPFS SyncAccessHandle](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemSyncAccessHandle) | Estimate origin quota and usage; time bounded temporary reads/writes in a dedicated worker; distinguish warm/cache vs cold and never claim raw SSD throughput. Cleanup. |
| Live pressure | [Compute Pressure API](https://developer.mozilla.org/en-US/docs/Web/API/Compute_Pressure_API), [measureUserAgentSpecificMemory](https://developer.mozilla.org/en-US/docs/Web/API/Performance/measureUserAgentSpecificMemory) | Optional APIs with partial browser support. App memory estimate is not system-wide free RAM; observe supported pressure states and do not invent hardware telemetry. |

BenchD is a useful CPU benchmark reference, but its source is subject to a custom proprietary license; do not copy it or treat it as an unrestricted dependency.

## Required documentation update after selection

**Rewrite this document and the public README once the tests have been completed and libraries selected.** Replace the candidate table with the actual implementation choices, pinned versions, reasons for selection, tested browser support, real limitations and reproducible setup/test instructions. Keep rejected alternatives and benchmark comparisons in a separate historical research report. The README must document what the library actually implements, not continue to advertise speculative dependencies or unverified features. The public API must remain small regardless of implementation changes.

## Proposed measurement contract

Keep results structured rather than reduce all resources to one benchmark score. Record units (bytes, seconds, operations/s or bytes/s), scope, measured/reported/estimated/unavailable provenance, version, timestamps, tested allocation size, confidence or repeated-sample variation. An unavailable value is not a measured zero. Browser limit values (e.g. maximum individual GPU buffer size) are not total VRAM. A successfully allocated and exercised buffer establishes only that tested allocation at that moment; it does not prove a persistent safe ceiling.

Proposed options: `signal` (AbortSignal), a short/default vs explicitly requested extended test, a time budget and an optional caller-provided total temporary memory cap. Elaborate knobs remain internal until justified. Default probes must be conservative, with hard internal bounds; the extended mode may test successively larger allocations up to the supplied cap, never intentionally exhaust memory. Materialize/touch test buffers and verify useful computation, monitor timing/pressure/error and stop, release resources. Separate WASM per-heap limits from cumulative process allocations. Do not double-count RAM/VRAM on unified-memory devices; when topology is unknown, be conservative. Actual safe memory is not knowable with certainty in the browser.

A scheduler or app owns the resource budgets and policies. It can combine this profile with live observed inference/ASR timings and its own allocation bookkeeping. No shared-room or workload policy belongs in this package. Peer-to-peer network RTT/throughput should be measured by the network layer, not a public speed test or a required network service.

## Tests before declaring a stable API

- Prove a single import works in actual Chrome/Edge/Firefox/WebKit browsers, including WebGPU unavailable, WASM feature differences and restricted storage/permission contexts. Distinguish headless/software GPU and physical hardware.
- Compare timings and results of bounded short CPU and GPU probes against real local workloads; time initialization and steady work separately. Use repeated tests, record p50/p95 or variation, and avoid competing intensive probes during a timed measurement.
- Test cancellation, timeout, resource cleanup, repeated calls, partial/unsupported results, loss of a GPU device, and a synthetic conservative memory cap. Do not intentionally crash a user's browser to establish maximum memory.
- Confirm monitoring stops, never runs expensive background stress tests, and reports only supported/verified values. No upload, device fingerprinting or hidden persistence. Temporary synthetic files/buffers are removed.
- Keep the npm package importable without installing the full toolchains or web UI on a user device. Verify build size, licenses, and upstream boundaries; prefer a narrow module and simple stable profile interface.
- Evaluate optional native adapter only later if useful; do not require it. Keep results comparable via explicit scope and backend labels rather than pretend native and browser measurements are interchangeable.

The Hydra project currently has an independent scheduler feasibility workstream. Once this library is qualified, Hydra can consume its profile instead of embedding the hardware-specific implementations. No separate Hydra app dependency, scheduler or production deployment is needed.

## Required public GitHub Pages demo

Build and deploy a minimal static benchmark page using the actual public library API. Host at the expected project URL `https://hydra-mesh.github.io/device-profiler/`, with GitHub Pages over HTTPS. Provide automatic deployment from `main` via a least-privilege GitHub Actions workflow (build, test, upload Pages artifact, deploy) or a documented equivalent. Configure Pages publishing from GitHub Actions if available; if repository administration permissions prevent configuration, state the exact Settings > Pages > Source step for the owner and do not claim a live deployment. Verify the deployed URL, including project-relative asset paths, WASM and worker loading, and actual benchmark execution; do not treat a successful build or deployment only as proof of this.

The page should offer fast detection, a bounded benchmark on explicit user action, optional extended capped memory tests, live observation if supported, clear progress/cancellation, individual measurement units and source/status, browser/WebGPU/WASM/storage capabilities and a local JSON export. No telemetry, uploading benchmark results, inference model downloads, user accounts or native install. Display actual failed/unavailable/limited tests instead of misleading zeroes. Make it responsive and usable on Windows, Linux, macOS and phones. No complicated dashboard or production UI is required. Link the Git commit/library version and document how to compare exported results.

GitHub Pages is static hosting; validate cross-origin isolation and SharedArrayBuffer/worker/WASM threading support on the *deployed* page, not just localhost. If needed, test a properly scoped, openly licensed COOP/COEP service-worker approach suitable for the Pages project path (do not bring in uncontrolled third-party resources); verify there is no reload loop and browser security is maintained. If isolation is unavailable, the page must still work with single-thread/other supported probes and report the limitation. Test Chrome/Edge, Firefox and WebKit where available and provide physical owner instructions. Do not promise actual hardware acceleration on software/headless GPU.

After deployment, rewrite the README to include a verified live demo link and ordinary TypeScript/JavaScript import instructions. Keep the demo distinct from, and out of, the package's public API; publishing the demo does not authorize publishing the package to npm.
