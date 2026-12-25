import { getWebGPUMemoryUsage } from 'webgpu-memory';

export async function trial() {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return { available: false };
  const device = await adapter.requestDevice();
  const baseline = getWebGPUMemoryUsage(device).memory.total;
  const start = performance.now();
  for (let index = 0; index < 32; index++) {
    device.createBuffer({ size: 4096, usage: GPUBufferUsage.COPY_DST }).destroy();
  }
  const trackedMs = performance.now() - start;
  const buffer = device.createBuffer({ size: 4096, usage: GPUBufferUsage.COPY_DST });
  const allocated = getWebGPUMemoryUsage(device).memory.total;
  buffer.destroy();
  const released = getWebGPUMemoryUsage(device).memory.total;
  device.destroy();
  await device.lost;
  return { baseline, allocated, released, trackedMs, afterDeviceDestroyed: getWebGPUMemoryUsage().memory.total };
}
