import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { deltaModes, REGIONAL_MODEL } from '../src/core/generators/regionalModel.ts';
import { TRAVELING_MODEL } from '../src/core/generators/travelingModel.ts';
import { INDIVIDUAL_MODEL } from '../src/core/generators/individualModel.ts';
import { ADAPTIVE_MODEL } from '../src/core/generators/adaptiveModel.ts';
import { Rng } from '../src/core/rng/xoshiro128pp.ts';
import { weightsFor } from '../src/core/generators/projection.ts';
import {
  encodeSignal, publishEpochDirectory, publishStagedDirectory, validateEpochDirectory, readVerifiedSignals, writeManifest, type RunManifest,
} from '../src/io/epoch_dir.ts';

function inTempDir(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'eegsim-integrity-'));
  try { run(root); }
  finally {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(resolve(root).startsWith(join(resolve(tmpdir()), 'eegsim-integrity-')));
    rmSync(root, { recursive: true, force: true });
  }
}

function cli(command: string, args: string[], cwd = process.cwd()) {
  const result = spawnSync(process.execPath, [
    '--experimental-strip-types', '--no-warnings', `bin/eegsim-${command}.mts`, ...args,
  ], { cwd, windowsHide: true, encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

test('directory publication refuses a competing destination without removing staged files', () => {
  inTempDir(root => {
    const stage = join(root, 'stage'), out = join(root, 'out');
    mkdirSync(stage);
    mkdirSync(out);
    writeFileSync(join(stage, 'ready'), 'ready');
    assert.throws(() => publishStagedDirectory(stage, out), /already exists/);
    assert.deepEqual(readdirSync(stage), ['ready']);
    assert.deepEqual(readdirSync(out), []);
  });
});

test('standalone export rejects invalid dimensions, seeds and derived gains before writing', () => {
  inTempDir(root => {
    const out = join(root, 'run');
    for (const args of [
      ['--seed', '4294967296'], ['--seed', '-1'], ['--seed', '1.00000000000000001'],
      ['--seed', '0', '--seed', '1'], ['--epochs', '1000000'], ['--snr-db', '7000'],
      ['--snr-db', '-7000'], ['--snr-db', '-Infinity'], ['--resp-rate', '1e-310'], ['--independent-chi-mod-freq', '128'],
    ]) {
      const result = cli('export', ['--out', out, ...args]);
      assert.notEqual(result.status, 0, args.join(' '));
      assert.equal(existsSync(out), false);
    }
    assert.throws(() => encodeSignal([Float64Array.of(0, NaN)]), /non-finite/);
    assert.throws(() => encodeSignal([Float64Array.of(Infinity)]), /non-finite/);
  });
});

test('standalone staging rejects stale output, failed writes and malformed epochs', () => {
  inTempDir(root => {
    const out = join(root, 'run');
    mkdirSync(out);
    const first = cli('export', ['--out', out, '--epochs', '2', '--seed', '4294967295']);
    assert.equal(first.status, 0, first.stderr);
    const manifest: RunManifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    assert.equal(manifest.csv, true);
    assert.equal(manifest.seed, 0xffffffff);
    assert.equal(manifest.state, 'n3');
    assert.match(manifest.provenance.montageSha256, /^[0-9a-f]{64}$/);
    const conflict = cli('export', ['--out', out, '--epochs', '1', '--csv', 'false']);
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stderr, /empty directory/);
    validateEpochDirectory(out, manifest);

    const destination = join(root, 'new');
    assert.throws(() => publishEpochDirectory(destination, manifest, () => {
      throw new Error('interrupted');
    }), /interrupted/);
    assert.throws(() => publishEpochDirectory(destination, manifest, () => {}), /missing record files/);
    assert.throws(() => writeManifest(root, { ...manifest, seed: Infinity }), /non-finite metadata/);
    assert.deepEqual(readdirSync(root), ['run']);

    const path = join(out, 'epoch_00001', 'signal.f64');
    const raw = readFileSync(path);
    const original = Buffer.from(raw);
    const loaded = readVerifiedSignals(out, manifest);
    const n = manifest.epochDuration * manifest.fs;
    assert.deepEqual(encodeSignal(loaded.map(x => x.subarray(n))), original);
    raw.writeDoubleLE(raw.readDoubleLE(8) + 1, 8);
    writeFileSync(path, raw);
    assert.throws(() => validateEpochDirectory(out, manifest), /Checksum mismatch/);
    assert.throws(() => readVerifiedSignals(out, manifest), /Checksum mismatch/);
    writeFileSync(path, original);
    assert.deepEqual(encodeSignal(loaded.map(x => x.subarray(n))), original);
    for (const name of ['epoch_00000/signal.csv', 'epoch_00001/sidecar.json', 'events.json', 'physiology.json']) {
      const f = join(out, name), bytes = readFileSync(f);
      writeFileSync(f, Buffer.concat([bytes, Buffer.from(' ')]));
      assert.throws(() => validateEpochDirectory(out, manifest), /Checksum mismatch/);
      writeFileSync(f, bytes);
    }
    const f = join(out, 'physiology.json'), bytes = readFileSync(f);
    const physiology = JSON.parse(bytes.toString('utf8'));
    physiology.cardiac.rrIntervalsS[0] += 0.1;
    writeFileSync(f, JSON.stringify(physiology));
    assert.throws(() => validateEpochDirectory(out, manifest), /Inconsistent R peaks/);
    writeFileSync(f, bytes);
    validateEpochDirectory(out, manifest);
    raw.writeDoubleLE(NaN, 8);
    writeFileSync(path, raw);
    assert.throws(() => validateEpochDirectory(out, manifest), /Non-finite signal/);
  });
});

test('runtime registry, frozen sleep models and montage participate in calibration and batch identity', () => {
  inTempDir(root => {
    // Exercise real CLIs in an isolated fixture so the calibration and inputs under test
    // never touch the developer's checkout or any concurrent test.
    const modelFile = 'data/models/spectral_model_v3.json';
    const slowWaveFile = 'data/models/n3_model_v4.json';
    const regionalFile = 'data/models/regional_model_v5.json';
    const travelingFile = 'data/models/traveling_model_v6.json';
    const individualFile = 'data/models/individual_model_v8.json';
    const adaptiveFile = 'data/models/adaptive_model_v7.json';
    for (const path of ['src', 'bin', 'gen', 'data', 'package.json', 'tools/replay']) {
      cpSync(path, join(root, path), { recursive: true });
    }
    const batch = ['--out', join(root, 'data-set'), '--records', '1', '--epochs', '1',
      '--seed', '0', '--min-free-gib', '0', '--profile', 'isolated'];
    const first = cli('batch', batch, root);
    assert.equal(first.status, 0, first.stderr);
    // The N3 calibration replay cannot detect a changed wake alpha peak by
    // occupancy. The runtime file must independently affect model identity.
    const runtime = join(root, 'gen/registry-runtime.json');
    const savedRuntime = readFileSync(runtime, 'utf8');
    const registry = JSON.parse(savedRuntime);
    registry.params.alpha_peak.value.v += 1;
    writeFileSync(runtime, JSON.stringify(registry) + '\n');
    assert.match(cli('calibrate', ['--check'], root).stderr, /Calibration contract or inputs changed/);
    assert.match(cli('export', ['--out', join(root, 'wake'), '--state', 'wake_ec'], root).stderr,
      /Calibration inputs changed/);
    assert.match(cli('batch', [...batch, '--verify'], root).stderr, /Calibration is stale/);
    // A valid archive remains readable. Regeneration must also verify the
    // local build, even when the archive has a reviewed historical digest.
    const verify = (...args: string[]) => spawnSync(process.execPath, [
      '--experimental-strip-types', '--no-warnings', 'tools/replay/fixed.mts',
      resolve('docs/validation/0.20.0/report.json'), ...args,
    ], { cwd: root, windowsHide: true, encoding: 'utf8' });
    const metadata = verify();
    assert.equal(metadata.status, 0, metadata.stderr);
    assert.match(verify('--regenerate').stderr, /Local model inputs differ/);
    writeFileSync(runtime, savedRuntime);
    const frozenPath = join(root, modelFile);
    const original = readFileSync(frozenPath, 'utf8');
    const model = JSON.parse(original);
    model.states.n1.backgroundScale += 0.01;
    writeFileSync(frozenPath, JSON.stringify(model));
    assert.match(cli('export', ['--out', join(root, 'fitted'), '--spectral-model', 'hmc-v3'], root).stderr,
      /Calibration inputs changed/);
    assert.match(cli('batch', [...batch, '--verify'], root).stderr, /Calibration is stale/);
    writeFileSync(frozenPath, original);
    const slowWavePath = join(root, slowWaveFile);
    const savedN3 = readFileSync(slowWavePath, 'utf8');
    const n3 = JSON.parse(savedN3);
    n3.recipe.amplitudeScale += 0.01;
    writeFileSync(slowWavePath, JSON.stringify(n3));
    assert.match(cli('export', ['--out', join(root, 'slow'), '--spectral-model', 'hmc-v4'], root).stderr,
      /Calibration inputs changed/);
    assert.match(cli('batch', [...batch, '--verify'], root).stderr, /Calibration is stale/);
    writeFileSync(slowWavePath, savedN3);
    // Even a whitespace edit to the fixture changes its source fingerprint.
    for (const [fixture, id] of [[regionalFile, 'regional-v5'], [travelingFile, 'traveling-v6'],
                                  [adaptiveFile, 'adaptive-v7'], [individualFile, 'individual-v8']] as const) {
      const path = join(root, fixture);
      const saved = readFileSync(path, 'utf8');
      writeFileSync(path, saved + ' ');
      assert.match(cli('export', ['--out', join(root, id), '--spectral-model', id], root).stderr,
        /Calibration inputs changed/);
      assert.match(cli('batch', [...batch, '--verify'], root).stderr, /Calibration is stale/);
      writeFileSync(path, saved);
    }
    const path = join(root, 'data', 'montage_10_20.json');
    const montage = JSON.parse(readFileSync(path, 'utf8'));
    montage.channels.find((c: { label: string }) => c.label === 'Cz').y = 0.1;
    writeFileSync(path, JSON.stringify(montage));
    assert.notEqual(cli('calibrate', ['--check'], root).status, 0);
    assert.match(cli('export', ['--out', join(root, 'standalone')], root).stderr, /Calibration inputs changed/);
    assert.match(cli('batch', [...batch, '--resume'], root).stderr, /Calibration is stale/);
    const recalibrated = cli('calibrate', [], root);
    assert.equal(recalibrated.status, 0, recalibrated.stderr);
    for (const mode of ['--resume', '--verify']) {
      assert.match(cli('batch', [...batch, mode], root).stderr, /recipe/);
    }
  });
});

test('v8 N3 resolves both regional sigma gains and keeps the inherited v7 multiplier neutral', () => {
  inTempDir(root => {
    const dest = join(root, 'individual');
    const seed = 0xffffffff;
    const result = cli('export', ['--spectral-model', 'individual-v8', '--state', 'n3', '--out', dest,
      '--participant-seed', String(seed), '--epochs', '2', '--csv', 'false']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Experimental Individual v8/);
    const manifestFile = join(dest, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const path = join(dest, 'epoch_00001', 'sidecar.json');
    const original = readFileSync(path, 'utf8');
    const meta = JSON.parse(original);
    const { truth } = meta;
    assert.equal(truth.spectralModel, 'individual-v8');
    assert.equal(truth.regionalModel.participantSeed, seed);
    assert.deepEqual(truth.travelingModel, TRAVELING_MODEL);
    assert.deepEqual(truth.adaptiveModel, { recipe: ADAPTIVE_MODEL, sigmaGain: 1 });
    const recipe = INDIVIDUAL_MODEL;
    const draw = (label: string) => 2 * Math.tanh(Rng.substream(seed, 'participant/n3/' + label).normal() / 2);
    const common = recipe.sharedSpread * draw('sigma');
    const contrast = draw('sigma-contrast');
    const frontalGain = Math.exp(recipe.frontalOffset + common + recipe.frontalSpread * contrast);
    const posteriorGain = Math.exp(recipe.posteriorOffset + common - recipe.posteriorSpread * contrast);
    const model = { recipe, frontalGain, posteriorGain };
    assert.deepEqual(truth.individualModel, model);
    validateEpochDirectory(dest, manifest);
    for (const invalid of [undefined, null, {}, [], { ...model, extra: 1 },
      { ...model, recipe: { ...recipe, sharedSpread: recipe.sharedSpread + 0.01 } },
      { ...model, frontalGain: true }, { ...model, posteriorGain: true },
      { ...model, frontalGain: frontalGain + 0.01 }, { ...model, posteriorGain: posteriorGain + 0.01 }]) {
      writeFileSync(path, JSON.stringify({ ...meta, truth: { ...truth, individualModel: invalid } }));
      assert.throws(() => validateEpochDirectory(dest, manifest), /individual model/);
    }
    const adaptiveModel = { recipe: ADAPTIVE_MODEL, sigmaGain: Math.exp(ADAPTIVE_MODEL.sigmaSpread * draw('sigma')) };
    writeFileSync(path, JSON.stringify({ ...meta, truth: { ...truth, adaptiveModel } }));
    assert.throws(() => validateEpochDirectory(dest, manifest), /adaptive model/);
    writeFileSync(path, original);
    const edited = { ...manifest, generatorVersion: '0.17.0' };
    writeFileSync(manifestFile, JSON.stringify(edited));
    assert.throws(() => validateEpochDirectory(dest, edited), /matching generator/);
  });
});

test('v7 N3 binds the adaptive recipe and sigma gain to the participant and inherited models', () => {
  inTempDir(root => {
    const dest = join(root, 'adaptive');
    const result = cli('export', ['--spectral-model', 'adaptive-v7', '--state', 'n3', '--out', dest,
      '--participant-seed', '0', '--epochs', '2', '--csv', 'false']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Experimental Adaptive v7/);
    const manifestFile = join(dest, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    assert.equal(manifest.schemaVersion, 9);
    const path = join(dest, 'epoch_00001', 'sidecar.json');
    const original = readFileSync(path, 'utf8');
    const meta = JSON.parse(original);
    const { truth } = meta;
    assert.equal(truth.spectralModel, 'adaptive-v7');
    assert.equal(truth.regionalModel.participantSeed, 0);
    assert.deepEqual(truth.travelingModel, TRAVELING_MODEL);
    const z = Rng.substream(0, 'participant/n3/sigma').normal();
    const sigmaGain = Math.exp(ADAPTIVE_MODEL.sigmaSpread * 2 * Math.tanh(z / 2));
    assert.deepEqual(truth.adaptiveModel, { recipe: ADAPTIVE_MODEL, sigmaGain });
    validateEpochDirectory(dest, manifest);
    assert.equal(truth.individualModel, undefined);
    writeFileSync(path, JSON.stringify({ ...meta, truth: { ...truth, individualModel: {} } }));
    assert.throws(() => validateEpochDirectory(dest, manifest), /individual model/);
    const adaptive = truth.adaptiveModel;
    for (const invalid of [undefined, null, {}, [], { ...adaptive, extra: 1 },
      { ...adaptive, recipe: { ...ADAPTIVE_MODEL, sigmaSpread: ADAPTIVE_MODEL.sigmaSpread + 0.01 } },
      { ...adaptive, sigmaGain: true }, { ...adaptive, sigmaGain: sigmaGain + 0.01 }]) {
      writeFileSync(path, JSON.stringify({ ...meta, truth: { ...truth, adaptiveModel: invalid } }));
      assert.throws(() => validateEpochDirectory(dest, manifest), /adaptive model/);
    }
    writeFileSync(path, JSON.stringify({ ...meta, truth: { ...truth, travelingModel: undefined } }));
    assert.throws(() => validateEpochDirectory(dest, manifest), /traveling model/);
    writeFileSync(path, original);
    for (const invalid of [{ generatorVersion: '0.16.0' }, { schemaVersion: 8 }]) {
      const edited = { ...manifest, ...invalid };
      writeFileSync(manifestFile, JSON.stringify(edited));
      assert.throws(() => validateEpochDirectory(dest, edited), /matching generator/);
    }
  });
});

test('v6 requires the frozen recipe in N3 and keeps regional template and participant identity', () => {
  inTempDir(root => {
    const dest = join(root, 'traveling');
    const result = cli('export', ['--spectral-model', 'traveling-v6', '--state', 'n3', '--out', dest,
      '--participant-seed', '0', '--csv', 'false', '--no-infraslow-cortical', '--no-infraslow-modulation']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Experimental Traveling v6/);
    const manifestFile = join(dest, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const path = join(dest, 'epoch_00000', 'sidecar.json');
    const original = readFileSync(path, 'utf8');
    const meta = JSON.parse(original);
    assert.equal(meta.truth.spectralModel, 'traveling-v6');
    assert.equal('adaptiveModel' in meta.truth, false);
    assert.deepEqual(meta.truth.travelingModel, TRAVELING_MODEL);
    assert.equal(meta.truth.regionalModel.participantSeed, 0);
    assert.deepEqual(meta.truth.regionalModel.recipe, REGIONAL_MODEL);
    for (const { gen } of deltaModes(REGIONAL_MODEL)) {
      assert.deepEqual(meta.truth.projectionWeights[gen], weightsFor(gen));
    }
    validateEpochDirectory(dest, manifest);
    writeFileSync(path, JSON.stringify({ ...meta, truth: { ...meta.truth, adaptiveModel: null } }));
    assert.throws(() => validateEpochDirectory(dest, manifest), /adaptive model/);
    const [key, value] = Object.entries(TRAVELING_MODEL)[0]!;
    for (const invalid of [null, undefined, {}, [], { ...TRAVELING_MODEL, extra: 0 },
      { ...TRAVELING_MODEL, [key]: value + 0.01 }]) {
      meta.truth.travelingModel = invalid;
      writeFileSync(path, JSON.stringify(meta));
      assert.throws(() => validateEpochDirectory(dest, manifest), /traveling model/);
    }
    meta.truth.travelingModel = TRAVELING_MODEL;
    meta.truth.slowWaveModel.ratePerMin += 1;
    writeFileSync(path, JSON.stringify(meta));
    assert.throws(() => validateEpochDirectory(dest, manifest), /traveling model/);
    writeFileSync(path, original);
    manifest.generatorVersion = '0.15.0';
    writeFileSync(manifestFile, JSON.stringify(manifest));
    assert.throws(() => validateEpochDirectory(dest, manifest), /matching generator/);
  });
});

test('v5 N3 requires regional truth matching the participant in the manifest', () => {
  inTempDir(root => {
    const dest = join(root, 'regional');
    const result = cli('export', ['--spectral-model', 'regional-v5', '--state', 'n3', '--out', dest,
      '--participant-seed', '0', '--epochs', '2', '--csv', 'false',
      '--no-infraslow-cortical', '--no-infraslow-modulation']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Experimental Regional v5/);
    const manifestFile = join(dest, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    assert.equal(manifest.configuration.options.participantSeed, 0);
    validateEpochDirectory(dest, manifest);
    const path = join(dest, 'epoch_00001', 'sidecar.json');
    const original = readFileSync(path, 'utf8');
    const meta = JSON.parse(original);
    assert.ok(meta.truth.regionalModel && meta.truth.slowWaveModel);
    assert.equal('travelingModel' in meta.truth, false);
    writeFileSync(path, JSON.stringify({ ...meta, truth: { ...meta.truth, travelingModel: TRAVELING_MODEL } }));
    assert.throws(() => validateEpochDirectory(dest, manifest), /traveling model/);
    for (const { gen } of deltaModes(REGIONAL_MODEL)) {
      assert.deepEqual(meta.truth.projectionWeights[gen], weightsFor(gen));
    }
    const m = meta.truth.regionalModel;
    for (const invalid of [null, undefined, {}, [], false,
      { ...m, recipe: { ...m.recipe, slowScale: m.recipe.slowScale * 0.5 } },
      { ...m, traits: { ...m.traits, anterior: m.traits.anterior + 0.01 } }]) {
      meta.truth.regionalModel = invalid;
      writeFileSync(path, JSON.stringify(meta));
      assert.throws(() => validateEpochDirectory(dest, manifest), /regional model/);
    }
    writeFileSync(path, original);
    for (const invalid of [undefined, 1, -1, 0x100000000, null, false]) {
      manifest.configuration.options.participantSeed = invalid;
      writeFileSync(manifestFile, JSON.stringify(manifest));
      assert.throws(() => validateEpochDirectory(dest, manifest), /regional model|participant-seed/);
    }
  });
});

test('v4 N3 truth survives publication and rejects inconsistent recipe fields', () => {
  inTempDir(root => {
    const dest = join(root, 'record');
    const result = cli('export', ['--spectral-model', 'hmc-v4', '--state', 'n3', '--out', dest,
      '--csv', 'false', '--epochs', '2']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Experimental HMC v4/);
    assert.doesNotMatch(result.stderr, /underproduces/);
    const manifest = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8')) as RunManifest;
    const path = join(dest, 'epoch_00001', 'sidecar.json');
    const meta = JSON.parse(readFileSync(path, 'utf8'));
    const recipe = JSON.parse(readFileSync('data/models/n3_model_v4.json', 'utf8')).recipe;
    assert.deepEqual(meta.truth.slowWaveModel, recipe);
    for (const invalid of [undefined, null, { ...recipe, envelopeDepth: -1 }, { ...recipe, trainProbability: 1 },
      { ...recipe, deltaScale: 0 }, { ...recipe, amplitudeScale: recipe.amplitudeScale + 0.1 }]) {
      meta.truth.slowWaveModel = invalid;
      writeFileSync(path, JSON.stringify(meta));
      assert.throws(() => validateEpochDirectory(dest, manifest), /slow-wave model/);
    }
  });
});
