/** Research only. Generate one matched 300 s N3 panel outside the release exporter.
 * node --experimental-strip-types prep/reference/pooled_panel.mts SEED PARTICIPANT OUTDIR MODELJSON
 * OUTDIR must be new. A complete panel contains four channel-major f64le files in
 * microvolts and a final meta.json. The controls use the released v7 and v8 paths.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { endianness } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeState, type ComposeResult } from '../../src/core/generators/compose.ts';
import { individualTruth, INDIVIDUAL_MODEL, type IndividualRecipe } from '../../src/core/generators/individualModel.ts';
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

const usage = 'Usage: pooled_panel.mts SEED PARTICIPANT OUTDIR MODELJSON';
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function seedNumber(input: string): number {
  if (!/^\d{1,10}$/.test(input)) throw new RangeError('Expected a decimal uint32 seed');
  const value = Number(input);
  assertSeed(value);
  return value;
}

function parseRecipe(bytes: Buffer): IndividualRecipe {
  const model = JSON.parse(bytes.toString('utf8'));
  if (model?.id !== 'pooled-v9' || model.stage !== 'frozen' || !model.recipe) {
    throw new Error('Expected frozen pooled-v9 recipe');
  }
  const r: IndividualRecipe = model.recipe;
  individualTruth(r); // The core checks exact keys, finite offsets and bounded spreads.
  // Both substreams have the same variance. The contrast enters with opposite signs.
  if (!(r.sharedSpread ** 2 > r.frontalSpread * r.posteriorSpread)) {
    throw new RangeError('Pooled log gains must have positive covariance');
  }
  return r;
}

function f64le(values: Float64Array): Buffer {
  const bytes = Buffer.from(values.buffer, values.byteOffset, values.byteLength);
  return endianness() === 'LE' ? bytes : Buffer.from(bytes).swap64();
}

function checkMatch(a: ComposeResult, b: ComposeResult) {
  for (const key of ['events', 'respirationPhase', 'respirationBelt', 'ecg', 'rPeaks'] as const) {
    assert.deepEqual(a[key], b[key], key);
  }
  for (const key of ['respiration', 'cardiac', 'eventPhaseSummaries', 'regionalModel', 'graphoelementGain'] as const) {
    assert.deepEqual(a.truth[key], b.truth[key], key);
  }
}

function auxiliaryDigest(run: ComposeResult): string {
  // Direct-core identity, independent of the epoch exporter's JSON serialization.
  const { respiration, cardiac, eventPhaseSummaries } = run.truth;
  return createHash('sha256').update(JSON.stringify({ respiration, cardiac, eventPhaseSummaries }))
    .update(f64le(run.respirationBelt)).update(f64le(run.respirationPhase)).update(f64le(run.ecg))
    .digest('hex');
}

/** The CLI always uses 300 seconds. Tests can exercise the same pipeline on one epoch. */
export function writePanel(args: readonly string[], seconds: 30 | 300 = 300) {
  if (args.length !== 4) throw new Error(usage);
  const seed = seedNumber(args[0]!), participantSeed = seedNumber(args[1]!);
  const folder = args[2]!, bytes = readFileSync(args[3]!);
  const pooled = parseRecipe(bytes);
  const common = { ...pooled, frontalSpread: 0, posteriorSpread: 0 };
  const fs = scalarValue('fs'), n = seconds * fs;
  assert.equal(fs, 256);
  assert.equal(ALL_CHANNELS.length, 21);
  assert.deepEqual(modelFingerprint(), RELEASE_CALIBRATION.fingerprint, 'Stale calibration');
  const candidate = (individualOverride: IndividualRecipe) => releasedOptions({
    participantSeed, spectralOverride: resolveSpectrum('n3', 'hmc-v3')!,
    slowWaveOverride: N3_MODEL, regionalOverride: REGIONAL_MODEL, travelingOverride: TRAVELING_MODEL,
    adaptiveOverride: adaptive, individualOverride,
  });
  const options = {
    'adaptive-v7': releasedOptions({ spectralModel: 'adaptive-v7', participantSeed }),
    'individual-v8': releasedOptions({ spectralModel: 'individual-v8', participantSeed }),
    'pooled-v9': candidate(pooled),
    'common-only': candidate(common),
  };

  // A pre-existing directory, even an empty one, is never reused.
  mkdirSync(folder);
  const arms: Record<string, { sha256: string; frontalGain: number; posteriorGain: number }> = {};
  let first: ComposeResult | undefined;
  for (const [name, opts] of Object.entries(options)) {
    const run = composeState(seed, 'n3', n, fs, opts);
    if (first) checkMatch(first, run);
    else first = run;
    const truth = run.truth;
    assert.equal(truth.spectralModel, opts.spectralModel);
    assert.equal(truth.regionalModel?.participantSeed, participantSeed);
    assert.ok(truth.adaptiveModel);
    const gain = truth.adaptiveModel.sigmaGain;
    if (name === 'adaptive-v7') {
      assert.equal(truth.individualModel, undefined);
    } else {
      assert.equal(gain, 1);
      assert.deepEqual(truth.individualModel,
        individualTruth(opts.individualOverride ?? INDIVIDUAL_MODEL, participantSeed));
    }
    assert.equal(run.channels.length, ALL_CHANNELS.length);
    assert.ok(run.channels.every(x => x.length === n && x.every(Number.isFinite)));
    const raw = Buffer.concat(run.channels.map(f64le));
    writeFileSync(join(folder, name + '.f64'), raw, { flag: 'wx' });
    arms[name] = {
      sha256: digest(raw), frontalGain: truth.individualModel?.frontalGain ?? gain,
      posteriorGain: truth.individualModel?.posteriorGain ?? gain,
    };
  }
  assert.ok(first);
  const meta = {
    seed, participantSeed, fs, n, channels: ALL_CHANNELS, modelSha256: digest(bytes),
    eventsSha256: digest(JSON.stringify(first.events)), auxiliarySha256: auxiliaryDigest(first), arms,
  };
  writeFileSync(join(folder, 'meta.json'), JSON.stringify(meta) + '\n', { flag: 'wx' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else writePanel(args);
}
