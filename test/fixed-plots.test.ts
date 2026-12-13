import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FixedComparison } from '../src/analysis/fixed-comparison.ts';
import { scalarValue } from '../src/core/registry.ts';
import { drawFixedSpectrum, drawFixedTraces, traceSampleAt } from '../src/render/fixed-plots.ts';

/** Record actual chart geometry in CSS pixels without a browser compositor. */
function chart(t: import('node:test').TestContext) {
  const globals = {
    window: { devicePixelRatio: 2 },
    document: { documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: (name: string) => name }),
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  type Point = { x: number; y: number };
  const paths: Point[][] = [];
  let path: Point[] = [];
  const point = (x: number, y: number) => path.push({ x, y });
  const ctx = new Proxy({
    beginPath: () => { path = []; },
    stroke: () => paths.push(path),
    moveTo: point,
    lineTo: point,
  }, { get: (target, property) => Reflect.get(target, property) ?? (() => {}) });
  const canvas = { clientWidth: 800, clientHeight: 300, getContext: () => ctx } as unknown as HTMLCanvasElement;
  return { canvas, paths };
}

function fixture(): FixedComparison {
  const fs = scalarValue('fs');
  const start = 100 * fs, n = 10 * fs;
  const samples = new Float64Array(n);
  samples.set([0, -10, 0, 10, 0], fs);
  const arm = (amplitude: number) => ({
    highpassHz: null, margin: 0, samples: samples.map(v => v * amplitude),
    psd: {
      freqs: Float64Array.of(0, 0.05, 0.1, 1, 10),
      power: Float64Array.of(0, 0, 1, 10, 100).map(p => p * amplitude ** 2),
    },
    chi: null, recoveredUv: 0, isolatedUv: 0,
  });
  return { fs, start, end: start + n, order: 4, raw: samples, belt: samples.slice(), phase: new Float64Array(n),
    injectedUv: 0, chiDepth: 0, a: arm(1), b: arm(0.5) };
}

test('paired traces use the absolute crop, identical calibration and opposite belt polarity', t => {
  const { canvas, paths } = chart(t);
  const data = fixture();
  const start = data.start + data.fs;
  const view = { start, end: start + 5, cursor: start + 2, sensitivity: 10 };
  drawFixedTraces(canvas, data, view);
  assert.equal(canvas.width, 2 * canvas.clientWidth);
  const lanes = paths.filter(p => p.length === 5);
  assert.equal(lanes.length, 3);
  for (const lane of lanes) {
    lane.forEach(({ x }, i) => assert.equal(traceSampleAt(canvas, x, start, view.end), start + i));
  }
  assert.equal(traceSampleAt(canvas, 0, start, view.end), start);
  assert.equal(traceSampleAt(canvas, canvas.clientWidth, start, view.end), view.end - 1);
  const shifts = lanes.map(p => p[1]!.y - p[0]!.y);
  assert.ok(Math.abs(shifts[0]! + scalarValue('display_px_per_mm')) < 1e-10);
  assert.ok(Math.abs(shifts[1]! - shifts[0]! / 2) < 1e-10);
  assert.ok(shifts[2]! > 0);
});

test('paired spectra omit sub-resolution bins and preserve absolute power differences', t => {
  const { canvas, paths } = chart(t);
  drawFixedSpectrum(canvas, fixture());
  const spectra = paths.filter(p => p.length === 3);
  assert.equal(spectra.length, 2);
  const a = spectra[0]!, b = spectra[1]!;
  const pixelsPerDecade = a[0]!.y - a[1]!.y;
  assert.ok(pixelsPerDecade > 0);
  for (const [i, p] of a.entries()) {
    assert.equal(p.x, b[i]!.x);
    assert.ok(Math.abs((b[i]!.y - p.y) / pixelsPerDecade - Math.log10(4)) < 1e-10);
  }
  assert.ok(Math.abs((a[2]!.x - a[1]!.x) - (a[1]!.x - a[0]!.x)) < 1e-10);
});
