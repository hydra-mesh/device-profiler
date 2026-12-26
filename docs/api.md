# Integration and API

See the [options and result fields](../README.md#public-api) and [public types](../src/types.ts).
Import the ES module once in the application shell. Workers from compatible copies
on the same extensible global object share a queue. Where Web Locks are permitted, cooperating tabs and frames sharing an origin and storage partition
serialize benchmark stages through cleanup. Waiting counts against the time budget.
Older bundles and contexts without lock access can run concurrently. Frozen globals without a shared queue
fall back to per-module scheduling. Up to two profile detections can overlap. Further calls wait for earlier profiles before requesting adapters or origin estimates. Standalone detectDevice calls remain independent and have a 2.5 s budget for cold browser services.

Use `detectDevice()` for capability checks without a benchmark. A complete
profile can contain unavailable stages. Inspect each nested status before reading
a rate. Keep estimates separate from reported capabilities and measured speeds.

```js
import { profileDevice, monitorDevice } from '@hydra-mesh/device-profiler';

const controller = new AbortController();
const profile = await profileDevice({ signal: controller.signal, storage: false });
if (profile.cpu.status === 'measured') {
  const js = profile.cpu.value.javascript;
  if (js.status === 'measured' && js.value.warnings?.length === 0) {
    console.log(js.value.median, js.value.unit);
  }
}
const stop = monitorDevice(async update => {
  if (update.cpuPressure.status === 'reported') console.log(update.cpuPressure.value);
}, { signal: controller.signal, onError: error => console.error(error) });
// On unmount, call stop() or controller.abort().
```

## Recovery and migration from 0.1

- Progress notifications are fire-and-forget. A failure in a progress handler
  cannot interrupt cleanup. Handle application errors inside the handler.
- Monitoring schedules the next interval after delivery settles. A promise that
  never settles pauses updates. Stop releases the subscription and ignores a
  later rejection. It cannot cancel application work that already started.
  Handle failures in onError locally. A rejected error handler is contained.
- CPU pressure can be pending after resume. Treat it as unknown until reported.
- OPFS deletion gets up to 1.5 s while profiling, with at most 360 ms of cleanup grace after cancellation or expiry. Browser timer throttling can extend wall time.
- Read `storageCleanup` on all profiles. It is a snapshot. `not-needed` means
  no removal was required, `removed` confirms cleanup, `failed` means removal
  could not be confirmed, and `pending` means creation was interrupted with a
  late cleanup handler attached. No subsequent mutation updates the snapshot.
  Older profiles may lack the field. Fall back to the nested cleanup result
  when available and otherwise treat cleanup as unknown.
- Schema 1 accepts additive fields. Benchmark 2 identifies the timed work.
  Compare like versions and workloads only. Consult [timing warnings](../README.md#timing-warnings).
