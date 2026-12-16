/**
 * Live EEG preview panel ("Generate" workspace).
 *
 * The preview worker owns generation, filter history and replay. This module
 * owns the playhead, visible segment splicing, Pz filter/spectrum controls,
 * and full-band overview panel. Only live playback schedules continuous frames;
 * paused edits paint on demand.
 */
import './live.css';
import { ALL_CHANNELS, REFERENCE_LABELS } from '../core/generators/projection.ts';
import { STATE_IDS, STATE_LABELS, type StateId } from '../core/types/state.ts';
import { eventSpan } from '../core/types/event.ts';
import type { FilterSpec, FilterType } from '../core/filters/hpf.ts';
import {
  prepareSpectrum,
  drawPreparedSpectrum,
  type PreparedSpectrum,
  spectrumLayout,
  fToUnit,
  unitToF,
} from '../render/spectrum.ts';
import { assertSeed, MAX_SEED } from '../core/validation.ts';
import { isRegionalModel } from '../core/spectrum.ts';
import { drawTrace } from '../render/trace.ts';
import { LivePreview } from './live-preview.ts';
import pkg from '../../package.json' with { type: 'json' };
import { RELEASE_MECHANISMS } from '../core/profile.ts';
import { RELEASE_PROFILE_ID, RELEASE_CALIBRATION } from '../core/release.ts';
import { mountFullBandPanel } from './fullband-panel.ts';
import { sleepModelLabel, type SleepModel } from './fullband.ts';
import {
  applyReference,
  REFERENCE_LABEL,
  REFERENCE_NOTE,
  type ReferenceMode,
} from '../analysis/referencing.ts';
import {
  scalarValue,
  bandEdges,
  enumValue,
  uiDomain,
  GENERATOR_VERSION,
} from '../core/registry.ts';

const FS = scalarValue('fs');
const ANALYSIS_HZ = scalarValue('analysis_update');
const FILT_RANGE = uiDomain('filter_ui_range');
/** Slider positions are integers; the mapping to frequency is logarithmic. */
const SLIDER_MAX = 1000; // @lit-ok slider resolution in steps, a UI control granularity

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function sliderToHz(v: number): number {
  return unitToF(v / SLIDER_MAX, FILT_RANGE.lo, FILT_RANGE.hi);
}

function hzToSlider(f: number): number {
  return Math.round(fToUnit(f, FILT_RANGE.lo, FILT_RANGE.hi) * SLIDER_MAX);
}

function fmtHz(f: number): string {
  return `${f < 0.1 ? f.toFixed(3) : f < 1 ? f.toFixed(2) : f.toFixed(f < 10 ? 1 : 0)} Hz`; // @lit-ok display precision thresholds
}

function select(
  id: string,
  values: readonly (string | number)[],
  current: string | number,
): HTMLSelectElement {
  const el = $<HTMLSelectElement>(id);
  el.innerHTML = '';
  for (const v of values) {
    const o = document.createElement('option');
    o.value = String(v);
    o.textContent = String(v);
    if (String(v) === String(current)) o.selected = true;
    el.appendChild(o);
  }
  return el;
}

interface Processed {
  channels: Float64Array[];
  labels: string[];
  /** Referenced but unfiltered, for the spectrum and optional trace overlay. */
  raw: Float64Array[];
}

interface DisplayPair extends Processed {
  previous: Processed | null;
}

function chan(p: Processed, label: string): Float64Array {
  const i = p.labels.indexOf(label);
  return p.channels[i >= 0 ? i : 0]!;
}

export interface LivePanelHandle {
  getUi(): { state: StateId; seed: number; reference: ReferenceMode };
  getFixedSnapshot(): {
    state: StateId;
    seed: number;
    reference: ReferenceMode;
    compose: Record<string, unknown>;
    durationS: number;
  };
  setActive(enabled: boolean): void;
}

export function mountLivePanel(): LivePanelHandle {
  const ui = {
    // WAKE, EYES CLOSED is the opening state: it is the one condition this project has a real
    // corpus for, and its alpha is the feature a first-time reader can recognise without being
    // told what to look at.
    state: 'wake_ec' as StateId,
    seed: scalarValue('snr_calibration_seed'),
    sleepModel: 'reference' as SleepModel,
    participantSeed: undefined as number | undefined,
    hpEnabled: true,
    hpHz: scalarValue('hpf_default'),
    lpEnabled: true,
    lpHz: uiDomain('filter_ui_range').hi,
    forder: scalarValue('filter_order'),
    ftype: 'zeroPhase' as FilterType,
    trailingSpectrum: false,
    showRaw: false,
    windowS: 15, // @lit-ok initial display window (s); user-selectable from display_window_options
    sensitivity: 15, // @lit-ok initial display sensitivity (uV/mm); one of display_sensitivity_options
    running: true,
    showReference: false,
    showAux: true,
    respirationMode: RELEASE_MECHANISMS.respirationMode as 'natural' | 'regular',
    movementArtifact: Boolean(RELEASE_MECHANISMS.movementArtifact),
    infraSlowCortical: Boolean(RELEASE_MECHANISMS.infraSlowCortical),
    infraSlowModulation: Boolean(RELEASE_MECHANISMS.infraSlowModulation),
    lineNoise: Boolean(RELEASE_MECHANISMS.lineNoise),
    lineFreqHz: RELEASE_MECHANISMS.lineFreqHz,
    reference: 'linked-mastoid' as ReferenceMode,
  };

  const isWake = () => ui.state === 'wake_ec' || ui.state === 'wake_eo';
  const usesParticipant = () => ui.state === 'n3' && isRegionalModel(ui.sleepModel);

  /** Keep both views on the same recipe, including the reference fallback for waking EEG. */
  function composition() {
    return {
      ...(ui.sleepModel !== 'reference' && !isWake() ? { spectralModel: ui.sleepModel } : {}),
      ...(usesParticipant() && ui.participantSeed !== undefined
        ? { participantSeed: ui.participantSeed }
        : {}),
      movementArtifact: ui.movementArtifact,
      infraSlowCortical: ui.infraSlowCortical,
      infraSlowModulation: ui.infraSlowModulation,
      respirationMode: ui.respirationMode,
      lineNoise: ui.lineNoise,
      lineFreqHz: ui.lineFreqHz,
    };
  }

  function currentSpec(): FilterSpec {
    return {
      highpassHz: ui.hpEnabled ? ui.hpHz : null,
      lowpassHz: ui.lpEnabled ? ui.lpHz : null,
      type: ui.ftype,
      order: ui.forder,
    };
  }

  let processed: DisplayPair | null = null;
  let processedKey = '';
  let spectrumData: PreparedSpectrum | null = null;
  let measurementKey = '';
  let trailingEnd: number | null = null;
  let fullbandPanel: ReturnType<typeof mountFullBandPanel> | null = null;
  let last = 0;
  let lastAnalysis = 0;
  let animation: number | null = null;
  const scratch = new WeakMap<Float64Array, Float64Array>();

  const stream = new LivePreview(showPending, refreshStream, showFailure);

  function requestPreview(reset = false): void {
    $('participant-control').hidden = !usesParticipant();
    fullbandPanel?.invalidate();
    stream.request({ seed: ui.seed, state: ui.state, compose: composition() }, currentSpec(), reset);
  }

  function referenceSegment(hp: Float64Array[], source: readonly Float64Array[]): Processed {
    const { channels, labels } = applyReference(hp, ui.reference);
    const raw = applyReference(source, ui.reference).channels;
    if (ui.showReference) {
      for (const label of REFERENCE_LABELS) {
        const i = ALL_CHANNELS.indexOf(label);
        if (i >= 0) {
          channels.push(hp[i]!);
          raw.push(source[i]!);
          labels.push(`${label}*`);
        }
      }
    }
    return { channels, labels, raw };
  }

  /** Cache both sides together. A zero-phase preview can change when future context arrives. */
  function ensureProcessed(): DisplayPair {
    const key = `${stream.segmentIndex}|${ui.hpEnabled}|${ui.hpHz}|${ui.lpEnabled}|${ui.lpHz}|` +
      `${ui.forder}|${ui.ftype}|${ui.reference}|${ui.showReference}`;
    if (key !== processedKey || processed === null) {
      const filtered = stream.frame.filtered;
      processed = {
        ...referenceSegment(filtered.current, stream.channels),
        previous: filtered.previous && stream.previous
          ? referenceSegment(filtered.previous, stream.previous.channels)
          : null,
      };
      processedKey = key;
    }
    return processed;
  }

  /** The visible window, spliced across a segment join and left-padded with NaN at t = 0. */
  function windowed(
    cur: readonly Float64Array[],
    prv: readonly Float64Array[] | null,
    tEndS: number,
    segS: number,
  ): Float64Array[] {
    const n = Math.round(ui.windowS * FS);
    const end = Math.round(tEndS * FS);
    const start = end - n;
    if (start >= 0) return cur.map((c) => c.subarray(start, end));
    const segN = Math.round(segS * FS);
    return cur.map((c, ch) => {
      let out = scratch.get(c);
      if (!out || out.length !== n) {
        out = new Float64Array(n);
        scratch.set(c, out);
      }
      if (prv) out.set(prv[ch]!.subarray(segN + start));
      else out.fill(NaN, 0, -start);
      out.set(c.subarray(0, end), -start);
      return out;
    });
  }

  function drawFrame(): void {
    const p = ensureProcessed();
    const prevSeg = stream.previous;
    const prevProc = p.previous;
    const tEnd = stream.positionS;
    const winStart = tEnd - ui.windowS;
    const data = windowed(p.channels, prevProc?.channels ?? null, tEnd, stream.segmentSeconds);
    const labels = p.labels;

    drawTrace($<HTMLCanvasElement>('trace'), {
      channels: data,
      labels,
      fs: FS,
      sensitivityUvPerMm: ui.sensitivity,
      pxPerMm: scalarValue('display_px_per_mm'),
      events: [
        ...(prevSeg?.events ?? []).map(eventSpan).map((e) => ({
          ...e,
          onset: e.onset - stream.segmentSeconds,
        })),
        ...stream.events.map(eventSpan),
      ]
        .map((e) => ({ onset: e.onset - winStart, duration: e.duration, type: e.type }))
        .filter((e) => e.duration > 0 && e.onset + e.duration > 0 && e.onset < ui.windowS),
      raw: ui.showRaw ? windowed(p.raw, prevProc?.raw ?? null, tEnd, stream.segmentSeconds) : [],
      aux: ui.showAux
        ? [
            {
              label: 'Resp',
              data: windowed(
                [stream.respirationBelt],
                prevSeg ? [prevSeg.respirationBelt] : null,
                tEnd,
                stream.segmentSeconds,
              )[0]!,
              unit: 'a.u.',
            },
            {
              label: 'ECG',
              data: windowed(
                [stream.ecg],
                prevSeg ? [prevSeg.ecg] : null,
                tEnd,
                stream.segmentSeconds,
              )[0]!,
              unit: 'µV',
            },
          ]
        : [],
      windowS: ui.windowS,
      tOffsetS: 0,
    });

    $('clock').textContent =
      `t = ${stream.elapsedS.toFixed(1)} s   ·   ${ui.windowS} s window   ·   ` +
      `${ui.sensitivity} µV/mm   ·   ${labels.length} ch`;
  }

  /** Exposed so headless tests can step the display deterministically. */
  (globalThis as Record<string, unknown>)['__eegsim'] = {
    step: async (dt: number) => {
      stream.advance(dt);
      if (stream.ready) repaint();
      else await stream.settled();
    },
    ready: () => stream.settled(),
    position: () => stream.positionS,
    elapsed: () => stream.elapsedS,
    window: () => {
      const p = ensureProcessed();
      const prevProc = p.previous;
      const w = windowed(
        p.channels,
        prevProc?.channels ?? null,
        stream.positionS,
        stream.segmentSeconds,
      )[0]!;
      let lead = 0;
      while (lead < w.length && !Number.isFinite(w[lead]!)) lead++;
      let gaps = 0;
      for (let i = lead; i < w.length; i++) if (!Number.isFinite(w[i]!)) gaps++;
      return { samples: w.length, leadingBlank: lead, blankAfterSignal: gaps };
    },
  };

  function stopAnimation(): void {
    if (animation !== null) cancelAnimationFrame(animation);
    animation = null;
    last = 0;
  }

  function schedulePlayback(): void {
    if (ui.running && stream.ready && animation === null && !document.hidden && !$('live-mode').hidden) {
      animation = requestAnimationFrame(loop);
    }
  }

  function loop(now: number): void {
    animation = null;
    if (!ui.running || !stream.ready || document.hidden) return;
    if (last) stream.advance(Math.max(0, Math.min(0.25, (now - last) / 1000)), true); // @lit-ok frame clamp and ms per second
    if (!stream.ready) return;
    last = now;
    if (now - lastAnalysis >= 1000 / ANALYSIS_HZ) { // @lit-ok ms per second
      refreshMeasurements();
      $<HTMLInputElement>('scrub').value = String(stream.positionS);
      lastAnalysis = now;
    }
    drawFrame();
    schedulePlayback();
  }

  /** Invalidation while paused paints synchronously, then goes idle. */
  function repaint(): void {
    if (!stream.ready || $('live-mode').hidden) return;
    refreshMeasurements();
    drawFrame();
  }

  function refreshFilterUi(request = true): void {
    $('hp-val').textContent = ui.hpEnabled ? fmtHz(ui.hpHz) : 'off';
    $('lp-val').textContent = ui.lpEnabled ? fmtHz(ui.lpHz) : 'off';
    $<HTMLInputElement>('hp-slider').disabled = !ui.hpEnabled;
    $<HTMLInputElement>('lp-slider').disabled = !ui.lpEnabled;
    if (request) requestPreview();
  }

  function refreshMeasurements(): void {
    const key = ui.reference;
    const end = ui.trailingSpectrum ? Math.round(stream.positionS * FS) : null;
    if (key === measurementKey && end === trailingEnd) return;
    drawSpectrumPanel();
    trailingEnd = end;
    measurementKey = key;
  }

  function drawSpectrumPanel(): void {
    const p = ensureProcessed();
    const source = p.raw[p.labels.indexOf('Pz')]!;
    const { interval, filterStart } = stream.frame.filtered;
    const canvas = $<HTMLCanvasElement>('spectrum');
    const stop = ui.trailingSpectrum ? Math.round(stream.positionS * FS) : source.length;
    const from = ui.trailingSpectrum ? Math.max(0, stop - Math.round(ui.windowS * FS)) : 0;
    const supportedStart = Math.max(from, interval.start);
    const supportedEnd = Math.min(stop, interval.end);
    const preview = supportedEnd - supportedStart < FS || (ui.trailingSpectrum && supportedEnd < stop);
    const start = preview ? from : supportedStart;
    const end = preview ? stop : supportedEnd;
    const base = stream.segmentIndex * source.length;
    const status = $('filter-status');
    if (end - start < FS) {
      spectrumData = null;
      canvas.getContext('2d')!.clearRect(0, 0, canvas.width, canvas.height);
      delete canvas.dataset['startSample'];
      delete canvas.dataset['endSample'];
      delete canvas.dataset['filterStart'];
      status.textContent = 'Waiting for one second of this segment before the playhead.';
      $('trace-status').textContent = 'The spectrum starts fresh at each segment boundary.';
      return;
    }
    canvas.dataset['startSample'] = String(base + start);
    canvas.dataset['endSample'] = String(base + end);
    canvas.dataset['filterStart'] = String(filterStart);
    const intervalLabel = `${((base + start) / FS).toFixed(1)}-${((base + end) / FS).toFixed(1)} s`;
    const scope = !ui.trailingSpectrum
      ? 'Segment summary may include samples ahead of the playhead.'
      : ui.ftype === 'zeroPhase' && (ui.hpEnabled || ui.lpEnabled)
        ? 'Trace through the playhead. Zero-phase filtering uses future samples.'
        : 'Trace through the playhead in this segment.';
    const isfLimit = bandEdges('isf_band').hi;
    status.textContent = preview
      ? `Pz preview · ${intervalLabel}. ${scope} Limited filter context. Filtered power below ${isfLimit} Hz is hidden.`
      : `Pz spectrum · ${intervalLabel}. ${scope} Both curves use the same interval.`;
    $('trace-status').textContent = preview
      ? `Filter preview only. Settling requires about ${Math.ceil(interval.margin / FS)} s ` +
        (ui.ftype === 'causal' ? 'of history.' : 'on each side.') +
        ' Use the continuous view for slow signals.'
      : (start > from || end < stop)
        ? `The spectrum excludes filter edges. Its measurement interval is ${intervalLabel}.`
        : 'The clinical scroll joins display segments. Use the continuous view for slow signals.';
    spectrumData = prepareSpectrum({
      raw: source.subarray(start, end),
      filtered: chan(p, 'Pz').subarray(start, end),
      filteredFromHz: preview ? isfLimit : 0,
      fs: FS,
      spec: currentSpec(),
      fMin: FILT_RANGE.lo,
      fMax: Math.min(FILT_RANGE.hi, FS / 2),
      showFiltered: ui.hpEnabled || ui.lpEnabled,
      estimator: 'hybrid',
    });
    drawPreparedSpectrum(canvas, spectrumData);
  }

  function mountFilterPanel(): void {
    const scope = $<HTMLSelectElement>('spectrum-scope');
    scope.value = 'segment';
    scope.addEventListener('change', () => {
      ui.trailingSpectrum = scope.value === 'trailing';
      if (stream.ready) refreshMeasurements();
    });
    const resize = () => {
      if (!stream.ready) return;
      if (spectrumData) drawPreparedSpectrum($<HTMLCanvasElement>('spectrum'), spectrumData);
      drawFrame();
    };
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopAnimation();
      else { resize(); schedulePlayback(); }
    });
    const hpOn = $<HTMLInputElement>('hp-on');
    const lpOn = $<HTMLInputElement>('lp-on');
    const hpS = $<HTMLInputElement>('hp-slider');
    const lpS = $<HTMLInputElement>('lp-slider');

    hpS.max = String(SLIDER_MAX);
    lpS.max = String(SLIDER_MAX);
    hpS.value = String(hzToSlider(ui.hpHz));
    lpS.value = String(hzToSlider(ui.lpHz));
    hpOn.checked = ui.hpEnabled;
    lpOn.checked = ui.lpEnabled;

    hpOn.addEventListener('change', () => {
      ui.hpEnabled = hpOn.checked;
      refreshFilterUi();
    });
    lpOn.addEventListener('change', () => {
      ui.lpEnabled = lpOn.checked;
      refreshFilterUi();
    });
    hpS.addEventListener('input', () => {
      ui.hpHz = Math.min(sliderToHz(Number(hpS.value)), ui.lpHz * 0.9); // @lit-ok minimum passband ratio, keeping the two ends from crossing
      hpS.value = String(hzToSlider(ui.hpHz));
      refreshFilterUi();
    });
    lpS.addEventListener('input', () => {
      ui.lpHz = Math.max(sliderToHz(Number(lpS.value)), ui.hpHz / 0.9); // @lit-ok as above
      lpS.value = String(hzToSlider(ui.lpHz));
      refreshFilterUi();
    });

    select('forder', enumValue('filter_order_options'), ui.forder).addEventListener('change', (e) => {
      ui.forder = Number((e.target as HTMLSelectElement).value);
      refreshFilterUi();
    });

    const rawBtn = $<HTMLButtonElement>('showraw');
    rawBtn.addEventListener('click', () => {
      ui.showRaw = !ui.showRaw;
      rawBtn.setAttribute('aria-pressed', String(ui.showRaw));
      rawBtn.textContent = ui.showRaw ? 'hide raw overlay' : 'overlay raw on trace';
      if (stream.ready) drawFrame();
    });

    const canvas = $<HTMLCanvasElement>('spectrum');
    let dragging: 'hp' | 'lp' | null = null;

    const nearest = (x: number): 'hp' | 'lp' | null => {
      const { left, right } = spectrumLayout(canvas);
      const u = (x - left) / (right - left);
      const f = unitToF(u, FILT_RANGE.lo, Math.min(FILT_RANGE.hi, FS / 2));
      const dHp = ui.hpEnabled ? Math.abs(Math.log10(f) - Math.log10(ui.hpHz)) : Infinity;
      const dLp = ui.lpEnabled ? Math.abs(Math.log10(f) - Math.log10(ui.lpHz)) : Infinity;
      if (!Number.isFinite(Math.min(dHp, dLp))) return null;
      return dHp <= dLp ? 'hp' : 'lp';
    };

    const setFrom = (x: number): void => {
      const { left, right } = spectrumLayout(canvas);
      const f = unitToF((x - left) / (right - left), FILT_RANGE.lo, Math.min(FILT_RANGE.hi, FS / 2));
      if (dragging === 'hp') {
        ui.hpHz = Math.min(Math.max(f, FILT_RANGE.lo), ui.lpHz * 0.9); // @lit-ok as above
        hpS.value = String(hzToSlider(ui.hpHz));
      } else if (dragging === 'lp') {
        ui.lpHz = Math.max(Math.min(f, Math.min(FILT_RANGE.hi, FS / 2)), ui.hpHz / 0.9); // @lit-ok as above
        lpS.value = String(hzToSlider(ui.lpHz));
      }
      refreshFilterUi();
    };

    canvas.addEventListener('pointerdown', (e) => {
      dragging = nearest(e.offsetX);
      if (dragging) {
        canvas.setPointerCapture(e.pointerId);
        setFrom(e.offsetX);
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (dragging) setFrom(e.offsetX);
    });
    canvas.addEventListener('pointerup', (e) => {
      dragging = null;
      canvas.releasePointerCapture(e.pointerId);
    });

    refreshFilterUi(false);
  }

  function modelNote(): string {
    if (isWake()) return 'All models use the reference for wake. Choose a sleep state to compare them.';
    if (ui.sleepModel === 'individual-v8') {
      return usesParticipant()
        ? 'Individual v8 keeps the slow-wave delays from v7. Each participant has separate frontal and posterior sigma gains that stay fixed across recordings.'
        : 'Individual v8 uses the HMC v3 fit in this state. Choose N3 to compare frontal and posterior sigma gains.';
    }
    if (ui.sleepModel === 'adaptive-v7') {
      const recipe = stream.truth.adaptiveModel?.recipe;
      if (!recipe) return 'Adaptive v7 uses the HMC v3 fit in this state. Choose N3 to explore regional activity and sigma gain.';
      const delays = recipe.waveUv > 0 ? 'It delays slow activity across regions. ' : '';
      return 'Adaptive v7 models regional activity by frequency band. ' + delays +
        'The participant seed keeps sigma gain fixed across recordings.';
    }
    if (ui.sleepModel === 'traveling-v6') {
      return usesParticipant()
        ? 'Traveling v6 models continuous slow activity moving across regions. It changes how signals vary together across the scalp and how sigma power fluctuates.'
        : 'Traveling v6 uses the HMC v3 fit in this state. Choose N3 to explore traveling slow activity.';
    }
    if (ui.sleepModel === 'regional-v5') {
      return usesParticipant()
        ? 'Regional v5 varies N3 activity across the scalp. Compare with HMC v4 at the same seed and time.'
        : 'Regional v5 uses the HMC v3 fit in this state. Choose N3 to vary regional activity and participant traits.';
    }
    if (ui.sleepModel === 'hmc-v4') {
      return ui.state === 'n3'
        ? 'Experimental N3 slow-wave model. Choose HMC v3 to compare the earlier fit.'
        : 'HMC v4 uses the HMC v3 fit in this state. Choose N3 to compare slow-wave models.';
    }
    if (ui.sleepModel === 'hmc-v3') {
      return ui.state === 'n3'
        ? 'Experimental fit. N3 underproduces high-amplitude slow waves. Use Reference for slow-wave scoring.'
        : 'Experimental fit to HMC sleep recordings. Switch back to compare the same seed and time.';
    }
    return 'Switch models while paused to compare the same seed and time.';
  }

  function showPending(roll = false): void {
    stopAnimation();
    measurementKey = '';
    $('ref-note').textContent = REFERENCE_NOTE[ui.reference];

    const trace = $('trace');
    trace.dataset['busy'] = 'true';
    trace.setAttribute('aria-busy', 'true');
    if (roll) return;
    trace.removeAttribute('aria-label');
    trace.style.visibility = 'hidden';
    $('spectrum').style.visibility = 'hidden';
    $('preview-message').hidden = false;
    $('preview-message').textContent = 'Preparing EEG…';
    $('clock').textContent = '';
    $('version').textContent = 'Loading simulation…';
    $('model-status').textContent = 'Preparing ' + STATE_LABELS[ui.state] + ' with the selected settings.';
    $('filter-status').textContent = 'Preparing the matched spectrum…';
    $('trace-status').textContent = 'You can change settings while the signal is prepared.';
    $('participant-gains').style.visibility = 'hidden';
    $('regional-sigma').style.visibility = 'hidden';
    $('participant-sigma').style.visibility = 'hidden';
    $<HTMLInputElement>('scrub').value = String(stream.positionS);
  }

  function showFailure(error: string): void {
    showPending();
    spectrumData = null;
    processed = null;
    $('trace').dataset['busy'] = 'false';
    $('trace').setAttribute('aria-busy', 'false');
    $('preview-message').hidden = false;
    $('preview-message').textContent = 'Preview unavailable. Press reset to retry.';
    $('trace-status').textContent = error;
    $('version').textContent = 'Simulation unavailable';
    $('model-status').textContent = '';
    $('filter-status').textContent = '';
  }

  function refreshStream(changed: boolean): void {
    if (changed) {
      processedKey = '';
      measurementKey = '';
    }
    $('trace').style.visibility = '';
    $('spectrum').style.visibility = '';
    $('preview-message').hidden = true;
    $('participant-gains').style.visibility = '';
    $('regional-sigma').style.visibility = '';
    $('participant-sigma').style.visibility = '';
    $<HTMLInputElement>('scrub').value = String(stream.positionS);
    const active = sleepModelLabel(isWake() ? 'reference' : ui.sleepModel, ui.state, ui.participantSeed);
    $('version').textContent = `app v${pkg.version} · generator v${GENERATOR_VERSION} · ${RELEASE_PROFILE_ID} · ` +
      `${RELEASE_CALIBRATION.value_db.toFixed(4)} dB · ${active} spectrum`; // @lit-ok display precision
    $('trace').setAttribute('aria-label', `${STATE_LABELS[ui.state]} EEG, ${active} spectrum, seed ${ui.seed}`);
    $('model-status').textContent = modelNote();
    $('participant-control').hidden = !usesParticipant();
    const traits = stream.truth.regionalModel?.traits;
    for (const region of ['anterior', 'central', 'posterior'] as const) {
      $(`gain-${region}`).textContent = traits ? `${(traits.global * traits[region]).toFixed(2)}×` : '';
    }
    const individual = stream.truth.individualModel;
    const sigma = individual ? undefined : stream.truth.adaptiveModel?.sigmaGain;
    $('participant-sigma').hidden = sigma === undefined;
    $('gain-sigma').textContent = sigma === undefined ? '' : `${sigma.toFixed(2)}x`;
    $('regional-sigma').hidden = individual === undefined;
    $('gain-sigma-frontal').textContent = individual ? `${individual.frontalGain.toFixed(2)}x` : '';
    $('gain-sigma-posterior').textContent = individual ? `${individual.posteriorGain.toFixed(2)}x` : '';
    repaint();
    const trace = $('trace');
    const stats = stream.frame.stats;
    trace.dataset['generations'] = String(stats.generations);
    trace.dataset['retainedBytes'] = String(stats.retainedBytes);
    trace.dataset['streams'] = String(stats.streams);
    trace.dataset['busy'] = 'false';
    trace.setAttribute('aria-busy', 'false');
    schedulePlayback();
  }

  function restart(): void {
    $('participant-status').textContent = '';
    requestPreview(true);
  }

  function changeSleepModel(model: SleepModel): void {
    if (ui.sleepModel === model) return;
    ui.sleepModel = model;
    $('participant-status').textContent = '';
    if (!isWake()) requestPreview();
  }

  // ---- DOM bindings ---------------------------------------------------------
  const invalidateRoll = () => {
    if (!stream.ready && $('preview-message').hidden) showPending();
  };
  for (const name of ['input', 'change', 'click']) document.addEventListener(name, invalidateRoll, true);

  const durations = enumValue('isf_overview_duration_options');
  select('fullband-duration', durations, durations[0]!);
  fullbandPanel = mountFullBandPanel(
    () => ({
      seed: ui.seed,
      state: ui.state,
      reference: ui.reference,
      durationS: Number($<HTMLSelectElement>('fullband-duration').value),
      compose: composition(),
    }),
    () => ui.ftype === 'causal',
  );
  $('fullband-duration').addEventListener('change', () => fullbandPanel!.invalidate());

  for (const [id, key] of [
    ['isf-cortical', 'infraSlowCortical'],
    ['isf-modulation', 'infraSlowModulation'],
  ] as const) {
    const input = $<HTMLInputElement>(id);
    input.checked = ui[key];
    input.addEventListener('change', () => {
      ui[key] = input.checked;
      restart();
    });
  }

  select('state', STATE_IDS, ui.state).addEventListener('change', (e) => {
    ui.state = (e.target as HTMLSelectElement).value as StateId;
    restart();
  });
  for (const opt of Array.from($<HTMLSelectElement>('state').options)) {
    opt.textContent = STATE_LABELS[opt.value as StateId];
  }

  const model = $<HTMLSelectElement>('spectral-model');
  model.value = 'reference';
  model.addEventListener('change', () => {
    const selected = model.value;
    if (
      selected === 'reference' ||
      selected === 'hmc-v3' ||
      selected === 'hmc-v4' ||
      isRegionalModel(selected)
    ) {
      changeSleepModel(selected);
    }
  });

  const participant = $<HTMLInputElement>('participant-seed');
  participant.value = '';
  participant.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') participant.blur();
  });
  participant.addEventListener('change', () => {
    const text = participant.value.trim();
    const value = text === '' ? undefined : /^\d+$/.test(text) ? Number(text) : NaN;
    try {
      if (value !== undefined) assertSeed(value);
    } catch {
      participant.value = String(ui.participantSeed ?? '');
      $('participant-status').textContent =
        `Enter a whole number from 0 to ${MAX_SEED} or leave blank. The participant is unchanged.`;
      return;
    }
    $('participant-status').textContent = '';
    participant.value = String(value ?? '');
    if (value === ui.participantSeed) return;
    ui.participantSeed = value;
    if (usesParticipant()) requestPreview();
  });

  for (const btn of Array.from($('resp-mode').querySelectorAll('button'))) {
    btn.addEventListener('click', () => {
      ui.respirationMode = (btn as HTMLElement).dataset['v'] as 'natural' | 'regular';
      for (const candidate of Array.from($('resp-mode').querySelectorAll('button'))) {
        candidate.setAttribute('aria-pressed', String(candidate === btn));
      }
      restart();
    });
  }

  const movementBtn = $<HTMLButtonElement>('movement-artifact');
  movementBtn.addEventListener('click', () => {
    ui.movementArtifact = !ui.movementArtifact;
    movementBtn.setAttribute('aria-pressed', String(ui.movementArtifact));
    movementBtn.textContent = ui.movementArtifact ? 'movement artifact on' : 'movement artifact off';
    restart();
  });

  const seedInput = $<HTMLInputElement>('seed');
  seedInput.min = '0';
  seedInput.max = String(MAX_SEED);
  seedInput.value = String(ui.seed);
  seedInput.addEventListener('change', () => {
    const v = seedInput.valueAsNumber;
    try {
      assertSeed(v);
    } catch {
      seedInput.value = String(ui.seed);
      $('seed-status').textContent = `Enter a whole number from 0 to ${MAX_SEED}. The seed is unchanged.`;
      return;
    }
    $('seed-status').textContent = '';
    ui.seed = v;
    restart();
  });

  $<HTMLButtonElement>('reset').addEventListener('click', () => restart());
  $<HTMLButtonElement>('newseed').addEventListener('click', () => {
    ui.seed = Math.floor(Math.random() * (MAX_SEED + 1));
    $('seed-status').textContent = '';
    seedInput.value = String(ui.seed);
    restart();
  });

  const auxBtn = $<HTMLButtonElement>('showaux');
  auxBtn.addEventListener('click', () => {
    ui.showAux = !ui.showAux;
    auxBtn.setAttribute('aria-pressed', String(ui.showAux));
    auxBtn.textContent = ui.showAux ? 'hide resp/ECG' : 'show resp/ECG';
    if (stream.ready) drawFrame();
  });

  const lineBtn = $<HTMLButtonElement>('linenoise');
  const setLineLabel = () => {
    lineBtn.setAttribute('aria-pressed', String(ui.lineNoise));
    lineBtn.textContent = ui.lineNoise ? `${ui.lineFreqHz} Hz mains on` : 'mains off';
  };
  setLineLabel();
  lineBtn.addEventListener('click', () => {
    ui.lineNoise = !ui.lineNoise;
    setLineLabel();
    restart();
  });

  select('linefreq', enumValue('line_freq'), ui.lineFreqHz).addEventListener('change', (e) => {
    ui.lineFreqHz = Number((e.target as HTMLSelectElement).value);
    setLineLabel();
    if (ui.lineNoise) restart();
  });

  select('window', enumValue('display_window_options'), ui.windowS).addEventListener('change', (e) => {
    ui.windowS = Number((e.target as HTMLSelectElement).value);
    if (ui.trailingSpectrum) trailingEnd = null;
    repaint();
  });

  select('sens', enumValue('display_sensitivity_options'), ui.sensitivity).addEventListener('change', (e) => {
    ui.sensitivity = Number((e.target as HTMLSelectElement).value);
    if (stream.ready) drawFrame();
  });

  const refSel = select(
    'reference',
    ['as-generated', 'linked-mastoid', 'contralateral', 'average', 'laplacian'],
    ui.reference,
  );
  for (const opt of Array.from(refSel.options)) {
    opt.textContent = REFERENCE_LABEL[opt.value as ReferenceMode];
  }
  refSel.addEventListener('change', (e) => {
    ui.reference = (e.target as HTMLSelectElement).value as ReferenceMode;
    $('ref-note').textContent = REFERENCE_NOTE[ui.reference];
    processedKey = '';
    fullbandPanel?.invalidate();
    repaint();
  });

  mountFilterPanel();

  for (const btn of Array.from($('ftype').querySelectorAll('button'))) {
    btn.addEventListener('click', () => {
      ui.ftype = (btn as HTMLElement).dataset['v'] as FilterType;
      for (const b of Array.from($('ftype').querySelectorAll('button'))) {
        b.setAttribute('aria-pressed', String(b === btn));
      }
      requestPreview();
    });
  }

  const play = $<HTMLButtonElement>('play');
  play.addEventListener('click', () => {
    ui.running = !ui.running;
    play.textContent = ui.running ? 'pause' : 'play';
    play.setAttribute('aria-pressed', String(ui.running));
    if (ui.running) schedulePlayback();
    else {
      stopAnimation();
      $<HTMLInputElement>('scrub').value = String(stream.positionS);
      if (ui.trailingSpectrum && stream.ready) refreshMeasurements();
    }
  });

  const refBtn = $<HTMLButtonElement>('showref');
  refBtn.addEventListener('click', () => {
    ui.showReference = !ui.showReference;
    refBtn.setAttribute('aria-pressed', String(ui.showReference));
    refBtn.textContent = ui.showReference ? 'hide A1/A2' : 'show A1/A2';
    if (stream.ready) drawFrame();
  });

  const scrub = $<HTMLInputElement>('scrub');
  scrub.max = String(stream.segmentSeconds - 1 / FS);
  scrub.step = String(1 / FS);
  scrub.addEventListener('input', () => {
    ui.running = false;
    play.textContent = 'play';
    play.setAttribute('aria-pressed', 'false');
    stopAnimation();
    stream.seekTo(Number(scrub.value));
    repaint();
  });

  const full = $<HTMLDetailsElement>('fullband');
  let reopen = false;
  restart();

  return {
    getUi: () => ui,
    getFixedSnapshot: () => ({
      state: ui.state,
      seed: ui.seed,
      reference: ui.reference,
      compose: composition(),
      durationS: Number($<HTMLSelectElement>('fullband-duration').value),
    }),
    setActive(enabled: boolean) {
      if (!enabled) {
        stopAnimation();
        reopen = full.open;
        full.open = false;
        fullbandPanel?.invalidate();
        return;
      }
      if (stream.ready) {
        measurementKey = '';
        repaint();
        schedulePlayback();
      }
      full.open = reopen;
      fullbandPanel?.invalidate();
    },
  };
}
