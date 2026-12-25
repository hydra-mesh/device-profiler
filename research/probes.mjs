import { detectCapabilities } from '@localmode/core';
import { detectWasmFeatures, runFingerprint } from '@localmode/bench';
import { BENCHMARKS, runSuite } from 'webgpu-bench-core';
import { Bench } from 'tinybench';
import { simd, threads } from 'wasm-feature-detect';
import { detectDevice, profileDevice } from '../dist/index.js';
import { jsMatmul } from 'candidate-matmul';
import { WebGPUMemoryBenchmark } from 'candidate-gpu-memory-benchmark';

const milliseconds = async fn => {
  const start = performance.now();
  const result = await fn();
  return { wallMs: performance.now() - start, result };
};
const repeated = async fn => {
  const results = [];
  for (let index = 0; index < 3; index++) results.push(await milliseconds(fn));
  return results;
};
const observed = async fn => {
  try { return await fn(); } catch (error) { return { error: String(error) }; }
};

export async function collect() {
  const report = {};
  report.identity = {
    userAgent: navigator.userAgent,
    isolated: crossOriginIsolated,
    hardwareConcurrency: navigator.hardwareConcurrency,
  };
  report.detect = await repeated(detectDevice);
  report.wasmFeatureDetect = await repeated(async () => ({ simd: await simd(), threads: await threads() }));
  report.localModeCore = await observed(() => repeated(detectCapabilities));
  report.localModeBench = await observed(() => repeated(async () => ({
    wasm: await detectWasmFeatures(),
    matmul: await runFingerprint({ n: 96, minDurationMs: 16 }),
  })));
  report.tinybench = await observed(() => repeated(async () => {
    const data = new Uint32Array(4096);
    const task = () => {
      for (let index = 0; index < data.length; index++) {
        data[index] = Math.imul(data[index], 1664525) + 1013904223;
      }
    };
    const bench = new Bench({ time: 18, iterations: 3, warmupTime: 6, warmupIterations: 3 });
    bench.add('affine', task);
    await bench.run();
    const result = bench.tasks[0].result;
    return {
      state: result.state,
      iterations: result.latency?.samplesCount,
      elementsPerSecond: result.throughput?.p50 * data.length,
      checksum: data[0],
    };
  }));
  report.matmulBench = await observed(() => repeated(async () => {
    const n = 128;
    const a = Float64Array.from({ length: n * n }, (_, index) => (index % 17) / 17);
    const b = Float64Array.from({ length: n * n }, (_, index) => (index % 19) / 19);
    const result = await jsMatmul.run(n, a, b);
    if (!Number.isFinite(result.sample) || result.sample <= 0) throw new Error('Matrix output validation failed');
    return result;
  }));
  report.matmulWorkerScaling = await observed(() => repeated(async () => {
    const workers = Array.from({ length: 2 }, () => new Worker('./matrix-worker.js', { type: 'module' }));
    function response(worker) {
      return new Promise((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message));
      });
    }
    const run = worker => {
      const result = response(worker);
      worker.postMessage('run');
      return result;
    };
    try {
      await Promise.all(workers.map(response));
      const serial = await milliseconds(async () => [await run(workers[0]), await run(workers[0])]);
      const parallel = await milliseconds(() => Promise.all(workers.map(run)));
      return { serial, parallel, speedup: serial.wallMs / parallel.wallMs };
    } finally {
      workers.forEach(worker => worker.terminate());
    }
  }));
  report.webAiMicrokernels = await observed(async () => {
    const { default: Microkernels } = await import('./microkernels.mjs');
    return repeated(async () => {
      const stdout = [];
      await Microkernels({ arguments: ['16384', '1d'], print: line => stdout.push(line) });
      const value = Number(stdout.join('\n').match(/^total mac vector run time:\s*([\d.eE+-]+)/m)?.[1]);
      return { macVectorMs: Number.isFinite(value) ? value : null, validationFailed: stdout.some(line => line.startsWith('Failed ')) };
    });
  });
  report.webtyp = await observed(() => repeated(async () => {
    const go = new globalThis.Go();
    const { instance } = await WebAssembly.instantiateStreaming(fetch('./device.wasm'), go.importObject);
    return new Promise((resolve, reject) => {
      globalThis.finishWebtyp = payload => resolve(JSON.parse(payload));
      go.run(instance).catch(reject);
    });
  }));
  report.profile = await repeated(() => profileDevice({ timeBudgetMs: 4500 }));
  report.gpuSuite = await observed(() => repeated(async () => {
    const results = [];
    for await (const sample of runSuite({
      benchmarks: BENCHMARKS.filter(bench => ['read-linear', 'f32-fma-scalar', 'f16-fma-scalar', 'i32-mad-scalar'].includes(bench.id)),
      rows: 256, cols: 256, targetMs: 3, targetDispatchMs: 2, minRounds: 3, maxRounds: 3,
      warmups: 1, idleMs: 0, cooldownMs: 0, maxCooldowns: 0, computeThreads: 16384, computeIterations: 16,
    })) {
      if (sample.status === 'running') continue;
      results.push({
        id: sample.id, status: sample.status, medianMs: sample.stats?.median, timingMethod: sample.timingMethod,
        bestMetric: sample.metricValue, timesMs: sample.timesMs, message: sample.message,
      });
    }
    return results;
  }));
  report.pooledCopy = await observed(async () => {
    const { measureCopyGBps } = await import('./pooled-gpuspeed.mjs');
    return repeated(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return { available: false };
      return { reportedGBps: await measureCopyGBps(adapter, { mb: 4, copies: 8, passes: 5 }) };
    });
  });
  report.memoryStressCandidateBounded = await observed(async () => {
    const candidate = new WebGPUMemoryBenchmark();
    candidate.log = () => {};
    candidate.updateMetrics = () => {};
    if (!await candidate.checkSupport()) return { available: false };
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    candidate.device = device;
    try {
      return await repeated(async () => {
        await candidate.allocateBuffer(64 * 1024);
        await device.queue.onSubmittedWorkDone();
        const allocatedBytes = candidate.allocatedMemory;
        candidate.clearMemory();
        return { allocatedBytes, releasedBytes: candidate.allocatedMemory };
      });
    } finally {
      device.destroy();
    }
  });
  return report;
}
