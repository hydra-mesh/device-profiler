import type { Observation, SampleSeries, UnavailableReason } from './types.js';

export const KiB = 1024;
export const MiB = KiB * KiB;

export function unavailable<T = never>(reason: UnavailableReason): Extract<Observation<T>, { status: 'unavailable' }> {
  return { status: 'unavailable', reason };
}

export function measured<T>(value: T): Observation<T> {
  return { status: 'measured', value };
}

/** Convert equal batches to rates and flag weak evidence without inventing missing samples. */
export function series(unit: SampleSeries['unit'], units: number, elapsedMs: number[]): Observation<SampleSeries> {
  const samples = elapsedMs.map(ms => units * 1000 / ms).filter(rate => Number.isFinite(rate) && rate > 0);
  if (!samples.length) return unavailable('timer-resolution');
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const warnings: NonNullable<SampleSeries['warnings']> = [];
  if (samples.length < elapsedMs.length) warnings.push('incomplete');
  if (elapsedMs.some(ms => ms > 0 && ms < 1)) warnings.push('short-interval');
  if (max > min * 2) warnings.push('high-spread');
  return measured({
    unit, samples, min, max, warnings,
    median: sorted.length % 2 ? sorted[mid] : sorted[mid - 1] / 2 + sorted[mid] / 2,
  });
}

/** Validate before scheduling work. The native getter also accepts signals from other frames. */
export function readSignal(options: { signal?: AbortSignal }): AbortSignal | undefined {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('Expected an options object');
  }
  const { signal } = options;
  if (signal !== undefined) {
    Reflect.get(AbortSignal.prototype, 'aborted', signal);
    if (typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function') {
      throw new TypeError('Expected an AbortSignal');
    }
  }
  return signal;
}

export function bounded(value: number | undefined, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.floor(value)))
    : fallback;
}

export function failure(error: unknown): UnavailableReason {
  if (error === 'cancelled' || error === 'deadline' || error === 'device-lost' ||
      error === 'timer-resolution' || error === 'unsupported' || error === 'background' || error === 'restricted' || error === 'failed') return error;
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'SecurityError' || name === 'NotAllowedError' || name === 'QuotaExceededError') return 'restricted';
  if (name === 'NotSupportedError') return 'unsupported';
  return 'failed';
}

export function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason;
}

// Release ownership of a resource that arrives after its caller has left.
export function abortable<T>(operation: Promise<T>, signal: AbortSignal, discard?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    operation.then(value => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) discard?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    }).catch(reject);
  });
}

export function deadline(ms: number, parent?: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort('cancelled');
  if (parent?.aborted) cancel();
  else parent?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort('deadline'), ms);
  return {
    signal: controller.signal,
    background: () => controller.abort('background'),
    close() {
      clearTimeout(timer);
      parent?.removeEventListener('abort', cancel);
    },
  };
}

export async function attempt<T>(signal: AbortSignal, work: () => Promise<Observation<T>>): Promise<Observation<T>> {
  try {
    assertActive(signal);
    return await work();
  } catch (error) {
    return unavailable(failure(error));
  }
}
