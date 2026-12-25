import { test, expect } from '@playwright/test';

test('GPU cancellation releases late devices and prevents writes after pipeline setup', async ({ page }) => {
  await page.goto('/tests/');
  const results = await page.evaluate(async () => {
    const { profileDevice } = await import('/dist/index.js');
    // Keep the mock independent of browser WebGPU support and worker speed.
    globalThis.Worker = undefined;
    globalThis.GPUBufferUsage ??= { COPY_SRC: 4, COPY_DST: 8, STORAGE: 128, MAP_READ: 1 };

    async function cancelDuring(stage) {
      const controller = new AbortController();
      const started = Promise.withResolvers();
      const pending = Promise.withResolvers();
      const counts = { devicesDestroyed: 0, buffersCreated: 0, buffersDestroyed: 0, writes: 0 };
      const device = {
        lost: new Promise(() => {}),
        destroy() { counts.devicesDestroyed++; },
        createBuffer() {
          counts.buffersCreated++;
          return { destroy() { counts.buffersDestroyed++; } };
        },
        createShaderModule() {},
        createComputePipelineAsync() {
          started.resolve();
          return pending.promise;
        },
        createBindGroup() {},
        queue: { writeBuffer() { counts.writes++; } },
      };
      const adapter = {
        features: new Set(),
        limits: { maxBufferSize: 65536, maxStorageBufferBindingSize: 65536 },
        requestDevice() {
          if (stage === 'pipeline') return Promise.resolve(device);
          started.resolve();
          return pending.promise;
        },
      };
      Object.defineProperty(navigator, 'gpu', {
        configurable: true, value: { requestAdapter: async () => adapter },
      });
      const result = profileDevice({ signal: controller.signal, storage: false });
      await started.promise;
      if (stage === 'device') {
        controller.abort();
        await result;
        pending.resolve(device);
      } else {
        // Abort between settlement of the pipeline race and the GPU continuation.
        pending.resolve({ getBindGroupLayout() {} });
        queueMicrotask(() => queueMicrotask(() => controller.abort()));
      }
      const { status, gpu } = await result;
      return { status, gpu, ...counts };
    }

    return [await cancelDuring('device'), await cancelDuring('pipeline')];
  });

  for (const [index, result] of results.entries()) {
    expect(result).toEqual({
      status: 'cancelled', gpu: { status: 'unavailable', reason: 'cancelled' },
      devicesDestroyed: 1, buffersCreated: index * 3, buffersDestroyed: index * 3, writes: 0,
    });
  }
});
