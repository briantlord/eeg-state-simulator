/**
 * Sidecar ground-truth summary statistics for respiration, cardiac RSA, and
 * event-respiration phase locking.
 */
import { fitPhaseHarmonic } from '../dsp/phaseHarmonic.ts';
import type { GeneratedEvent } from '../types/event.ts';
import type { CardiacResult } from './cardiac.ts';
import type { RespirationResult } from './respiration.ts';

function mean(values: readonly number[]): number | null {
  return values.length === 0
    ? null
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function populationSd(values: readonly number[]): number | null {
  const center = mean(values);
  if (center === null || values.length < 2) return null;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - center) ** 2, 0) / values.length);
}

function coefficientOfVariation(values: readonly number[]): number | null {
  const center = mean(values);
  const spread = populationSd(values);
  return center === null || spread === null || center === 0 ? null : spread / Math.abs(center);
}

function lagOneCorrelation(values: readonly number[]): number | null {
  if (values.length < 3) return null; // @lit-ok three points are the structural minimum for two adjacent pairs
  const a = values.slice(0, -1);
  const b = values.slice(1);
  const ma = mean(a)!;
  const mb = mean(b)!;
  let covariance = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i]! - ma;
    const db = b[i]! - mb;
    covariance += da * db;
    va += da * da;
    vb += db * db;
  }
  return va === 0 || vb === 0 ? null : covariance / Math.sqrt(va * vb);
}

function circularSummary(
  events: readonly GeneratedEvent[],
  type: 'slow_oscillation' | 'spindle_fast' | 'spindle_slow',
) {
  const selected = events.filter((event) => event.type === type);
  const phases = selected
    .map((event) => event.params['respPhase'])
    .filter((phase): phase is number => phase !== undefined && Number.isFinite(phase));
  if (phases.length === 0) {
    return { type, n: 0, coupledCount: 0, meanPhase: null, resultantLength: null };
  }
  const x = phases.reduce((sum, phase) => sum + Math.cos(phase), 0);
  const y = phases.reduce((sum, phase) => sum + Math.sin(phase), 0);
  return {
    type,
    n: phases.length,
    coupledCount: selected.filter((event) => event.params['respCoupled'] === 1).length,
    meanPhase: Math.atan2(y, x),
    resultantLength: Math.hypot(x, y) / phases.length,
  };
}

export function summarizeRespiration(
  resp: RespirationResult,
  fs: number,
  mode: 'natural' | 'regular',
) {
  const breathDurations = resp.breaths.map((breath) => breath.durationSamples / fs);
  const breathDepths = resp.breaths.map((breath) => breath.depth);
  const ieRatios = resp.breaths.map((breath) => breath.exhaleSamples / breath.inhaleSamples);
  const inhalePauseFractions = resp.breaths.map(
    (breath) => breath.inhalePauseSamples / breath.durationSamples,
  );
  const exhalePauseFractions = resp.breaths.map(
    (breath) => breath.exhalePauseSamples / breath.durationSamples,
  );
  return {
    mode,
    meanRatePerMin: resp.meanRatePerMin,
    periodCv: coefficientOfVariation(breathDurations),
    periodLag1: lagOneCorrelation(breathDurations),
    depthCv: coefficientOfVariation(breathDepths),
    meanIeRatio: mean(ieRatios),
    inhalePauseFraction: mean(inhalePauseFractions),
    exhalePauseFraction: mean(exhalePauseFractions),
    breaths: resp.breaths.map((breath) => ({
      onsetS: breath.onsetS,
      durationS: breath.durationSamples / fs,
      inhaleS: breath.inhaleSamples / fs,
      inhalePauseS: breath.inhalePauseSamples / fs,
      exhaleS: breath.exhaleSamples / fs,
      exhalePauseS: breath.exhalePauseSamples / fs,
      startDepth: breath.startDepth,
      depth: breath.depth,
    })),
  };
}

export function summarizeCardiac(
  cardiac: CardiacResult,
  respPhase: Float64Array,
  nSamples: number,
  fs: number,
) {
  // Use the same sample-and-hold convention as RR scheduling at fractional R peaks.
  const rrPhases = cardiac.rPeaks.map((peak) =>
    respPhase[Math.max(0, Math.min(nSamples - 1, Math.floor(peak * fs)))]!,
  );
  const rsa = fitPhaseHarmonic(cardiac.rrIntervalsS, rrPhases);
  const rrDifferences = cardiac.rrIntervalsS.slice(1).map(
    (value, i) => value - cardiac.rrIntervalsS[i]!,
  );
  const sdnn = populationSd(cardiac.rrIntervalsS);
  return {
    rPeaksS: cardiac.rPeaks,
    rrIntervalsS: cardiac.rrIntervalsS,
    meanHrBpm: cardiac.meanHrBpm,
    sdnnMs: sdnn === null ? null : sdnn * 1000, // @lit-ok milliseconds per second
    rmssdMs: rrDifferences.length === 0
      ? null
      : Math.sqrt(rrDifferences.reduce((sum, value) => sum + value * value, 0) / rrDifferences.length) * 1000, // @lit-ok milliseconds per second
    requestedRsaAmplitudeMs: cardiac.rsaAmplitudeS * 1000, // @lit-ok milliseconds per second
    recoveredRsaAmplitudeMs: rsa ? rsa.amplitude * 1000 : null, // @lit-ok milliseconds per second
    recoveredRsaR2: rsa?.r2 ?? null,
  };
}

export function summarizeEventPhases(events: readonly GeneratedEvent[]) {
  return (['slow_oscillation', 'spindle_fast', 'spindle_slow'] as const)
    .map((type) => circularSummary(events, type));
}
