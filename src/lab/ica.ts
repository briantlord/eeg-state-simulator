/** Deflationary FastICA on a channel-by-sample matrix. The fit sees only the
 * observed recording. The same fixed linear projection can then be evaluated
 * separately on the simulated neural signal and on each contaminant. */
import type { Signals } from '../mixer/model.ts';

export interface IcaComponent {
  /** Sensor-space unmixing row and inverse mixing column. */
  weights: Float64Array;
  map: Float64Array;
  /** Centered activation at fit time, with unit population variance. */
  activation: Float64Array;
  kurtosis: number;
  converged: boolean;
}

export interface IcaFit {
  channels: number;
  components: IcaComponent[];
}

const RANK_TOL = 1e-10; // @lit-ok relative eigenvalue floor for numerical whitening
const JACOBI_TOL = 1e-14; // @lit-ok eigensolver relative tolerance
const MAX_SWEEPS = 50; // @lit-ok cyclic Jacobi iteration budget
const MAX_ITER = 150; // @lit-ok iterations per independent direction
const ALIGN_TOL = 1e-6; // @lit-ok fixed point cosine tolerance

function centered(data: Signals): Signals {
  const n = data[0]?.length;
  if (!n) throw new Error('ICA requires a nonempty signal.');
  return data.map(row => {
    if (row.length !== n) throw new Error('ICA requires aligned channels.');
    // Subtraction relative to an observed sample makes constant rows exactly zero.
    const origin = row[0]!;
    const out = new Float64Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      out[i] = row[i]! - origin;
      sum += out[i]!;
    }
    if (!Number.isFinite(sum)) throw new Error('ICA requires finite samples.');
    const mean = sum / n;
    for (let i = 0; i < n; i++) out[i] = out[i]! - mean;
    return out;
  });
}

function dot(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

function add(out: Float64Array, row: Float64Array, gain: number) {
  for (let i = 0; i < out.length; i++) out[i] = out[i]! + gain * row[i]!;
}

function combine(rows: Signals, weights: Float64Array, out: Float64Array) {
  out.fill(0);
  for (let k = 0; k < rows.length; k++) add(out, rows[k]!, weights[k]!);
  return out;
}

function axis(n: number, i: number) {
  const vector = new Float64Array(n);
  vector[i] = 1;
  return vector;
}

/** Cyclic Jacobi rotations on the small, symmetric channel covariance.
 * Eigenvectors are stored as rows. An average reference loses one dimension,
 * and a soloed artifact may have only one spatial degree of freedom. */
function principalAxes(x: Signals) {
  const n = x[0]!.length;
  const cov = x.map((row, i) => Float64Array.from(x, (other, j) =>
    j <= i ? dot(row, other) / n : 0));
  const vectors = x.map((_, i) => axis(x.length, i));
  let scale = 0;
  for (const [i, row] of cov.entries()) {
    scale = Math.max(scale, row[i]!);
    for (let j = 0; j < i; j++) cov[j]![i] = row[j]!;
  }
  if (!Number.isFinite(scale)) throw new Error('ICA covariance overflow.');
  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    let changed = false;
    for (let p = 0; p < x.length; p++) for (let q = p + 1; q < x.length; q++) {
      const a = cov[p]!, b = cov[q]!, cross = a[q]!;
      if (Math.abs(cross) <= scale * JACOBI_TOL) continue;
      changed = true;
      const tau = (b[q]! - a[p]!) / (2 * cross);
      const t = (tau < 0 ? -1 : 1) / (Math.abs(tau) + Math.hypot(1, tau));
      const c = 1 / Math.sqrt(1 + t * t), s = t * c;
      a[p] = a[p]! - t * cross;
      b[q] = b[q]! + t * cross;
      a[q] = b[p] = 0;
      const u = vectors[p]!, v = vectors[q]!;
      for (let j = 0; j < x.length; j++) {
        const left = u[j]!, right = v[j]!;
        u[j] = c * left - s * right;
        v[j] = s * left + c * right;
        if (j === p || j === q) continue;
        const ap = a[j]!, bq = b[j]!;
        cov[j]![p] = a[j] = c * ap - s * bq;
        cov[j]![q] = b[j] = s * ap + c * bq;
      }
    }
    if (!changed) break;
    if (sweep === MAX_SWEEPS - 1) throw new Error('ICA whitening failed to converge.');
  }
  const eig = vectors.map((vector, i) => ({ vector, value: cov[i]![i]! }))
    .sort((a, b) => b.value - a.value);
  return eig.filter(({ value }) => value > eig[0]!.value * RANK_TOL);
}

/** Reorthogonalize twice to suppress accumulated roundoff near full rank. */
function orthogonalize(w: Float64Array, previous: Signals) {
  for (let pass = 0; pass < 2; pass++) {
    for (const v of previous) add(w, v, -dot(w, v));
  }
  const norm = Math.sqrt(dot(w, w));
  if (!(norm > Number.EPSILON)) return false;
  for (let i = 0; i < w.length; i++) w[i] = w[i]! / norm;
  return true;
}

function direction(z: Signals, previous: Signals) {
  const n = z[0]!.length;
  // Start near the PCA axis with the greatest remaining orthogonal length.
  // A small deterministic off-axis term prevents an exactly symmetric mixture
  // from immediately satisfying the fixed point test at a saddle.
  let best = -1, index = 0;
  for (let i = 0; i < z.length; i++) {
    let remaining = 1;
    for (const v of previous) remaining -= v[i]! ** 2;
    if (remaining > best) { best = remaining; index = i; }
  }
  let w = axis(z.length, index);
  for (let i = 0; i < z.length; i++) {
    if (i !== index) w[i] = 1 / (z.length * (i + 1));
  }
  if (!orthogonalize(w, previous)) throw new Error('Degenerate ICA direction.');
  if (previous.length + 1 === z.length) return { w, converged: true };
  let next = new Float64Array(z.length);
  const g = new Float64Array(n);
  const closest = w.slice();
  let alignment = 0;
  for (let iteration = 0; iteration < MAX_ITER; iteration++) {
    combine(z, w, g);
    // Kurtosis FastICA with g(y) = y^3. The derivative expectation is
    // three because the whitened projection has unit second moment.
    for (let i = 0; i < n; i++) g[i] = g[i]! * g[i]! * g[i]!;
    for (let k = 0; k < z.length; k++) {
      next[k] = dot(z[k]!, g) / n - 3 * w[k]!; // @lit-ok derivative of cubic contrast
    }
    if (!orthogonalize(next, previous)) break;
    const cosine = Math.abs(dot(next, w));
    if (1 - cosine < ALIGN_TOL) return { w: next, converged: true };
    if (cosine > alignment) {
      alignment = cosine;
      closest.set(w);
    }
    [w, next] = [next, w];
  }
  // Weakly non-Gaussian mixtures can cycle. Keep the closest observed
  // fixed point and explicitly flag it for inspection in the lab.
  return { w: closest, converged: false };
}

export function fitIca(data: Signals): IcaFit {
  const x = centered(data);
  const axes = principalAxes(x);
  const whitening = axes.map(({ vector, value }) => vector.map(v => v / Math.sqrt(value)));
  const inverse = axes.map(({ vector, value }) => vector.map(v => v * Math.sqrt(value)));
  const z = whitening.map(row => combine(x, row, new Float64Array(x[0]!.length)));
  const previous: Signals = [];
  const components = axes.map(() => {
    const { w, converged } = direction(z, previous);
    const map = combine(inverse, w, new Float64Array(x.length));
    // Resolve sign ambiguity by making the strongest loading positive.
    const peak = map.reduce((a, b) => Math.abs(a) >= Math.abs(b) ? a : b);
    if (peak < 0) {
      for (let i = 0; i < w.length; i++) w[i] = -w[i]!;
      for (let i = 0; i < map.length; i++) map[i] = -map[i]!;
    }
    previous.push(w);
    const weights = combine(whitening, w, new Float64Array(x.length));
    const activation = combine(x, weights, new Float64Array(x[0]!.length));
    const variance = dot(activation, activation) / activation.length;
    let fourth = 0;
    for (const a of activation) fourth += a ** 4; // @lit-ok fourth central moment
    const kurtosis = fourth / activation.length / (variance * variance) - 3; // @lit-ok excess kurtosis
    if (!Number.isFinite(kurtosis)) throw new Error('Degenerate ICA activation.');
    return { weights, map, activation, kurtosis, converged };
  });
  components.sort((a, b) => Math.abs(b.kurtosis) - Math.abs(a.kurtosis));
  return { channels: x.length, components };
}

/** Subtract only the excluded projections. Preserve the input's DC component
 * and any low-variance directions dropped during whitening. Never subtract
 * the fit-time mean from a different signal, which would break additivity. */
export function projectIca(fit: IcaFit, data: Signals, exclude: readonly number[]): Signals {
  if (data.length !== fit.channels) throw new Error('ICA channel count mismatch.');
  const out = data.map(row => row.slice());
  if (!exclude.length) return out;
  const x = centered(data);
  const activation = new Float64Array(x[0]!.length);
  for (const index of new Set(exclude)) {
    const component = fit.components[index];
    if (!Number.isInteger(index) || !component) throw new Error('Invalid ICA component index.');
    combine(x, component.weights, activation);
    for (let c = 0; c < out.length; c++) add(out[c]!, activation, -component.map[c]!);
  }
  return out;
}
