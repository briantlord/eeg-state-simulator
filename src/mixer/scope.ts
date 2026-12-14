/** @lit-ok-file: Chart geometry, display limits, timing, numeric formatting
 * and decibel conversion. All spectral settings use the shared Welch defaults. */
import './scope.css';
import { welch } from '../analysis/psd.ts';
import { CHANNELS } from '../core/generators/projection.ts';
import { rms } from '../core/generators/infraslow.ts';
import { enumValue, scalarValue } from '../core/registry.ts';
import { drawTrace } from '../render/trace.ts';
import type { MixResult } from './engine.ts';
import { FS, N, NAMES, SECONDS } from './model.ts';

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
  const wide = !!data.artifact || data.added.length > 0;
  const maxHz = wide ? 125 : 40;
  canvas.dataset.maxHz = String(maxHz);
  canvas.setAttribute('aria-label', `Welch power spectra of mix, source and original, 0 to ${maxHz} Hz`);
  const curves = [...VIEWS.filter(item => item !== view), view]
    .filter(key => key !== 'original' || !data.neutral || view === 'original')
    .map(key => ({ key, psd: welch(data[key][lead]!) }));
  // Extend the power scale for large artifacts without changing trace sensitivity.
  let top = 40;
  for (const { psd } of curves) {
    for (let i = 1; i < psd.freqs.length && psd.freqs[i]! <= maxHz; i++) {
      top = Math.max(top, 20 * Math.ceil(Math.log10(psd.power[i]!) / 2));
    }
  }
  const x = (hz: number) => 35 + hz * (w - 62) / maxHz;
  const y = (db: number) => 8 + (top - db) * (h - 28) / (top + 40);
  ctx.font = '11px ui-monospace, monospace';
  ctx.strokeStyle = '#e0dbcd';
  ctx.fillStyle = '#55524a';
  ctx.textAlign = 'right';
  for (let db = -40; db <= top; db += 20) {
    ctx.fillText(String(db), x(0) - 6, y(db) + 4);
    ctx.beginPath(); ctx.moveTo(x(0), y(db)); ctx.lineTo(x(maxHz), y(db)); ctx.stroke();
  }
  ctx.textAlign = 'center';
  for (let hz = 0; hz <= maxHz; hz += wide || w < 360 ? 10 : 5) {
    // Keep both line frequencies readable even on narrow screens.
    if (wide && w < 485 && hz % 20 !== 0 && hz !== 50) continue;
    ctx.fillText(String(hz) + (hz === (wide ? 120 : 40) ? ' Hz' : ''), x(hz), h - 4);
    ctx.beginPath(); ctx.moveTo(x(hz), y(top)); ctx.lineTo(x(hz), y(-40)); ctx.stroke();
  }
  ctx.beginPath();
  ctx.rect(x(0), y(top), x(maxHz) - x(0), y(-40) - y(top));
  ctx.clip();
  for (const { key, psd } of curves) {
    ctx.strokeStyle = colors[key];
    ctx.lineWidth = key === view ? 1.8 : 1.1;
    ctx.setLineDash(key === 'original' ? [4, 3] : []);
    ctx.beginPath();
    for (let i = 1; i < psd.freqs.length && psd.freqs[i]! <= maxHz; i++) {
      const db = 10 * Math.log10(Math.max(1e-8, psd.power[i]!));
      ctx.lineTo(x(psd.freqs[i]!), y(db));
    }
    ctx.stroke();
  }
}

/** The shaded window follows playback. Event positions stay fixed in sample time. */
function mountTimeline(host: HTMLElement, seek: (seconds: number) => void) {
  host.innerHTML = `
    <div id="mx-timeline-label" class="mx-line"><strong></strong><span></span></div>
    <div id="mx-ruler" role="group" aria-labelledby="mx-timeline-label">
      <div id="mx-viewport" aria-hidden="true"></div>
      <div id="mx-markers"></div>
    </div>
    <div class="mx-ticks" aria-hidden="true">
      ${Array.from({ length: 7 }, (_, i) => `<span>${i * SECONDS / 6}${i === 6 ? ' s' : ''}</span>`).join('')}
    </div>`;
  const rail = host.querySelector<HTMLElement>('#mx-ruler')!;
  const markers = host.querySelector<HTMLElement>('#mx-markers')!;
  const viewport = host.querySelector<HTMLElement>('#mx-viewport')!;
  rail.onclick = event => {
    const box = rail.getBoundingClientRect();
    seek((event.clientX - box.left) / box.width * SECONDS);
  };
  function show(artifact: MixResult['artifact']) {
    host.hidden = !artifact;
    markers.replaceChildren();
    if (!artifact) return;
    const { id, spans, active } = artifact;
    const continuous = id === 'drift' || id === 'mains';
    const unit = id === 'ecg' ? 'R peak' : 'event';
    const count = spans.length;
    const summary = continuous ? 'Continuous' : `${count} ${unit}${count === 1 ? '' : 's'}`;
    host.querySelector('strong')!.textContent = `${NAMES[id]} · ${summary}`;
    host.querySelector('#mx-timeline-label span')!.textContent = active ? 'In mix' : 'Preview only';
    markers.classList.toggle('mx-continuous', continuous);
    const buttons = spans.map(({ start, end }, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.start = String(start);
      button.style.left = 100 * start / N + '%';
      button.style.width = 100 * (end - start) / N + '%';
      button.tabIndex = i === 0 ? 0 : -1;
      button.title = `${NAMES[id]} · ${unit} ${i + 1} · ${(start / FS).toFixed(2)} s`;
      button.setAttribute('aria-label', 'Jump to ' + button.title);
      button.onclick = event => {
        event.stopPropagation();
        for (const item of buttons) item.tabIndex = item === button ? 0 : -1;
        seek(start / FS);
      };
      button.onkeydown = event => {
        let target: number;
        switch (event.key) {
          case 'ArrowLeft': target = Math.max(0, i - 1); break;
          case 'ArrowRight': target = Math.min(count - 1, i + 1); break;
          case 'Home': target = 0; break;
          case 'End': target = count - 1; break;
          default: return;
        }
        event.preventDefault();
        buttons[target]!.focus();
        buttons[target]!.click();
      };
      markers.append(button);
      return button;
    });
  }
  return {
    show,
    position(offset: number, width: number) {
      if (host.hidden) return;
      viewport.style.left = 100 * offset / SECONDS + '%';
      viewport.style.width = 100 * width / SECONDS + '%';
    },
  };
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
    <div id="mx-timeline" hidden></div>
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
  const timeline = mountTimeline(get('timeline'), seek);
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
    timeline.position(tOffsetS, windowS);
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
  function seek(time: number) {
    pause();
    scrub.value = String(Math.max(0, Math.round((time - Number(width.value) / 3) * FS)));
    trace();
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
    seek,
    show(result: MixResult, channel: number) {
      if (data !== result) timeline.show(result.artifact);
      data = result;
      lead = channel;
      draw();
    },
  };
}
