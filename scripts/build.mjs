import { build } from 'esbuild';
import wabtFactory from 'wabt';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const wabt = await wabtFactory();
await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await mkdir('.generated', { recursive: true });
const worker = await build({
  entryPoints: ['src/worker.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  write: false,
  plugins: [{
    name: 'compile-wat',
    setup(build) {
      build.onLoad({ filter: /\.wat$/ }, async args => {
        const module = wabt.parseWat(args.path, await readFile(args.path, 'utf8'), { simd: true });
        try {
          module.validate();
          return { contents: module.toBinary({ canonicalize_lebs: true }).buffer, loader: 'binary' };
        } finally {
          module.destroy();
        }
      });
    },
  }],
});
await writeFile('.generated/worker.js', worker.outputFiles[0].text);
await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  plugins: [{
    name: 'inline-worker',
    setup(build) {
      build.onResolve({ filter: /^profiler-worker-source$/ }, () => ({
        path: fileURLToPath(new URL('../.generated/worker.js', import.meta.url)),
      }));
      build.onLoad({ filter: /[\\/]\.generated[\\/]worker\.js$/ }, async args => ({
        contents: await readFile(args.path, 'utf8'), loader: 'text',
      }));
    },
  }],
});
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.json'], { stdio: 'inherit' });
for (const name of ['assets', 'capabilities', 'common', 'gpu', 'monitor', 'worker', 'workers']) {
  await rm(`dist/${name}.d.ts`, { force: true });
}
