import { bounded, failure, measured, readSignal, unavailable } from './common.js';
import { type PageMemoryPerformance, pageMemoryAvailable } from './capabilities.js';
import type { MonitorOptions, MonitorUpdate } from './types.js';

type Pressure = NonNullable<Extract<MonitorUpdate['cpuPressure'], { value: unknown }>['value']>;
interface NativeObserver {
  observe(source: 'cpu', options?: { sampleInterval: number }): Promise<void>;
  disconnect(): void;
}
type ObserverConstructor = new (callback: (records: { state: Pressure }[]) => void) => NativeObserver;

/** Schedule observations until the caller stops monitoring or aborts the signal. */
export function monitorDevice(callback: (update: MonitorUpdate) => void, options: MonitorOptions = {}): () => void {
  if (typeof callback !== 'function') throw new TypeError('Expected a monitor callback');
  const signal = readSignal(options);
  const { pageMemory: includeMemory = false, onError } = options;
  if (typeof includeMemory !== 'boolean') throw new TypeError('Expected a boolean pageMemory option');
  if (onError !== undefined && typeof onError !== 'function') throw new TypeError('Expected an onError callback');
  if (signal?.aborted) return () => {};
  const interval = bounded(options.intervalMs, 2000, 250, 60000);
  const document = globalThis.document as Document | undefined;
  const perf = globalThis.performance as PageMemoryPerformance;
  let active = true;
  let pressure: MonitorUpdate['cpuPressure'] = unavailable('unsupported');
  let observer: NativeObserver | undefined;
  let pageMemory: MonitorUpdate['pageMemoryBytes'] = unavailable(
    includeMemory ? (pageMemoryAvailable() ? 'pending' : 'unsupported') : 'disabled',
  );
  let memoryEpoch = 0;
  let inFlight = false;
  let nextMemory = 0;
  let timer: ReturnType<typeof setTimeout>;
  const clock = () => perf?.now() ?? Date.now();

  // A faulty observer must not prevent timer and listener cleanup.
  function disconnect() {
    try { observer?.disconnect(); } catch { /* Best effort after a native failure. */ }
  }

  try {
    const Observer = (globalThis as typeof globalThis & { PressureObserver?: ObserverConstructor }).PressureObserver;
    if (Observer) {
      pressure = unavailable('pending');
      observer = new Observer(records => {
        const state = records.at(-1)?.state;
        if (active && (state === 'nominal' || state === 'fair' || state === 'serious' || state === 'critical')) {
          pressure = { status: 'reported', value: state };
        }
      });
      void Promise.resolve(observer.observe('cpu', { sampleInterval: interval })).then(() => {
        if (!active) disconnect();
      }, error => {
        if (active) pressure = unavailable(failure(error));
        disconnect();
      });
    }
  } catch (error) {
    disconnect();
    pressure = unavailable(failure(error));
  }

  function sampleMemory() {
    if (!includeMemory) return;
    if (!pageMemoryAvailable()) {
      if (inFlight) memoryEpoch++;
      inFlight = false;
      pageMemory = unavailable('unsupported');
      return;
    }
    if (pageMemory.status === 'unavailable' && pageMemory.reason === 'unsupported') pageMemory = unavailable('pending');
    if (inFlight || clock() < nextMemory) return;
    const epoch = memoryEpoch;
    inFlight = true;
    nextMemory = clock() + 30000;
    void Promise.resolve().then(() => {
      if (active && epoch === memoryEpoch) return perf.measureUserAgentSpecificMemory?.();
    }).then(result => {
      if (!active || epoch !== memoryEpoch) return;
      pageMemory = result && Number.isSafeInteger(result.bytes) && result.bytes >= 0
        ? { status: 'estimated', value: result.bytes }
        : unavailable('failed');
    }, error => {
      if (active && epoch === memoryEpoch) pageMemory = unavailable(failure(error));
    }).finally(() => {
      if (epoch === memoryEpoch) inFlight = false;
    });
  }

  function stop() {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    disconnect();
    document?.removeEventListener('visibilitychange', reset);
    signal?.removeEventListener('abort', stop);
  }

  function schedule() {
    const due = clock() + interval;
    timer = setTimeout(() => {
      if (!active) return;
      const hidden = document?.visibilityState === 'hidden';
      if (!hidden) sampleMemory();
      try {
        callback({
          timestamp: new Date().toISOString(),
          visibility: document ? hidden ? 'hidden' : 'visible' : 'unknown',
          eventLoopDelayMs: hidden ? unavailable('background') : measured(Math.max(0, clock() - due)),
          cpuPressure: hidden ? unavailable('background') : pressure,
          pageMemoryBytes: hidden ? unavailable('background') : pageMemory,
        });
      } catch (error) {
        stop();
        onError?.(error);
      }
      if (active) schedule();
    }, interval);
  }

  function reset() {
    // Pre-hide estimates can resolve after the page is restored from the history cache.
    if (document?.visibilityState === 'hidden') {
      memoryEpoch++;
      inFlight = false;
      if (includeMemory) pageMemory = unavailable(pageMemoryAvailable() ? 'pending' : 'unsupported');
    }
    clearTimeout(timer);
    if (active) schedule();
  }

  document?.addEventListener('visibilitychange', reset);
  signal?.addEventListener('abort', stop, { once: true });
  schedule();
  return stop;
}
