/**
 * Shared fixed-record replay checks. Treat imported JSON as untrusted.
 * Validate every generator input before synthesis, then compare the entire
 * regenerated report before displaying any result.
 */
import history from '../../data/fixed_replay_fingerprints.json' with { type: 'json' };
import { comparisonInterval, FIXED_CHI_HOP_S } from '../analysis/fixed-comparison.ts';
import { ALL_CHANNELS } from '../core/generators/projection.ts';
import { bandEdges, enumValue, GENERATOR_VERSION, scalarValue } from '../core/registry.ts';
import { releasedOptions, RELEASE_CALIBRATION, RELEASE_PROFILE_ID } from '../core/release.ts';
import { isStateId } from '../core/types/state.ts';
import { sameSeries } from '../studio/compat.ts';
import { recordingKey } from './recording-key.ts';
import { type ComparisonReport, type RecordingIdentity, csvHeader, layout } from './fixed-export.ts';

function check(ok: boolean, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

/** Compare JSON values, ignoring object key order and the sign of zero.
 * Check own properties directly. Never assign a key from a report to an object.
 * A depth cap rejects cyclic or deeply nested input outside the report format.
 */
function same(a: unknown, b: unknown, depth = 0): boolean {
  if (depth > 32) return false; // @lit-ok structural depth limit for imported JSON
  if (a === null || typeof a === 'string' || typeof a === 'boolean') return a === b;
  if (typeof a === 'number') return Number.isFinite(a) && a === b;
  if (typeof a !== 'object' || !b || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || keys.length !== a.length) return false;
  } else if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) {
    return false;
  }
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.hasOwn(b, key) &&
    same(Object.getOwnPropertyDescriptor(a, key)?.value, Object.getOwnPropertyDescriptor(b, key)?.value, depth + 1));
}

export function sameReport(a: ComparisonReport, b: ComparisonReport): boolean {
  return same(a, b);
}

// Reviewed prior builds share the same generator and electrode geometry.
// Match registry and implementation as a pair, including the first 1.1.0
// build that preceded binding the runtime registry to the implementation.
const archives = history.filter(row => row.generatorVersion === GENERATOR_VERSION);

function replayVersion(version: string): string {
  if (sameSeries(version)) return version;
  if (archives.some(row => row.appVersions.includes(version))) return version;
  throw new Error('Unsupported fixed recording application version');
}

export function compatibleFingerprint(fp: unknown, appVersion: string): boolean {
  const current = RELEASE_CALIBRATION.fingerprint;
  return same(fp, current) || archives.some(({ appVersions, registrySha256, implementationSha256 }) =>
    appVersions.includes(appVersion) && same(fp, { ...current, registrySha256, implementationSha256 }));
}

/** Restore the reviewed release label and identity for exact comparison.
 * All other fields come from fresh synthesis. */
export function replayIdentity(
  current: RecordingIdentity,
  version: string,
  fingerprint: RecordingIdentity['fingerprint'] = current.fingerprint,
): RecordingIdentity {
  const appVersion = replayVersion(version);
  check(compatibleFingerprint(fingerprint, appVersion), 'Recording metadata mismatch');
  return { ...current, appVersion, fingerprint };
}

function fields(value: object, allowed: string[]) {
  check(!!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every(key => allowed.includes(key)), 'Invalid settings or unsupported option');
}

/** Only UI settings may reach the generator, never fixture or research overrides. */
export function validateReport(r: ComparisonReport): void {
  check(r?.schemaVersion === 1 && r.experiment === 'fixed-highpass-v1' && r.csv?.header === csvHeader &&
    !!r.recording && !!r.interval && !!r.a && !!r.b, 'Unsupported report');
  const { recording: id, spec, interval } = r;
  const { recipe, fs, sampleCount } = id;
  fields(recipe, ['state', 'seed', 'durationS', 'compose']);
  check(isStateId(recipe.state) && enumValue('isf_overview_duration_options').includes(recipe.durationS) &&
    fs === scalarValue('fs') && id.durationS === recipe.durationS && sampleCount === fs * recipe.durationS,
    'Invalid state or record dimensions');
  const opts = recipe.compose === undefined ? {} : recipe.compose;
  const flags = ['movementArtifact', 'infraSlowCortical', 'infraSlowModulation', 'lineNoise'];
  fields(opts, [...flags, 'spectralModel', 'participantSeed', 'respirationMode', 'lineFreqHz']);
  for (const [name, value] of Object.entries(opts)) {
    if (flags.includes(name)) check(typeof value === 'boolean', 'Invalid mechanism switch');
  }
  check((opts.respirationMode === undefined || ['regular', 'natural'].includes(opts.respirationMode)) &&
    (opts.lineFreqHz === undefined || enumValue('line_freq').includes(opts.lineFreqHz)) &&
    (opts.participantSeed === undefined || recipe.state === 'n3') &&
    (opts.spectralModel === undefined || !recipe.state.startsWith('wake')), 'Invalid recording options');
  recordingKey({ ...recipe, reference: 'as-generated' });
  const model = !opts.spectralModel ? 'reference' : recipe.state === 'n3' ? opts.spectralModel : 'hmc-v3';
  replayVersion(id.appVersion);
  check(id.generatorVersion === GENERATOR_VERSION && id.profile === RELEASE_PROFILE_ID &&
    id.effectiveModel === model && id.activeParticipantSeed === (opts.participantSeed ?? null) &&
    compatibleFingerprint(id.fingerprint, id.appVersion) && same(id.resolvedOptions, releasedOptions(opts)) &&
    same(id.channelOrder, ALL_CHANNELS) && same(id.layout, layout), 'Recording metadata mismatch');

  fields(spec, ['channel', 'reference', 'highpassA', 'highpassB', 'start', 'end']);
  check(typeof spec.reference === 'string', 'Invalid reference');
  const plan = comparisonInterval(sampleCount, spec);
  check(r.order === plan.order && interval.start === plan.start && interval.end === plan.end &&
    interval.sampleCount === plan.end - plan.start && interval.startS === plan.start / fs &&
    interval.endS === plan.end / fs, 'Shared sample interval mismatch');
  check(r.estimators?.chi?.windowS === scalarValue('chi_est_window_s') &&
    r.estimators.chi.hopS === FIXED_CHI_HOP_S && same(r.estimators.chi.bandHz, bandEdges('chi_est_band')) &&
    r.estimators.spectrum?.resolutionHz === fs / interval.sampleCount &&
    r.estimators.spectrum.binSpacingHz === fs / 2 ** Math.ceil(Math.log2(interval.sampleCount)),
    'Estimator settings mismatch');
  for (const key of ['a', 'b'] as const) {
    const arm = r[key];
    check(arm.margin === plan[key].margin && arm.highpassHz === plan[key].filter.highpassHz &&
      [arm.recoveredUv, arm.isolatedUv, r.injectedUv, r.chiDepth].every(x => Number.isFinite(x) && x >= 0) &&
      (arm.chi === null || (Number.isFinite(arm.chi) && arm.chi >= 0)), 'Invalid comparison arm');
    if (arm.highpassHz === null) {
      check(arm.sha256 === r.rawSha256 && arm.isolatedUv === r.injectedUv, 'Unfiltered arm differs from raw');
    }
  }
  for (const hash of [id.rawSha256, r.rawSha256, r.a.sha256, r.b.sha256, r.beltSha256, r.phaseSha256]) {
    check(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash), 'Malformed SHA-256'); // @lit-ok SHA-256 hex format
  }
}
