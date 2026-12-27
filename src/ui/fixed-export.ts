/** Portable, deterministic exports for a single continuous fixed recording. */
import pkg from '../../package.json' with { type: 'json' };
import {
  comparisonInterval, FIXED_CHI_HOP_S, type ComparisonSpec, type FixedComparison,
} from '../analysis/fixed-comparison.ts';
import type { ComposeResult } from '../core/generators/compose.ts';
import { ALL_CHANNELS } from '../core/generators/projection.ts';
import { bandEdges, GENERATOR_VERSION, scalarValue } from '../core/registry.ts';
import { RELEASE_CALIBRATION, RELEASE_PROFILE_ID, releasedOptions } from '../core/release.ts';
import type { FullBandOptions } from './fullband.ts';

export type FixedRecipe = Omit<FullBandOptions, 'reference'>;
export type RecordingIdentity = Awaited<ReturnType<typeof recordingIdentity>>;
export type ComparisonReport = Awaited<ReturnType<typeof comparisonReport>>;

export const csvHeader = 'sample,time_s,raw_uv,a_uv,b_uv,belt_au,phase_rad';
export const layout = {
  id: 'eeg-f64le-channel-sample-v1', dtype: 'float64', byteOrder: 'little-endian',
  axes: ['channel', 'sample'], unit: 'µV',
} as const;

// Encode explicitly. Never hash a subarray's backing store or transfer a worker-owned buffer.
function encode(rows: readonly Float64Array[]): Uint8Array<ArrayBuffer> {
  const n = rows[0]?.length;
  if (!n || rows.some(row => row.length !== n)) throw new Error('Expected equal, nonempty sample arrays');
  const bytes = new Uint8Array(n * rows.length * Float64Array.BYTES_PER_ELEMENT);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const row of rows) {
    for (const value of row) {
      if (!Number.isFinite(value)) throw new Error('Cannot export nonfinite samples');
      view.setFloat64(offset, value, true);
      offset += Float64Array.BYTES_PER_ELEMENT;
    }
  }
  return bytes;
}

/** Full recording, all scalp channels followed by both mastoids, before any reference or filter. */
export function rawLeadBytes(record: ComposeResult): Uint8Array<ArrayBuffer> {
  if (record.channels.length !== ALL_CHANNELS.length) throw new Error('Incomplete EEG montage');
  return encode(record.channels);
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Fixed recordings need Web Crypto for SHA-256. Open the simulator over HTTPS or localhost.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join(''); // @lit-ok hex radix
}

export async function recordingIdentity(record: ComposeResult, recipe: FixedRecipe) {
  const fs = scalarValue('fs');
  const sampleCount = record.channels[0]?.length;
  const { state, seed, durationS, compose } = recipe;
  const resolvedOptions = releasedOptions(compose);
  if (!sampleCount || sampleCount !== Math.round(durationS * fs) ||
      record.respirationBelt.length !== sampleCount || record.respirationPhase.length !== sampleCount ||
      record.truth.snrDb !== resolvedOptions.snrDb || record.truth.respiration.mode !== resolvedOptions.respirationMode) {
    throw new Error('Fixed recording is inconsistent with its recipe');
  }
  const selected = record.truth.spectralModel;
  return {
    appVersion: pkg.version, generatorVersion: GENERATOR_VERSION,
    profile: RELEASE_PROFILE_ID, fingerprint: { ...RELEASE_CALIBRATION.fingerprint },
    recipe: { state, seed, durationS, ...(compose ? { compose: { ...compose } } : {}) } satisfies FixedRecipe,
    resolvedOptions,
    effectiveModel: !selected ? 'reference' : state === 'n3' ? selected : 'hmc-v3',
    activeParticipantSeed: state === 'n3' ? resolvedOptions.participantSeed ?? null : null,
    fs, sampleCount, durationS: sampleCount / fs, channelOrder: [...ALL_CHANNELS],
    layout, rawSha256: await sha256(rawLeadBytes(record)),
  };
}

function validateCrop(data: FixedComparison): void {
  const { start, end, fs, raw, a, b, belt, phase } = data;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start ||
      !Number.isFinite(fs) || fs <= 0 ||
      [raw, a.samples, b.samples, belt, phase].some(x => x.length !== end - start)) {
    throw new Error('Fixed export requires one complete shared sample interval');
  }
}

/** Deterministic JSON metadata. Array digests use decoded float64 bytes, independent of CSV formatting. */
export async function comparisonReport(recording: RecordingIdentity, spec: ComparisonSpec, data: FixedComparison) {
  validateCrop(data);
  const { start, end, fs, order, injectedUv, chiDepth, a, b } = data;
  const plan = comparisonInterval(recording.sampleCount, spec);
  if (recording.fs !== fs || plan.fs !== fs || plan.order !== order ||
      spec.highpassA !== a.highpassHz || spec.highpassB !== b.highpassHz ||
      start !== plan.start || end !== plan.end || a.margin !== plan.a.margin || b.margin !== plan.b.margin) {
    throw new Error('Comparison settings or sample bounds do not match the recording');
  }
  const measurements = [injectedUv, chiDepth, a.recoveredUv, a.isolatedUv, a.chi, b.recoveredUv, b.isolatedUv, b.chi];
  if (measurements.some(v => v !== null && !Number.isFinite(v))) throw new Error('Nonfinite measurement');
  const digest = (x: Float64Array) => sha256(encode([x]));
  const arm = async ({ highpassHz, margin, recoveredUv, isolatedUv, chi, samples }: FixedComparison['a']) => ({
    highpassHz, margin, recoveredUv, isolatedUv, chi, sha256: await digest(samples),
  });
  const [rawSha256, beltSha256, phaseSha256, reportA, reportB] = await Promise.all([
    digest(data.raw), digest(data.belt), digest(data.phase), arm(a), arm(b),
  ]);
  return {
    schemaVersion: 1, experiment: 'fixed-highpass-v1', recording, spec: { ...spec },
    interval: { start, end, sampleCount: end - start, startS: start / fs, endS: end / fs },
    indexing: 'Zero-based absolute samples, end exclusive. Arm margins are samples at each edge.',
    order, filtering: 'Reference the full record, then apply zero-phase Butterworth high-pass with stated order per pass. Null cutoff bypasses filtering.',
    csv: { header: csvHeader, hashes: 'SHA-256 per retained column as little-endian float64 in sample order' },
    rawSha256, beltSha256, phaseSha256,
    injectedUv, chiDepth, a: reportA, b: reportB,
    estimators: {
      respiration: 'Amplitude from regression on cosine and sine of known respiratory phase with an intercept.',
      chi: {
        method: 'Phase harmonic of the sliding log-power slope exponent at window centers.',
        windowS: scalarValue('chi_est_window_s'), hopS: FIXED_CHI_HOP_S, bandHz: bandEdges('chi_est_band'),
      },
      spectrum: {
        method: 'One-sided mean-removed Hann periodogram over the retained interval, padded to the next power of two.',
        unit: 'µV²/Hz', resolutionHz: fs / (end - start), binSpacingHz: a.psd.freqs[1]!,
      },
    },
    interpretation: {
      raw: 'Unfiltered voltage in µV at the selected scalp derivation. The recording digest covers all original leads.',
      injectedUv: 'Pre-filter, isolated movement harmonic at this derivation on the retained interval.',
      isolatedUv: 'Movement harmonic after applying this arm to the isolated contribution.',
      recoveredUv: 'Harmonic of the whole EEG mixture. It may include unrelated activity.',
      chiDepth: 'Injected exponent modulation depth at the source, dimensionless.',
      chi: 'Estimated scalp exponent modulation, dimensionless. Null indicates insufficient support.',
    },
  };
}

/** Preserve full precision, including the sign of zero so all five column digests can be checked. */
export function comparisonCsv(data: FixedComparison): string {
  validateCrop(data);
  const rows = [csvHeader];
  function numeric(value: number): string {
    if (!Number.isFinite(value)) throw new Error('Cannot export nonfinite samples');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  for (let i = 0; i < data.raw.length; i++) {
    const sample = data.start + i;
    rows.push([sample, sample / data.fs, data.raw[i]!, data.a.samples[i]!, data.b.samples[i]!,
      data.belt[i]!, data.phase[i]!].map(numeric).join(','));
  }
  return rows.join('\n') + '\n';
}
