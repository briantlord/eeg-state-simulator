/** Re-run the archived workflows against one candidate. Scenarios retain
 * their original default paths when invoked separately. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import pkg from '../../package.json' with { type: 'json' };

const app = process.argv[2] ? pathToFileURL(resolve(process.argv[2])) :
  new URL(`../../prep/out/phase22/EEG-Simulator-${pkg.version}.html`, import.meta.url);
const checksum = () => createHash('sha256').update(readFileSync(app)).digest('hex');
const initial = checksum();
for (const id of ['0.20.0', 'mixer-v1', 'artifacts-v1', 'lab-v1', 'studio-v1', 'release-v1']) {
  const script = new URL(`../../docs/validation/${id}/check-offline.mjs`, import.meta.url);
  console.log('Checking', id);
  const child = spawnSync(process.execPath, [fileURLToPath(script)], {
    env: { ...process.env, EEGSIM_RELEASE_URL: app.href },
    stdio: 'inherit',
  });
  if (child.status !== 0) process.exit(child.status || 1);
  if (initial !== checksum()) throw new Error('Release artifact changed during verification.');
}
console.log('Verified six offline workflows for', initial);
