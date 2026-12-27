/**
 * Seam 1 — the event list is the primary output; the waveform is derived.
 *
 * Schema 3 separates the intended schedule from the samples covered by each realized
 * projection. Matched null runs retain the schedule and report zero gain in epoch truth.
 */
import type { StateId } from './state.ts';

export type EventType =
  | 'spindle_fast'
  | 'spindle_slow'
  | 'kcomplex'
  | 'slow_oscillation'
  | 'blink'
  | 'emg_burst';

/** Arbitrary triangular random tag in [0, 1]; not morphology, SNR, or scorer agreement. */
export type InclusionTag = number;

export interface EventProvenance {
  /** Root seed of the run. */
  readonly seed: number;
  /** Substream name, i.e. the generator's stable identifier passed to `Rng.substream`. */
  readonly substream: string;
  /** Generator module id, for tracing a discrepancy back to code. */
  readonly generator: string;
}

export interface EventProjection {
  readonly sampleRateHz: number;
  /** Intended undelayed source interval [startSample, startSample + sampleCount). */
  readonly startSample: number;
  readonly sampleCount: number;
  /** Bounds of delayed support across nonzero channels, clipped to the run, end exclusive. */
  readonly observedStartSample: number;
  readonly observedEndSample: number;
  readonly truncated: boolean;
  /** Signed coefficients and integer offsets in manifest channel order, before referencing. */
  readonly weights: readonly number[];
  readonly delaySamples: readonly number[];
  /** Isolated peak-to-peak voltage over each channel's visible samples, before mix gain. */
  readonly peakToPeakUv: readonly number[];
  /** Spindle stream just before waveform synthesis. A missing Gaussian spare is JSON null. */
  readonly waveformRng?: readonly (number | null)[];
}

export interface GeneratedEvent {
  /** Seed, generator stream and draw ordinal. Stable across epochs and matched nulls. */
  readonly id: string;
  readonly type: EventType;
  /** Scheduled time and duration in seconds, before sample rounding or clipping. */
  readonly onset: number;
  readonly duration: number;
  /** Nominal source scale in microvolts, before waveform shape, projection and mix gain. */
  readonly amplitude: number;
  readonly inclusionTag: InclusionTag;
  /** State in force when the event was injected. */
  readonly state: StateId;
  /** Display subset above 25% of peak absolute weight, strongest first. */
  readonly channels: readonly string[];
  readonly projection: EventProjection;
  readonly provenance: EventProvenance;
  /**
   * Type-specific parameters, e.g. a spindle's centre frequency or an SO's travel delay.
   * Kept open so adding a graphoelement does not change this type.
   */
  readonly params: Readonly<Record<string, number>>;
}

/** The run's primary output. Sorted by onset; the waveform is derived from it. */
export interface EventList {
  readonly events: readonly GeneratedEvent[];
  readonly schemaVersion: number;
}

export const EVENT_SCHEMA_VERSION = 3; // @lit-ok event serialization format

export function makeEventList(events: readonly GeneratedEvent[]): EventList {
  return {
    events: [...events].sort((a, b) => a.onset - b.onset),
    schemaVersion: EVENT_SCHEMA_VERSION,
  };
}

/** Display the sampled support while preserving the continuous schedule for phase analyses. */
export function eventSpan(event: GeneratedEvent) {
  const { observedStartSample, observedEndSample, sampleRateHz } = event.projection;
  return {
    type: event.type,
    onset: observedStartSample / sampleRateHz,
    duration: (observedEndSample - observedStartSample) / sampleRateHz,
  };
}

/** Events with nonempty sampled support overlapping [from, to) in seconds. */
export function eventsInWindow(
  list: EventList,
  from: number,
  to: number,
): readonly GeneratedEvent[] {
  if (to <= from) return [];
  return list.events.filter(({ projection: p }) =>
    p.observedEndSample > p.observedStartSample &&
    p.observedStartSample / p.sampleRateHz < to && p.observedEndSample / p.sampleRateHz > from);
}

/** Filter by the arbitrary tag for reproducible subsampling, never quality stratification. */
export function eventsAboveInclusionTag(list: EventList, threshold: number): readonly GeneratedEvent[] {
  return list.events.filter((e) => e.inclusionTag >= threshold);
}
