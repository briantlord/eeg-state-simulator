/** One continuous generation, two high-pass cutoffs and one exact sample interval. */
import { fitPhaseHarmonic } from '../core/dsp/phaseHarmonic.ts';
import { applyFilterChain, filterInterval, type FilterSpec } from '../core/filters/hpf.ts';
import type { ComposeResult } from '../core/generators/compose.ts';
import { ALL_CHANNELS, CHANNELS, weightsFor } from '../core/generators/projection.ts';
import { respiratoryArtifact } from '../core/generators/respiration.ts';
import { scalarValue, uiDomain } from '../core/registry.ts';
import { chiOverTime } from './coupling.ts';
import { fullRecordPeriodogram } from './periodogram.ts';
import { applyReference, referencedGain, REFERENCE_LABEL, type ReferenceMode } from './referencing.ts';

export const FIXED_CHI_HOP_S = 0.25; // @lit-ok preserve the existing chiOverTime hop in the measurement definition

export interface ComparisonSpec {
  readonly reference: ReferenceMode;
  readonly channel: string;
  readonly highpassA: number | null;
  readonly highpassB: number | null;
  /** Requested absolute bounds in samples. End is exclusive. */
  readonly start: number;
  readonly end: number;
}

export interface ComparisonArm {
  readonly highpassHz: number | null;
  /** Samples required at each end of the complete record. */
  readonly margin: number;
  readonly samples: Float64Array;
  readonly psd: ReturnType<typeof fullRecordPeriodogram>;
  /** Whole EEG harmonic amplitude at the known breathing phase, in microvolts. */
  readonly recoveredUv: number;
  /** Same fit after processing the isolated movement voltage alone. */
  readonly isolatedUv: number;
  /** Harmonic amplitude of the estimated spectral exponent. Null if unsupported. */
  readonly chi: number | null;
}

export interface FixedComparison {
  /** Realized common interval [start, end) in absolute samples. */
  readonly start: number;
  readonly end: number;
  readonly fs: number;
  readonly order: number;
  readonly raw: Float64Array;
  readonly phase: Float64Array;
  readonly belt: Float64Array;
  /** Isolated movement harmonic on the selected derivation, before high-pass. */
  readonly injectedUv: number;
  /** Nominal generator depth before spatial loading or signal mixing. */
  readonly chiDepth: number;
  readonly a: ComparisonArm;
  readonly b: ComparisonArm;
}

function movementHarmonic(samples: Float64Array, phase: Float64Array): number {
  const fit = fitPhaseHarmonic(samples, phase);
  if (!fit) throw new RangeError('Insufficient respiratory phase coverage. Select a longer interval.');
  return fit.amplitude;
}

/** Pair the slope estimates with the true phase at each window center. For an
 * even-length window, interpolate on the circle across a possible phase wrap. */
function exponentHarmonic(samples: Float64Array, phase: Float64Array, fs: number): number | null {
  const windowS = scalarValue('chi_est_window_s');
  const { chi, fsEst } = chiOverTime(samples, fs, windowS, FIXED_CHI_HOP_S);
  const hop = Math.round(fs / fsEst);
  const center = (Math.round(fs * windowS) - 1) / 2;
  const angles = new Float64Array(chi.length);
  for (let i = 0; i < angles.length; i++) {
    const lo = phase[i * hop + Math.floor(center)]!;
    const hi = phase[i * hop + Math.ceil(center)]!;
    angles[i] = Math.atan2(Math.sin(lo) + Math.sin(hi), Math.cos(lo) + Math.cos(hi));
  }
  return fitPhaseHarmonic(chi, angles)?.amplitude ?? null;
}

/** Validate planned bounds before synthesis, including for replay. */
export function comparisonInterval(n: number, spec: ComparisonSpec) {
  const fs = scalarValue('fs');
  const order = scalarValue('filter_order');
  if (!CHANNELS.includes(spec.channel) || typeof spec.reference !== 'string' ||
      !Object.hasOwn(REFERENCE_LABEL, spec.reference)) {
    throw new RangeError('Select a scalp channel and a supported reference.');
  }
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(spec.start) || !Number.isSafeInteger(spec.end) ||
      spec.start < 0 || spec.start >= spec.end || spec.end > n) {
    throw new RangeError('Select an increasing sample interval inside this recording.');
  }
  const range = uiDomain('filter_ui_range');
  function plan(highpassHz: number | null) {
    if (highpassHz !== null && !(Number.isFinite(highpassHz) && highpassHz >= range.lo && highpassHz <= range.hi)) {
      throw new RangeError(`Choose DC or a high-pass between ${range.lo} and ${range.hi} Hz.`);
    }
    const filter: FilterSpec = { highpassHz, lowpassHz: null, type: 'zeroPhase', order };
    return { filter, ...filterInterval(n, filter, fs) };
  }
  const a = plan(spec.highpassA);
  const b = plan(spec.highpassB);
  const start = Math.max(spec.start, a.start, b.start);
  const end = Math.min(spec.end, a.end, b.end);
  const minimumS = 2 * scalarValue('chi_est_window_s');
  if (end - start < Math.ceil(minimumS * fs)) {
    throw new RangeError(`Both filters need at least ${minimumS} s of shared data after edge exclusion. ` +
      'Try a longer interval, higher cutoffs or DC.');
  }
  return { start, end, a, b, fs, order };
}

export function compareFixed(record: ComposeResult, spec: ComparisonSpec): FixedComparison {
  const n = record.respirationPhase.length;
  if (record.channels.length !== ALL_CHANNELS.length || record.respirationBelt.length !== n ||
      record.channels.some(lead => lead.length !== n)) {
    throw new RangeError('EEG, respiration phase and belt must cover the same continuous record.');
  }
  const { start, end, a, b, fs, order } = comparisonInterval(n, spec);
  const chiDepth = record.truth.chiModDepth;
  if (!Number.isFinite(chiDepth) || !Number.isFinite(record.truth.respArtifactAmpUv) ||
      !record.respirationBelt.every(Number.isFinite) || !record.respirationPhase.every(Number.isFinite)) {
    throw new RangeError('Invalid respiratory signal or generator truth.');
  }
  const lead = applyReference(record.channels, spec.reference).channels[CHANNELS.indexOf(spec.channel)]!;
  if (!lead.every(Number.isFinite)) throw new RangeError('The selected EEG contains nonfinite samples.');
  // A belt is neither a unit-amplitude sinusoid nor a constant-rate oscillator.
  // Recreate the actual injected waveform and keep the sign of the montage gain.
  const gain = referencedGain(weightsFor('resp_artifact'), spec.reference, spec.channel);
  const movement = respiratoryArtifact(record.respirationBelt, record.truth.respArtifactAmpUv);
  for (let i = 0; i < n; i++) movement[i] = movement[i]! * gain;
  const phase = record.respirationPhase.slice(start, end);
  const injectedUv = movementHarmonic(movement.subarray(start, end), phase);

  function measure({ filter, margin }: typeof a): ComparisonArm {
    // A crop must never reset either end of the forward/reverse filter. Copy
    // output so the caller can transfer it without detaching generator arrays.
    const samples = applyFilterChain(lead, filter, fs).slice(start, end);
    const isolated = applyFilterChain(movement, filter, fs).subarray(start, end);
    const psd = fullRecordPeriodogram(samples, fs);
    if (!psd.power.every(Number.isFinite)) throw new RangeError('The spectrum contains nonfinite power.');
    return {
      highpassHz: filter.highpassHz, margin, samples, psd,
      recoveredUv: movementHarmonic(samples, phase),
      isolatedUv: movementHarmonic(isolated, phase),
      chi: exponentHarmonic(samples, phase, fs),
    };
  }

  return {
    start, end, fs, order, phase, injectedUv, chiDepth,
    raw: lead.slice(start, end), belt: record.respirationBelt.slice(start, end),
    a: measure(a), b: measure(b),
  };
}
