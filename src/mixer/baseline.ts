/**
 * Separate one whole Reference recording before rereferencing.
 *
 * Baseline layers are captured natively during a single `composeState` pass so
 * the mixer cannot drift from the composer or duplicate synthesis. Only edited
 * or newly activated rhythm patches are rendered individually via
 * `renderNativeRhythm`.
 */
import {
  composeState,
  releasedInfraSlowDepth,
  releasedInfraSlowDriverForTarget,
  releasedInfraSlowTemporalConfig,
  type ComposeResult,
} from '../core/generators/compose.ts';
import { powerPreservingInfraSlowGain, synthesizeInfraSlow } from '../core/generators/infraslow.ts';
import {
  DEFAULT_ENVELOPE_DEPTH,
  DEFAULT_ENVELOPE_RATE_HZ,
  synthesizeDampedOscillator,
  synthesizeOscillation,
} from '../core/generators/oscillations.ts';
import { modesOf, projectInto } from '../core/generators/projection.ts';
import { amplitudeModulation, synthesizeRespiration } from '../core/generators/respiration.ts';
import { provisionalValue, scalarValue, uncertainty } from '../core/registry.ts';
import { RELEASE_CALIBRATION, releasedOptions } from '../core/release.ts';
import { Rng } from '../core/rng/xoshiro128pp.ts';
import type { StateId } from '../core/types/state.ts';
import { blank, FS, N, type Bank, type Signals } from './model.ts';

type Rhythm = 'alpha' | 'beta' | 'theta' | 'delta';

function amplitude(id: Rhythm): number {
  if (id === 'delta') return provisionalValue('delta_amp');
  const { lo, hi } = uncertainty(`${id}_amp`);
  return (lo + hi) / 2;
}

/** Render only one edited patch. Inactive rhythms get their own state-specific
 * substreams, so activating a patch never moves another patch's draws. */
export function renderNativeRhythm(
  id: Rhythm, seed: number, state: StateId, hz: number, bandwidth: number, depth?: number, n = N,
): Signals {
  const driverModes = modesOf(releasedInfraSlowDriverForTarget(state, id));
  const drivers = synthesizeInfraSlow(seed, driverModes, n, releasedInfraSlowTemporalConfig(), FS);
  const resp = synthesizeRespiration(seed, n, state, FS);
  const patch = blank(n);
  const low = id === 'delta' || id === 'theta';
  const envelope = amplitudeModulation(
    resp.phase,
    resp.depth,
    provisionalValue(low ? 'resp_amp_mod_depth' : 'periodic_mod_depth_high'),
    scalarValue(low ? 'periodic_mod_phi0_low' : 'periodic_mod_phi0_high'),
  );
  const sourceGain = Math.pow(10, RELEASE_CALIBRATION.value_db / 20); // @lit-ok dB to voltage gain
  const rmsUv = amplitude(id) / scalarValue('amp_pp_to_rms');
  const modDepth = depth ?? releasedInfraSlowDepth(state);
  for (const [k, mode] of modesOf(id).entries()) {
    const stream = k === 0 ? `${id}/${state}` : `${id}/${state}/m${k}`;
    const rng = Rng.substream(seed, stream);
    const signal = id === 'alpha'
      ? synthesizeDampedOscillator(rng, n, {
          f0: hz,
          bandwidthSharpHz: bandwidth,
          bandwidthBroadHz: provisionalValue('alpha_bandwidth_broad'),
          dwellS: provisionalValue('alpha_mode_dwell'),
          shape: {
            triangularity: scalarValue('alpha_shape_triangularity'),
            riseDecaySymmetry: scalarValue('alpha_shape_rdsym'),
          },
          rmsUv,
        }, FS)
      : synthesizeOscillation(rng, n, {
          bandLo: hz - bandwidth / 2,
          bandHi: hz + bandwidth / 2,
          rmsUv,
          envelopeDepth: DEFAULT_ENVELOPE_DEPTH,
          envelopeRateHz: DEFAULT_ENVELOPE_RATE_HZ,
        }, FS);
    const driver = drivers[driverModes[k % driverModes.length]!]!;
    const gain = powerPreservingInfraSlowGain(driver.combined, modDepth);
    for (let i = 0; i < n; i++) signal[i] = signal[i]! * sourceGain * envelope[i]! * gain[i]!;
    projectInto(patch, signal, mode);
  }
  return patch;
}

export function baseline(state: StateId, seed: number, depth?: number, n = N): {
  original: Signals; bank: Bank; events: ComposeResult['events']; eventGain: number;
  ecg: Float64Array; rPeaks: readonly number[];
} {
  const epoch = composeState(seed, state, n, FS, releasedOptions({
    captureComponents: true,
    ...(depth === undefined ? {} : { infraSlowModulationDepth: depth }),
  }));
  return {
    original: epoch.channels,
    bank: epoch.components!,
    events: epoch.events,
    eventGain: epoch.truth.graphoelementGain,
    ecg: epoch.ecg,
    rPeaks: epoch.rPeaks,
  };
}
