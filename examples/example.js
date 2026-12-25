import { detectDevice, profileDevice, monitorDevice } from './device-profiler.js';
import { version, revision } from './version.js';

const byId = id => document.getElementById(id);
const detect = byId('detect');
const run = byId('run');
const cancel = byId('cancel');
const monitor = byId('monitor');
const download = byId('export');
const status = byId('status');
const result = byId('result');
const extended = byId('extended');
const source = byId('version');

source.textContent = `Device Profiler ${version} · ${revision.slice(0, 7)}`;
if (/^[a-f0-9]{40}$/.test(revision)) {
  source.href += `/tree/${revision}`;
}
let controller;
let stop;
let output;

function show(value) {
  output = value;
  result.textContent = JSON.stringify(value, null, 2);
  download.disabled = false;
}

async function task(work, cancellable) {
  detect.disabled = run.disabled = extended.disabled = true;
  cancel.disabled = !cancellable;
  try {
    await work();
  } catch (error) {
    status.textContent = `Unable to finish: ${error.message}`;
  } finally {
    detect.disabled = run.disabled = extended.disabled = false;
    cancel.disabled = true;
    controller = undefined;
  }
}

detect.onclick = () => task(async () => {
  status.textContent = 'Detecting capabilities…';
  show(await detectDevice());
  status.textContent = 'Detection complete';
}, false);

const labels = {
  detect: 'Detecting capabilities',
  cpu: 'Measuring CPU',
  memory: 'Touching a bounded memory buffer',
  gpu: 'Measuring WebGPU',
  storage: 'Measuring browser storage',
};
run.onclick = () => task(async () => {
  controller = new AbortController();
  const profile = await profileDevice({
    signal: controller.signal,
    mode: extended.checked ? 'extended' : 'quick',
    onProgress: stage => { status.textContent = labels[stage] + '…'; },
  });
  show(profile);
  status.textContent = {
    complete: 'Benchmark finished',
    cancelled: 'Benchmark cancelled. Partial results are shown.',
    deadline: 'Time budget reached. Partial results are shown.',
  }[profile.status];
}, true);
cancel.onclick = () => controller?.abort();

monitor.onclick = () => {
  if (stop) {
    stop();
    stop = undefined;
    monitor.textContent = 'Start monitoring';
    monitor.setAttribute('aria-pressed', 'false');
    return;
  }
  byId('live').hidden = false;
  byId('update').textContent = 'Waiting for the first observation.';
  stop = monitorDevice(update => {
    byId('update').textContent = JSON.stringify(update, null, 2);
  }, { pageMemory: true });
  monitor.textContent = 'Stop monitoring';
  monitor.setAttribute('aria-pressed', 'true');
};

download.onclick = () => {
  const blob = new Blob([JSON.stringify({ version, revision, result: output }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'device-profile.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
