/** Research-only source instrumentation; production source and defaults stay untouched. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { releasedOptions } from '../../src/core/release.ts';
import type { ComposeOptions, composeState as ComposeFunction } from '../../src/core/generators/compose.ts';
import { modelFingerprint } from '../../src/io/provenance.ts';

const root = resolve('.');
const out = resolve(process.argv[2] ?? 'prep/out/avalanche_ablation');
const pilot = resolve('prep/out/avalanche_pilot');
mkdirSync(out, { recursive: true });
const sourceDir = join(out, 'instrumented');
mkdirSync(sourceDir, { recursive: true });
const original = JSON.parse(readFileSync(join(pilot, 'manifest.json'), 'utf8'));
if (JSON.stringify(original.fingerprint) !== JSON.stringify(modelFingerprint())) {
  throw new Error('Pilot model fingerprint differs; regenerate the pilot first');
}
function replaceOnce(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2) throw new Error(`Instrumentation anchor not unique: ${from}`);
  return text.replace(from, to);
}
function imports(text: string, source: string): string {
  return text.replace(/(from\s+['"])(\.[^'"]+)(['"])/g,
    (_, a, p, b) => a + pathToFileURL(resolve(dirname(source), p)).href + b);
}
const controlsPath = join(sourceDir, 'controls.mts');
writeFileSync(controlsPath, 'export const omitted = new Set<string>();\n');
const controlsImport = `import { omitted } from '${pathToFileURL(controlsPath).href}';\n`;
const graphoPath = resolve('src/core/generators/graphoelements.ts');
let grapho = imports(readFileSync(graphoPath, 'utf8'), graphoPath);
grapho = replaceOnce(grapho, '    used.add(generator);',
  "    if (omitted.has('event_' + generator)) return;\n    used.add(generator);");
const copiedGrapho = join(sourceDir, 'graphoelements.mts');
writeFileSync(copiedGrapho, controlsImport + grapho);
const composePath = resolve('src/core/generators/compose.ts');
let compose = imports(readFileSync(composePath, 'utf8'), composePath);
compose = replaceOnce(compose, pathToFileURL(graphoPath).href, pathToFileURL(copiedGrapho).href);
compose = replaceOnce(compose, '      projectInto(out, signal, gen);',
  "      if (!omitted.has('rhythm_' + spec.generator)) projectInto(out, signal, gen);");
compose = replaceOnce(compose,
  '  for (const source of infraAdditive) projectInto(out, source.signal, source.generator);',
  "  if (!omitted.has('infra_voltage')) for (const source of infraAdditive) projectInto(out, source.signal, source.generator);");
const copiedCompose = join(sourceDir, 'compose.mts');
writeFileSync(copiedCompose, controlsImport + compose);
const { composeState } = await import(pathToFileURL(copiedCompose).href) as { composeState: typeof ComposeFunction };
const { omitted } = await import(pathToFileURL(controlsPath).href) as { omitted: Set<string> };
const optionArms: Record<string, ComposeOptions> = {
  no_background_envelope: { backgroundEnvelopeDepth: 0 },
  no_resp_amplitude: { amplitudeModulation: false },
  no_resp_exponent: { chiModulation: false },
  no_resp_artifact: { movementArtifact: false },
  no_infra_gain: { infraSlowModulation: false },
  no_graphoelements: { suppressGraphoelements: true },
};
const common = [...Object.keys(optionArms), 'no_infra_voltage'];
const stateArms = {
  wake_ec: [...common, 'no_rhythm_alpha', 'no_rhythm_beta'],
  n2: [...common, 'no_rhythm_theta', 'no_event_spindle_fast', 'no_event_spindle_slow', 'no_event_kc'],
  n3: [...common, 'no_rhythm_delta', 'no_rhythm_theta', 'no_event_delta', 'no_event_spindle_fast', 'no_event_spindle_slow'],
};
const records: { state: string; seed: number; arm: string; path: string }[] = [];
const verification: object[] = [];
for (const state of ['wake_ec', 'n2', 'n3'] as const) {
  for (const seed of original.seeds as number[]) {
    omitted.clear();
    const baseline = composeState(seed, state, original.fs * original.durationS, original.fs, releasedOptions());
    const buffer = (channels: Float64Array[]) => Buffer.concat(channels.map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
    const oldFile = join(pilot, `${state}_${seed}_full.f64`);
    if (!buffer(baseline.channels).equals(readFileSync(oldFile))) throw new Error('Instrumented baseline differs from pilot');
    verification.push({ state, seed, baselineBitIdentical: true });
    for (const arm of ['full', 'minimal']) {
      records.push({ state, seed, arm, path: join(pilot, `${state}_${seed}_${arm}.f64`) });
    }
    // Independent generators are keyed substreams. Muting sums preserves all latent event draws.
    for (const arm of stateArms[state]) {
      omitted.clear();
      if (!optionArms[arm]) omitted.add(arm.slice(3));
      const options = releasedOptions(optionArms[arm] ?? {});
      const result = composeState(seed, state, original.fs * original.durationS, original.fs, options);
      if (JSON.stringify(result.events) !== JSON.stringify(baseline.events)) throw new Error('Ablation changed event schedule');
      if (result.channels.some(c => c.some(v => !Number.isFinite(v)))) throw new Error('Non-finite fixture');
      const path = join(out, `${state}_${seed}_${arm}.f64`);
      writeFileSync(path, buffer(result.channels));
      records.push({ state, seed, arm, path });
    }
    console.log(`${state} ${seed}: baseline verified; ${stateArms[state].length} removals generated`);
  }
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ ...original,
  pilotDirectory: pilot, records, verification, optionArms, stateArms,
  note: 'Muting infra voltage preserves the full-model background variance budget. Event removal mutes voltage only, retaining latent timings and other event couplings. no_event_delta means discrete slow waves; no_rhythm_delta means continuous delta.',
}, null, 2));
