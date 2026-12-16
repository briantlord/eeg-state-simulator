/** Research-only decomposition of a frozen Pooled v9 recording in microvolts.
 * full.f64 is the original channel-major signal. parts.f64 has shape
 * [part, bipolar lead, sample]. Both use little-endian float64.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { endianness } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeState, type ComposeResult } from '../../src/core/generators/compose.ts';
import { replayEventWaveform } from '../../src/core/generators/graphoelements.ts';
import { individualTruth, type IndividualRecipe } from '../../src/core/generators/individualModel.ts';
import { ALL_CHANNELS } from '../../src/core/generators/projection.ts';
import { REGIONAL_MODEL } from '../../src/core/generators/regionalModel.ts';
import { N3_MODEL } from '../../src/core/generators/slowWaveModel.ts';
import { TRAVELING_MODEL } from '../../src/core/generators/travelingModel.ts';
import { scalarValue } from '../../src/core/registry.ts';
import { RELEASE_CALIBRATION, releasedOptions } from '../../src/core/release.ts';
import { resolveSpectrum } from '../../src/core/spectrum.ts';
import { assertSeed } from '../../src/core/validation.ts';
import { modelFingerprint } from '../../src/io/provenance.ts';
import adaptive from '../../data/models/adaptive_model_v7.json' with { type: 'json' };

const usage = 'Usage: sigma_panel.mts SEED PARTICIPANT NEWFOLDER';
const modelSha256 = '2c7ef3d5f4800f9de2b34ff43ab85bcd951ccbdc58f45deb2b0071dafce11f91';
const parts = ['gain', 'residual', 'fast', 'slow', 'other', 'noEvents'] as const;
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

function seedNumber(input: string) {
  if (!/^\d{1,10}$/.test(input)) throw new RangeError('Expected a decimal uint32 seed');
  const value = Number(input);
  assertSeed(value);
  return value;
}

function f64le(x: Float64Array) {
  const b = Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  return endianness() === 'LE' ? b : Buffer.from(b).swap64();
}

function auxiliaryDigest(run: ComposeResult) {
  const { respiration, cardiac, eventPhaseSummaries } = run.truth;
  return createHash('sha256').update(JSON.stringify({ respiration, cardiac, eventPhaseSummaries }))
    .update(f64le(run.respirationBelt)).update(f64le(run.respirationPhase)).update(f64le(run.ecg))
    .digest('hex');
}

function checkMatch(full: ComposeResult, suppressed: ComposeResult) {
  for (const key of ['events', 'respirationPhase', 'respirationBelt', 'ecg', 'rPeaks'] as const) {
    assert.deepEqual(full[key], suppressed[key], key);
  }
  // Only the applied event gain and the intentional gain probe may differ.
  assert.equal(suppressed.truth.graphoelementGain, 0);
  assert.deepEqual(suppressed.truth, {
    ...full.truth, graphoelementGain: 0, individualModel: suppressed.truth.individualModel,
  });
}

function bipolar(rows: Float64Array[]) {
  const [fp1, fp2, cz, pz, o1, o2] = ['Fp1', 'Fp2', 'Cz', 'Pz', 'O1', 'O2']
    .map(name => rows[ALL_CHANNELS.indexOf(name)]!);
  const n = rows[0]!.length;
  const front = new Float64Array(n), back = new Float64Array(n);
  for (let i = 0; i < n; ++i) {
    front[i] = .5 * (fp1![i]! + fp2![i]!) - cz![i]!;
    back[i] = pz![i]! - .5 * (o1![i]! + o2![i]!);
  }
  return [f64le(front), f64le(back)];
}

function decompose(full: ComposeResult, noEvents: Float64Array[], doubled: Float64Array[]) {
  const n = full.channels[0]!.length;
  const empty = () => ALL_CHANNELS.map(() => new Float64Array(n));
  const counts = {fast: 0, slow: 0, other: 0};
  const projected = {fast: empty(), slow: empty(), other: empty()};
  for (const event of full.events) {
    const type = event.type === 'spindle_fast' ? 'fast' : event.type === 'spindle_slow' ? 'slow' : 'other';
    counts[type]++;
    const wave = replayEventWaveform(event);
    const {startSample, delaySamples, weights} = event.projection;
    for (const [c, row] of projected[type].entries()) {
      const start = startSample + delaySamples[c]!;
      // Clip at the recording edges only. Events can straddle epoch boundaries.
      const stop = Math.min(wave.length, n-start);
      for (let i = Math.max(0, -start); i < stop; i++) {
        row[start+i] = row[start+i]! + weights[c]! * wave[i]!;
      }
    }
  }

  // adaptContinuous is affine in the gains. Differencing the 2x and 1x
  // suppressed runs isolates only the gain-sensitive field, not all sigma.
  const gain = doubled; // Reuse the scratch probe in place.
  const residual = empty();
  let maxError = 0;
  for (const [c, original] of full.channels.entries()) {
    const base = noEvents[c]!, field = gain[c]!, rest = residual[c]!;
    const fast = projected.fast[c]!, slow = projected.slow[c]!, other = projected.other[c]!;
    for (let i = 0; i < n; i++) {
      field[i] = field[i]! - base[i]!;
      rest[i] = base[i]! - field[i]!;
      fast[i] = fast[i]! * full.truth.graphoelementGain;
      slow[i] = slow[i]! * full.truth.graphoelementGain;
      other[i] = other[i]! * full.truth.graphoelementGain;
      const events = fast[i]! + slow[i]! + other[i]!;
      maxError = Math.max(maxError, Math.abs(original[i]! - base[i]! - events),
        Math.abs(original[i]! - (field[i]! + rest[i]! + events)));
    }
  }
  assert.ok(maxError < 1e-9, 'Event projection or full signal reconstruction failed');
  const components = {gain, residual, ...projected, noEvents};
  return {bytes: Buffer.concat(parts.flatMap(name => bipolar(components[name]))), counts, maxError};
}

/** The CLI always writes 300 seconds. Tests can run a single epoch. */
export function writeSigmaPanel(args: readonly string[], seconds: 30 | 300 = 300) {
  if (args.length !== 3) throw new Error(usage);
  const seed = seedNumber(args[0]!), participantSeed = seedNumber(args[1]!), out = args[2]!;
  const model = readFileSync(new URL('../fixtures/pooled_model_v9.json', import.meta.url));
  assert.equal(digest(model), modelSha256, 'Unexpected Pooled v9 model');
  const recipe: IndividualRecipe = JSON.parse(model.toString('utf8')).recipe;
  const fs = scalarValue('fs'), n = seconds * fs;
  assert.equal(fs, 256);
  assert.equal(ALL_CHANNELS.length, 21);
  assert.deepEqual(modelFingerprint(), RELEASE_CALIBRATION.fingerprint, 'Stale calibration');
  mkdirSync(out);

  function generate(individualOverride: IndividualRecipe, suppressGraphoelements: boolean) {
    const options = releasedOptions({
      participantSeed, spectralOverride: resolveSpectrum('n3', 'hmc-v3')!,
      slowWaveOverride: N3_MODEL, regionalOverride: REGIONAL_MODEL, travelingOverride: TRAVELING_MODEL,
      adaptiveOverride: adaptive, individualOverride, suppressGraphoelements,
    });
    const run = composeState(seed, 'n3', n, fs, options);
    assert.equal(run.truth.adaptiveModel?.sigmaGain, 1);
    assert.equal(run.truth.regionalModel?.participantSeed, participantSeed);
    assert.deepEqual(run.truth.individualModel, individualTruth(individualOverride, participantSeed));
    assert.equal(run.channels.length, ALL_CHANNELS.length);
    assert.ok(run.channels.every(row => row.length === n && row.every(Number.isFinite)));
    return run;
  }

  const full = generate(recipe, false);
  const suppressed = generate(recipe, true);
  const doubled = generate({...recipe, frontalOffset: recipe.frontalOffset + Math.LN2,
                              posteriorOffset: recipe.posteriorOffset + Math.LN2}, true);
  checkMatch(full, suppressed);
  checkMatch(full, doubled);
  assert.ok(full.truth.graphoelementGain > 0);
  for (const key of ['frontalGain', 'posteriorGain'] as const) {
    assert.ok(Math.abs(doubled.truth.individualModel![key] / full.truth.individualModel![key] - 2) < 1e-12);
  }

  const {bytes, counts, maxError} = decompose(full, suppressed.channels, doubled.channels);
  const raw = Buffer.concat(full.channels.map(f64le));
  const {frontalGain, posteriorGain} = full.truth.individualModel!;
  const meta = {
    seed, participantSeed, fs, n, channels: ALL_CHANNELS, modelSha256,
    eventsSha256: digest(JSON.stringify(full.events)), auxiliarySha256: auxiliaryDigest(full),
    fullSha256: digest(raw), partsSha256: digest(bytes), parts, maxError, counts, frontalGain, posteriorGain,
  };
  writeFileSync(join(out, 'full.f64'), raw, {flag: 'wx'});
  writeFileSync(join(out, 'parts.f64'), bytes, {flag: 'wx'});
  writeFileSync(join(out, 'meta.json'), JSON.stringify(meta) + '\n', {flag: 'wx'});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else writeSigmaPanel(args);
}
