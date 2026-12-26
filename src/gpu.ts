import { abortable, assertActive, measured, series, unavailable } from './common.js';
import type { GpuResult } from './types.js';

const shader = `
@group(0) @binding(0) var<storage, read_write> data: array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  var value = data[id.x];
  for (var i = 0u; i < 32u; i += 1u) {
    value = value * 0.5 + 0.25;
  }
  data[id.x] = value;
}
`;

/** Measures copy and compute rates and releases the dedicated device on every exit. */
export async function gpuProbe(adapter: GPUAdapter, cap: number, signal: AbortSignal) {
  const size = Math.floor(Math.min(cap / 3, 1024 * 1024, adapter.limits.maxStorageBufferBindingSize,
    adapter.limits.maxBufferSize) / 256) * 256;
  if (size < 4096) return unavailable<GpuResult>('budget-too-small');

  const start = performance.now();
  const device = await abortable(adapter.requestDevice(), signal, late => late.destroy());
  const buffers: GPUBuffer[] = [];
  let lost = false;
  const deviceLost = device.lost.then(() => {
    lost = true;
    throw 'device-lost';
  });
  // An early defeat of the race still leaves the native loss promise alive.
  void deviceLost.catch(() => {});
  const wait = <T>(promise: Promise<T>) => abortable(Promise.race([promise, deviceLost]), signal);
  const buffer = (size: number, usage: number) => {
    const created = device.createBuffer({ size, usage });
    buffers.push(created);
    return created;
  };
  // Cancellation or loss can occur after a wait settles but before its continuation.
  const assertReady = () => {
    assertActive(signal);
    if (lost) throw 'device-lost';
  };
  const submit = (encode: (encoder: GPUCommandEncoder) => void) => {
    assertReady();
    const encoder = device.createCommandEncoder();
    encode(encoder);
    device.queue.submit([encoder.finish()]);
    return wait(device.queue.onSubmittedWorkDone());
  };

  try {
    // requestDevice can resolve with a device whose lost promise has already settled.
    await Promise.resolve();
    assertReady();
    const src = buffer(size, GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    const dst = buffer(size, GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE);
    const readback = buffer(8, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    const computeElements = Math.min(size / 4, 65536);
    const pipeline = await wait(device.createComputePipelineAsync({
      layout: 'auto', compute: { module: device.createShaderModule({ code: shader }), entryPoint: 'main' },
    }));
    assertReady();
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: dst } }],
    });
    device.queue.writeBuffer(src, 0, new Float32Array([0.25]));
    device.queue.writeBuffer(src, size - 4, new Float32Array([0.125]));
    const setupMs = performance.now() - start;

    async function read(first: number, last: number, offset: number) {
      await submit(encoder => {
        encoder.copyBufferToBuffer(dst, 0, readback, 0, 4);
        encoder.copyBufferToBuffer(dst, offset, readback, 4, 4);
      });
      assertReady();
      await wait(readback.mapAsync(GPUMapMode.READ));
      try {
        assertReady();
        const words = new Float32Array(readback.getMappedRange());
        if (words[0] !== first || words[1] !== last) throw new Error('GPU validation failed');
      } finally {
        readback.unmap();
      }
    }

    const copies = 16;
    const dispatches = 4;
    const copy = () => submit(encoder => {
      for (let index = 0; index < copies; index++) encoder.copyBufferToBuffer(src, 0, dst, 0, size);
    });
    const dispatch = () => submit(encoder => {
      // Separate passes keep read/write dependencies between dispatches explicit.
      for (let index = 0; index < dispatches; index++) {
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(computeElements / 64);
        pass.end();
      }
    });

    await copy();
    const copyMs = [];
    for (let sample = 0; sample < 3; sample++) {
      const start = performance.now();
      await copy();
      copyMs.push(performance.now() - start);
    }
    await read(0.25, 0.125, size - 4);

    await dispatch();
    const computeMs = [];
    for (let sample = 0; sample < 3; sample++) {
      const start = performance.now();
      await dispatch();
      computeMs.push(performance.now() - start);
    }
    await read(0.5, 0.5, (computeElements - 1) * 4);
    return measured({
      setupMs, copyBytes: size, computeElements,
      queueCopy: series('bytes/s', size * copies, copyMs),
      fp32: series('elements/s', computeElements * dispatches, computeMs),
    });
  } finally {
    for (const buffer of buffers) buffer.destroy();
    device.destroy();
  }
}
