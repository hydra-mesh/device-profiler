import { profileDevice } from './device-profiler.js';
import { version, revision } from './version.js';

const el = id => document.getElementById(id);
el('build').textContent = version + ' · ' + revision.slice(0, 7);
const metrics = [
  ['CPU · JS', 'cpu', 'javascript', 'M elem/s'],
  ['Geheugen', 'memory', 'touch', 'MB/s'],
  ['GPU · kopie', 'gpu', 'queueCopy', 'MB/s'],
  ['GPU · FP32', 'gpu', 'fp32', 'M elem/s'],
  ['Cache lezen', 'storage', 'warmRead', 'MB/s'],
  ['Schrijven', 'storage', 'writeAndFlush', 'MB/s'],
];
let report, controller;
function render() {
  const profiles = report?.profiles ?? [];
  const rows = metrics.map(([label, stage, key, unit]) => {
    const values = [];
    const excluded = { incompleteRound: 0, unavailable: 0, warnings: 0 };
    const reasons = {};
    for (const p of profiles) {
      const rate = p[stage].value?.[key];
      if (p.status !== 'complete') excluded.incompleteRound++;
      else if (rate?.status !== 'measured') excluded.unavailable++;
      else if (rate.value.warnings?.length) {
        excluded.warnings++;
        for (const reason of rate.value.warnings) reasons[reason] = (reasons[reason] ?? 0) + 1;
      } else values.push(rate.value.median);
    }
    values.sort((a,b) => a-b);
    const n = values.length;
    const median = n ? (values[Math.floor((n-1)/2)] + values[Math.floor(n/2)]) / 2 : null;
    if (report) report.summary[key] = { median, usable: n, excluded, reasons, unit: unit === 'MB/s' ? 'bytes/s' : 'elements/s' };
    const row = document.createElement('tr');
    const display = n ? (median / 1e6).toLocaleString('nl-BE', { maximumSignificantDigits: 3 }) + ' ' + unit : '—';
    for (const value of [label, display, n + '/' + profiles.length]) {
      row.insertCell().textContent = value;
    }
    return row;
  });
  el('results').replaceChildren(...rows);
  el('diagnostics').textContent = profiles.length ? ['warmRead', 'writeAndFlush'].map(key => {
    const { excluded, reasons } = report.summary[key];
    const label = key === 'warmRead' ? 'Cache lezen' : 'Schrijven';
    return label + ' · ' + excluded.unavailable + ' niet beschikbaar, ' +
      (reasons['short-interval'] ?? 0) + ' te kort, ' + (reasons['high-spread'] ?? 0) +
      ' met grote spreiding, ' + (reasons.incomplete ?? 0) + ' met ontbrekende tijdmetingen.';
  }).join('\n') : '';
  const adapters = new Set(profiles.map(p => {
    const gpu = p.capabilities.webgpu;
    if (gpu.status === 'unavailable') return 'niet beschikbaar (' + gpu.reason + ')';
    return gpu.value.acceleration === 'software' ? 'softwarematig' : 'adapter gevonden, fysieke versnelling onbevestigd';
  }));
  if (report) el('adapter').textContent = 'WebGPU · ' + ([...adapters].join(' / ') || 'nog geen meetronde');
}
render();

function stop(reason) {
  if (!controller || controller.signal.aborted) return;
  report.status = reason;
  controller.abort();
}
el('stop').onclick = () => stop('cancelled');
document.addEventListener('visibilitychange', () => { if (document.hidden) stop('background'); });
window.addEventListener('pagehide', () => stop('background'));

el('start').onclick = async () => {
  const rounds = Number(el('rounds').value);
  controller = new AbortController();
  const { signal } = controller;
  const options = { mode: rounds === 3 ? 'quick' : 'extended', timeBudgetMs: 15000 };
  report = {
    format: 'device-profiler-laptop-v1', version, revision, rounds, options,
    userReported: { webgpu: el('diagnostic').value, gpuModel: el('model').value.trim() },
    userAgent: el('browser').checked ? navigator.userAgent : undefined,
    status: 'running', warmup: null, profiles: [], summary: {},
  };
  el('settings').disabled = el('start').disabled = el('save').disabled = true;
  el('stop').disabled = false;
  el('preview').textContent = '';
  el('progress').max = rounds + 1;
  el('progress').value = 0;
  render();
  try {
    for (let i = 0; i <= rounds && !signal.aborted; i++) {
      const label = i ? 'Ronde ' + i + ' van ' + rounds : 'Opwarmen';
      el('status').textContent = label;
      const p = await profileDevice({ ...options, signal, onProgress(stage) {
        el('status').textContent = label + ' · ' + stage;
      } });
      if (i) report.profiles.push(p);
      else report.warmup = p;
      el('progress').value = i + 1;
      render();
      if (['failed', 'pending'].includes(p.storageCleanup)) stop('cleanup');
      if (p.status !== 'complete') stop(p.status);
      if (i < rounds && !signal.aborted) await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (!signal.aborted) report.status = 'complete';
  } catch {
    report.status = 'error';
  } finally {
    controller = undefined;
    el('status').textContent = ({
      complete: 'Test afgerond. Bekijk de bruikbare metingen hieronder.',
      background: 'Gestopt omdat het tabblad verborgen werd.',
      cancelled: 'Gestopt op jouw verzoek.',
      deadline: 'Gestopt na het bereiken van de tijdslimiet.',
      cleanup: 'Gestopt omdat het opruimen van de opslag niet bevestigd is.',
      error: 'De test is mislukt.',
    })[report.status];
    el('stop').disabled = true;
    el('settings').disabled = el('start').disabled = el('save').disabled = false;
    el('preview').textContent = JSON.stringify(report, null, 2);
  }
};

el('save').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([el('preview').textContent], { type: 'application/json' }));
  link.download = 'laptop-' + revision.slice(0, 7) + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
};
