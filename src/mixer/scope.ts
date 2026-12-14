/** @lit-ok-file: Chart geometry, display limits, timing, numeric formatting
 * and decibel conversion. All spectral settings use the shared Welch defaults. */
import { welch } from '../analysis/psd.ts';
import { CHANNELS } from '../core/generators/projection.ts';
import { rms } from '../core/generators/infraslow.ts';
import { enumValue, scalarValue } from '../core/registry.ts';
import { drawTrace } from '../render/trace.ts';
import type { MixResult } from './engine.ts';
import { FS, N, SECONDS } from './model.ts';

const VIEWS = ['mix', 'source', 'original'] as const;
type View = typeof VIEWS[number];
const colors = { mix: '#1a1a18', source: '#2c5aa0', original: '#896a37' };

function spectrum(canvas: HTMLCanvasElement, data: MixResult, lead: number, view: View) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);
  const x = (hz: number) => 35 + hz * (w - 62) / 40;
  const y = (db: number) => 8 + (40 - db) * (h - 28) / 80;
  ctx.font = '11px ui-monospace, monospace';
  ctx.strokeStyle = '#e0dbcd';
  ctx.fillStyle = '#55524a';
  ctx.textAlign = 'right';
  for (let db = -40; db <= 40; db += 20) {
    ctx.fillText(String(db), x(0) - 6, y(db) + 4);
    ctx.beginPath(); ctx.moveTo(x(0), y(db)); ctx.lineTo(x(40), y(db)); ctx.stroke();
  }
  ctx.textAlign = 'center';
  for (let hz = 0; hz <= 40; hz += w < 360 ? 10 : 5) {
    ctx.fillText(String(hz) + (hz === 40 ? ' Hz' : ''), x(hz), h - 4);
    ctx.beginPath(); ctx.moveTo(x(hz), y(40)); ctx.lineTo(x(hz), y(-40)); ctx.stroke();
  }
  ctx.beginPath();
  ctx.rect(x(0), y(40), x(40) - x(0), y(-40) - y(40));
  ctx.clip();
  for (const key of [...VIEWS.filter(item => item !== view), view]) {
    if (key === 'original' && data.neutral && view !== 'original') continue;
    const psd = welch(data[key][lead]!);
    ctx.strokeStyle = colors[key];
    ctx.lineWidth = key === view ? 1.8 : 1.1;
    ctx.setLineDash(key === 'original' ? [4, 3] : []);
    ctx.beginPath();
    for (let i = 1; i < psd.freqs.length && psd.freqs[i]! <= 40; i++) {
      const db = 10 * Math.log10(Math.max(1e-8, psd.power[i]!));
      ctx.lineTo(x(psd.freqs[i]!), y(db));
    }
    ctx.stroke();
  }
}

export function mountScope(host: HTMLElement) {
  host.innerHTML = `
    <div class="mx-line mx-tools">
      <div class="mx-seg" role="group" aria-label="Trace signal">
        <button id="mx-mix" aria-pressed="true">Mix</button>
        <button id="mx-source" aria-pressed="false" title="Selected source before mute and solo">Source</button>
        <button id="mx-original" aria-pressed="false">Original</button>
      </div>
      <div class="mx-line">
        <select id="mx-window" aria-label="Time window"></select>
        <select id="mx-scale" aria-label="Trace sensitivity"></select>
      </div>
    </div>
    <canvas id="mx-trace" role="img" aria-label="Scalp EEG, blue trace marks the selected electrode"></canvas>
    <div class="mx-line mx-transport">
      <button id="mx-play">Play</button>
      <input type="range" id="mx-scrub" aria-label="Window start" min="0" value="0" step="1">
      <span id="mx-time"></span>
    </div>
    <div class="mx-compare">
      <div class="mx-line"><strong id="mx-lead"></strong><small>30 s RMS · µV</small></div>
      <div class="mx-values">
        <span>Mix <b id="mx-rms-mix"></b></span>
        <span>Source <b id="mx-rms-source"></b></span>
        <span>Original <b id="mx-rms-original"></b></span>
      </div>
      <canvas id="mx-psd" role="img" aria-label="Selected lead, Welch power spectra of mix, selected source and original"></canvas>
      <small>Welch spectrum · dB re 1 µV²/Hz · 30 s</small>
    </div>`;
  const get = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>('#mx-' + id)!;
  const plot = get<HTMLCanvasElement>('trace'), psd = get<HTMLCanvasElement>('psd');
  const scrub = get<HTMLInputElement>('scrub'), play = get<HTMLButtonElement>('play');
  const width = get<HTMLSelectElement>('window'), scale = get<HTMLSelectElement>('scale');
  for (const value of enumValue('display_window_options')) {
    if (Number(value) <= SECONDS) width.add(new Option(value + ' s', String(value)));
  }
  for (const value of enumValue('display_sensitivity_options')) scale.add(new Option(value + ' µV/mm', String(value)));
  width.value = '5';
  scale.value = '10';
  let data: MixResult | undefined;
  let lead = 0, frame = 0, previous = 0;
  let view: View = 'mix';
  function trace() {
    const windowS = Number(width.value);
    scrub.max = String(N - windowS * FS);
    scrub.disabled = play.disabled = windowS === SECONDS;
    const tOffsetS = Number(scrub.value) / FS;
    get('time').textContent = `${tOffsetS.toFixed(1)}–${(tOffsetS + windowS).toFixed(1)} s`;
    scrub.setAttribute('aria-valuetext', tOffsetS.toFixed(2) + ' seconds');
    if (!data || !plot.clientWidth) return;
    drawTrace(plot, { channels: data[view], labels: CHANNELS, fs: FS,
      sensitivityUvPerMm: Number(scale.value), pxPerMm: scalarValue('display_px_per_mm'),
      windowS, tOffsetS, highlight: lead });
  }
  function draw() {
    trace();
    if (!data || !psd.clientWidth) return;
    get('lead').textContent = CHANNELS[lead]! + ' electrode';
    for (const key of VIEWS) get('rms-' + key).textContent = rms(data[key][lead]!).toFixed(2);
    spectrum(psd, data, lead, view);
  }
  function pause() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    play.textContent = 'Play';
  }
  function tick(t: number) {
    const steps = Math.floor((t - previous) * FS / 1000);
    if (steps && t - previous >= 1000 / 30) {
      const next = Number(scrub.value) + steps;
      scrub.value = String(next);
      previous += steps * 1000 / FS;
      trace();
      if (next >= Number(scrub.max)) return pause();
    }
    frame = requestAnimationFrame(tick);
  }
  play.onclick = () => {
    if (frame) return pause();
    if (scrub.value === scrub.max) scrub.value = '0';
    play.textContent = 'Pause';
    previous = performance.now();
    frame = requestAnimationFrame(tick);
  };
  scrub.oninput = width.onchange = () => { pause(); trace(); };
  scale.onchange = trace;
  for (const key of VIEWS) get(key).onclick = () => {
    view = key;
    VIEWS.forEach(id => get(id).setAttribute('aria-pressed', String(id === key)));
    draw();
  };
  new ResizeObserver(draw).observe(plot);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  return {
    pause,
    show(result: MixResult, channel: number) { data = result; lead = channel; draw(); },
    seek(time: number) {
      pause();
      scrub.value = String(Math.max(0, Math.round((time - Number(width.value) / 3) * FS)));
      trace();
    },
  };
}
