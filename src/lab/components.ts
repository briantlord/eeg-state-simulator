/**
 * @lit-ok-file: Plot geometry, color stops, decibel conversion, display
 * limits and label precision. Welch uses the registry window and overlap.
 */
import './components.css';
import { welch } from '../analysis/psd.ts';
import { CHANNEL_POSITIONS as leads } from '../core/generators/projection.ts';
import { FS } from '../mixer/model.ts';
import type { ComponentView } from './model.ts';

function strongest(map: Float64Array) {
  return map.reduce((best, v, i) => Math.abs(v) > Math.abs(map[best]!) ? i : best, 0);
}

const format = (v: number) => String(Number(v.toPrecision(3)));

/** Signed mixing potentials with inverse-distance interpolation inside the head. */
function topography(canvas: HTMLCanvasElement, map: Float64Array) {
  const size = 240, origin = size / 2, radius = 96;
  const peak = Math.abs(map[strongest(map)]!);
  const ctx = canvas.getContext('2d')!;
  const pixels = ctx.createImageData(size, size);
  const paper = [247, 245, 239], negative = [44, 90, 160], positive = [168, 50, 42];
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (i - origin) / radius, y = (origin - j) / radius;
    if (x * x + y * y > 1) continue;
    let sum = 0, norm = 0;
    for (let k = 0; k < leads.length; k++) {
      const p = leads[k]!;
      const weight = 1 / Math.max(Number.EPSILON, (x - p.x) ** 2 + (y - p.y) ** 2);
      sum += weight * map[k]!;
      norm += weight;
    }
    const value = peak ? sum / norm / peak : 0;
    const ink = value < 0 ? negative : positive;
    const at = 4 * (j * size + i);
    for (let c = 0; c < 3; c++) pixels.data[at + c] = paper[c]! + (ink[c]! - paper[c]!) * Math.abs(value);
    pixels.data[at + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  ctx.strokeStyle = '#55524a';
  ctx.beginPath(); ctx.arc(origin, origin, radius, 0, 2 * Math.PI); ctx.stroke();
  ctx.stroke(new Path2D('M106 25 L120 8 L134 25 M25 99 Q4 120 25 141 M215 99 Q236 120 215 141'));
  ctx.font = 'bold 11px system-ui';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const p of leads) {
    const x = origin + p.x * radius, y = origin - p.y * radius;
    ctx.beginPath(); ctx.arc(x, y, 12, 0, 2 * Math.PI);
    ctx.fillStyle = '#f7f5efee'; ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#1a1a18'; ctx.fillText(p.label, x, y);
  }
  canvas.setAttribute('aria-label', 'Signed mixing potentials in µV. ' +
    leads.map((p, i) => p.label + ' ' + format(map[i]!)).join(', '));
  return format(peak);
}

/** Full-record activation in normalized units and its Welch spectrum. */
function curve(canvas: HTMLCanvasElement, signal: Float64Array, spectrum: boolean) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);
  const psd = spectrum ? welch(signal, FS) : undefined;
  const top = psd ? 10 : Math.max(1, Math.ceil(signal.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0)));
  const bottom = psd ? -70 : -top;
  const step = psd ? 20 : top;
  const max = psd ? FS / 2 : signal.length / FS;
  if (!psd) canvas.setAttribute('aria-label', 'Normalized component activation, ' + max + ' seconds');
  const width = w - 54;
  const x = (t: number) => 31 + t * width / max;
  const y = (v: number) => 8 + (h - 28) * (top - v) / (top - bottom);
  ctx.strokeStyle = '#e0dbcd';
  ctx.font = '11px ui-monospace, monospace';
  ctx.fillStyle = '#55524a';
  ctx.textAlign = 'right';
  for (let v = bottom; v <= top; v += step) {
    ctx.fillText(String(v), x(0) - 6, y(v) + 4);
    ctx.beginPath(); ctx.moveTo(x(0), y(v)); ctx.lineTo(x(max), y(v)); ctx.stroke();
  }
  ctx.textAlign = 'center';
  const tick = psd ? (width < 320 ? 40 : 20) : max / (width < 320 ? 3 : 6);
  for (let t = 0; t <= max; t += tick) {
    ctx.fillText(String(t) + (t + tick > max ? (psd ? ' Hz' : ' s') : ''), x(t), h - 4);
    ctx.beginPath(); ctx.moveTo(x(t), y(top)); ctx.lineTo(x(t), y(bottom)); ctx.stroke();
  }
  ctx.beginPath(); ctx.rect(x(0), y(top), width, h - 28); ctx.clip();
  ctx.beginPath();
  if (psd) {
    ctx.strokeStyle = '#2c5aa0';
    for (let i = 1; i < psd.power.length; i++) {
      ctx.lineTo(x(psd.freqs[i]!), y(10 * Math.log10(Math.max(1e-9, psd.power[i]!))));
    }
  } else {
    ctx.strokeStyle = '#1a1a18';
    for (let i = 0; i < signal.length; i++) ctx.lineTo(x(i / FS), y(signal[i]!));
  }
  ctx.stroke();
}

export function mountComponents(host: HTMLElement, onExclude: (indices: number[]) => void) {
  host.classList.add('lab-components');
  host.innerHTML = `
    <div class="ic-toolbar">
      <span>Select an IC to inspect it. Check Exclude to remove its contribution.</span>
      <div class="ic-row">
        <label><input id="lab-ic-truth" type="checkbox"> Reveal simulated artifact correlation</label>
        <button type="button" id="lab-ic-clear" disabled>Clear exclusions</button>
      </div>
    </div>
    <div id="lab-ic-explanation" hidden>Simulator only · |r| compares each activation with filtered input minus filtered target projected onto the same IC. The neural-only target also counts the Recording layer as interference. A dash means the correlation is undefined.</div>
    <div id="lab-ic-warning" role="status" hidden></div>
    <div class="ic-grid">
      <div class="ic-table">
        <table aria-label="Independent components">
          <thead><tr><th>Exclude</th><th>Inspect</th><th title="Electrode with the largest absolute weight">Peak</th>
            <th title="Excess kurtosis">Kurtosis</th><th class="ic-truth" hidden>|r|</th></tr></thead>
          <tbody id="lab-ic-list"></tbody>
        </table>
      </div>
      <div class="ic-inspector">
        <div class="ic-map">
          <strong id="lab-ic-label"></strong>
          <canvas id="lab-ic-map" width="240" height="240" role="img"></canvas>
          <div class="ic-legend"><span id="lab-ic-lo"></span><span class="ic-gradient"></span><span id="lab-ic-hi"></span></div>
          <div id="lab-ic-peak"></div>
        </div>
        <div class="ic-charts">
          <div class="ic-row"><strong>Activation</strong><span>Unit RMS · positive up</span></div>
          <canvas id="lab-ic-trace" role="img" aria-label="Normalized component activation over the full recording"></canvas>
          <div class="ic-row"><strong>Welch spectrum</strong><span>dB re 1 unit²/Hz</span></div>
          <canvas id="lab-ic-spectrum" role="img" aria-label="Power density of the selected component"></canvas>
        </div>
      </div>
    </div>
    <p class="ic-foot">Peak shows the largest absolute scalp weight. The map and activation scales adjust per component. ICA polarity is arbitrary. Excess kurtosis alone cannot identify an artifact.</p>`;
  const get = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>('#lab-ic-' + id)!;
  const list = get<HTMLTableSectionElement>('list');
  const reveal = get<HTMLInputElement>('truth');
  const clear = get<HTMLButtonElement>('clear');
  const warning = get('warning');
  let current = 0;
  let data: ComponentView[] = [];
  let rows: ReturnType<typeof makeRow>[] = [];

  function showTruth() {
    get('explanation').hidden = !reveal.checked;
    for (const cell of host.querySelectorAll<HTMLElement>('.ic-truth')) cell.hidden = !reveal.checked;
  }
  function drawCurves() {
    const c = data[current];
    if (!c) return;
    curve(get('trace'), c.activation, false);
    curve(get('spectrum'), c.activation, true);
  }
  function inspect(index: number) {
    current = index;
    const c = data[index];
    if (!c) return;
    rows.forEach(({ row, button }, i) => {
      row.dataset.active = String(i === index);
      button.setAttribute('aria-pressed', String(i === index));
    });
    const bound = topography(get('map'), c.map);
    get('label').textContent = 'IC ' + (index + 1) + ' · Scalp weights';
    get('lo').textContent = '−' + bound;
    get('hi').textContent = '+' + bound + ' µV';
    const peak = strongest(c.map);
    get('peak').textContent = leads[peak]!.label + ' · ' + format(c.map[peak]!) + ' µV';
    drawCurves();
  }
  function changed() {
    const excluded = rows.flatMap(({ check }, i) => check.checked ? [i] : []);
    clear.disabled = !excluded.length;
    onExclude(excluded);
  }
  function makeRow(index: number) {
    const n = index + 1;
    const row = list.insertRow();
    row.innerHTML = `<td><input type="checkbox" id="lab-ic-exclude-${n}" aria-label="Exclude IC ${n}"></td>
      <td><button type="button" id="lab-ic-inspect-${n}">IC ${n}</button></td>
      <td></td><td></td><td class="ic-truth" hidden></td>`;
    const button = row.querySelector('button')!;
    const check = row.querySelector('input')!;
    button.onclick = () => inspect(index);
    check.onchange = () => { inspect(index); changed(); };
    return { row, button, check };
  }
  reveal.onchange = showTruth;
  clear.onclick = () => {
    rows.forEach(({ check }) => { check.checked = false; });
    changed();
  };
  new ResizeObserver(drawCurves).observe(get('trace'));

  return {
    show(components: ComponentView[], excluded: readonly number[]) {
      data = components;
      if (rows.length !== data.length) {
        list.replaceChildren();
        rows = data.map((_, i) => makeRow(i));
        current = 0;
      }
      const failed: number[] = [];
      rows.forEach(({ row, button, check }, i) => {
        const c = data[i]!;
        check.checked = excluded.includes(i);
        row.dataset.failed = String(!c.converged);
        if (!c.converged) failed.push(i + 1);
        button.setAttribute('aria-label', 'Inspect IC ' + (i + 1) + (c.converged ? '' : ', did not converge'));
        row.cells[2]!.textContent = leads[strongest(c.map)]!.label;
        row.cells[3]!.textContent = format(c.kurtosis);
        row.cells[4]!.textContent = c.correlation === null ? '—' : c.correlation.toFixed(3);
      });
      warning.hidden = !failed.length;
      warning.textContent = failed.length ? 'Check the fit before excluding components. ICA did not converge for IC ' + failed.join(', ') + '.' : '';
      clear.disabled = !excluded.length;
      showTruth();
      inspect(current);
    },
  };
}
