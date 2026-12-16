/** Node-only content identity for the model and its calibration inputs. */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

export function fileDigest(path: string): string {
  return createHash('sha256').update(readFileSync(join(ROOT, path))).digest('hex');
}

export function modelFingerprint() {
  const textDigest = (path: string): string => createHash('sha256')
    .update(readFileSync(join(ROOT, path), 'utf8').replaceAll('\r\n', '\n')).digest('hex');
  // Keep the full registry digest for the research readers. Also bind the slim
  // projection actually loaded by the generator, even for standalone CLI calls
  // that do not run registry:check or exercise every state during calibration.
  const files: string[] = ['gen/registry-runtime.json', 'src/analysis/aasm.ts', 'data/models/spectral_model_v3.json',
    'data/models/n3_model_v4.json', 'data/models/regional_model_v5.json',
    'data/models/traveling_model_v6.json', 'data/models/adaptive_model_v7.json',
    'data/models/individual_model_v8.json'];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  };
  walk('src/core');
  const implementation = createHash('sha256');
  for (const path of files.map((p) => relative(ROOT, join(ROOT, p)).replaceAll('\\', '/')).sort()) {
    // Canonical newlines make a source identity portable across Git's Windows checkout policy.
    implementation.update(path + '\0').update(readFileSync(join(ROOT, path), 'utf8').replaceAll('\r\n', '\n'));
  }
  return {
    registrySha256: textDigest('gen/registry.json'),
    projectionSha256: textDigest('data/projection_10_20.json'),
    // The lead field does not encode the AP coordinates used for slow-wave travel delays.
    montageSha256: textDigest('data/montage_10_20.json'),
    implementationSha256: implementation.digest('hex'),
  };
}
