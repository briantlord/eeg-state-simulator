/** Symmetric FastICA (logcosh / tanh contrast) on a channel-by-sample matrix.
 * The fit sees only the observed recording. The same fixed linear projection
 * can then be evaluated separately on the simulated neural signal and on each
 * contaminant. */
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
const MAX_ITER = 200; // @lit-ok symmetric FastICA iteration budget
const ALIGN_TOL = 1e-4; // @lit-ok fixed point cosine tolerance (standard symmetric logcosh FastICA)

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

/** Cyclic Jacobi eigendecomposition of a small symmetric matrix (mutates `sym` in place).
 * Eigenvectors are returned as rows sorted by descending eigenvalue. */
function jacobiSymmetric(sym: Float64Array[], label: string): { vector: Float64Array; value: number }[] {
  const m = sym.length;
  const vectors = Array.from({ length: m }, (_, i) => axis(m, i));
  let scale = 0;
  for (let i = 0; i < m; i++) {
    scale = Math.max(scale, Math.abs(sym[i]![i]!));
    for (let j = 0; j < i; j++) sym[j]![i] = sym[i]![j]!;
  }
  if (!Number.isFinite(scale)) throw new Error(`ICA ${label} overflow.`);
  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    let changed = false;
    for (let p = 0; p < m; p++) for (let q = p + 1; q < m; q++) {
      const a = sym[p]!, b = sym[q]!, cross = a[q]!;
      if (Math.abs(cross) <= scale * JACOBI_TOL) continue;
      changed = true;
      const tau = (b[q]! - a[p]!) / (2 * cross);
      const t = (tau < 0 ? -1 : 1) / (Math.abs(tau) + Math.hypot(1, tau));
      const c = 1 / Math.sqrt(1 + t * t), s = t * c;
      a[p] = a[p]! - t * cross;
      b[q] = b[q]! + t * cross;
      a[q] = b[p] = 0;
      const u = vectors[p]!, v = vectors[q]!;
      for (let j = 0; j < m; j++) {
        const left = u[j]!, right = v[j]!;
        u[j] = c * left - s * right;
        v[j] = s * left + c * right;
        if (j === p || j === q) continue;
        const ap = a[j]!, bq = b[j]!;
        sym[j]![p] = a[j] = c * ap - s * bq;
        sym[j]![q] = b[j] = s * ap + c * bq;
      }
    }
    if (!changed) break;
    if (sweep === MAX_SWEEPS - 1) throw new Error(`ICA ${label} failed to converge.`);
  }
  return vectors.map((vector, i) => ({ vector, value: sym[i]![i]! }))
    .sort((a, b) => b.value - a.value);
}

/** Leading principal axes of the centered channel covariance.
 * An average reference loses one dimension, and a soloed artifact may have only
 * one spatial degree of freedom. */
function principalAxes(x: Signals) {
  const n = x[0]!.length;
  const cov = x.map((row, i) => Float64Array.from(x, (other, j) =>
    j <= i ? dot(row, other) / n : 0));
  const eig = jacobiSymmetric(cov, 'whitening');
  return eig.filter(({ value }) => value > eig[0]!.value * RANK_TOL);
}

/** Symmetric decorrelation W <- (W W^T)^(-1/2) W via cyclic Jacobi.
 * Returns null if the candidate rows are numerically rank-deficient. */
function symmetricDecorrelate(rows: Float64Array[]): Float64Array[] | null {
  const r = rows.length;
  const gram = rows.map((row, i) => Float64Array.from(rows, (other, j) =>
    j <= i ? dot(row, other) : 0));
  const eig = jacobiSymmetric(gram, 'decorrelation');
  const top = eig[0]?.value ?? 0;
  if (!(top > 0) || eig.some(({ value }) => !(value > top * JACOBI_TOL))) return null;
  const invSqrt = Array.from({ length: r }, () => new Float64Array(r));
  for (const { vector, value } of eig) {
    const scale = 1 / Math.sqrt(value);
    for (let i = 0; i < r; i++) {
      const vi = vector[i]! * scale;
      const out = invSqrt[i]!;
      for (let j = 0; j < r; j++) out[j] = out[j]! + vi * vector[j]!;
    }
  }
  return invSqrt.map(weights => {
    const row = new Float64Array(r);
    for (let k = 0; k < r; k++) add(row, rows[k]!, weights[k]!);
    return row;
  });
}

/** Deterministic off-axis orthogonal starting basis so symmetric mixtures do
 * not start on a PCA saddle point. */
function initialBasis(r: number): Float64Array[] {
  const seed = Array.from({ length: r }, (_, i) => {
    const row = axis(r, i);
    for (let j = 0; j < r; j++) {
      if (j !== i) row[j] = ((i + j) % 2 === 0 ? 1 : -1) / (r * (j + 1) + i + 1);
    }
    return row;
  });
  const basis = symmetricDecorrelate(seed);
  if (!basis) throw new Error('Degenerate ICA starting basis.');
  return basis;
}

/** Parallel (symmetric) FastICA with logcosh contrast g(u) = tanh(u),
 * g'(u) = 1 - tanh^2(u). Bounded nonlinearity avoids kurtosis outlier
 * instability while symmetric decorrelation avoids deflationary error cascade. */
function unmixSymmetric(z: Signals): { rows: Float64Array[]; converged: boolean[] } {
  const r = z.length;
  if (r === 1) return { rows: [axis(1, 0)], converged: [true] };
  const n = z[0]!.length;
  let w = initialBasis(r);
  let bestW = w.map(row => row.slice());
  let bestConverged = new Array<boolean>(r).fill(false);
  let bestMaxDelta = Infinity;
  const u = new Float64Array(n);
  const g = new Float64Array(n);
  const candidates = Array.from({ length: r }, () => new Float64Array(r));

  for (let iteration = 0; iteration < MAX_ITER; iteration++) {
    for (let k = 0; k < r; k++) {
      const wk = w[k]!;
      combine(z, wk, u);
      let gpSum = 0;
      for (let i = 0; i < n; i++) {
        const t = Math.tanh(u[i]!);
        g[i] = t;
        gpSum += 1 - t * t;
      }
      const gpMean = gpSum / n;
      const next = candidates[k]!;
      for (let j = 0; j < r; j++) {
        next[j] = dot(z[j]!, g) / n - gpMean * wk[j]!;
      }
    }
    const nextW = symmetricDecorrelate(candidates);
    if (!nextW) break;
    let maxDelta = 0;
    const rowConverged = new Array<boolean>(r);
    for (let k = 0; k < r; k++) {
      const delta = 1 - Math.abs(dot(nextW[k]!, w[k]!));
      rowConverged[k] = delta < ALIGN_TOL;
      if (delta > maxDelta) maxDelta = delta;
    }
    if (maxDelta < ALIGN_TOL) {
      return { rows: nextW, converged: new Array<boolean>(r).fill(true) };
    }
    if (maxDelta < bestMaxDelta) {
      bestMaxDelta = maxDelta;
      bestW = nextW.map(row => row.slice());
      bestConverged = rowConverged;
    }
    w = nextW;
  }
  return { rows: bestW, converged: bestConverged };
}

export function fitIca(data: Signals): IcaFit {
  const x = centered(data);
  const axes = principalAxes(x);
  if (!axes.length) return { channels: x.length, components: [] };
  const whitening = axes.map(({ vector, value }) => vector.map(v => v / Math.sqrt(value)));
  const inverse = axes.map(({ vector, value }) => vector.map(v => v * Math.sqrt(value)));
  const z = whitening.map(row => combine(x, row, new Float64Array(x[0]!.length)));
  const { rows, converged } = unmixSymmetric(z);
  const components = rows.map((w, index) => {
    const map = combine(inverse, w, new Float64Array(x.length));
    // Resolve sign ambiguity by making the strongest loading positive.
    const peak = map.reduce((a, b) => Math.abs(a) >= Math.abs(b) ? a : b);
    if (peak < 0) {
      for (let i = 0; i < w.length; i++) w[i] = -w[i]!;
      for (let i = 0; i < map.length; i++) map[i] = -map[i]!;
    }
    const weights = combine(whitening, w, new Float64Array(x.length));
    const activation = combine(x, weights, new Float64Array(x[0]!.length));
    const variance = dot(activation, activation) / activation.length;
    let fourth = 0;
    for (const a of activation) fourth += a ** 4; // @lit-ok fourth central moment
    const kurtosis = fourth / activation.length / (variance * variance) - 3; // @lit-ok excess kurtosis
    if (!Number.isFinite(kurtosis)) throw new Error('Degenerate ICA activation.');
    return { weights, map, activation, kurtosis, converged: converged[index]! };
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
