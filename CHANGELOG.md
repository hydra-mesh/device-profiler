# Changelog

## 1.0.0

First stable GitHub release. Install the attached tarball after checking SHA256SUMS.
The browser ES module includes the worker and WebAssembly kernels. No production dependencies are required.

- Use detectDevice for capabilities, profileDevice for bounded benchmarks and monitorDevice for local observations.
- Check every observation status before using its value. WebGPU can be unavailable. An unknown adapter classification does not confirm hardware acceleration.
- Profiles use schema 1 and benchmark 3. Group measurements by benchmark version and working set. Version 3 changes storage calibration and exposes per-rate quality, elapsed intervals and pass counts.
- When migrating from the development builds, check storageCleanup independently of storage availability. Monitor callbacks that return promises now apply backpressure.

## 0.2.0 (development)

- Benchmark v3 calibrates flushed writes and warm reads independently. Storage rates expose timing quality, batch sizes and intervals. The laptop report includes both metrics and exclusion counts.

- Cooperating tabs serialize benchmark stages with Web Locks where available to reduce contention.
- Allow cold storage detection up to 2.5 seconds and avoid duplicate OPFS deletions.

- Monitor deliveries wait for returned promises. Rejections stop delivery and reach
  onError once. After a hidden interval CPU pressure waits for a new observation.
- Independent copies of this version share the benchmark queue on a common extensible global object.
- Profile bursts limit concurrent detection to avoid flooding GPU and quota services.
- Profiles expose storageCleanup even when storage work fails or is cancelled.
  Keep reading storage.value.cleanup for older successful profiles.
- Progress callback rejections are contained.
- MIT licensing, reproducible package checks and Android WebView stress coverage.

## 0.1.0

Initial Git distribution with browser capability detection, bounded profiling and monitoring.
