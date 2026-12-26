import scalarKernel from './kernel.wat';
import simdKernel from './kernel-simd.wat';
import { failure, KiB, series, unavailable } from './common.js';
import type { CpuResult, MemoryResult, Observation, SampleSeries, StorageResult } from './types.js';

export type Job =
  | { kind: 'cpu'; cap: number; wasm: boolean; simd: boolean }
  | { kind: 'memory'; bytes: number }
  | { kind: 'storage'; bytes: number; file: FileSystemFileHandle };

export type WorkerStorageResult = Omit<StorageResult, 'cleanup'>;
export type JobResult = CpuResult | MemoryResult | WorkerStorageResult;

interface SyncFile {
  write(bytes: Uint8Array, options: { at: number }): number;
  read(bytes: Uint8Array, options: { at: number }): number;
  flush(): void;
  close(): void;
}

/** Confirm calibration after a cold batch so startup cost cannot set the timed workload alone. */
function sampled(
  run: (rounds: number) => void, unitsPerRound: number, unit: SampleSeries['unit'], maxRounds: number,
): Observation<SampleSeries> {
  let rounds = Math.min(16, maxRounds);
  const timeBatch = () => {
    const start = performance.now();
    run(rounds);
    return performance.now() - start;
  };
  for (;;) {
    let elapsed = timeBatch();
    if (rounds === maxRounds) break;
    if (elapsed >= 4) elapsed = timeBatch();
    if (!Number.isFinite(elapsed)) return unavailable('timer-resolution');
    if (elapsed >= 4) break;
    const growth = Math.min(8, Math.max(2, Math.ceil(6 / Math.max(elapsed, 0.1))));
    rounds = Math.min(maxRounds, rounds * growth);
  }
  const intervals = [timeBatch(), timeBatch(), timeBatch()];
  return series(unit, unitsPerRound * rounds, intervals);
}

function compute(words: Uint32Array, run: (rounds: number) => void): Observation<SampleSeries> {
  let expected = 0;
  return sampled(rounds => {
    run(rounds);
    for (let round = 0; round < rounds; round++) {
      expected = (Math.imul(expected, 1664525) + 1013904223) >>> 0;
    }
    if (words[0] !== expected || words[words.length - 1] !== expected) throw new Error('CPU validation failed');
  }, words.length, 'elements/s', 8192);
}

async function wasmCompute(kernel: Uint8Array<ArrayBuffer>, bytes: number) {
  try {
    const { instance } = await WebAssembly.instantiate(kernel);
    const memory = instance.exports.memory as WebAssembly.Memory;
    const run = instance.exports.run as (bytes: number, rounds: number) => void;
    return compute(new Uint32Array(memory.buffer, 0, bytes / 4), rounds => run(bytes, rounds));
  } catch (error) {
    return unavailable<SampleSeries>(failure(error));
  }
}

async function cpu(job: Extract<Job, { kind: 'cpu' }>): Promise<CpuResult> {
  const start = performance.now();
  const bytes = Math.min(16 * KiB, Math.floor(job.cap / 16) * 16);
  const words = new Uint32Array(bytes / 4);
  const setupMs = performance.now() - start;
  const javascript = compute(words, rounds => {
    for (let round = 0; round < rounds; round++) {
      for (let index = 0; index < words.length; index++) {
        words[index] = Math.imul(words[index], 1664525) + 1013904223;
      }
    }
  });
  // A scalar and a SIMD instance may both await garbage collection after use.
  const wasmBudget = bytes + 2 * 64 * KiB <= job.cap;
  const wasmScalar = job.wasm && wasmBudget
    ? await wasmCompute(scalarKernel, bytes)
    : unavailable<SampleSeries>(job.wasm ? 'budget-too-small' : 'unsupported');
  const wasmSimd = job.simd && wasmBudget
    ? await wasmCompute(simdKernel, bytes)
    : unavailable<SampleSeries>(job.simd ? 'budget-too-small' : 'unsupported');
  return { setupMs, workingSetBytes: bytes, javascript, wasmScalar, wasmSimd };
}

function memory(bytes: number): MemoryResult {
  const words = new Uint32Array(bytes / 4);
  const touch = sampled(rounds => {
    for (let round = 0; round < rounds; round++) {
      words.fill(round + 1);
      // Observe one word per cache line to verify that each region was touched.
      let sum = 0;
      for (let index = 0; index < words.length; index += 16) sum += words[index];
      if (sum !== Math.ceil(words.length / 16) * (round + 1)) throw new Error('Memory validation failed');
    }
  }, bytes, 'bytes/s', Math.max(1, Math.min(256, Math.floor(64 * 1024 * KiB / bytes))));
  return { bytes, touch };
}

async function storage(file: FileSystemFileHandle, bytes: number): Promise<WorkerStorageResult> {
  const handle = file as FileSystemFileHandle & { createSyncAccessHandle?: () => Promise<SyncFile> };
  if (typeof handle.createSyncAccessHandle !== 'function') throw 'unsupported';
  const buffer = new Uint8Array(bytes);
  const access = await handle.createSyncAccessHandle();
  try {
    const writes = [];
    const reads = [];
    const writePasses = 8;
    const readPasses = 16;
    for (let sample = 0; sample < 3; sample++) {
      const expected = 61 + sample;
      for (let index = 0; index < bytes; index++) buffer[index] = expected ^ (index & 255);
      let start = performance.now();
      for (let pass = 0; pass < writePasses; pass++) {
        if (access.write(buffer, { at: 0 }) !== bytes) throw new Error('Short write');
        access.flush();
      }
      writes.push(performance.now() - start);
      buffer.fill(0);
      start = performance.now();
      for (let pass = 0; pass < readPasses; pass++) {
        if (access.read(buffer, { at: 0 }) !== bytes) throw new Error('Short read');
      }
      reads.push(performance.now() - start);
      for (let index = 0; index < bytes; index++) {
        if (buffer[index] !== (expected ^ (index & 255))) throw new Error('Storage validation failed');
      }
    }
    return {
      fileBytes: bytes,
      writeAndFlush: series('bytes/s', bytes * writePasses, writes),
      warmRead: series('bytes/s', bytes * readPasses, reads),
    };
  } finally {
    access.close();
  }
}

globalThis.onmessage = async (event: MessageEvent<Job>) => {
  const job = event.data;
  try {
    let result: JobResult;
    switch (job.kind) {
      case 'cpu': result = await cpu(job); break;
      case 'memory': result = memory(job.bytes); break;
      case 'storage': result = await storage(job.file, job.bytes); break;
    }
    globalThis.postMessage({ result });
  } catch (error) {
    globalThis.postMessage({ reason: failure(error) });
  }
};
