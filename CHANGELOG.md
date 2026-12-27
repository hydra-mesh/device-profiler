# Changelog

## 0.2.0

- Benchmark v3 calibrates flushed writes and warm reads independently. Storage rates expose timing quality, batch sizes and intervals. The laptop report includes both metrics and exclusion counts.

- Cooperating tabs serialize benchmark stages with Web Locks where available to reduce contention.
- Allow cold storage detection up to 2.5 seconds and avoid duplicate OPFS deletions.

- Monitor deliveries wait for returned promises. Rejections stop delivery and reach
  onError once. After a hidden interval CPU pressure waits for a new observation.
- Independent copies of this version share the benchmark queue on a common extensible global object.
- Profile bursts limit concurrent detection to avoid flooding GPU and quota services.
- Profiles expose storageCleanup even when storage work fails or is cancelled.
  Keep reading storage.value.cleanup for older successful profiles.
- Progress callback rejections are contained. Benchmark version 2 and schema 1 remain compatible.
- MIT licensing, reproducible package checks and Android WebView stress coverage.

## 0.1.0

Initial Git distribution with browser capability detection, bounded profiling and monitoring.
