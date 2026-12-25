import { simd, threads } from 'wasm-feature-detect';
import { abortable, attempt, KiB, unavailable } from './common.js';
import type { Capabilities, GpuAdapter, Observation } from './types.js';

export function browserNavigator(): Navigator | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator;
}

export function pressureAvailable(): boolean {
  return 'PressureObserver' in globalThis;
}

export interface PageMemoryPerformance extends Performance {
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
}

export function pageMemoryAvailable(): boolean {
  return typeof performance !== 'undefined' &&
    typeof (performance as PageMemoryPerformance).measureUserAgentSpecificMemory === 'function';
}

function numberObservation(value: unknown, status: 'reported' | 'estimated', scale = 1): Observation<number> {
  return typeof value === 'number' && Number.isFinite(value * scale) && value > 0
    ? { status, value: value * scale }
    : unavailable('unsupported');
}

function summarizeAdapter(adapter: GPUAdapter): GpuAdapter {
  const info = adapter.info as GPUAdapterInfo | undefined;
  const fallback = typeof info?.isFallbackAdapter === 'boolean' ? info.isFallbackAdapter : null;
  const description = [info?.vendor, info?.architecture, info?.device, info?.description].join(' ');
  return {
    acceleration: fallback || /swiftshader|llvmpipe|lavapipe|software|basic render|warp/i.test(description)
      ? 'software' : 'unknown',
    fallback,
    shaderF16: adapter.features.has('shader-f16'),
    timestampQuery: adapter.features.has('timestamp-query'),
    maxBufferBytes: adapter.limits.maxBufferSize,
    maxStorageBindingBytes: adapter.limits.maxStorageBufferBindingSize,
  };
}

export async function inspect(signal: AbortSignal): Promise<{ capabilities: Capabilities; adapter?: GPUAdapter }> {
  const nav = browserNavigator();
  const storage = nav?.storage;
  const crossOriginIsolated = globalThis.crossOriginIsolated === true;
  const wasm = typeof WebAssembly !== 'undefined' &&
    WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  let adapter: GPUAdapter | undefined;

  const [hasSimd, hasThreads, webgpu, origin] = await Promise.all([
    wasm && !signal.aborted ? simd().catch(() => false) : false,
    wasm && crossOriginIsolated && !signal.aborted ? threads().catch(() => false) : false,
    attempt(signal, async () => {
      if (!nav?.gpu) return unavailable('unsupported');
      adapter = (await abortable(nav.gpu.requestAdapter(), signal)) ?? undefined;
      return adapter ? { status: 'reported', value: summarizeAdapter(adapter) } : unavailable('no-adapter');
    }),
    attempt(signal, async () => {
      if (typeof storage?.estimate !== 'function') return unavailable('unsupported');
      const { usage, quota } = await abortable(storage.estimate(), signal);
      if (typeof usage !== 'number' || typeof quota !== 'number' ||
          !Number.isFinite(usage) || !Number.isFinite(quota) || usage < 0 || quota <= 0) {
        return unavailable('restricted');
      }
      return { status: 'estimated', value: { usageBytes: usage, quotaBytes: quota } };
    }),
  ]);

  return { adapter, capabilities: {
    secureContext: globalThis.isSecureContext === true,
    crossOriginIsolated,
    workerApi: typeof Worker === 'function',
    logicalProcessors: numberObservation(nav?.hardwareConcurrency, 'reported'),
    approximateDeviceMemoryBytes: numberObservation(
      (nav as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory, 'estimated', KiB ** 3,
    ),
    wasm: { available: wasm, simd: hasSimd, threads: hasThreads },
    webgpu,
    storage: {
      estimateApi: typeof storage?.estimate === 'function',
      opfsApi: typeof storage?.getDirectory === 'function',
      origin,
    },
    monitoring: { computePressureApi: pressureAvailable(), pageMemoryApi: pageMemoryAvailable() },
  } };
}
