import { bounded, failure, measured, unavailable } from './common.js';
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
  if (options.signal?.aborted) return () => {};
  const interval = bounded(options.intervalMs, 2000, 250, 60000);
  const document = globalThis.document as Document | undefined;
  const Observer = (globalThis as typeof globalThis & { PressureObserver?: ObserverConstructor }).PressureObserver;
  const perf = globalThis.performance as PageMemoryPerformance;
  let active = true;
  let pressure: MonitorUpdate['cpuPressure'] = unavailable(Observer ? 'pending' : 'unsupported');
  let observer: NativeObserver | undefined;
  let pageMemory: MonitorUpdate['pageMemoryBytes'] = unavailable(
    options.pageMemory ? (pageMemoryAvailable() ? 'pending' : 'unsupported') : 'disabled',
  );
  let inFlight = false;
  let nextMemory = 0;
  let timer: ReturnType<typeof setTimeout>;
  const clock = () => perf?.now() ?? Date.now();

  if (Observer) {
    try {
      observer = new Observer(records => {
        const state = records.at(-1)?.state;
        if (active && (state === 'nominal' || state === 'fair' || state === 'serious' || state === 'critical')) {
          pressure = { status: 'reported', value: state };
        }
      });
      void Promise.resolve(observer.observe('cpu', { sampleInterval: interval })).then(() => {
        if (!active) observer?.disconnect();
      }, error => {
        if (active) pressure = unavailable(failure(error));
        observer?.disconnect();
      });
    } catch (error) {
      observer?.disconnect();
      pressure = unavailable(failure(error));
    }
  }

  function sampleMemory() {
    if (!options.pageMemory || !pageMemoryAvailable() || inFlight || clock() < nextMemory) return;
    inFlight = true;
    nextMemory = clock() + 30000;
    void Promise.resolve().then(() => {
      if (active) return perf.measureUserAgentSpecificMemory?.();
    }).then(result => {
      if (!active) return;
      pageMemory = result && Number.isFinite(result.bytes) && result.bytes >= 0
        ? { status: 'estimated', value: result.bytes }
        : unavailable('failed');
    }, error => {
      if (active) pageMemory = unavailable(failure(error));
    }).finally(() => { inFlight = false; });
  }

  function stop() {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    observer?.disconnect();
    document?.removeEventListener('visibilitychange', reset);
    options.signal?.removeEventListener('abort', stop);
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
        options.onError?.(error);
      }
      if (active) schedule();
    }, interval);
  }

  function reset() {
    clearTimeout(timer);
    if (active) schedule();
  }

  document?.addEventListener('visibilitychange', reset);
  options.signal?.addEventListener('abort', stop, { once: true });
  schedule();
  return stop;
}
