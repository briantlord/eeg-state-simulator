/** Inspect injected N3 slow waves, not detections. Run after n3_evaluate.py.
 * node --experimental-strip-types --no-warnings prep/reference/n3_schedule.mts [paired.json]
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import plan from '../fixtures/n3_fit_v4.json' with { type: 'json' };
import frozen from '../fixtures/n3_model_v4.json' with { type: 'json' };
import { composeState } from '../../src/core/generators/compose.ts';
import { N3_MODEL, slowEnvelope } from '../../src/core/generators/slowWaveModel.ts';
import { GENERATOR_VERSION, boundValue, scalarValue, uncertainty } from '../../src/core/registry.ts';
import { RELEASE_PROFILE_ID, releasedOptions } from '../../src/core/release.ts';
import type { GeneratedEvent } from '../../src/core/types/event.ts';
import { encodeSignal, epochSamples } from '../../src/io/epoch_dir.ts';
import { fileDigest, modelFingerprint } from '../../src/io/provenance.ts';

const output = fileURLToPath(new URL('../out/phase3/schedule.json', import.meta.url));
const pairedBytes = readFileSync(process.argv[2] ?? join(dirname(output), 'paired.json'));
const paired = JSON.parse(pairedBytes.toString('utf8'));
const modelSha = fileDigest('prep/fixtures/n3_model_v4.json');
const protocolSha = fileDigest('prep/fixtures/n3_fit_v4.json');
const provenance = { ...modelFingerprint(), calibrationSha256: fileDigest('prep/fixtures/snr_calibration.json') };
const options = releasedOptions({ spectralModel: 'hmc-v4' });
assert.equal(frozen.stage, 'frozen');
assert.equal(frozen.id, 'hmc-v4');
assert.equal(paired.frozen_model_sha256, modelSha);
assert.equal(paired.protocol_sha256, protocolSha);
assert.equal(paired.generator_version, GENERATOR_VERSION);
assert.deepEqual(paired.provenance, provenance);
assert.deepEqual(paired.configurations[frozen.id], { profile: RELEASE_PROFILE_ID, options });

const fs = scalarValue('fs'), nEpoch = epochSamples();
const freq = boundValue('so_freq'), amp = uncertainty('so_amp');
assert.equal(freq.op, 'lt');
const trials: {seed: number; duration_s: number; state: string; arm: string; signal_sha256: string}[] =
  paired.records.filter((r: {arm: string}) => r.arm === frozen.id);
assert.equal(trials.length, plan.pairs.reduce((n, p) => n + p.seeds.length, 0));

function phaseStats(waves: GeneratedEvent[]) {
  const phases = waves.map(e => e.params['respPhase']!);
  assert.ok(phases.every(Number.isFinite));
  const x = phases.reduce((s, p) => s + Math.cos(p), 0);
  const y = phases.reduce((s, p) => s + Math.sin(p), 0);
  return {
    n: waves.length,
    directly_coupled: waves.filter(e => e.params['respCoupled'] === 1).length,
    mean_phase_rad: phases.length ? Math.atan2(y, x) : null,
    resultant_length: phases.length ? Math.hypot(x, y) / phases.length : null,
  };
}

type Boundary = {gap: number; intervening: number};
function summarize(waves: GeneratedEvent[], boundaries: Boundary[]) {
  const followers = waves.filter(e => e.params['trainFollower'] === 1);
  const leaders = waves.filter(e => e.params['trainFollower'] === 0);
  assert.equal(followers.length + leaders.length, waves.length);
  assert.equal(followers.length, boundaries.length);
  return {
    all: phaseStats(waves), leaders_including_singletons: phaseStats(leaders), followers: phaseStats(followers),
    frequency_at_or_above_reference_limit: waves.filter(e => 1 / e.duration >= freq.v).length,
    nominal_pp_above_reference_limit: waves.filter(e => 2 * e.amplitude > amp.hi).length,
    contiguous_samples: boundaries.filter(b => b.gap === 0).length,
    one_sample_gap: boundaries.filter(b => b.gap === 1).length,
    one_sample_overlap: boundaries.filter(b => b.gap === -1).length,
    followers_with_intervening_onsets: boundaries.filter(b => b.intervening > 0).length,
    intervening_onsets_summed_per_pair: boundaries.reduce((n, b) => n + b.intervening, 0),
  };
}

// The lead clock is the preceding draw in the slow-wave RNG stream, not necessarily the
// preceding event in the onset-sorted export. Test continuous timing separately from rounding.
function inspect(waves: GeneratedEvent[]) {
  const boundaries: Boundary[] = [];
  for (const [i, e] of waves.entries()) {
    assert.equal(e.id, `${e.provenance.seed}/${e.provenance.substream}/${i}`);
    if (e.params['trainFollower'] !== 1) continue;
    assert.equal(e.params['respCoupled'], 0);
    assert.equal(e.params['respHazardKappa'], 0);
    const prev = waves[i - 1]!;
    assert.ok(Math.abs(e.onset - prev.onset - prev.duration) < 1e-9);
    const gap = e.projection.startSample - prev.projection.startSample - prev.projection.sampleCount;
    assert.ok(Math.abs(gap) <= 1);
    const intervening = waves.filter(x => x.onset > prev.onset && x.onset < e.onset).length;
    boundaries.push({gap, intervening});
  }
  return boundaries;
}

const pooled: GeneratedEvent[] = [], joins: Boundary[] = [];
function measure(seed: number, seconds: number) {
  const matched = trials.filter(r => r.state === 'n3' && r.seed === seed && r.duration_s === seconds);
  assert.equal(matched.length, 1);
  const n = fs * seconds;
  assert.equal(n % nEpoch, 0);
  const run = composeState(seed, 'n3', n, fs, options);
  assert.deepEqual(run.truth.slowWaveModel, N3_MODEL);
  const hash = createHash('sha256');
  for (let i = 0; i < n; i += nEpoch) {
    hash.update(encodeSignal(run.channels.map(ch => ch.subarray(i, i + nEpoch))));
  }
  const sha = hash.digest('hex');
  assert.equal(sha, matched[0]!.signal_sha256, `Signal mismatch for N3 seed ${seed}`);
  const waves = run.events.filter(e => e.type === 'slow_oscillation');
  const boundaries = inspect(waves);
  const envelope = slowEnvelope(seed, n, fs, N3_MODEL);
  pooled.push(...waves);
  joins.push(...boundaries);
  return {
    seed, duration_s: seconds, signal_sha256: sha,
    slow_envelope_rms: Math.sqrt(envelope.reduce((s, x) => s + x * x, 0) / n),
    ...summarize(waves, boundaries),
  };
}

const records = plan.pairs.flatMap(p => p.seeds.map(seed => measure(seed, p.seconds)));
const report = {
  generator_version: GENERATOR_VERSION, protocol_sha256: protocolSha, frozen_model_sha256: modelSha,
  paired_sha256: createHash('sha256').update(pairedBytes).digest('hex'), verified_signal_hashes: records.length,
  provenance, state: 'n3', model: frozen.id, fs, recipe: N3_MODEL,
  definitions: {
    phase: 'Injected downstate respiratory phase in radians. Pooling weights each scheduled slow wave equally.',
    train: 'A follower uses the preceding draw in its substream. Intervening onsets count other slow waves between their onsets.',
    rounding: 'Follower start sample minus parent start sample and parent sample count, before projection delays and clipping.',
    amplitude: 'Twice the nominal source amplitude, before SNR, spatial projection and truncation.',
    envelope: 'Dimensionless RMS of shared slow background and continuous delta multiplier. Excludes discrete events.',
  },
  source_bounds: {
    reference_upper_frequency_hz_exclusive: freq.v, reference_pp_uv: [amp.lo, amp.hi],
    // Match the reference proposal in synthesizeGraphoelements before period/amplitude scaling.
    transformed_frequency_hz: [0.6 * freq.v / N3_MODEL.periodScale, freq.v / N3_MODEL.periodScale],
    transformed_pp_uv: [amp.lo * N3_MODEL.amplitudeScale, amp.hi * N3_MODEL.amplitudeScale],
  },
  aggregate: summarize(pooled, joins), records,
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(report, (_key, v) => {
  if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('Non-finite schedule statistic');
  return v;
}, 2) + '\n', 'utf8');
console.log(`Matched ${records.length} N3 signal hashes and measured ${pooled.length} scheduled waves.`);
