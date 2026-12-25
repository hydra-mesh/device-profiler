import { build } from 'esbuild';
import { chromium, firefox, webkit } from '@playwright/test';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { platform, release, arch, cpus } from 'node:os';

const root = process.cwd();
const generated = resolve('.generated/research');
const sources = resolve(process.env.RESEARCH_SOURCES ?? generated);
await mkdir(generated, { recursive: true });
const refs = {
  device: ['webtyp/device', '40631a5b25837bce1a975c1bdda95e1d9c0f02ec'],
  'webai-compute-benchmark': ['GoogleChrome/webai-compute-benchmark', 'ec74159f633bf5faff9d2e07003e4637fea4ac87'],
  'matmul-bench': ['concept-collection/matmul-bench', 'e8b285839ac49738ef0cca6b49b17e9a05c51e20'],
  'webgpu-memory-benchmark': ['rjfwhite/webgpu-memory-benchmark', 'de155f38af22815ab1502179b3df3ef591f93f41'],
};
for (const [name, [repo, sha]] of Object.entries(refs)) {
  const dir = join(sources, name);
  try {
    const current = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (current === sha) continue;
  } catch {
    // The pinned checkout can be created on the first run.
  }
  if (sources !== generated) throw new Error(`Expected ${dir} to be checked out at ${sha}`);
  await mkdir(dir, { recursive: true });
  execFileSync('git', ['init', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'fetch', '--depth=1', `https://github.com/${repo}.git`, sha], { stdio: 'inherit' });
  execFileSync('git', ['-C', dir, 'checkout', '--detach', sha], { stdio: 'ignore' });
}
const go = process.env.RESEARCH_GO ?? 'go';
const goroot = execFileSync(go, ['env', 'GOROOT'], { encoding: 'utf8' }).trim();
const goProject = join(generated, 'gowrapper');
await mkdir(goProject, { recursive: true });
await cp('research/webtyp.go', join(goProject, 'main.go'));
await writeFile(join(goProject, 'go.mod'), `module profiler-research\n\ngo 1.26.8\n\nrequire webtyp.com/device v0.0.0\nreplace webtyp.com/device => ${JSON.stringify(join(sources, 'device'))}\n`);
execFileSync(go, ['build', '-mod=mod', '-trimpath', '-ldflags=-s -w', '-o', join(generated, 'device.wasm'), '.'], {
  cwd: goProject, stdio: 'inherit', env: { ...process.env, GOOS: 'js', GOARCH: 'wasm' },
});
await cp(join(goroot, 'lib/wasm/wasm_exec.js'), join(generated, 'wasm_exec.js'));
const micro = join(sources, 'webai-compute-benchmark/resources/experimental/src/microkernels/build');
for (const name of ['microkernels.mjs', 'microkernels.wasm']) await cp(join(micro, name), join(generated, name));

const pooledSource = 'https://pooled.run/room/gpuspeed.js';
const pooledSha256 = '3ea111e0303b998ac31859310e202ac352518988a5ad23090419d6eaf1d861ef';
const pooledFile = join(generated, 'pooled-gpuspeed.mjs');
const pooledBytes = process.env.RESEARCH_POOLED_FILE
  ? await readFile(process.env.RESEARCH_POOLED_FILE)
  : execFileSync('curl', ['-fsSL', '--max-time', '20', pooledSource]);
if (createHash('sha256').update(pooledBytes).digest('hex') !== pooledSha256) {
  throw new Error('Pooled source changed. Review it before updating its pinned hash.');
}
await writeFile(pooledFile, pooledBytes);

const options = {
  bundle: true, minify: true, format: 'esm', target: 'es2022', write: false,
  external: ['./microkernels.mjs', './pooled-gpuspeed.mjs'], nodePaths: [resolve('research/node_modules')],
  alias: {
    'candidate-matmul': join(sources, 'matmul-bench/src/methods/jsMatmul.ts'),
    'candidate-gpu-memory-benchmark': join(sources, 'webgpu-memory-benchmark/src/benchmarks/WebGPUMemoryBenchmark.js'),
  },
};
const files = ['probes', 'gpu-memory', 'matrix-worker'];
for (const name of files) {
  const output = await build({ ...options, entryPoints: [`research/${name}.mjs`] });
  await writeFile(join(generated, `${name}.js`), output.outputFiles[0].contents);
}
const bundleBytes = {};
for (const expression of [
  "export { detectCapabilities } from '@localmode/core';",
  "export { detectWasmFeatures, runFingerprint } from '@localmode/bench';",
  "export { BENCHMARKS, runSuite } from 'webgpu-bench-core';",
  "export { getWebGPUMemoryUsage } from 'webgpu-memory';",
  "export { Bench } from 'tinybench';",
  "export { simd, threads } from 'wasm-feature-detect';",
  "export { jsMatmul } from 'candidate-matmul';",
  "export { WebGPUMemoryBenchmark } from 'candidate-gpu-memory-benchmark';",
]) {
  const result = await build({ ...options, stdin: { contents: expression, resolveDir: root } });
  bundleBytes[expression.split("'")[1]] = result.outputFiles[0].contents.length;
}
for (const file of ['device.wasm', 'wasm_exec.js', 'microkernels.wasm', 'microkernels.mjs', 'pooled-gpuspeed.mjs']) {
  bundleBytes[file] = (await stat(join(generated, file))).size;
}

await writeFile(join(generated, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Candidate experiments</title><script src="./wasm_exec.js"></script>');
const port = '4182';
const url = `http://127.0.0.1:${port}/`;
const server = spawn(process.execPath, ['scripts/serve.mjs', generated, port], { stdio: 'inherit' });
const engines = [
  ['chromium-cpu', chromium, { args: ['--disable-webgpu'] }],
  ['firefox', firefox, {}],
  ['webkit', webkit, {}],
  ['chromium-swiftshader', chromium, { channel: 'chromium', args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader'] }],
];
const report = { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, refs, pooledSource, pooledSha256, bundleBytes, browsers: {} };
try {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  for (const [name, engine, launch] of engines) {
    if (process.env.RESEARCH_BROWSER && process.env.RESEARCH_BROWSER !== name) continue;
    console.log(`Running ${name}`);
    let browser;
    try {
      browser = await engine.launch(launch);
      const page = await browser.newPage();
      await page.goto(url);
      const collect = page.evaluate(async () => (await import('./probes.js')).collect());
      const result = await Promise.race([collect, new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Candidate browser run exceeded 90 seconds')), 90000).unref();
      })]);
      const gpu = await browser.newPage();
      await gpu.goto(url);
      result.gpuMemory = await gpu.evaluate(async () => {
        try {
          const adapter = await navigator.gpu?.requestAdapter();
          if (!adapter) return { available: false };
          const device = await adapter.requestDevice();
          const start = performance.now();
          for (let index = 0; index < 32; index++) {
            device.createBuffer({ size: 4096, usage: GPUBufferUsage.COPY_DST }).destroy();
          }
          const untrackedMs = performance.now() - start;
          device.destroy();
          const { trial } = await import('./gpu-memory.js');
          return { untrackedMs, ...await trial() };
        } catch (error) {
          return { error: String(error) };
        }
      });
      report.browsers[name] = { version: browser.version(), ...result };
    } catch (error) {
      report.browsers[name] = { error: String(error) };
    } finally {
      await browser?.close();
    }
  }
  await writeFile(process.env.RESEARCH_OUTPUT ?? 'research/results.json', JSON.stringify(report, null, 2) + '\n');
} finally {
  server.kill();
}
