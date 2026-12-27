/**
 * Continuous long-timescale data for the full-band / DC interface (ISF-6).
 *
 * This is deliberately NOT assembled from SignalStream's 90-second display segments. Those
 * segments are crossfaded for a smooth clinical scroll and are explicitly ineligible for
 * scientific analysis across their joins. A long-timescale view has to be one composeState call
 * or its apparent infra-slow structure would partly be a property of the UI buffer.
 *
 * Named cortical ISF is part of the provisional released signal. Recording drift remains a
 * fixture-only, deferred artifact. This view shows the released signal below 1 Hz and makes the
 * effect of a conventional 0.1 Hz high-pass directly visible without splicing presentation
 * buffers together.
 */
import { applyReference, type ReferenceMode } from '../analysis/referencing.ts';
import { applyFilterChain, filterInterval, type FilterSpec } from '../core/filters/hpf.ts';
import { composeState, type ComposeOptions } from '../core/generators/compose.ts';
import { scalarValue } from '../core/registry.ts';
import type { StateId } from '../core/types/state.ts';
import { releasedOptions } from '../core/release.ts';
import { isRegionalModel } from '../core/spectrum.ts';

export type SleepModel = 'reference' | NonNullable<ComposeOptions['spectralModel']>;

const regionalLabels = {
  'regional-v5': 'Regional v5',
  'traveling-v6': 'Traveling v6',
  'adaptive-v7': 'Adaptive v7',
  'individual-v8': 'Individual v8',
};

export function sleepModelLabel(model: SleepModel = 'reference', state?: StateId, participantSeed?: number): string {
  if (isRegionalModel(model)) {
    const label = regionalLabels[model];
    const traits = participantSeed === undefined ? 'standard prototype' : `participant ${participantSeed}`;
    return state === 'n3' ? `${label} (experimental, ${traits})` : `${label} (experimental)`;
  }
  if (model === 'hmc-v4') return 'HMC v4 (experimental)';
  if (model === 'hmc-v3') return 'HMC v3 (experimental)';
  return 'Reference';
}

export interface FullBandOptions {
  readonly seed: number;
  readonly state: StateId;
  readonly durationS: number;
  readonly reference: ReferenceMode;
  /** Released mechanisms shared with the clinical scroll. Fixture-only ISF fields are excluded. */
  readonly compose?: Pick<
    ComposeOptions,
    | 'spectralModel'
    | 'participantSeed'
    | 'respirationMode'
    | 'infraSlowCortical'
    | 'infraSlowModulation'
    | 'movementArtifact'
    | 'amplitudeModulation'
    | 'chiModulation'
    | 'eventRespirationCoupling'
    | 'lineNoise'
    | 'lineFreqHz'
    | 'snrDb'
  >;
}

interface FullBandMetadata {
  readonly fs: number;
  readonly overviewFs: number;
  readonly durationS: number;
  readonly comparisonSpec: FilterSpec;
  /** Full-rate sample bounds shared by the comparison spectrum and trace highlighting. */
  readonly interval: ReturnType<typeof filterInterval>;
  /** True when either named cortical ISF path contributed generator truth. */
  readonly hasNamedInfraSlowTruth: boolean;
}

/** Keep the mastoids until a montage is chosen. These buffers belong to the recording. */
export interface PreparedFullBandRecording extends FullBandMetadata {
  readonly rawLeads: readonly Float64Array[];
  readonly lowLeads: readonly Float64Array[];
  readonly highPassedLeads: readonly Float64Array[];
  /** Retained sample buffers only. Excludes temporary filter and rendering allocations. */
  readonly retainedBytes: number;
}

export interface FullBandOverview extends FullBandMetadata {
  /** Full-rate, referenced, unfiltered signal used by the spectrum. */
  readonly raw: readonly Float64Array[];
  /** Anti-aliased display signal retaining DC. */
  readonly overviewRaw: readonly Float64Array[];
  /** The same display signal with the fixed comparison high-pass. */
  readonly overviewHighPassed: readonly Float64Array[];
  readonly labels: readonly string[];
}

function decimate(x: Float64Array, stride: number): Float64Array {
  const out = new Float64Array(Math.ceil(x.length / stride));
  for (let i = 0; i < out.length; i++) out[i] = x[i * stride]!;
  return out;
}

/** Synthesize once per recording, independent of the requested display reference. */
export function prepareFullBandRecording(options: FullBandOptions): PreparedFullBandRecording {
  const fs = scalarValue('fs');
  const overviewFs = scalarValue('isf_overview_rate');
  const stride = fs / overviewFs;
  if (!Number.isInteger(stride)) {
    throw new Error('full-band overview rate must divide the generator sampling rate exactly');
  }
  const nSamples = Math.round(options.durationS * fs);
  const generated = composeState(options.seed, options.state, nSamples, fs, releasedOptions(options.compose));

  // Filter every generated lead before applying the reference, matching the ordinary display
  // pipeline. Both overview arms receive the same anti-alias low-pass; the only contrast is the
  // fixed 0.1 Hz high-pass.
  const order = scalarValue('filter_order');
  const antialiasHz = scalarValue('isf_overview_antialias_hz');
  const comparisonSpec: FilterSpec = {
    highpassHz: scalarValue('isf_comparison_hpf'),
    lowpassHz: null,
    type: 'zeroPhase',
    order,
  };
  const overviewRawSpec: FilterSpec = {
    highpassHz: null,
    lowpassHz: antialiasHz,
    type: 'zeroPhase',
    order,
  };
  const overviewHighPassedSpec: FilterSpec = {
    ...comparisonSpec,
    lowpassHz: antialiasHz,
  };

  // Each montage operates on leads at a single instant. After anti-aliasing, selecting
  // the display samples first gives the same values and avoids two full-rate copies.
  const rawLeads = generated.channels;
  const display = (spec: FilterSpec) =>
    rawLeads.map(channel => decimate(applyFilterChain(channel, spec, fs), stride));
  const lowLeads = display(overviewRawSpec);
  const highPassedLeads = display(overviewHighPassedSpec);
  return {
    rawLeads, lowLeads, highPassedLeads,
    retainedBytes: [...rawLeads, ...lowLeads, ...highPassedLeads]
      .reduce((bytes, channel) => bytes + channel.byteLength, 0),
    fs,
    overviewFs,
    durationS: options.durationS,
    comparisonSpec,
    interval: filterInterval(nSamples, overviewHighPassedSpec, fs),
    hasNamedInfraSlowTruth: generated.truth.infraSlow !== undefined,
  };
}

/** All returned buffers are safe to transfer without detaching the prepared recording. */
export function referenceFullBandRecording(
  record: PreparedFullBandRecording, reference: ReferenceMode,
): FullBandOverview {
  const { rawLeads, lowLeads, highPassedLeads } = record;
  const raw = applyReference(rawLeads, reference);
  return {
    raw: raw.channels,
    overviewRaw: applyReference(lowLeads, reference).channels,
    overviewHighPassed: applyReference(highPassedLeads, reference).channels,
    labels: raw.labels,
    fs: record.fs,
    overviewFs: record.overviewFs,
    durationS: record.durationS,
    comparisonSpec: { ...record.comparisonSpec },
    interval: { ...record.interval },
    hasNamedInfraSlowTruth: record.hasNamedInfraSlowTruth,
  };
}

export function buildFullBandOverview(options: FullBandOptions): FullBandOverview {
  return referenceFullBandRecording(prepareFullBandRecording(options), options.reference);
}

/** Filter at full rate over the whole record. Only then crop both inputs identically. */
export function fullBandComparison(record: FullBandOverview, channel: string) {
  const { start, end } = record.interval;
  const raw = record.raw[record.labels.indexOf(channel)];
  if (!raw) throw new Error(`Full-band view requires ${channel}`);
  if (end - start < record.fs) return null;
  const filtered = applyFilterChain(raw, record.comparisonSpec, record.fs);
  return {
    raw: raw.subarray(start, end),
    filtered: filtered.subarray(start, end),
    startS: start / record.fs,
    endS: end / record.fs,
    resolutionHz: record.fs / (end - start),
  };
}
