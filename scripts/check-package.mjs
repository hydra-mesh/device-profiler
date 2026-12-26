import { chromium } from '@playwright/test';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** Load the installed bundle in a fresh browser origin with only the README import mapped. */
async function checkBrowser(project, name) {
  const bundle = await readFile(join(project, 'node_modules', name, 'dist/index.js'));
  const browser = await chromium.launch({ args: ['--disable-webgpu'] });
  try {
    const page = await browser.newPage();
    await page.route('http://localhost/**', route => route.request().url().endsWith('/index.js')
      ? route.fulfill({ contentType: 'text/javascript', body: bundle })
      : route.fulfill({ contentType: 'text/html', body:
        `<script type="importmap">{"imports":{"${name}":"/index.js"}}</script>` }));
    await page.goto('http://localhost/');
    const profile = await page.evaluate(async () => {
      const { profileDevice } = await import('@hydra-mesh/device-profiler');
      return JSON.parse(JSON.stringify(await profileDevice()));
    });
    assert.equal(profile.status, 'complete');
    assert.equal(profile.cpu.status, 'measured');
    assert.equal(profile.memory.status, 'measured');
    assert.equal(profile.capabilities.storage.origin.status, 'estimated');
    assert.equal(profile.gpu.status, 'unavailable');
    assert.equal(profile.storage.value.cleanup, 'removed');
  } finally {
    await browser.close();
  }
}

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Run using npm run test:package');
const root = process.cwd();
await mkdir('.generated', { recursive: true });
const folder = await mkdtemp(resolve('.generated', 'package-'));
const npm = (args, cwd = root) => execFileSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8' });
try {
  const [pack] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', folder]));
  const expected = ['LICENSE', 'README.md', 'THIRD-PARTY-NOTICES.md', 'dist/index.d.ts', 'dist/index.js', 'dist/types.d.ts', 'package.json'];
  const actual = pack.files.map(entry => entry.path).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Unexpected package contents: ${actual}`);
  const artifact = process.env.DEVICE_PROFILER_GIT_SPEC ?? join(folder, pack.filename);
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const code = `import { detectDevice, profileDevice, monitorDevice } from '${pkg.name}';
if (!(await detectDevice()).wasm.available) throw new Error('WASM validation missing');
const profile = await profileDevice({ gpu: false, storage: false });
if (profile.schemaVersion !== 1) throw new Error('Schema mismatch');
monitorDevice(() => {})();
`;
  for (const language of ['javascript', 'typescript']) {
    const project = join(folder, language);
    await mkdir(project);
    await writeFile(join(project, 'package.json'), '{"private":true,"type":"module"}\n');
    npm(['install', '--no-audit', '--no-fund', artifact], project);
    if (language === 'javascript') {
      await checkBrowser(project, pkg.name);
      await writeFile(join(project, 'consumer.mjs'), code);
      execFileSync(process.execPath, ['consumer.mjs'], { cwd: project, stdio: 'inherit' });
    } else {
      await writeFile(join(project, 'consumer.ts'), `import type { DeviceProfile } from '${pkg.name}';\n${code}\nconst typed: DeviceProfile = profile;\nconsole.log(typed.schemaVersion);\n`);
      execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--module',
        'NodeNext', '--target', 'ES2022', 'consumer.ts'], { cwd: project, stdio: 'inherit' });
      execFileSync(process.execPath, ['consumer.js'], { cwd: project, stdio: 'inherit' });
    }
  }
  if (!process.env.DEVICE_PROFILER_GIT_SPEC) {
    await mkdir('reports/distribution', { recursive: true });
    await copyFile(artifact, join('reports/distribution', pack.filename));
  }
  console.log(`Verified ${pack.size} byte package in separate JavaScript and TypeScript projects`);
} finally {
  await rm(folder, { recursive: true, force: true });
}
