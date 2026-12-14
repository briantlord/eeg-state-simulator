/**
 * The artifact.
 *
 * "THE TIER 0 SHIPPING TEST: if everything except the scrolling trace and the filter
 * demonstration were deleted on the last day, the artifact would still make its point."
 *
 * The preview worker owns generation, filter history and replay. The UI keeps
 * a playhead, the visible pair of segments and their referenced view. Only
 * live playback schedules continuous frames. Paused edits paint on demand.
 */
import '../tokens/tokens.css';
import { ALL_CHANNELS, CHANNELS, REFERENCE_LABELS, weightsFor } from '../core/generators/projection.ts';
import { STATE_IDS, STATE_LABELS, type StateId } from '../core/types/state.ts';
import { eventSpan } from '../core/types/event.ts';
import {
  ringingDemo,
  type FilterSpec,
  type FilterType,
} from '../core/filters/hpf.ts';
import { prepareSpectrum, drawPreparedSpectrum, type PreparedSpectrum, spectrumLayout, fToUnit, unitToF } from '../render/spectrum.ts';
import { couplingReadout, respiratoryCoupling } from '../analysis/coupling.ts';
import { broadbandExponent, narrowbandExponent } from '../analysis/psd.ts';
import { lempelZiv } from '../analysis/lz.ts';
import { formatExponent } from '../core/types/exponent.ts';
import { Rng } from '../core/rng/xoshiro128pp.ts';
import { assertSeed, MAX_SEED } from '../core/validation.ts';
import { isRegionalModel } from '../core/spectrum.ts';
import { drawTrace } from '../render/trace.ts';
import { LivePreview } from './live-preview.ts';
import pkg from '../../package.json' with { type: 'json' };
import { RELEASE_MECHANISMS } from '../core/profile.ts';
import { RELEASE_PROFILE_ID, RELEASE_CALIBRATION } from '../core/release.ts';
import { mountLab } from '../lab/panel.ts';
import { mountMixer } from '../mixer/panel.ts';
import { mountFixedPanel } from './fixed-panel.ts';
import { mountFullBandPanel } from './fullband-panel.ts';
import { sleepModelLabel, type SleepModel } from './fullband.ts';
import {
  applyReference,
  effectiveRank,
  referencedGain,
  REFERENCE_LABEL,
  REFERENCE_NOTE,
  type ReferenceMode,
} from '../analysis/referencing.ts';
import {
  scalarValue,
  bandEdges,
  enumValue,
  uiDomain,
  inventedKeys,
  GENERATOR_VERSION,
} from '../core/registry.ts';

const FS = scalarValue('fs');
const ANALYSIS_HZ = scalarValue('analysis_update');

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

/**
 * Like `$`, but honest when the element is absent.
 *
 * Four panels -- Demo 1, Demo 3, Observables and Parameters in use -- were taken off the page and
 * their markup kept verbatim in `docs/archived-panels.html`. The code that fills them is left
 * intact rather than deleted, because deleting it would mean rewriting it to bring the panels
 * back. Each of those renderers now begins by asking for its host element through this and
 * returning if it is not there.
 *
 * `$` stays as it is for elements the page cannot work without: a missing #trace or #state is a
 * bug and should throw at the point of use, not be quietly tolerated.
 */
const $opt = (id: string): HTMLElement | null => document.getElementById(id);

const ui = {
  // WAKE, EYES CLOSED is the opening state: it is the one condition this project has a real
  // corpus for, and its alpha is the feature a first-time reader can recognise without being
  // told what to look at. N3 opened here previously and led with the least typical trace.
  state: 'wake_ec' as StateId,
  seed: scalarValue('snr_calibration_seed'),
  sleepModel: 'reference' as SleepModel,
  participantSeed: undefined as number | undefined,
  // Open at the registered cutoff. The display indicates where real filter context runs out.
  hpEnabled: true,
  hpHz: scalarValue('hpf_default'),
  lpEnabled: true,
  lpHz: uiDomain('filter_ui_range').hi,
  forder: scalarValue('filter_order'),
  ftype: 'zeroPhase' as FilterType,
  trailingSpectrum: false,
  showRaw: false,
  windowS: 15, // @lit-ok initial display window (s); user-selectable from display_window_options
  // Opens at 15 uV/mm rather than the registry's 7. `display_sensitivity` is the value the
  // amplitude claims are stated at and is left alone; this is only where the control starts, and
  // a coarser scale keeps waking alpha and N3 delta on the same screen without clipping.
  sensitivity: 15, // @lit-ok initial display sensitivity (uV/mm); one of display_sensitivity_options
  running: true,
  /** Scalp only, or scalp plus the mastoid references the AASM criterion needs. */
  showReference: false,
  /** Respiration belt and ECG, below the montage behind a firm boundary. */
  showAux: true,
  /** State-dependent stochastic breathing, or a fixed-cycle teaching contrast. */
  respirationMode: RELEASE_MECHANISMS.respirationMode as 'natural' | 'regular',
  /** Mechanical electrode movement only; neural respiratory coupling remains independent. */
  movementArtifact: Boolean(RELEASE_MECHANISMS.movementArtifact),
  /** Provisional source-level ISF mechanisms; independently switchable in the full-band panel. */
  infraSlowCortical: Boolean(RELEASE_MECHANISMS.infraSlowCortical),
  infraSlowModulation: Boolean(RELEASE_MECHANISMS.infraSlowModulation),
  /** Mains interference. Off by default -- it sits above every band measured here. */
  lineNoise: Boolean(RELEASE_MECHANISMS.lineNoise),
  // North American mains, not `line_freq`'s first option. The row's own rationale is "regional
  // mains; selected by DEPLOYMENT", so picking one here is the deployment doing its job -- and it
  // is read OUT of the enum rather than written as a literal, so the registry still owns the set
  // of legal values. Both options stay selectable in the UI.
  lineFreqHz: RELEASE_MECHANISMS.lineFreqHz,
  reference: 'linked-mastoid' as ReferenceMode,
};

const isWake = () => ui.state === 'wake_ec' || ui.state === 'wake_eo';
const usesParticipant = () => ui.state === 'n3' && isRegionalModel(ui.sleepModel);

/** Keep both views on the same recipe, including the reference fallback for waking EEG. */
function composition() {
  return {
    ...(ui.sleepModel !== 'reference' && !isWake() ? { spectralModel: ui.sleepModel } : {}),
    ...(usesParticipant() && ui.participantSeed !== undefined ? { participantSeed: ui.participantSeed } : {}),
    movementArtifact: ui.movementArtifact,
    infraSlowCortical: ui.infraSlowCortical,
    infraSlowModulation: ui.infraSlowModulation,
    respirationMode: ui.respirationMode,
    lineNoise: ui.lineNoise,
    lineFreqHz: ui.lineFreqHz,
  };
}

const stream = new LivePreview(showPending, refreshStream, showFailure);
function requestPreview(reset = false): void {
  $('participant-control').hidden = !usesParticipant();
  fullbandPanel?.invalidate();
  stream.request({seed: ui.seed, state: ui.state, compose: composition()}, currentSpec(), reset);
}

/**
 * The processed view of the current segment: high-pass, then reference.
 *
 * IN THAT ORDER, because that is the order a real pipeline applies them, and the order
 * matters — referencing mixes channels, so filtering afterwards would filter the mixture.
 * Cached, so moving the playhead does not redo it every frame.
 */
interface Processed {
  channels: Float64Array[];
  labels: string[];
  /** Referenced but unfiltered, for the spectrum and optional trace overlay. */
  raw: Float64Array[];
}
interface DisplayPair extends Processed {
  previous: Processed | null;
}
let processed: DisplayPair | null = null;
let processedKey = '';

/** The filter as the panel currently describes it. */
function currentSpec(): FilterSpec {
  return {
    highpassHz: ui.hpEnabled ? ui.hpHz : null,
    lowpassHz: ui.lpEnabled ? ui.lpHz : null,
    type: ui.ftype,
    order: ui.forder,
  };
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
        ? referenceSegment(filtered.previous, stream.previous.channels) : null,
    };
    processedKey = key;
  }
  return processed;
}

/** Look up a scalp channel in the referenced set. */
function chan(p: Processed, label: string): Float64Array {
  const i = p.labels.indexOf(label);
  return p.channels[i >= 0 ? i : 0]!;
}

// --------------------------------------------------------------------- trace

/**
 * The visible window, spliced across a segment join and left-padded with silence at the start.
 *
 * TWO DEFECTS CAME FROM CLAMPING THE WINDOW START AT ZERO INSTEAD, and they were the same defect.
 * At a segment roll `positionS` wraps to ~0, so `max(0, tEnd - windowS)` pinned the window's left
 * edge for a full `windowS` afterwards and the trace stood still -- "the scroll stops after about
 * 90 s", which is `display_buffer_s` exactly. At startup the same clamp made the window open
 * already full of signal instead of filling in.
 *
 * Here the window is always [tEnd - windowS, tEnd] in stream time. Samples earlier than the
 * stream's start are left as NaN, which `trace.ts` skips, so the pen genuinely draws onto blank
 * paper for the first `windowS` seconds and never again.
 */
function windowed(
  cur: readonly Float64Array[],
  prv: readonly Float64Array[] | null,
  tEndS: number,
  segS: number,
): Float64Array[] {
  const n = Math.round(ui.windowS * FS);
  const end = Math.round(tEndS * FS);
  const start = end - n;
  if (start >= 0) return cur.map(c => c.subarray(start, end));
  // Only a join or initial padding requires a copy. Reuse those buffers until
  // the window fits entirely inside the current segment again.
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
const scratch = new WeakMap<Float64Array, Float64Array>();

function drawFrame(): void {
  const p = ensureProcessed();
  const prevSeg = stream.previous;
  const prevProc = p.previous;

  const tEnd = stream.positionS;
  /** Window start in the CURRENT segment's time base. Negative means it reaches into `prev`. */
  const winStart = tEnd - ui.windowS;
  const data = windowed(p.channels, prevProc?.channels ?? null, tEnd, stream.segmentSeconds);
  const labels = p.labels;

  // The playhead sits at the RIGHT edge, as on a paper chart: new signal arrives at the pen and
  // older signal scrolls left out of view. The window array IS the window, so its own start is
  // the offset the renderer draws from.
  const tStart = 0;

  drawTrace($<HTMLCanvasElement>('trace'), {
    channels: data,
    labels,
    fs: FS,
    sensitivityUvPerMm: ui.sensitivity,
    pxPerMm: scalarValue('display_px_per_mm'),
    // EVERY LANE AND EVERY EVENT MOVES INTO WINDOW TIME, not just the montage. The window now
    // spans a segment join, so anything still expressed in segment time would sit at the wrong
    // place on the screen -- an event band a whole segment adrift from the wave it marks.
    events: [
      ...(prevSeg?.events ?? []).map(eventSpan).map((e) => ({ ...e, onset: e.onset - stream.segmentSeconds })),
      ...stream.events.map(eventSpan),
    ]
      .map((e) => ({ onset: e.onset - winStart, duration: e.duration, type: e.type }))
      .filter((e) => e.duration > 0 && e.onset + e.duration > 0 && e.onset < ui.windowS),
    raw: ui.showRaw ? windowed(p.raw, prevProc?.raw ?? null, tEnd, stream.segmentSeconds) : [],
    aux: ui.showAux
      ? [
          {
            label: 'Resp',
            data: windowed([stream.respirationBelt],
              prevSeg ? [prevSeg.respirationBelt] : null, tEnd, stream.segmentSeconds)[0]!,
            unit: 'a.u.',
          },
          {
            label: 'ECG',
            data: windowed([stream.ecg], prevSeg ? [prevSeg.ecg] : null, tEnd,
              stream.segmentSeconds)[0]!,
            unit: 'µV',
          },
        ]
      : [],
    windowS: ui.windowS,
    tOffsetS: tStart,
  });

  $('clock').textContent =
    `t = ${stream.elapsedS.toFixed(1)} s   ·   ${ui.windowS} s window   ·   ` +
    `${ui.sensitivity} µV/mm   ·   ${labels.length} ch`;
}

/**
 * Exposed so a non-compositing environment can step the display deterministically.
 *
 * `window` reports what `windowed()` produced for the current playhead WITHOUT needing the canvas
 * to paint, which is the only way to check the display in a headless or hidden tab -- there,
 * requestAnimationFrame never runs, the canvas is never sized, and every pixel assertion is
 * vacuous. It reports the leading blank because that is the whole contract of the fix: blank for
 * the first window and never again, including across a segment join.
 */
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
      p.channels, prevProc?.channels ?? null, stream.positionS, stream.segmentSeconds,
    )[0]!;
    let lead = 0;
    while (lead < w.length && !Number.isFinite(w[lead]!)) lead++;
    let gaps = 0;
    for (let i = lead; i < w.length; i++) if (!Number.isFinite(w[i]!)) gaps++;
    return { samples: w.length, leadingBlank: lead, blankAfterSignal: gaps };
  },
};

let last = 0;
let lastAnalysis = 0;
let animation: number | null = null;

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
  // The worker wait and time spent paused never advance the physiological clock.
  if (last) stream.advance(Math.max(0, Math.min(0.25, (now - last) / 1000)), true); // @lit-ok frame clamp and ms per second
  if (!stream.ready) return;
  last = now;
  if (now - lastAnalysis >= 1000 / ANALYSIS_HZ) { // @lit-ok ms per second
    updateObservables();
    $<HTMLInputElement>('scrub').value = String(stream.positionS);
    lastAnalysis = now;
  }
  drawFrame();
  schedulePlayback();
}

/** Invalidation while paused paints synchronously, then goes idle. */
function repaint(): void {
  if (!stream.ready || $('live-mode').hidden) return;
  updateObservables();
  drawFrame();
}

// -------------------------------------------------------------- observables

function updateObservables(): void {
  refreshMeasurements();
  // Panel archived out of index.html; see $opt. Restoring the markup re-enables this with no
  // other change.
  if (!$opt('c-chi')) return;
  const p = ensureProcessed();
  // Analyse the window on screen, not the whole buffer: the readout should describe what the
  // reader is looking at.
  const tEnd = stream.positionS;
  const tStart = Math.max(0, tEnd - ui.windowS);
  const a = Math.round(tStart * FS);
  const b = Math.round(tEnd * FS);
  if (b - a < scalarValue('welch_nperseg')) return;

  const pz = chan(p, 'Pz').subarray(a, b);

  // COUPLING IS MEASURED OVER THE WHOLE BUFFER, NOT THE VISIBLE WINDOW.
  //
  // A 30 s window holds roughly seven respiratory cycles, and the recovered depth swings
  // wildly across it — measured 105%, 25%, 42%, 16%, 165% on consecutive 5 s steps of the
  // same signal. Harness §5 says the same of the gate: run it on a 300 s record, "not the
  // live 30 s window", because 1/T there is too coarse to separate f1 from the sidebands.
  // The live readout inherits that limit, so it uses the whole buffer and STATES how long
  // that is rather than presenting a swinging number as a reading.
  const buffer = chan(p, 'Fz');
  const breaths = stream.segmentSeconds * stream.truth.respFreqHz;

  // DEMO 1 REPORTS DIRECT respiration-EEG coupling in µV — the component locked to
  // respiratory phase. That is the quantity a clinical high-pass annihilates, because it sits
  // AT the respiratory rate. Envelope and exponent modulations are retained at ~100% across
  // the entire cutoff range and would show nothing; see the note in coupling.ts.
  // Ground truth AT THE ELECTRODE, not at the source: the injected amplitude times the gain
  // of projection-then-reference. Otherwise geometry reads as filter loss (see
  // `referencedGain`).
  const gain = referencedGain(weightsFor('resp_artifact'), ui.reference, 'Fz');
  const injected = stream.truth.respArtifactAmpUv * Math.abs(gain);
  const recovered = respiratoryCoupling(buffer, stream.respirationPhase);
  // The injected value is folded into the "of injected" percentage rather than given its own
  // row: it is a constant the reader cannot change, so as a row it was one more number to
  // ignore. The percentage is the part that moves.
  const formatVoltage = (value: number) => Number.isFinite(value) ? `${value.toFixed(2)} µV` : '—';
  $('c-rec').textContent = formatVoltage(recovered);
  $('c-ret').textContent =
    injected > 0 && Number.isFinite(recovered)
      ? `${((100 * recovered) / injected).toFixed(0)}% of ${injected.toFixed(1)} µV` : '—';

  // Chance alignment over a finite buffer can push the retained fraction above 100%,
  // particularly with a Laplacian reference and a small injected amplitude.
  //
  // The null is an OFF-RESONANCE probe: the same estimator against a phase ramp at 1.7x the
  // respiratory rate, where nothing was injected. NOT a circular rotation of the real phase,
  // which was the first thing tried and is wrong here — respiration is near-periodic, so a
  // rotation by half a cycle anti-aligns, and this estimator takes a magnitude, so an
  // anti-aligned surrogate returns the SIGNAL back rather than a null.
  const nullPhase = new Float64Array(buffer.length);
  const wNull = (2 * Math.PI * 1.7 * stream.truth.respFreqHz) / FS; // @lit-ok off-resonance factor for the noise-floor probe; any value clearly off the respiratory rate serves (see coupling.ts, test/coupling.test.ts)
  for (let i = 0; i < nullPhase.length; i++) nullPhase[i] = i * wNull;
  $('c-floor').textContent = formatVoltage(respiratoryCoupling(buffer, nullPhase));

  // The mechanism the filter does NOT remove, beside it, so the contrast is the lesson
  // rather than a footnote.
  //
  // LABELLED (c), NOT "chi modulation", and the distinction cost a gate to find. Mechanism (c)
  // has two halves and this reads chi-hat at the respiratory rate, where both can appear.
  //
  // The exposure is much smaller than it was. Under the two-band ratio, whose low band was
  // 2-8 Hz, (c)'s AMPLITUDE half (0.5-4 Hz) leaked in at 3.3x the floor and dominated the row.
  // chi-hat is now a least-squares slope over chi_est_band (2-40 Hz), where a change confined to
  // the band's low edge has little leverage: measured leakage 0.033 against a detection floor of
  // 0.048 (Finding 16). The reading also changed UNITS -- true chi rather than the old proxy's
  // 0.76-per-chi -- so it is now comparable to the registry depth, which it never was.
  //
  // Still a control rather than a measurement: the shipped depth sits ~3x above the floor, so
  // calling this the exponent modulation would claim more than the generator supports.
  const c = couplingReadout(buffer, stream.truth.chiModDepth, stream.truth.respFreqHz, FS);
  $('c-chi').textContent = Number.isFinite(c.recoveredDepth) ? c.recoveredDepth.toFixed(3) : '—'; // @lit-ok display precision (3 decimals)
  $('c-window').textContent =
    `Measured over ${stream.segmentSeconds} s (~${breaths.toFixed(0)} breaths).`;

  $('o-broad').textContent = formatExponent(broadbandExponent(pz, FS));
  $('o-narrow').textContent = formatExponent(narrowbandExponent(pz, FS));

  const subset = ['Fz', 'Cz', 'Pz', 'O1'].map((l) => chan(p, l).subarray(a, b));
  const lz = lempelZiv(subset, Rng.substream(ui.seed, 'lz-ui'), 'lzw');
  $('o-lz').textContent = lz.normalized.toFixed(4); // @lit-ok display precision (4 decimals)
  $('lz-null').textContent = `Normalized against: ${lz.nullDescription}. Parse: ${lz.parse}.`;

  // Effective dimensionality, and the reference that produced it. Referencing is a rank
  // operation, so the two belong on screen together.
  $('o-rank').textContent = effectiveRank(p.channels.slice(0, CHANNELS.length)).toFixed(2);

  renderDemo3();
}

/**
 * What Demo 3 should show in each state, and where a state has nothing to show.
 *
 * The ringing demonstration needs a sharp transient: the filter's invented energy is largest
 * where the signal changes fastest. Every state has a different largest transient, and wake_eo
 * has none worth the name -- beta on an aperiodic background is not a graphoelement, and
 * pretending otherwise was the bug.
 */
const DEMO3_FEATURE: Record<StateId, { types: string[]; label: string } | null> = {
  wake_eo: null,
  wake_ec: null,
  n1: null,
  n2: { types: ['kcomplex'], label: 'K-complex' },
  n3: { types: ['slow_oscillation'], label: 'slow oscillation' },
  rem: null,
};

function renderDemo3(): void {
  // Panel archived out of index.html; see $opt. Restoring the markup re-enables this with no
  // other change.
  if (!$opt('demo3')) return;
  const canvas = $<HTMLCanvasElement>('demo3');
  const dpr = window.devicePixelRatio || 1;
  if (canvas.clientWidth === 0) return;
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;

  const css = (n: string) =>
    getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  ctx.fillStyle = css('--paper');
  ctx.fillRect(0, 0, w, h);

  // THE FEATURE THIS STATE ACTUALLY HAS, not a K-complex regardless.
  //
  // The demo used to hunt for a K-complex or slow oscillation in every state and silently fall
  // back to the playhead when there was none -- so in wake and REM it showed an unlabelled
  // stretch of background and called it a K-complex demonstration. Each state has its own
  // largest transient, and where a state has no graphoelement at all the honest thing is to say
  // so rather than to dress up background.
  const here = stream.positionS;
  const wanted = DEMO3_FEATURE[ui.state];
  const pick = wanted
    ? stream.events
        .map(eventSpan)
        .filter((e) => e.duration > 0 && wanted.types.includes(e.type))
        .sort((p, q) => Math.abs(p.onset - here) - Math.abs(q.onset - here))[0]
    : undefined;
  const centre = pick ? pick.onset + pick.duration / 2 : here;
  const spanS = 3; // @lit-ok Demo 3 display span (s)
  const total = stream.channels[0]!.length;
  const a = Math.max(0, Math.min(total - Math.round(spanS * FS), Math.round((centre - spanS / 2) * FS)));
  const b = a + Math.round(spanS * FS);

  const fz = stream.channels[ALL_CHANNELS.indexOf('Fz')]!.slice(a, b);
  const { filtered: filt, invented } = ringingDemo(fz, ui.hpEnabled ? ui.hpHz : 0, ui.ftype, FS);

  const pxPerUv = scalarValue('display_px_per_mm') / ui.sensitivity;
  const mid = h / 2;
  const draw = (data: Float64Array, colour: string, width: number) => {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (let px = 0; px < w; px++) {
      const i = Math.floor((px / w) * data.length);
      const y = mid - data[i]! * pxPerUv;
      if (px === 0) ctx.moveTo(px + 0.5, y);
      else ctx.lineTo(px + 0.5, y);
    }
    ctx.stroke();
  };
  draw(fz, css('--ink-faint'), 1);
  draw(filt, css('--pen-trace'), 1);
  draw(invented, css('--pen-event'), 1.2); // @lit-ok Demo 3 canvas line width (px)

  let ss = 0;
  for (let i = 0; i < invented.length; i++) ss += invented[i]! * invented[i]!;
  const rms = Math.sqrt(ss / invented.length);

  ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = css('--ink-faint');
  ctx.fillText('unfiltered', 8, 14); // @lit-ok Demo 3 canvas label coordinates (px)
  ctx.fillStyle = css('--pen-trace');
  ctx.fillText(`high-passed at ${ui.hpEnabled ? ui.hpHz : 0} Hz (${ui.ftype})`, 8, 26); // @lit-ok Demo 3 canvas label coordinates (px)
  ctx.fillStyle = css('--pen-event');
  ctx.fillText(`invented by the filter — ${rms.toFixed(2)} µV RMS`, 8, 38); // @lit-ok Demo 3 canvas label coordinates (px)

  const note = $('demo3-note');
  if (!wanted) {
    note.textContent =
      `${STATE_LABELS[ui.state]} generates no graphoelement, so there is no sharp transient ` +
      `for the filter to ring on. The trace below is background; the ringing demonstration ` +
      `needs N2 (K-complex) or N3 (slow oscillation).`;
  } else if (!pick) {
    note.textContent =
      `Waiting for a ${wanted.label} to appear in the buffer — they are Poisson-scheduled, ` +
      `not periodic.`;
  } else {
    note.textContent =
      `Centred on a ${wanted.label} at t = ${pick.onset.toFixed(1)} s. ` +
      `${rms.toFixed(2)} µV RMS of the red trace is energy the filter created, not signal.`;
  }
}


// ------------------------------------------------------------- filter panel

const FILT_RANGE = uiDomain('filter_ui_range');
/** Slider positions are integers; the mapping to frequency is logarithmic. */
const SLIDER_MAX = 1000; // @lit-ok slider resolution in steps, a UI control granularity

function sliderToHz(v: number): number {
  return unitToF(v / SLIDER_MAX, FILT_RANGE.lo, FILT_RANGE.hi);
}
function hzToSlider(f: number): number {
  return Math.round(fToUnit(f, FILT_RANGE.lo, FILT_RANGE.hi) * SLIDER_MAX);
}
function fmtHz(f: number): string {
  return `${f < 0.1 ? f.toFixed(3) : f < 1 ? f.toFixed(2) : f.toFixed(f < 10 ? 1 : 0)} Hz`; // @lit-ok display precision thresholds
}

function refreshFilterUi(request = true): void {
  $('hp-val').textContent = ui.hpEnabled ? fmtHz(ui.hpHz) : 'off';
  $('lp-val').textContent = ui.lpEnabled ? fmtHz(ui.lpHz) : 'off';
  $<HTMLInputElement>('hp-slider').disabled = !ui.hpEnabled;
  $<HTMLInputElement>('lp-slider').disabled = !ui.lpEnabled;
  if (request) requestPreview();
}

// The visible spectrum has its own invalidation key, independent of archived observables.
let spectrumData: PreparedSpectrum | null = null;
let measurementKey = '';
let trailingEnd: number | null = null;
let fullbandPanel: ReturnType<typeof mountFullBandPanel> | null = null;
function refreshMeasurements(): void {
  // A new worker frame invalidates the key. Selecting another name for the
  // same fit does not change Pz or its filter history.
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
  // Never join independent segments in the estimator. The trailing view grows
  // from the join until there is a whole visible window in this segment.
  const stop = ui.trailingSpectrum ? Math.round(stream.positionS * FS) : source.length;
  const from = ui.trailingSpectrum ? Math.max(0, stop - Math.round(ui.windowS * FS)) : 0;
  const supportedStart = Math.max(from, interval.start);
  const supportedEnd = Math.min(stop, interval.end);
  // A trailing plot must end exactly at the playhead. When the zero-phase
  // right edge is unsupported, mark a preview instead of silently moving it.
  const preview = supportedEnd - supportedStart < FS || (ui.trailingSpectrum && supportedEnd < stop);
  const start = preview ? from : supportedStart;
  const end = preview ? stop : supportedEnd;
  const base = stream.segmentIndex * source.length;
  const status = $('filter-status');
  if (end - start < FS) {
    // Do not leave the preceding segment's data on screen during a roll.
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
    // THE ENDS MAY NOT CROSS. A high-pass above the low-pass is an empty passband, and the
    // display would go silently flat rather than obviously wrong.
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

  // Dragging the handles ON the spectrum, which is the control the panel is really about: the
  // sliders below are the same state, kept in sync, for keyboard and for readers who want a
  // number rather than a gesture.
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

// -------------------------------------------------------------------- mount

function select(id: string, values: readonly (string | number)[], current: string | number): HTMLSelectElement {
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

function renderInvented(): void {
  // Panel archived out of index.html; see $opt. Restoring the markup re-enables this with no
  // other change.
  if (!$opt('invented-list')) return;
  const keys = inventedKeys();
  const host = $('invented-list');
  host.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'note';
  p.textContent =
    `${keys.length} registry parameters are not empirically constrained. Listed because a ` +
    `hidden literal would be worse.`;
  host.appendChild(p);
  const box = document.createElement('div');
  box.className = 'invented';
  box.style.maxHeight = '150px';
  box.style.overflowY = 'auto';
  box.style.fontFamily = 'var(--font-mono)';
  box.style.fontSize = 'var(--size-xs)';
  box.textContent = keys.join('  ·  ');
  host.appendChild(box);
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
  // Restoring the last frame after cancellation must restore its labels too.
  measurementKey = '';
  $('ref-note').textContent = REFERENCE_NOTE[ui.reference];

  const trace = $('trace');
  trace.dataset['busy'] = 'true';
  trace.setAttribute('aria-busy', 'true');
  // Keep the complete preceding frame until an automatic roll can paint.
  // A control edit invalidates this privilege, even if the worker is still busy.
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
  // A worker can also fail during prefetch, with an earlier frame visible.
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
  // Relative to the prototype the recipe scale cancels, leaving only participant multipliers.
  const traits = stream.truth.regionalModel?.traits;
  for (const region of ['anterior', 'central', 'posterior'] as const) {
    $(`gain-${region}`).textContent = traits ? `${(traits.global * traits[region]).toFixed(2)}×` : '';
  }
  // V8 replaces the shared v7 multiplier with two gains relative to unscaled v7.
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

function mount(): void {
  const invalidateRoll = () => {
    if (!stream.ready && $('preview-message').hidden) showPending();
  };
  for (const name of ['input', 'change', 'click']) document.addEventListener(name, invalidateRoll, true);
  const durations = enumValue('isf_overview_duration_options');
  select('fullband-duration', durations, durations[0]!);
  fullbandPanel = mountFullBandPanel(() => ({
    seed: ui.seed, state: ui.state, reference: ui.reference,
    durationS: Number($<HTMLSelectElement>('fullband-duration').value),
    compose: composition(),
  }), () => ui.ftype === 'causal');
  $('fullband-duration').addEventListener('change', () => fullbandPanel!.invalidate());
  for (const [id, key] of [['isf-cortical', 'infraSlowCortical'], ['isf-modulation', 'infraSlowModulation']] as const) {
    const input = $<HTMLInputElement>(id);
    input.checked = ui[key];
    input.addEventListener('change', () => { ui[key] = input.checked; restart(); });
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
    if (selected === 'reference' || selected === 'hmc-v3' || selected === 'hmc-v4' ||
        isRegionalModel(selected)) changeSleepModel(selected);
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
    movementBtn.textContent = ui.movementArtifact
      ? 'movement artifact on'
      : 'movement artifact off';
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

  // RESET, NOT RELOAD. Same seed, same state, same controls -- back to t = 0 with the paper
  // blank again. It exists because the stream is deterministic: rewinding to the start of a known
  // seed and watching the same signal a second time is a thing a reader will want, and reloading
  // the page would also throw away the montage, filter and sensitivity they had set up.
  $<HTMLButtonElement>('reset').addEventListener('click', () => {
    restart();
  });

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

  select('window', enumValue('display_window_options'), ui.windowS).addEventListener(
    'change',
    (e) => {
      ui.windowS = Number((e.target as HTMLSelectElement).value);
      if (ui.trailingSpectrum) trailingEnd = null;
      repaint();
    },
  );

  select('sens', enumValue('display_sensitivity_options'), ui.sensitivity).addEventListener(
    'change',
    (e) => {
      ui.sensitivity = Number((e.target as HTMLSelectElement).value);
      if (stream.ready) drawFrame();
    },
  );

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

  const openFixed = mountFixedPanel(() => ({
    state: ui.state, seed: ui.seed, reference: ui.reference, compose: composition(),
    durationS: Number($<HTMLSelectElement>('fullband-duration').value),
  }));
  const live = $('live-mode');
  const fixed = $('fixed-mode');
  const full = $<HTMLDetailsElement>('fullband');
  let reopen = false;
  const mixer = mountMixer($('mixer-mode'), () => ui);
  const lab = mountLab($('lab-mode'), mixer.snapshot, () => switchMode('mixer'));
  const modes = ['live', 'fixed', 'mixer', 'lab'] as const;
  function switchMode(mode: typeof modes[number]) {
    if (!$(mode + '-mode').hidden) return;
    const fromMixer = !$('mixer-mode').hidden;
    if (!live.hidden) {
      stopAnimation();
      reopen = full.open;
      full.open = false;
      fullbandPanel?.invalidate();
    }
    for (const name of modes) {
      $('mode-' + name).setAttribute('aria-pressed', String(mode === name));
      $(name + '-mode').hidden = mode !== name;
    }
    $('version').hidden = mode !== 'live';
    mixer.visible(mode === 'mixer');
    lab.visible(mode === 'lab', fromMixer);
    if (!fixed.hidden) openFixed();
    if (!live.hidden) {
      if (stream.ready) {
        measurementKey = '';
        repaint();
        schedulePlayback();
      }
      full.open = reopen;
      fullbandPanel?.invalidate();
    }
  }
  for (const name of modes) $('mode-' + name).addEventListener('click', () => switchMode(name));
  renderInvented();
  restart();
  $('mx-process').addEventListener('click', () => switchMode('lab'));
  if (location.hash === '#mixer') switchMode('mixer');
  if (location.hash === '#lab') switchMode('lab');
}

mount();
