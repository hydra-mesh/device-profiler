import { simd, threads } from 'wasm-feature-detect';
import { abortable, attempt, failure, KiB, unavailable } from './common.js';
import type { Capabilities, GpuAdapter, Observation } from './types.js';

export function browserNavigator(): Navigator | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator;
}

/** Optional APIs can throw on property access under browser privacy policies. */
function available(check: () => boolean): boolean {
  try {
    return check();
  } catch {
    return false;
  }
}

export function pressureAvailable(): boolean {
  return available(() => typeof Reflect.get(globalThis, 'PressureObserver') === 'function');
}

export interface PageMemoryPerformance extends Performance {
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
}

export function pageMemoryAvailable(): boolean {
  return available(() => typeof performance !== 'undefined' &&
    typeof (performance as PageMemoryPerformance).measureUserAgentSpecificMemory === 'function');
}

function numberObservation(read: () => unknown, status: 'reported' | 'estimated', scale = 1): Observation<number> {
  try {
    const value = read();
    return typeof value === 'number' && Number.isSafeInteger(value * scale) && value > 0
      ? { status, value: value * scale }
      : unavailable('unsupported');
  } catch (error) {
    return unavailable(failure(error));
  }
}

/** Reject partial limits before they can become a buffer size or a null JSON field. */
function summarizeAdapter(adapter: GPUAdapter): GpuAdapter {
  const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
  if (![maxBufferSize, maxStorageBufferBindingSize].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('Invalid WebGPU buffer limits');
  }
  const info = adapter.info as GPUAdapterInfo | undefined;
  const fallback = typeof info?.isFallbackAdapter === 'boolean' ? info.isFallbackAdapter : null;
  const description = [info?.vendor, info?.architecture, info?.device, info?.description].join(' ');
  return {
    acceleration: fallback || /swiftshader|llvmpipe|lavapipe|software|basic render|warp/i.test(description)
      ? 'software' : 'unknown',
    fallback,
    shaderF16: adapter.features.has('shader-f16'),
    timestampQuery: adapter.features.has('timestamp-query'),
    maxBufferBytes: maxBufferSize,
    maxStorageBindingBytes: maxStorageBufferBindingSize,
  };
}

/** Keep a denied storage getter or estimate local to storage observations. */
async function inspectStorage(nav: Navigator | undefined, signal: AbortSignal): Promise<Capabilities['storage']> {
  let opfsApi = false;
  try {
    const storage = nav?.storage;
    opfsApi = available(() => typeof storage?.getDirectory === 'function');
    const estimate = storage?.estimate;
    const estimateApi = typeof estimate === 'function';
    const origin = await attempt(signal, async () => {
      if (!storage || !estimateApi) return unavailable('unsupported');
      const { usage, quota } = await abortable(estimate.call(storage), signal);
      if (typeof usage !== 'number' || typeof quota !== 'number' ||
          !Number.isSafeInteger(usage) || !Number.isSafeInteger(quota) || usage < 0 || quota <= 0) {
        return unavailable('restricted');
      }
      return { status: 'estimated', value: { usageBytes: usage, quotaBytes: quota } };
    });
    return { estimateApi, opfsApi, origin };
  } catch (error) {
    return { estimateApi: false, opfsApi, origin: unavailable(failure(error)) };
  }
}

/** Detect independent capabilities and retain only a validated adapter for profiling. */
export async function inspect(signal: AbortSignal): Promise<{ capabilities: Capabilities; adapter?: GPUAdapter }> {
  const nav = browserNavigator();
  const crossOriginIsolated = globalThis.crossOriginIsolated === true;
  const wasm = available(() => typeof WebAssembly !== 'undefined' &&
    WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
  let adapter: GPUAdapter | undefined;

  const [hasSimd, hasThreads, webgpu, storage] = await Promise.all([
    wasm && !signal.aborted ? simd().catch(() => false) : false,
    wasm && crossOriginIsolated && !signal.aborted ? threads().catch(() => false) : false,
    attempt(signal, async () => {
      if (!nav?.gpu) return unavailable('unsupported');
      const candidate = await abortable(nav.gpu.requestAdapter(), signal);
      if (!candidate) return unavailable('no-adapter');
      const value = summarizeAdapter(candidate);
      adapter = candidate;
      return { status: 'reported', value };
    }),
    inspectStorage(nav, signal),
  ]);

  return { adapter, capabilities: {
    secureContext: globalThis.isSecureContext === true,
    crossOriginIsolated,
    workerApi: available(() => typeof Worker === 'function'),
    logicalProcessors: numberObservation(() => nav?.hardwareConcurrency, 'reported'),
    approximateDeviceMemoryBytes: numberObservation(
      () => (nav as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory, 'estimated', KiB ** 3,
    ),
    wasm: { available: wasm, simd: hasSimd, threads: hasThreads },
    webgpu,
    storage,
    monitoring: { computePressureApi: pressureAvailable(), pageMemoryApi: pageMemoryAvailable() },
  } };
}
