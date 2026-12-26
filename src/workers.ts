import workerSource from 'profiler-worker-source';
import { abortable, assertActive, deadline, KiB, measured, unavailable } from './common.js';
import type { DeviceProfile, CpuResult, MemoryResult, StorageResult, UnavailableReason } from './types.js';
import type { Job, WorkerStorageResult } from './worker.js';
import { browserNavigator } from './capabilities.js';

function run<T>(job: Job, signal: AbortSignal): Promise<T> {
  assertActive(signal);
  if (typeof Worker !== 'function' || typeof URL.createObjectURL !== 'function') {
    return Promise.reject('unsupported');
  }
  const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined;
    let closed = false;
    // A listener can abort during delivery of the very same worker message.
    function close() {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', abort);
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
      }
      URL.revokeObjectURL(url);
    }
    function abort() {
      close();
      reject(signal.reason);
    }
    try {
      worker = new Worker(url);
      assertActive(signal);
      worker.onmessage = (event: MessageEvent<{ result?: T; reason?: UnavailableReason }>) => {
        close();
        if (event.data.reason) reject(event.data.reason);
        else resolve(event.data.result as T);
      };
      worker.onerror = event => {
        event.preventDefault();
        close();
        reject(new DOMException('Worker could not run', 'SecurityError'));
      };
      worker.onmessageerror = () => {
        close();
        reject(new Error('Worker message could not be decoded'));
      };
      signal.addEventListener('abort', abort, { once: true });
      worker.postMessage(job);
    } catch (error) {
      close();
      reject(error);
    }
  });
}

export async function cpuProbe(cap: number, wasm: { available: boolean; simd: boolean }, signal: AbortSignal) {
  if (cap < KiB) return unavailable<CpuResult>('budget-too-small');
  return measured(await run<CpuResult>({ kind: 'cpu', cap, wasm: wasm.available, simd: wasm.simd }, signal));
}

export async function memoryProbe(bytes: number, signal: AbortSignal) {
  if (bytes < KiB) return unavailable<MemoryResult>('budget-too-small');
  return measured(await run<MemoryResult>({ kind: 'memory', bytes }, signal));
}

async function remove(root: FileSystemDirectoryHandle, name: string, signal?: AbortSignal): Promise<boolean> {
  // Native deletion cannot be cancelled. While the profile still has time,
  // wait for its result. Bound cleanup after cancellation or a late create.
  const active = signal && !signal.aborted;
  const limit = new AbortController();
  const budget = deadline(active ? 1500 : 360, limit.signal);
  let grace: ReturnType<typeof setTimeout> | undefined;
  const shorten = () => { grace = setTimeout(() => limit.abort(), 360); };
  signal?.addEventListener('abort', shorten, { once: true });
  try {
    for (const delay of active ? [0, 50, 250, 650] : [0, 20, 60, 150]) {
      if (delay) {
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer);
            budget.signal.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, delay);
          budget.signal.addEventListener('abort', done, { once: true });
        });
      }
      if (budget.signal.aborted) return false;
      try {
        await abortable(root.removeEntry(name), budget.signal);
        return true;
      } catch (error) {
        if ((error as Error)?.name === 'NotFoundError') return true;
        if (budget.signal.aborted) return false;
        // A terminated worker's file lock can take time to release.
      }
    }
    return false;
  } finally {
    signal?.removeEventListener('abort', shorten);
    clearTimeout(grace);
    budget.close();
  }
}

export async function storageProbe(bytes: number, signal: AbortSignal,
  cleanup: { status: NonNullable<DeviceProfile['storageCleanup']> }) {
  if (bytes < KiB) return unavailable<StorageResult>('budget-too-small');
  const storage = browserNavigator()?.storage;
  if (typeof storage?.getDirectory !== 'function' || typeof Worker !== 'function') {
    return unavailable<StorageResult>('unsupported');
  }
  const root = await abortable(storage.getDirectory(), signal);
  assertActive(signal);
  const suffix = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
  const name = `device-profiler-${suffix}.tmp`;
  // A pending create can outlive cancellation. Its late completion still owns removal.
  const creation = root.getFileHandle(name, { create: true });
  cleanup.status = 'pending';
  const file = await abortable(creation, signal, () => { void remove(root, name); }).catch(error => {
    if (!signal.aborted) cleanup.status = 'not-needed';
    throw error;
  });
  let result: WorkerStorageResult;
  let removed: boolean;
  try {
    result = await run<WorkerStorageResult>({ kind: 'storage', bytes, file }, signal);
  } finally {
    // Cleanup only owns a successfully opened file. Let probe errors reach attempt().
    removed = await remove(root, name, signal);
    cleanup.status = removed ? 'removed' : 'failed';
  }
  return measured({ ...result, cleanup: removed ? 'removed' as const : 'failed' as const });
}
