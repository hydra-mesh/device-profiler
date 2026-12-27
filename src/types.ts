export type UnavailableReason =
  | 'unsupported' | 'restricted' | 'failed' | 'no-adapter' | 'device-lost'
  | 'cancelled' | 'deadline' | 'disabled' | 'budget-too-small' | 'timer-resolution'
  | 'background' | 'pending';

export type Observation<T> =
  | { status: 'reported' | 'estimated' | 'measured'; value: T }
  | { status: 'unavailable'; reason: UnavailableReason };

export interface GpuAdapter {
  acceleration: 'software' | 'unknown';
  fallback: boolean | null;
  shaderF16: boolean;
  timestampQuery: boolean;
  maxBufferBytes: number;
  maxStorageBindingBytes: number;
}

export interface Capabilities {
  secureContext: boolean;
  crossOriginIsolated: boolean;
  workerApi: boolean;
  logicalProcessors: Observation<number>;
  approximateDeviceMemoryBytes: Observation<number>;
  wasm: { available: boolean; simd: boolean; threads: boolean };
  webgpu: Observation<GpuAdapter>;
  storage: {
    estimateApi: boolean;
    opfsApi: boolean;
    origin: Observation<{ usageBytes: number; quotaBytes: number }>;
  };
  monitoring: { computePressureApi: boolean; pageMemoryApi: boolean };
}

export interface SampleSeries {
  unit: 'elements/s' | 'bytes/s';
  samples: number[];
  /** Diagnostics on the observed batches. Older profiles omit this field. */
  warnings?: ('incomplete' | 'short-interval' | 'high-spread')[];
  median: number;
  min: number;
  max: number;
}

export interface CpuResult {
  setupMs: number;
  javascript: Observation<SampleSeries>;
  wasmScalar: Observation<SampleSeries>;
  wasmSimd: Observation<SampleSeries>;
  workingSetBytes: number;
}

export interface MemoryResult {
  bytes: number;
  touch: Observation<SampleSeries>;
}

export interface GpuResult {
  setupMs: number;
  copyBytes: number;
  computeElements: number;
  queueCopy: Observation<SampleSeries>;
  fp32: Observation<SampleSeries>;
}

export interface StorageSeries extends SampleSeries {
  /** Per timed batch. Calibration and file creation are excluded. */
  passes: number;
  /** All three intervals, including missed timer ticks. */
  elapsedMs: number[];
  /** Clean means all three samples passed the timing checks. */
  quality: 'clean' | 'warning';
}

export interface StorageResult {
  fileBytes: number;
  cleanup: 'removed' | 'failed';
  writeAndFlush: Observation<StorageSeries>;
  warmRead: Observation<StorageSeries>;
}

export type ProfileStage = 'detect' | 'cpu' | 'memory' | 'gpu' | 'storage';

export interface ProfileOptions {
  signal?: AbortSignal;
  mode?: 'quick' | 'extended';
  timeBudgetMs?: number;
  maxTemporaryBytes?: number;
  gpu?: boolean;
  storage?: boolean;
  onProgress?: (stage: ProfileStage) => void;
}

export interface DeviceProfile {
  schemaVersion: 1;
  benchmarkVersion: 3;
  startedAt: string;
  durationMs: number;
  status: 'complete' | 'cancelled' | 'deadline';
  mode: 'quick' | 'extended';
  timeBudgetMs: number;
  maxTemporaryBytes: number;
  capabilities: Capabilities;
  cpu: Observation<CpuResult>;
  memory: Observation<MemoryResult>;
  gpu: Observation<GpuResult>;
  storage: Observation<StorageResult>;
  /** Snapshot independent of probe success. Older profiles omit this field. */
  storageCleanup?: 'not-needed' | 'pending' | 'removed' | 'failed';
}

export interface MonitorOptions {
  intervalMs?: number;
  signal?: AbortSignal;
  pageMemory?: boolean;
  onError?: (error: unknown) => void;
}

export interface MonitorUpdate {
  timestamp: string;
  visibility: 'visible' | 'hidden' | 'unknown';
  eventLoopDelayMs: Observation<number>;
  cpuPressure: Observation<'nominal' | 'fair' | 'serious' | 'critical'>;
  pageMemoryBytes: Observation<number>;
}
