/**
 * Respiration–χ coupling, the third observable and the quantity the filter demo tracks.
 *
 * CLASS C. We wrote this estimator, so a value it returns proves internal consistency and
 * nothing more. It is also the estimator G4 is written in terms of, which is why G4 is class
 * C and still the most important gate in Tier 0: it is the only check that the filter
 * demonstration measures coupling rather than leakage.
 *
 * The demo's whole point is the gap between two numbers on screen: the coupling that was
 * INJECTED (known exactly, because we put it there) and the coupling RECOVERED after
 * filtering. No real dataset can show that gap, because with real data the pre-filter value
 * was never known.
 */
import { scalarValue, bandEdges } from '../core/registry.ts';
import { bandpassSections, filtfilt } from '../core/dsp/biquad.ts';
import { fitPhaseHarmonic } from '../core/dsp/phaseHarmonic.ts';
import { welch } from './psd.ts';

/**
 * Sliding-window estimate of χ(t): an ordinary least-squares slope of log₁₀P on log₁₀f over
 * `chi_est_band`.
 *
 * RETURNS TRUE χ UNITS. That matters as much as the accuracy: the two-band log-power ratio this
 * replaced returned its own units — measured 0.76 proxy-units per χ-unit — so Demo 1's
 * "injected 0.15, recovered 0.238" was never a like-for-like comparison (Finding 13 flagged
 * exactly that). A slope fit is dimensionally the same quantity the registry stores.
 *
 * WHY NOT `specparam` PER WINDOW, which is SPRiNT's algorithm and what harness §4 names. Two
 * independent reasons, and the second was a surprise:
 *
 *   1. It cannot run here. `specparam` is Python; this file ships to a browser as part of a
 *      static page with no framework dependency. The harness may use it as a class-V reference
 *      — and does, in T1-M2's characterization — but the artifact cannot.
 *   2. MEASURED, IT IS WORSE. On identical windows of identical records at the respiratory rate,
 *      minimum detectable `chi_mod_depth` was 0.048 for this slope against 0.098 for specparam
 *      OVER THE SAME BAND, and it is also closer on bias. Per-window peak fitting adds variance
 *      to the exponent, and buys nothing for an AC measurement where a static bias cancels.
 *
 * LEVERAGE, NOT SOPHISTICATION, sets the variance: log(MDD) correlated −0.85 with the band's
 * log-frequency span across five candidates. See Finding 16 and `chi_est_band`'s derivation.
 *
 * THE WINDOW IS STILL THE ESTIMATOR'S TRANSFER FUNCTION. Harness §4 — "sliding-window smoothing
 * comparable to a ~4 s respiratory cycle will attenuate recovered modulation depth by an amount
 * the ESTIMATOR, not the generator, determines" — holds for a slope fit exactly as for SPRiNT,
 * and Finding 15 measured that attenuation as ≈|sinc(fW)|. `chi_est_window_s` is derived against
 * it. A window at or above the respiratory period averages away the very modulation being
 * measured.
 */
export function chiOverTime(
  x: Float64Array,
  fs = scalarValue('fs'),
  windowS = scalarValue('chi_est_window_s'),
  hopS = 0.25, // @lit-ok chi(t) sampling interval (s); only needs to clear 2x the modulation rate
): { chi: Float64Array; fsEst: number } {
  const win = Math.round(windowS * fs);
  const hop = Math.round(hopS * fs);
  if (!Number.isFinite(fs) || fs <= 0 || !Number.isSafeInteger(win) || win <= 2 ||
      !Number.isSafeInteger(hop) || hop <= 0) {
    throw new RangeError('Exponent estimation needs a valid sampling rate, a supported window and a positive sample hop');
  }
  const nEst = Math.max(0, Math.floor((x.length - win) / hop));
  const out = new Float64Array(nEst);

  const band = bandEdges('chi_est_band');

  for (let k = 0; k < nEst; k++) {
    const seg = x.subarray(k * hop, k * hop + win);
    const psd = welch(seg, fs, Math.min(win, 512), Math.min(win, 512) / 2); // @lit-ok Welch segment cap (samples); estimator-internal
    // Least-squares slope of log10(P) on log10(f). Accumulated in one pass rather than
    // materialising the arrays: this runs once per hop per channel in a browser loop.
    let n = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < psd.freqs.length; i++) {
      const f = psd.freqs[i]!;
      const p = psd.power[i]!;
      if (f < band.lo || f > band.hi || p <= 0) continue;
      const lx = Math.log10(f);
      const ly = Math.log10(p);
      n++;
      sx += lx;
      sy += ly;
      sxx += lx * lx;
      sxy += lx * ly;
    }
    const denom = n * sxx - sx * sx;
    // Minimum bins for a slope to mean anything over a decade-wide band; a guard, not a tuning
    // parameter -- at chi_est_band and chi_est_window_s the real count is ~150.
    out[k] = n >= 4 && denom !== 0 ? -(n * sxy - sx * sy) / denom : Number.NaN; // @lit-ok degenerate-fit guard, minimum bin count
  }
  return { chi: out, fsEst: 1 / hopS };
}

/**
 * Modulation depth of χ(t) at a given frequency, in χ units.
 *
 * The amplitude of the line at `freqHz` in the χ(t) spectrum, scaled so that a pure cosine of
 * amplitude A returns A. This is directly comparable to the injected `chi_mod_depth`, which
 * is what makes the ground-truth line on Demo 1 meaningful.
 */
export function modulationDepth(chi: Float64Array, fsEst: number, freqHz: number): number {
  return modulationLine(chi, fsEst, freqHz).depth;
}

/** Hann-windowed cosine and sine coefficients relative to the first estimator window. */
export function modulationLine(chi: Float64Array, fsEst: number, freqHz: number) {
  const unavailable = { cos: Number.NaN, sin: Number.NaN, depth: Number.NaN };
  const n = chi.length;
  if (n < 8) return unavailable; // @lit-ok minimum-sample guard
  let mean = 0;
  let valid = 0;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(chi[i]!)) {
      mean += chi[i]!;
      valid++;
    }
  }
  if (valid < 8) return unavailable; // @lit-ok minimum-sample guard
  mean /= valid;

  let re = 0;
  let im = 0;
  let wsum = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(chi[i]!)) continue;
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n)); // Hann
    const v = (chi[i]! - mean) * w;
    const ph = (2 * Math.PI * freqHz * i) / fsEst;
    re += v * Math.cos(ph);
    im += v * Math.sin(ph);
    wsum += w;
  }
  // 2/sum(w) recovers the amplitude of a cosine rather than its half-amplitude.
  return { cos: 2 * re / wsum, sin: 2 * im / wsum, depth: 2 * Math.hypot(re, im) / wsum };
}

export interface CouplingReadout {
  /** What was injected. Known exactly, because the generator put it there. */
  readonly injectedDepth: number;
  /** What the estimator recovers from the (possibly filtered) signal. */
  readonly recoveredDepth: number;
  /** Fraction of the injected coupling that survived. */
  readonly retained: number;
  readonly respFreqHz: number;
}

/**
 * Modulation depth of a BAND'S AMPLITUDE by respiratory phase.
 *
 * This is the quantity the filter demonstration turns on, and it is a different quantity from
 * χ modulation. It reads the envelope of a low-frequency band — which is where a 0.5–1 Hz
 * high-pass actually bites — rather than a spectral slope estimated from 2–40 Hz, which sits
 * entirely above the stopband and survives any clinical filter.
 *
 * Measured against the KNOWN respiration phase rather than one recovered from the signal.
 * Recovering it would inject estimator error into the reference and confound the very loss
 * being demonstrated: the filter would appear to destroy coupling partly by destroying our
 * ability to measure phase, which is a different claim.
 */
export function bandAmplitudeCoupling(
  x: Float64Array,
  respPhase: Float64Array,
  bandLo: number,
  bandHi: number,
  fs = scalarValue('fs'),
): number {
  return bandAmplitudeHarmonic(x, respPhase, bandLo, bandHi, fs).depth;
}

export interface BandAmplitudeHarmonic {
  /** Fitted harmonic amplitude divided by the fitted baseline. */
  readonly depth: number;
  /** Respiratory phase at maximum band amplitude, radians. NaN if undefined. */
  readonly maxPhase: number;
  /** Mean running-RMS envelope in signal units. */
  readonly meanAmplitude: number;
}

/** Returns NaNs for inadequate phase coverage, invalid data or a nonpositive baseline. */
export function bandAmplitudeHarmonic(
  x: Float64Array,
  respPhase: Float64Array,
  bandLo: number,
  bandHi: number,
  fs = scalarValue('fs'),
): BandAmplitudeHarmonic {
  const unavailable = { depth: Number.NaN, maxPhase: Number.NaN, meanAmplitude: Number.NaN };
  const n = x.length;
  const win = Math.round(fs / Math.max(bandHi - bandLo, 1));
  if (
    n !== respPhase.length || n < win || !Number.isFinite(fs) ||
    !(0 < bandLo && bandLo < bandHi && bandHi < fs / 2)
  ) return unavailable;
  // Filtering a constant with zero initial conditions creates only an edge transient.
  if (x.every((sample) => sample === x[0])) return unavailable;

  // EXTRACT THE BAND FIRST. An earlier version took the running RMS of the raw signal and
  // only used the band edges to size the window — so it measured the envelope of everything,
  // including the movement artifact, whose own RMS modulates at TWICE the respiratory rate
  // and diluted the very component being measured. The result moved in the wrong direction
  // with cutoff, which is how the bug surfaced.
  const band = Float64Array.from(x);
  filtfilt(band, bandpassSections(bandLo, bandHi, fs, scalarValue('filter_order')));

  // Running RMS over one beat period of the band: a cheap envelope, adequate because the
  // modulation being measured is far slower than the band itself.
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i]! + band[i]! * band[i]!;
  const half = win >> 1;

  // The cumulative energy now holds everything needed to reuse the band buffer.
  const envelope = band;
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n, i + half + 1);
    envelope[i] = Math.sqrt((cum[hi]! - cum[lo]!) / (hi - lo));
  }
  const fit = fitPhaseHarmonic(envelope, respPhase);
  if (!fit || fit.intercept <= 0) return unavailable;
  const depth = fit.amplitude / fit.intercept;
  if (!Number.isFinite(depth)) return unavailable;
  return { depth, maxPhase: fit.maxPhase, meanAmplitude: fit.mean };
}

/**
 * DIRECT respiration–EEG coupling: the component of the signal locked to respiratory phase,
 * in microvolts. A constant voltage gives zero. An unsupported fit gives NaN.
 *
 * WHY THIS AND NOT AN ENVELOPE MEASURE, which cost a round of measurement to establish:
 *
 * A high-pass removes a CARRIER below its cutoff. It does NOT remove amplitude modulation of
 * a carrier that passes — modulating delta at 0.5–2 Hz by respiration puts sidebands at
 * 1 ± 0.25 Hz, and a 1 Hz cutoff keeps most of them. Measured, the envelope-coupling of
 * 0.5–4 Hz was retained at 100–101% across the whole clinical range, in both N2 and N3. Nor
 * does it touch χ modulation, which is estimated from 2–40 Hz entirely above the stopband.
 *
 * What a clinical high-pass DOES annihilate is anything sitting AT the respiratory rate —
 * mechanism (a), the movement artifact. Measured: 11.14 µV at a 0.01 Hz cutoff, 0.02 µV at
 * 0.5 Hz. A 99.8% loss.
 *
 * So the demonstration's honest content is sharper than "filtering destroys real coupling":
 * a naive respiration–EEG coupling measure is DOMINATED by the artifact, filtering removes
 * the artifact and therefore the apparent coupling, and the mechanisms that were physiological
 * all along are untouched. That is why §5.1 insists the three be kept separate, and it is a
 * better lesson than the one the demo was originally framed around.
 */
export function respiratoryCoupling(
  x: Float64Array,
  respPhase: Float64Array,
): number {
  return fitPhaseHarmonic(x, respPhase)?.amplitude ?? Number.NaN;
}

export function couplingReadout(
  signal: Float64Array,
  injectedDepth: number,
  respFreqHz: number,
  fs = scalarValue('fs'),
): CouplingReadout {
  const { chi, fsEst } = chiOverTime(signal, fs);
  const recovered = modulationDepth(chi, fsEst, respFreqHz);
  return {
    injectedDepth,
    recoveredDepth: recovered,
    retained: injectedDepth > 0 ? recovered / injectedDepth : Number.NaN,
    respFreqHz,
  };
}
