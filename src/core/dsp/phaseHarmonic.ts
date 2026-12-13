export interface PhaseHarmonic {
  /** Time average of the sampled response. */
  readonly mean: number;
  /** Fitted baseline, averaged over a uniform cycle. */
  readonly intercept: number;
  readonly cos: number;
  readonly sin: number;
  /** Peak displacement from the fitted baseline, in response units. */
  readonly amplitude: number;
  /** Phase of the maximum in radians, undefined (NaN) for a flat fit. */
  readonly maxPhase: number;
  /** Fraction of response variance explained, undefined for a constant response. */
  readonly r2: number | null;
}

/**
 * Fit y = intercept + cos * cos(phi) + sin * sin(phi) by least squares.
 * Breathing can spend more time in expiration than inspiration. The predictors
 * then have nonzero means, so raw phase moments can turn DC into a harmonic.
 * Center all three variables online to solve the two slopes with an intercept.
 */
export function fitPhaseHarmonic(
  values: ArrayLike<number>,
  phases: ArrayLike<number>,
): PhaseHarmonic | null {
  const n = values.length;
  if (n !== phases.length || n <= 3) return null; // @lit-ok require a residual degree of freedom after fitting three coefficients

  let mean = 0;
  let meanCos = 0;
  let meanSin = 0;
  let cc = 0;
  let ss = 0;
  let cs = 0;
  let cy = 0;
  let sy = 0;
  let yy = 0;
  const tolerance = Math.sqrt(Number.EPSILON);
  let minAngle = 0;
  let maxAngle = 0;
  let hasAntipode = false;
  for (let i = 0; i < n; i++) {
    const y = values[i]!;
    const phi = phases[i]!;
    if (!Number.isFinite(y) || !Number.isFinite(phi)) return null;

    // Relative angles avoid mistaking a wrap at +/- pi for a full cycle.
    const delta = (phi - phases[0]!) % (2 * Math.PI);
    const angle = Math.abs(delta) > Math.PI ? delta - Math.sign(delta) * 2 * Math.PI : delta;
    if (Math.abs(angle) >= Math.PI - tolerance) {
      hasAntipode = true;
    } else {
      minAngle = Math.min(minAngle, angle);
      maxAngle = Math.max(maxAngle, angle);
    }

    const c = Math.cos(phi);
    const s = Math.sin(phi);
    const dc = c - meanCos;
    const ds = s - meanSin;
    const dy = y - mean;
    meanCos += dc / (i + 1);
    meanSin += ds / (i + 1);
    mean += dy / (i + 1);
    cc += dc * (c - meanCos);
    ss += ds * (s - meanSin);
    cs += dc * (s - meanSin);
    cy += dc * (y - mean);
    sy += ds * (y - mean);
    yy += dy * (y - mean);
  }

  // Require observations beyond a semicircle and independent predictors.
  // Normalize the determinant by n^2 so repeating a degenerate record cannot rescue it.
  const covered = hasAntipode
    ? minAngle < -tolerance && maxAngle > tolerance
    : maxAngle - minAngle > Math.PI + tolerance;
  const det = cc * ss - cs * cs;
  if (!covered || !(det / (n * n) > tolerance)) return null;
  const cos = (cy * ss - sy * cs) / det;
  const sin = (sy * cc - cy * cs) / det;
  const intercept = mean - cos * meanCos - sin * meanSin;
  const amplitude = Math.hypot(cos, sin);
  if (!Number.isFinite(intercept) || !Number.isFinite(amplitude)) return null;
  const maxPhase = amplitude > 0 ? Math.atan2(sin, cos) : Number.NaN;
  // With an intercept, explained sum of squares is beta' X' y for centered X and y.
  const explained = cos * cy + sin * sy;
  const r2 = yy > 0 && Number.isFinite(yy) && Number.isFinite(explained)
    ? Math.min(1, Math.max(0, explained / yy))
    : null;
  return { mean, intercept, cos, sin, amplitude, maxPhase, r2 };
}
