import { inspect } from './capabilities.js';
import { abortable, attempt, bounded, deadline, KiB, MiB, readSignal, unavailable } from './common.js';
import { gpuProbe } from './gpu.js';
import { monitorDevice as startMonitoring } from './monitor.js';
import { cpuProbe, memoryProbe, storageProbe } from './workers.js';
import type { Capabilities, DeviceProfile, MonitorOptions, MonitorUpdate, Observation, ProfileOptions, ProfileStage } from './types.js';

/** Subscribe to periodic observations and return an idempotent stop function. */
export const monitorDevice: (callback: (update: MonitorUpdate) => void, options?: MonitorOptions) => () => void =
  startMonitoring;
export type {
  Capabilities, CpuResult, DeviceProfile, GpuAdapter, GpuResult, MemoryResult,
  MonitorOptions, MonitorUpdate, Observation, ProfileOptions, ProfileStage, SampleSeries,
  StorageResult, StorageSeries, UnavailableReason,
} from './types.js';

/** Read browser capabilities without starting a benchmark. */
export async function detectDevice(): Promise<Capabilities> {
  // Allow cold storage initialization the same budget as a quick profile.
  const budget = deadline(2500);
  try {
    return (await inspect(budget.signal)).capabilities;
  } finally {
    budget.close();
  }
}

// Separate bundles in one realm must not benchmark against each other.
const queueKey = Symbol.for('@hydra-mesh/device-profiler/queue/v1');
const localQueue = { tail: Promise.resolve(), detecting: 0 };
const realm = globalThis as typeof globalThis & { [queueKey]?: typeof localQueue };
function queue() {
  if (realm[queueKey]) return realm[queueKey];
  if (!Object.isExtensible(realm)) return localQueue;
  Object.defineProperty(realm, queueKey, { value: localQueue });
  return localQueue;
}

// Different tabs have independent JS queues but compete for worker startup,
// CPU time and storage. Hold the origin lock through cleanup, including abort.
async function withBenchmarkLock<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  let entered = false;
  try {
    const locks = globalThis.navigator?.locks;
    if (locks && !signal.aborted) {
      return await locks.request('hydra-mesh/device-profiler/benchmark', { signal }, () => {
        entered = true;
        return work();
      });
    }
  } catch (error) {
    // Never replay work after a callback failure. Access can be denied on opaque origins.
    if (entered) throw error;
  }
  // An aborted wait still returns the normal partial profile via stage guards.
  return work();
}

/** Serialize benchmark stages and retain completed observations on cancellation. */
export async function profileDevice(options: ProfileOptions = {}): Promise<DeviceProfile> {
  const parent = readSignal(options);
  const { gpu: enableGpu = true, storage: enableStorage = true, onProgress } = options;
  if (typeof enableGpu !== 'boolean' || typeof enableStorage !== 'boolean') {
    throw new TypeError('Expected boolean gpu and storage options');
  }
  if (onProgress !== undefined && typeof onProgress !== 'function') {
    throw new TypeError('Expected an onProgress callback');
  }
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const mode = options.mode === 'extended' ? 'extended' : 'quick';
  const timeBudgetMs = bounded(options.timeBudgetMs, mode === 'extended' ? 4500 : 2500, 1, 15000);
  const maxTemporaryBytes = bounded(options.maxTemporaryBytes, mode === 'extended' ? 16 * MiB : 4 * MiB, 0, 32 * MiB);
  const budget = deadline(timeBudgetMs, parent);
  const { signal } = budget;
  const progress = (stage: ProfileStage) => {
    try { void Promise.resolve(onProgress?.(stage)).catch(() => {}); } catch { /* User callbacks must not interrupt cleanup. */ }
  };
  async function stage<T>(name: ProfileStage, work: () => Promise<Observation<T>>) {
    return attempt(signal, () => {
      if (doc?.visibilityState === 'hidden') return Promise.resolve(unavailable('background'));
      progress(name);
      return attempt(signal, work);
    });
  }

  const doc = globalThis.document;
  const visibility = () => {
    if (doc?.visibilityState === 'hidden') budget.background();
  };
  const shared = queue();
  const preceding = shared.tail;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  shared.tail = preceding.then(() => held);
  try {
    if (!signal.aborted) progress('detect');
    // Allow one lookahead while detection stalls. Bursts must not fan out into
    // thousands of uncancellable native adapter and quota requests.
    const queued = shared.detecting >= 2;
    if (queued) await abortable(preceding, signal).catch(() => {});
    shared.detecting++;
    const { capabilities, adapter } = await inspect(signal).finally(() => { shared.detecting--; });
    if (!queued) await abortable(preceding, signal).catch(() => {});
    // A throttled interval invalidates the batch even if the page becomes visible again.
    doc?.addEventListener('visibilitychange', visibility);
    doc?.defaultView?.addEventListener('pagehide', budget.background);
    visibility();
    return await withBenchmarkLock<DeviceProfile>(signal, async () => {
      const cpu = await stage('cpu', () => cpuProbe(maxTemporaryBytes, capabilities.wasm, signal));
      const bytes = Math.floor(Math.min(maxTemporaryBytes, mode === 'extended' ? 32 * MiB : 2 * MiB) / 64) * 64;
      const memory = await stage('memory', () => memoryProbe(bytes, signal));
      const gpu = !enableGpu ? unavailable('disabled') : await stage('gpu', async () => {
        if (!adapter) return unavailable(capabilities.webgpu.status === 'unavailable' ? capabilities.webgpu.reason : 'no-adapter');
        return gpuProbe(adapter, maxTemporaryBytes, signal);
      });
      const cleanup: { status: NonNullable<DeviceProfile['storageCleanup']> } = { status: 'not-needed' };
      const storage = !enableStorage ? unavailable('disabled') : await stage('storage', () =>
        storageProbe(Math.floor(Math.min(maxTemporaryBytes / 2, MiB, 256 * KiB * (mode === 'extended' ? 4 : 1))), signal, cleanup));

      return {
        schemaVersion: 1, benchmarkVersion: 3, startedAt, durationMs: performance.now() - start,
        status: signal.reason === 'cancelled' || signal.reason === 'deadline' ? signal.reason : 'complete',
        mode, timeBudgetMs, maxTemporaryBytes, capabilities, cpu, memory, gpu, storage, storageCleanup: cleanup.status,
      };
    });
  } finally {
    release();
    budget.close();
    doc?.removeEventListener('visibilitychange', visibility);
    doc?.defaultView?.removeEventListener('pagehide', budget.background);
  }
}
