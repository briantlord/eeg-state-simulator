/** Research-only shape of one undelayed N3 source cycle. */
export interface BalancedSlowWaveShape {
  readonly version: 'balanced-v1';
  /** Trough-to-peak time divided by the whole period. */
  readonly riseFraction: number;
  /** Time spent below zero divided by the whole period. */
  readonly negativeFraction: number;
  /** The full event is balanced. A clipped event can still have nonzero area. */
  readonly signedAreaUvS: 0;
}

export function validateSlowWaveShape(shape: BalancedSlowWaveShape): void {
  if (shape?.version !== 'balanced-v1' || shape.signedAreaUvS !== 0 ||
      ![shape.riseFraction, shape.negativeFraction].every(
        x => Number.isFinite(x) && x > 0 && x < 1,
      )) {
    throw new RangeError('Invalid balanced-v1 slow-wave shape');
  }
}

/**
 * Negative first, with zero crossings at the edges of sample bins. For negative
 * fraction q and rise fraction r, put the trough at q(1-r) and peak at
 * q + r(1-q). This assigns fraction r of EACH lobe to the rising edge.
 * Round the two requested durations independently to the nearest sample.
 * Use the same discrete extrema for the renderer and the coupling clocks.
 */
export function slowWaveLandmarks(n: number, shape: BalancedSlowWaveShape) {
  validateSlowWaveShape(shape);
  const negativeSamples = Math.round(n * shape.negativeFraction);
  const riseSamples = Math.round(n * shape.riseFraction);
  const troughSample = Math.round(negativeSamples * (1 - riseSamples / n) - 0.5);
  const peakSample = troughSample + riseSamples;
  // Require a sample on either side of each extremum inside its own lobe.
  if (!Number.isSafeInteger(n) || n <= 0 || troughSample < 1 ||
      troughSample >= negativeSamples - 1 || peakSample <= negativeSamples ||
      peakSample >= n - 1) {
    throw new RangeError('Insufficient samples to resolve the slow-wave shape');
  }
  return { negativeSamples, troughSample, peakSample };
}

/**
 * Four raised-cosine arcs join with zero slope at the extrema and crossings.
 * Set the lobe gains from their discrete sums to satisfy both zero area and
 * the requested peak-to-peak voltage, without moving the zero crossings.
 */
export function balancedSlowWave(
  n: number, amplitudePpUv: number, shape: BalancedSlowWaveShape,
): Float64Array {
  const { negativeSamples, troughSample, peakSample } = slowWaveLandmarks(n, shape);
  if (!Number.isFinite(amplitudePpUv) || amplitudePpUv < 0) {
    throw new RangeError('Invalid slow-wave peak-to-peak voltage');
  }
  const out = new Float64Array(n);
  function lobe(start: number, extremum: number, end: number): number {
    let sum = 0;
    for (let i = start; i < end; i++) {
      const span = i <= extremum ? extremum - start + 0.5 : end - extremum - 0.5;
      const height = (1 + Math.cos(Math.PI * (i - extremum) / span)) / 2;
      out[i] = height;
      sum += height;
    }
    return sum;
  }
  const neg = lobe(0, troughSample, negativeSamples);
  const pos = lobe(negativeSamples, peakSample, n);
  const minimum = -amplitudePpUv * (pos / (neg + pos));
  const maximum = amplitudePpUv * (neg / (neg + pos));
  for (let i = 0; i < n; i++) out[i] = out[i]! * (i < negativeSamples ? minimum : maximum);
  return out;
}
