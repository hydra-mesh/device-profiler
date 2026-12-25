import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

await mkdir('site', { recursive: true });
await cp('examples', 'site', { recursive: true });
await cp('dist/index.js', 'site/device-profiler.js');
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
let revision = process.env.GITHUB_SHA ?? 'local';
if (revision === 'local') {
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // A source archive may have no Git metadata.
  }
}
await writeFile('site/version.js', `export const version = ${JSON.stringify(version)};\nexport const revision = ${JSON.stringify(revision)};\n`);
await writeFile('site/.nojekyll', '');
