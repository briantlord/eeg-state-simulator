/**
 * Separate one whole Reference recording before rereferencing. Replay the released draws,
 * including their controller gains and signed projections. A scalp bandpass would
 * incorrectly assign part of the aperiodic field and events to every rhythm.
 */
import { composeState, releasedInfraSlowDriverIds, releasedInfraSlowTemporalConfig,
  type ComposeResult } from '../core/generators/compose.ts';
import { replayEventWaveform } from '../core/generators/graphoelements.ts';
import { powerPreservingInfraSlowGain, scaleInfraSlowSource, synthesizeInfraSlow,
  type InfraSlowDriverChunk } from '../core/generators/infraslow.ts';
import { DEFAULT_ENVELOPE_DEPTH, DEFAULT_ENVELOPE_RATE_HZ,
  synthesizeDampedOscillator, synthesizeOscillation } from '../core/generators/oscillations.ts';
import { ALL_CHANNELS, modesOf, projectInto, type GeneratorId } from '../core/generators/projection.ts';
import { amplitudeModulation, respiratoryArtifact, synthesizeRespiration,
  type RespirationResult } from '../core/generators/respiration.ts';
import { provisionalValue, scalarValue, uncertainty } from '../core/registry.ts';
import { RELEASE_CALIBRATION, releasedOptions } from '../core/release.ts';
import { Rng } from '../core/rng/xoshiro128pp.ts';
import type { StateId } from '../core/types/state.ts';
import { blank, FS, N, type Bank, type Signals } from './model.ts';

function replayEvents(bank: Bank, { events, truth }: ComposeResult): void {
  const n = bank.events[0]!.length;
  for (const event of events) {
    const group = event.type === 'spindle_fast' || event.type === 'spindle_slow'
      ? bank.spindles : bank.events;
    const signal = replayEventWaveform(event);
    const { startSample, weights, delaySamples } = event.projection;
    for (const [c, row] of group.entries()) {
      const start = startSample + delaySamples[c]!;
      const stop = Math.min(signal.length, n - start);
      for (let i = Math.max(0, -start); i < stop; i++) {
        row[start + i] = row[start + i]! + weights[c]! * signal[i]!;
      }
    }
  }
  for (const group of [bank.spindles, bank.events]) {
    for (const row of group) {
      for (let i = 0; i < n; i++) row[i] = row[i]! * truth.graphoelementGain;
    }
  }
}

type Rhythm = 'alpha' | 'beta' | 'theta' | 'delta';

function controller(id: Rhythm, state: StateId) {
  const nrem = state === 'n1' || state === 'n2' || state === 'n3';
  const family = nrem || id === 'delta' ? 'isf_frontomedial'
    : id === 'alpha' ? 'isf_posterior' : 'isf_sensorimotor';
  const depth = provisionalValue(nrem ? 'isf_pac_depth_nrem'
    : state === 'rem' ? 'isf_pac_depth_rem' : 'isf_pac_depth_wake');
  return { modes: modesOf(family), depth };
}

function amplitude(id: Rhythm) {
  if (id === 'delta') return provisionalValue('delta_amp');
  const { lo, hi } = uncertainty(`${id}_amp`);
  return (lo + hi) / 2;
}

function renderPatch(
  patch: Signals, id: Rhythm, seed: number, state: StateId, hz: number, bandwidth: number,
  depth: number, driverModes: readonly GeneratorId[],
  resp: RespirationResult, drivers: Readonly<Record<string, InfraSlowDriverChunk>>,
): Signals {
  const n = patch[0]!.length;
  const low = id === 'delta' || id === 'theta';
  const envelope = amplitudeModulation(resp.phase, resp.depth,
    provisionalValue(low ? 'resp_amp_mod_depth' : 'periodic_mod_depth_high'),
    scalarValue(low ? 'periodic_mod_phi0_low' : 'periodic_mod_phi0_high'));
  const sourceGain = Math.pow(10, RELEASE_CALIBRATION.value_db / 20); // @lit-ok dB to voltage gain
  const rmsUv = amplitude(id) / scalarValue('amp_pp_to_rms');
  for (const [k, mode] of modesOf(id).entries()) {
    const stream = k === 0 ? `${id}/${state}` : `${id}/${state}/m${k}`;
    const rng = Rng.substream(seed, stream);
    const signal = id === 'alpha'
      ? synthesizeDampedOscillator(rng, n, {
          f0: hz, bandwidthSharpHz: bandwidth,
          bandwidthBroadHz: provisionalValue('alpha_bandwidth_broad'),
          dwellS: provisionalValue('alpha_mode_dwell'),
          shape: {
            triangularity: scalarValue('alpha_shape_triangularity'),
            riseDecaySymmetry: scalarValue('alpha_shape_rdsym'),
          },
          rmsUv,
        }, FS)
      : synthesizeOscillation(rng, n, {
          bandLo: hz - bandwidth / 2, bandHi: hz + bandwidth / 2, rmsUv,
          envelopeDepth: DEFAULT_ENVELOPE_DEPTH, envelopeRateHz: DEFAULT_ENVELOPE_RATE_HZ,
        }, FS);
    const driver = drivers[driverModes[k % driverModes.length]!]!;
    const gain = powerPreservingInfraSlowGain(driver.combined, depth);
    for (let i = 0; i < n; i++) signal[i] = signal[i]! * sourceGain * envelope[i]! * gain[i]!;
    projectInto(patch, signal, mode);
  }
  return patch;
}

/** Render only one edited patch. Inactive rhythms get their own state-specific
 * substreams, so activating a patch never moves another patch's draws. */
export function renderNativeRhythm(
  id: Rhythm, seed: number, state: StateId, hz: number, bandwidth: number, depth?: number, n = N,
): Signals {
  const defaults = controller(id, state);
  const drivers = synthesizeInfraSlow(seed, defaults.modes, n, releasedInfraSlowTemporalConfig(), FS);
  return renderPatch(blank(n), id, seed, state, hz, bandwidth, depth ?? defaults.depth, defaults.modes,
    synthesizeRespiration(seed, n, state, FS), drivers);
}

export function baseline(state: StateId, seed: number, depth?: number, n = N): {
  original: Signals; bank: Bank; events: ComposeResult['events']; eventGain: number;
  ecg: Float64Array; rPeaks: readonly number[];
} {
  // Share the exact controllers with the composer. Its per-driver substreams
  // ensure unused families in NREM cannot change the active family.
  const config = releasedInfraSlowTemporalConfig();
  const drivers = synthesizeInfraSlow(seed, releasedInfraSlowDriverIds(), n, config, FS);
  const resp = synthesizeRespiration(seed, n, state, FS);
  const epoch = composeState(seed, state, n, FS, releasedOptions({
    respirationOverride: resp, infraSlowOverride: drivers,
    ...(depth === undefined ? {} : { infraSlowModulationDepth: depth }),
  }));
  const { channels: original, truth } = epoch;
  const bank: Bank = {
    alpha: blank(n), beta: blank(n), theta: blank(n), delta: blank(n),
    spindles: blank(n), events: blank(n), infra: blank(n), recording: blank(n),
    connectivity: blank(n), background: original.map(row => row.slice()),
  };
  for (const { generator: id, band: [lo, hi] } of truth.oscillations) {
    if (id !== 'alpha' && id !== 'beta' && id !== 'delta' && id !== 'theta') {
      throw new Error(`Unexpected Reference rhythm: ${id}`);
    }
    const modulation = truth.infraSlow?.modulation.find(item => item.targetSource === id);
    if (!modulation) throw new Error(`Missing Reference modulation for ${id}`);
    const hz = id === 'alpha' ? scalarValue('alpha_peak') : (lo + hi) / 2;
    const width = id === 'alpha' ? provisionalValue('alpha_bandwidth_sharp') : hi - lo;
    renderPatch(bank[id], id, seed, state, hz, width, modulation.requestedDepth,
      modulation.driverModeIds, resp, drivers);
  }
  replayEvents(bank, epoch);
  for (const { sourceId, family, requestedAdditiveRmsUv } of truth.infraSlow!.sourceModes) {
    const mode = modesOf(family).find(id => id === sourceId);
    if (!mode) throw new Error(`Unknown Reference infra-slow mode: ${sourceId}`);
    const { signal } = scaleInfraSlowSource(drivers[mode]!, requestedAdditiveRmsUv, config.isf1VarianceFraction);
    projectInto(bank.infra, signal, mode);
  }
  projectInto(bank.recording, respiratoryArtifact(resp.belt, truth.respArtifactAmpUv), 'resp_artifact');
  for (const [c, row] of bank.recording.entries()) {
    const rng = Rng.substream(seed, `sensor_noise/${ALL_CHANNELS[c]}`);
    for (let i = 0; i < n; i++) row[i] = row[i]! + rng.normal() * truth.sensorNoiseRmsUv;
  }

  // Leave the fully tilted and enveloped background in the remainder. This
  // preserves its original power budget (disabling cortical ISF would change
  // that budget) and avoids re-running the full composition for each fader.
  for (const group of Object.values(bank)) {
    if (group === bank.background) continue;
    for (const [c, row] of bank.background.entries()) {
      const contribution = group[c]!;
      for (let i = 0; i < n; i++) row[i] = row[i]! - contribution[i]!;
    }
  }
  return { original, bank, events: epoch.events, eventGain: truth.graphoelementGain,
    ecg: epoch.ecg, rPeaks: epoch.rPeaks };
}
