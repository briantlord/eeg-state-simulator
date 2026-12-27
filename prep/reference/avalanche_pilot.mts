/** Continuous research fixtures; no changes to released generator defaults. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { composeState, type ComposeOptions } from '../../src/core/generators/compose.ts';
import { ALL_CHANNELS } from '../../src/core/generators/projection.ts';
import { releasedOptions } from '../../src/core/release.ts';
import { modelFingerprint } from '../../src/io/provenance.ts';
import { applyReference, type ReferenceMode } from '../../src/analysis/referencing.ts';

const out = resolve(process.argv[2] ?? 'prep/out/avalanche_pilot');
mkdirSync(out, { recursive: true });
const fs = 256;
const durationS = 300;
const seeds = [110201, 110202, 110203];
const references: ReferenceMode[] = ['as-generated', 'linked-mastoid', 'average', 'laplacian'];
// Export the application's exact reference operators, rather than reimplementing them.
const basis = ALL_CHANNELS.map((_, c) => Float64Array.from(ALL_CHANNELS, (_, j) => +(c === j)));
const matrices = Object.fromEntries(references.map(r =>
  [r, applyReference(basis, r).channels.map(row => Array.from(row))]));
const minimal: ComposeOptions = {
  snrDb: -Infinity, // exact zero oscillation gain; serialized explicitly below
  suppressGraphoelements: true, infraSlow: false,
  movementArtifact: false, amplitudeModulation: false, chiModulation: false,
  eventRespirationCoupling: false, backgroundEnvelopeDepth: 0,
  injectedCoupling: false, lineNoise: false,
};
const manifest = {
  fs, durationS, seeds, channels: ALL_CHANNELS, matrices,
  fingerprint: modelFingerprint(),
  description: 'Minimal = state-specific aperiodic background, local residuals and sensor noise; full = released EEG.',
  options: { minimal: releasedOptions(minimal), full: releasedOptions() },
};
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest,
  (_, v) => v === -Infinity ? '-Infinity (zero linear source gain)' : v, 2));
for (const state of ['wake_ec', 'n2', 'n3'] as const) {
  for (const seed of seeds) {
    for (const arm of ['minimal', 'full'] as const) {
      const result = composeState(seed, state, fs * durationS, fs, manifest.options[arm]);
      if (result.channels.some(c => c.some(v => !Number.isFinite(v)))) throw new Error('Non-finite fixture');
      const raw = Buffer.concat(result.channels.map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
      writeFileSync(join(out, `${state}_${seed}_${arm}.f64`), raw);
      console.log(`${state} ${seed} ${arm}: ${durationS}s`);
    }
  }
}
