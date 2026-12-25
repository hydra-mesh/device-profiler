# Device Profiler

A small, browser-first TypeScript library for discovering a device's capabilities, measuring practical performance, and observing resource pressure. Built for [Hydra Mesh](https://github.com/hydra-mesh), but independent of Hydra, any inference engine, and any distributed scheduler.

**Status:** proposed public API; implementation and package publication are still pending.

## Proposed usage

```ts
import {
  detectDevice,
  profileDevice,
  monitorDevice,
} from '@hydra-mesh/device-profiler';

// Fast detection; no heavy benchmarks.
const capabilities = await detectDevice();

// A bounded, local benchmark with capability detection included.
const profile = await profileDevice();

// Optional: observe changes during execution.
const stop = monitorDevice(update => {
  console.log(update);
});

// Stop observing when no longer needed.
stop();
```

The package name and signatures are proposals, not an already published API.

| Function | What it returns or does |
| --- | --- |
| `detectDevice()` | Hardware and runtime capabilities exposed by the browser. |
| `profileDevice(options?)` | Capabilities plus measured CPU, GPU, memory and storage performance. |
| `monitorDevice(onUpdate, options?)` | Optional low-overhead runtime observations; returns a function to stop monitoring. |

Use `profileDevice()` alone for most applications. It should work without requiring WebGPU, a native application, a server, or configuration. Options are for explicit limits, cancellation and deeper diagnostics, not mandatory setup.

## Device profile

Return a typed, JSON-serializable profile with:

- Browser/runtime capabilities, including CPU/WASM, threads, SIMD, WebGPU and storage.
- CPU/GPU compute and memory-transfer performance where measurable.
- Conservative, explicitly scoped memory observations and browser storage quota/I/O measurements.
- Measurement timestamp, test version, units, measurement status and source (reported, measured, estimated or unavailable).

Unknown or unsupported values are explicit. Do not silently substitute zero or pretend the browser can read total/free system RAM, VRAM, CPU utilization or physical SSD capacity.

## Browser benchmark demo

**Required deliverable:** publish a no-install, HTTPS benchmark page using GitHub Pages at the expected project URL `https://hydra-mesh.github.io/device-profiler/`. The page must exercise the same packaged library that consumers import, not an independent benchmark implementation. Deployment is pending implementation; the URL is not yet a verified live page. Once deployed, link the working demo and its verified status here.

## Guarantees and non-goals

- Everything runs locally; no telemetry, accounts, remote benchmark service or implicit uploads.
- A quick profile must be bounded, cancellable, release temporary allocations, and avoid intentional OOM or device loss. Deeper memory tests are opt-in and still capped.
- Missing WebGPU or limited browser APIs are normal; return a partial profile rather than fail the entire operation.
- Keep underlying benchmark implementations and runtime-specific feature detection private. Consumers should not need to know which upstream packages are used.
- Do not select or load an LLM, distribute work, manage WebRTC rooms or assign workloads. A separate application or scheduler consumes profiles and decides what to do.
- No persistent storage or fingerprint-based tracking by default. Applications can cache or share profiles as needed.

See [implementation notes](docs/IMPLEMENTATION-NOTES.md) for suggested libraries to test, their intended roles, and the evaluation methodology. These are hypotheses, not selected dependencies. Once the candidates have been tested and chosen, rewrite this README and the implementation notes to describe the actual supported API, selected implementations, versions, and measured limitations; remove obsolete alternatives from the active documentation. Retain the comparative results separately as historical evidence.
