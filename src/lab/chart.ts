/** @lit-ok-file: Display geometry, grid spacing, pointer/keyboard increments,
 * precision and selectable chart ranges only. No settings affect processing. */
import './chart.css';
import { CHANNELS } from '../core/generators/projection.ts';
import { DURATIONS, FS, SECONDS, type Marker } from '../mixer/model.ts';
import { markerMenu } from '../mixer/marker-menu.ts';
import type { LabPlot } from './model.ts';

const rows = [
  ['target', 'Target', '#2c5aa0'],
  ['contaminated', 'Contaminated', '#1a1a18'],
  ['processed', 'Processed', '#3f6b46'],
  ['error', 'Error', '#a8322a'],
] as const;
const axis = 20;

function surface(canvas: HTMLCanvasElement) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(ratio, ratio);
  return { ctx, w, h };
}

/** All coordinates are sample aligned. Each shaded interval is [start, end). */
function shade(ctx: CanvasRenderingContext2D, mask: Uint8Array, start: number, stop: number,
  dx: number, height: number) {
  ctx.fillStyle = '#f0d8cf';
  for (let i = start; i < stop;) {
    if (!mask[i]) { i++; continue; }
    const left = i;
    while (i < stop && mask[i]) i++;
    ctx.fillRect((left - start) * dx, 0, Math.max(1, (i - left) * dx), height);
  }
}

/** Trace every retained sample in order, breaking the path at each gap.
 * Canvas clipping keeps large excursions from overwriting adjoining lanes. */
function trace(ctx: CanvasRenderingContext2D, samples: Float64Array, mask: Uint8Array | null,
  start: number, stop: number, dx: number, mid: number, height: number, limit: number, pen: string) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, mid - height / 2, dx * (stop - start), height);
  ctx.clip();
  ctx.strokeStyle = pen;
  ctx.fillStyle = pen;
  ctx.lineWidth = 1;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  const gain = (height / 2 - 2) / limit;
  let clipped = false;
  for (let i = start; i < stop; i++) {
    if (mask?.[i]) continue;
    const x = (i - start + 0.5) * dx;
    const v = samples[i]!;
    const y = mid + v * gain; // EEG convention: negative voltage upward.
    if (Math.abs(v) > limit) {
      clipped = true;
      ctx.fillRect(x, mid + Math.sign(v) * (height / 2 - 2) - 1, Math.max(1, dx), 2);
    }
    if (i === start || mask?.[i - 1]) {
      ctx.moveTo(x, y);
      if (i === stop - 1 || mask?.[i + 1]) ctx.fillRect(x, y, 1, 1);
    } else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
  return clipped;
}

function grid(ctx: CanvasRenderingContext2D, w: number, height: number, start: number, count: number) {
  const seconds = count / FS;
  const tick = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 20, 30, 60].find(step => w * step / seconds >= 41) ?? 60;
  ctx.font = '11px ui-monospace, monospace';
  ctx.fillStyle = '#55524a';
  ctx.textAlign = 'center';
  ctx.strokeStyle = '#e0dbcd';
  ctx.beginPath();
  let nextLabel = 0;
  for (let i = Math.ceil(start / (FS * tick)); i * tick < (start + count) / FS; i++) {
    const t = i * tick;
    const x = w * (t - start / FS) / seconds;
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, height);
    const label = Number(t.toFixed(2)) + ' s';
    const half = ctx.measureText(label).width / 2;
    const center = x === 0 ? half : x;
    if (center + half < w && center - half >= nextLabel) {
      ctx.fillText(label, center, height + 14);
      nextLabel = center + half + 4;
    }
  }
  for (let i = 0; i < rows.length; i++) {
    const y = Math.round((i + 0.5) * height / rows.length) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  ctx.strokeStyle = '#cfc7b3';
  for (let i = 1; i <= rows.length; i++) {
    const y = Math.round(i * height / rows.length) - 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
}

export function mountChart(host: HTMLElement) {
  host.classList.add('lab-chart');
  host.innerHTML = `
    <div class="lc-controls">
      <label>Window <select id="lab-window" aria-label="Trace window">
        ${[1, 2, 5, 10, 15, ...DURATIONS].map(t => `<option value="${t}">${t} s</option>`).join('')}
      </select></label>
      <label>Scale <select id="lab-scale" aria-label="Shared voltage scale">
        ${[10, 25, 50, 100, 150, 200, 500, 1000, 2000].map(v => `<option value="${v}">±${v} µV</option>`).join('')}
      </select></label>
      <select id="lab-marker" aria-label="Jump to annotation" hidden></select>
      <span id="lab-read-time"></span>
    </div>
    <div class="lc-plot">
      <div class="lc-labels">
        ${rows.map(([key, name, pen]) => `<div style="color:${pen}"><b>${name}</b><span id="lab-read-${key}"></span></div>`).join('')}
      </div>
      <div class="lc-surface">
        <canvas id="lab-wave" tabindex="0" role="slider" aria-label="Sample cursor"
          title="Point to inspect all four voltages. Use arrow keys to move one sample."></canvas>
        <div class="lc-cursor"></div>
      </div>
    </div>
    <div class="lc-caption">
      <span>Error = processed − target</span><span>Negative up</span>
      <span class="lc-rejected">Rejected</span><span class="lc-clipped" hidden>Off scale</span>
    </div>
    <div class="lc-nav">
      <span>0 s</span><span>Full error trace</span><span id="lab-interval"></span><span id="lab-length"></span>
    </div>
    <canvas id="lab-overview" aria-hidden="true" title="Click or drag to move the window"></canvas>
    <input id="lab-scrub" type="range" min="0" step="1" value="0" aria-label="Window start">`;
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const wave = get<HTMLCanvasElement>('#lab-wave'), overview = get<HTMLCanvasElement>('#lab-overview');
  const cursor = get('.lc-cursor'), time = get('#lab-read-time');
  const readouts = rows.map(([key]) => get('#lab-read-' + key));
  const scrub = get<HTMLInputElement>('#lab-scrub');
  const windowS = get<HTMLSelectElement>('#lab-window'), scale = get<HTMLSelectElement>('#lab-scale');
  windowS.value = '5';
  scale.value = '150';
  let data: LabPlot | undefined;
  let samples = SECONDS * FS;
  let markers: readonly Marker[] = [];
  let lead = 0, count = Number(windowS.value) * FS, start = 0, offset = Math.floor(count / 2);
  const showMarkers = markerMenu(get<HTMLSelectElement>('#lab-marker'), jump);

  function inspect(index: number) {
    if (!data) return;
    offset = Math.max(0, Math.min(count - 1, index));
    const sample = start + offset;
    cursor.style.left = `min(100% - 1px, ${100 * (offset + 0.5) / count}%)`;
    const stamp = (sample / FS).toFixed(3) + ' s';
    const rejected = !!data.rejected[sample];
    time.textContent = stamp + (rejected ? ' · Rejected' : '');
    wave.setAttribute('aria-valuenow', String(sample));
    const values = rows.map(([key, name], i) => {
      const skip = rejected && (key === 'processed' || key === 'error');
      const value = skip ? '—' : data![key][lead]![sample]!.toFixed(1) + ' µV';
      readouts[i]!.textContent = value;
      return name + ' ' + (skip ? 'rejected' : value);
    });
    wave.setAttribute('aria-valuetext', [CHANNELS[lead], stamp, ...values].join(', '));
  }

  function draw() {
    if (!data || !wave.clientWidth || !overview.clientWidth) return;
    const stop = start + count, limit = Number(scale.value);
    const { ctx, w, h } = surface(wave);
    const height = h - axis, lane = height / rows.length;
    shade(ctx, data.rejected, start, stop, w / count, height);
    grid(ctx, w, height, start, count);
    let clipped = false;
    for (const [i, [key, , pen]] of rows.entries()) {
      const mask = key === 'processed' || key === 'error' ? data.rejected : null;
      if (trace(ctx, data[key][lead]!, mask, start, stop, w / count, lane * (i + 0.5), lane, limit, pen)) clipped = true;
    }
    get('.lc-clipped').hidden = !clipped;
    wave.setAttribute('aria-valuemin', String(start));
    wave.setAttribute('aria-valuemax', String(stop - 1));
    inspect(offset);

    const small = surface(overview);
    const dx = small.w / samples;
    shade(small.ctx, data.rejected, 0, samples, dx, small.h);
    trace(small.ctx, data.error[lead]!, data.rejected, 0, samples, dx, small.h / 2, small.h, limit, rows[3][2]);
    small.ctx.fillStyle = '#896a37';
    for (const marker of markers) small.ctx.fillRect(marker.sample * dx, 0, 2, 8);
    small.ctx.fillStyle = 'rgba(44,90,160,0.1)';
    small.ctx.fillRect(start * dx, 0, count * dx, small.h);
    small.ctx.strokeStyle = '#2c5aa0';
    small.ctx.strokeRect(start * dx + 0.5, 0.5, count * dx - 1, small.h - 1);
    const interval = (start / FS).toFixed(2) + '–' + (stop / FS).toFixed(2) + ' s';
    get('#lab-interval').textContent = interval;
    scrub.max = String(samples - count);
    scrub.disabled = count === samples;
    scrub.value = String(start);
    scrub.setAttribute('aria-valuetext', interval);
  }

  function move(sample: number) {
    start = Math.max(0, Math.min(samples - count, Math.round(sample)));
    draw();
  }
  function jump(sample: number) {
    start = Math.max(0, Math.min(samples - count, sample - Math.floor(count / 2)));
    offset = sample - start;
    draw();
  }
  function point(event: PointerEvent) {
    const box = wave.getBoundingClientRect();
    inspect(Math.floor(count * (event.clientX - box.left) / box.width));
  }
  function navigate(event: PointerEvent) {
    const box = overview.getBoundingClientRect();
    move(samples * (event.clientX - box.left) / box.width - count / 2);
  }
  wave.onpointermove = wave.onpointerdown = point;
  wave.onkeydown = event => {
    const step = event.shiftKey ? FS : 1;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowUp': inspect(offset + step); break;
      case 'ArrowLeft': case 'ArrowDown': inspect(offset - step); break;
      case 'Home': inspect(0); break;
      case 'End': inspect(count - 1); break;
      default: return;
    }
    event.preventDefault();
  };
  overview.onpointerdown = event => {
    overview.setPointerCapture(event.pointerId);
    navigate(event);
  };
  overview.onpointermove = event => { if (overview.hasPointerCapture(event.pointerId)) navigate(event); };
  scrub.oninput = () => move(Number(scrub.value));
  scale.onchange = draw;
  windowS.onchange = () => {
    count = FS * Number(windowS.value);
    jump(start + offset);
  };
  new ResizeObserver(draw).observe(wave);
  return {
    show(next: LabPlot, channel: number, annotations: readonly Marker[] = []) {
      data = next;
      lead = channel;
      markers = annotations;
      showMarkers(markers);
      if (samples !== next.rejected.length) {
        start = 0;
        samples = next.rejected.length;
        count = Math.min(count, samples);
        windowS.value = String(count / FS);
        offset = Math.floor(count / 2);
      }
      for (const option of windowS.options) {
        option.hidden = option.disabled = Number(option.value) * FS > samples;
      }
      get('#lab-length').textContent = samples / FS + ' s';
      draw();
    },
  };
}
