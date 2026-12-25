import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Run using npm run test:package');
const root = process.cwd();
await mkdir('.generated', { recursive: true });
const folder = await mkdtemp(resolve('.generated', 'package-'));
const npm = (args, cwd = root) => execFileSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8' });
try {
  const [pack] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', folder]));
  const expected = ['README.md', 'THIRD-PARTY-NOTICES.md', 'dist/index.d.ts', 'dist/index.js', 'dist/types.d.ts', 'package.json'];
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
      await writeFile(join(project, 'consumer.mjs'), code);
      execFileSync(process.execPath, ['consumer.mjs'], { cwd: project, stdio: 'inherit' });
    } else {
      await writeFile(join(project, 'consumer.ts'), `import type { DeviceProfile } from '${pkg.name}';\n${code}\nconst typed: DeviceProfile = profile;\nconsole.log(typed.schemaVersion);\n`);
      execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--module',
        'NodeNext', '--target', 'ES2022', 'consumer.ts'], { cwd: project, stdio: 'inherit' });
      execFileSync(process.execPath, ['consumer.js'], { cwd: project, stdio: 'inherit' });
    }
  }
  console.log(`Verified ${pack.size} byte package in separate JavaScript and TypeScript projects`);
} finally {
  await rm(folder, { recursive: true, force: true });
}
