import workerSource from 'profiler-worker-source';
import { abortable, assertActive, deadline, failure, KiB, measured, unavailable } from './common.js';
import type { CpuResult, MemoryResult, StorageResult, UnavailableReason } from './types.js';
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
    function close() {
      signal.removeEventListener('abort', abort);
      worker?.terminate();
      URL.revokeObjectURL(url);
    }
    function abort() {
      close();
      reject(signal.reason);
    }
    try {
      worker = new Worker(url);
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

async function remove(root: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  // A terminated worker's file lock can take a turn to release.
  for (const delay of [0, 10, 30, 80]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const budget = deadline(60);
    try {
      await abortable(root.removeEntry(name), budget.signal);
      return true;
    } catch (error) {
      if ((error as Error)?.name === 'NotFoundError') return true;
    } finally {
      budget.close();
    }
  }
  return false;
}

export async function storageProbe(bytes: number, signal: AbortSignal) {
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
  let result: WorkerStorageResult;
  let removed = false;
  try {
    const file = await abortable(creation, signal, () => { void remove(root, name); });
    try {
      result = await run<WorkerStorageResult>({ kind: 'storage', bytes, file }, signal);
    } finally {
      removed = await remove(root, name);
    }
  } catch (error) {
    const reason = failure(error);
    const operation = unavailable<never>(reason);
    if (!removed && !signal.aborted) {
      removed = await remove(root, name);
    }
    if (!removed && !signal.aborted) {
      return measured({ fileBytes: bytes, cleanup: 'failed' as const, writeAndFlush: operation, warmRead: operation });
    }
    return unavailable<StorageResult>(reason);
  }
  return measured({ ...result, cleanup: removed ? 'removed' as const : 'failed' as const });
}
