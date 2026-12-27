/**
 * Synchronized views of the same supported samples. Horizontal position on a
 * trace is absolute record time. The spectra always cover the complete crop.
 *
 * @lit-ok-file: chart dimensions, pen widths, label precision, tick spacing
 * and power-axis decades. Signal scales come from the registry or caller.
 */
import type { FixedComparison } from '../analysis/fixed-comparison.ts';
import { scalarValue, uiDomain } from '../core/registry.ts';
import { fToUnit } from './spectrum.ts';
import { drawContinuousSignal } from './trace.ts';

interface TraceView {
  readonly start: number;
  readonly end: number;
  readonly cursor: number;
  readonly sensitivity: number;
}

function sheet(canvas: HTMLCanvasElement) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width < 100 || height < 100) return;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
  if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue('--' + name).trim();
  const colors = {
    paper: token('paper'), rule: token('paper-rule'), major: token('paper-rule-major'),
    ink: token('ink'), label: token('ink-soft'), a: token('pen-reference'), b: token('pen-event'),
  };
  ctx.fillStyle = colors.paper;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.font = '11px ' + token('font-label');
  ctx.fillStyle = colors.label;
  function line(x1: number, y1: number, x2: number, y2: number, color: string) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  return { ctx, width, height, colors, line };
}

const traceLeft = 64;
const traceRight = 17;

/** xCss is relative to the left edge of the canvas content, before DPR scaling. */
export function traceSampleAt(canvas: HTMLCanvasElement, xCss: number, start: number, end: number): number {
  const width = Math.max(1, canvas.clientWidth - traceLeft - traceRight);
  const sample = start + Math.round((xCss - traceLeft) / width * (end - start));
  return Math.max(start, Math.min(end - 1, sample));
}

export function drawFixedTraces(canvas: HTMLCanvasElement, data: FixedComparison, view: TraceView): void {
  const plot = sheet(canvas);
  if (!plot) return;
  const { ctx, colors, width, height, line } = plot;
  const left = traceLeft;
  const right = width - traceRight;
  const top = 3;
  const bottom = height - 26;
  const beltHeight = (bottom - top) / 4;
  const eegHeight = (bottom - top - beltHeight) / 2;
  const count = view.end - view.start;
  const offset = view.start - data.start;
  const xAt = (sample: number) => left + (sample - view.start) / count * (right - left);
  const scale = scalarValue('display_px_per_mm') / view.sensitivity;
  const pulse = scalarValue('display_cal_pulse_amp');
  const bar = pulse * scale;

  // Use absolute tick multiples so the grid stays at the same record times
  // as the viewport moves. Thin the labels on narrow windows.
  const seconds = count / data.fs;
  const span = seconds * 54 / (right - left);
  const unit = 10 ** Math.floor(Math.log10(span));
  const step = [1, 2, 5, 10].find(multiplier => multiplier * unit >= span)! * unit;
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  const minor = step / 5;
  const first = Math.ceil(view.start / data.fs / minor);
  const last = Math.floor(view.end / data.fs / minor);
  for (let i = first; i <= last; i++) {
    const x = xAt(i * minor * data.fs);
    const major = i % 5 === 0;
    line(x, top, x, bottom, major ? colors.major : colors.rule);
    if (major && x >= left + 13 && x <= width - 24) {
      ctx.fillText((i * minor).toFixed(digits) + ' s', x, bottom + 14);
    }
  }
  ctx.fillText(view.sensitivity + ' µV/mm', left / 2, bottom + 14);
  const cursorX = xAt(view.cursor);
  const cursorVisible = view.cursor >= view.start && view.cursor < view.end;
  line(left, top, right, top, colors.major);
  if (cursorVisible) line(cursorX, top, cursorX, bottom, colors.ink);

  function lane(samples: Float64Array, name: string, color: string, y0: number, h: number) {
    const mid = y0 + h / 2;
    const belt = samples === data.belt;
    const shift = left / 2 - 3;
    ctx.fillStyle = color;
    ctx.save();
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.fillText(name, shift, mid - 8);
    ctx.restore();
    ctx.fillText(belt ? 'a.u.' : pulse + ' µV', shift, mid + 8);
    line(left, y0 + h, right, y0 + h, colors.major);
    let center = 0;
    let factor = scale;
    if (belt) {
      // Only the arbitrary-unit auxiliary lane follows its visible range.
      let lo = Infinity;
      let hi = -Infinity;
      for (const v of samples.subarray(offset, offset + count)) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      center = (lo + hi) / 2;
      factor = hi > lo ? -0.78 * h / (hi - lo) : 0;
    } else {
      // Calibration bracket at the same physical scale as both EEG lanes.
      const x = left - 8;
      line(x, mid - bar / 2, x, mid + bar / 2, color);
      for (const y of [mid - bar / 2, mid + bar / 2]) line(x - 3, y, x + 3, y, color);
      line(left, mid, right, mid, colors.rule);
    }
    let clipped = false;
    const yAt = (v: number) => {
      const y = mid + (v - center) * factor; // Negative EEG up, positive belt up.
      if (y < y0 || y > y0 + h) clipped = true;
      return y;
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, y0, right - left, h);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.1;
    drawContinuousSignal(ctx, samples, left, right - left, offset, count, yAt);
    if (cursorVisible) {
      ctx.beginPath();
      ctx.arc(cursorX, yAt(samples[view.cursor - data.start]!), 3, 0, 2 * Math.PI);
      ctx.fill();
      ctx.strokeStyle = colors.paper;
      ctx.stroke();
    }
    ctx.restore();
    if (clipped) ctx.fillText('Clipped', shift, y0 + h - 9);
  }

  lane(data.a.samples, 'A', colors.a, top, eegHeight);
  lane(data.b.samples, 'B', colors.b, top + eegHeight, eegHeight);
  lane(data.belt, 'Belt', colors.ink, bottom - beltHeight, beltHeight);
}

export function drawFixedSpectrum(canvas: HTMLCanvasElement, data: FixedComparison): void {
  const plot = sheet(canvas);
  if (!plot) return;
  const { ctx, colors, width, height, line } = plot;
  const left = 44;
  const right = width - 16;
  const top = 29;
  const bottom = height - 42;
  const fMin = uiDomain('isf_spectrum_range').lo;
  const fMax = Math.min(scalarValue('lpf_default'), data.fs / 2);
  const resolved = data.fs / (data.end - data.start);
  const xAt = (f: number) => left + fToUnit(f, fMin, fMax) * (right - left);
  const pMin = -4, pMax = 5; // Same fixed µV²/Hz scale as the live spectrum.
  const yAt = (d: number) => bottom - (d - pMin) / (pMax - pMin) * (bottom - top);
  ctx.textAlign = 'left';
  ctx.fillText('Power density (µV²/Hz)', 5, 11);
  ctx.textAlign = 'right';
  ctx.fillText('1/T = ' + resolved.toPrecision(3) + ' Hz', right, 11);
  for (let d = pMin; d <= pMax; d++) {
    const y = yAt(d);
    line(left, y, right, y, d === 0 ? colors.major : colors.rule);
    const exponent = (d < 0 ? '⁻' : '') + '⁰¹²³⁴⁵⁶⁷⁸⁹'[Math.abs(d)];
    ctx.fillText(d === 0 ? '1' : '10' + exponent, left - 7, y);
  }
  ctx.textAlign = 'center';
  ctx.fillText('Frequency (Hz)', (left + right) / 2, bottom + 33);
  for (let d = Math.floor(Math.log10(fMin)); d <= Math.log10(fMax); d++) {
    for (const m of [1, 2, 5]) {
      const f = Number((m * 10 ** d).toPrecision(3));
      if (f < fMin || f > fMax) continue;
      const x = xAt(f);
      line(x, top, x, bottom, m === 1 ? colors.major : colors.rule);
      if (m === 1 || right - left > 570) ctx.fillText(String(f), x, bottom + 14);
    }
  }
  line(right, top, right, bottom, colors.major);
  ctx.fillText(String(fMax), right, bottom + 14);
  if (resolved > fMin) {
    const limit = xAt(Math.min(fMax, resolved));
    ctx.save();
    ctx.fillStyle = colors.major;
    ctx.globalAlpha = 0.35;
    ctx.fillRect(left, top, limit - left, bottom - top);
    ctx.restore();
    ctx.setLineDash([3, 3]);
    line(limit, top, limit, bottom, colors.label);
    ctx.setLineDash([]);
  }

  // Plot actual bins down to 1/T. Preserve fine structure and omit power
  // outside the fixed scale instead of drawing spurious flat stopbands.
  function curve(psd: FixedComparison['a']['psd'], color: string, dashed: boolean) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, right - left, bottom - top);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = dashed ? 1.15 : 1.65;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (let i = 0; i < psd.freqs.length; i++) {
      const f = psd.freqs[i]!;
      if (f < resolved || f < fMin) continue;
      if (f > fMax) break;
      ctx.lineTo(xAt(f), yAt(Math.log10(Math.max(Number.MIN_VALUE, psd.power[i]!))));
    }
    ctx.stroke();
    ctx.restore();
  }
  curve(data.a.psd, colors.a, false);
  curve(data.b.psd, colors.b, true);
}
