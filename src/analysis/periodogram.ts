import { fft } from '../core/dsp/fft.ts';

/**
 * Hann-windowed periodogram of one complete record, zero-padded to the next radix-2 FFT length.
 *
 * Zero padding gives enough plotted bins for a readable log axis; it does not create temporal
 * resolution. The interface therefore states 1 / record duration separately. Welch's ordinary
 * four-second segments cannot represent 0.005-0.1 Hz at all, so the long view needs a distinct,
 * explicit estimator rather than silently stretching that curve leftward.
 */
export function fullRecordPeriodogram(x: Float64Array, fs: number): {
  readonly freqs: Float64Array;
  readonly power: Float64Array;
} {
  if (x.length < 3) return { freqs: new Float64Array(), power: new Float64Array() }; // @lit-ok shortest nonzero Hann
  const nfft = 2 ** Math.ceil(Math.log2(x.length));
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i]!;
  mean /= x.length;
  let windowPower = 0;
  for (let i = 0; i < x.length; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (x.length - 1)));
    re[i] = (x[i]! - mean) * w;
    windowPower += w * w;
  }
  fft(re, im, false);
  const nBins = nfft / 2 + 1;
  const freqs = new Float64Array(nBins);
  const power = new Float64Array(nBins);
  for (let i = 0; i < nBins; i++) {
    const squared = re[i]! * re[i]! + im[i]! * im[i]!;
    freqs[i] = (i * fs) / nfft;
    power[i] = (i === 0 || i === nBins - 1 ? squared : 2 * squared) / (fs * windowPower);
  }
  return { freqs, power };
}
