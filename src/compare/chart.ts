/** @lit-ok-file: Canvas geometry, ink palette, voltage and time scale options,
 * pointer and keyboard increments and display precision only. */
import { FS, type Marker } from '../mixer/model.ts';
import { markerMenu } from '../mixer/marker-menu.ts';
import type { Row, Trace } from './types.ts';
import { pct, uv, type Benchmark } from './report.ts';

const pens = ['#1a1a18', '#2c5aa0', '#3f6b46'] as const;
const rule = '#e0dbcd', soft = '#55524a', font = '11px ui-monospace, monospace';

function paper(canvas: HTMLCanvasElement) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const dpi = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpi);
  canvas.height = Math.round(h * dpi);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpi, dpi);
  ctx.font = font;
  return { ctx, w, h };
}

export function mountWaves(host: HTMLElement) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>('#cmp-' + id)!;
  const wave = get<HTMLCanvasElement>('wave'), scrub = get<HTMLInputElement>('scrub');
  const window = get<HTMLSelectElement>('window'), scale = get<HTMLSelectElement>('scale');
  const view = get<HTMLSelectElement>('view');
  const values = ['target', 'a', 'b'].map(id => get('v-' + id));
  scale.add(new Option('Auto', '0'));
  for (const v of [10, 25, 50, 100, 150, 200, 500, 1000]) scale.add(new Option('±' + v + ' µV', String(v)));
  let trace: Trace | undefined;
  let cursor = 0, start = 0, count = 0;
  let signals: Float64Array[] = [], masks: (Uint8Array | undefined)[] = [];

  function read(index: number) {
    if (!trace || !count) return;
    cursor = Math.min(start + count - 1, Math.max(start, index));
    const stamp = (cursor / FS).toFixed(3) + ' s';
    get('time').textContent = stamp;
    const labels = signals.map((x, k) => {
      const v = masks[k]?.[cursor] ? 'Rejected' : x[cursor]!.toFixed(1) + ' µV';
      values[k]!.textContent = v;
      return (['Target ', 'A ', 'B '][k] ?? '') + v;
    });
    wave.setAttribute('aria-valuenow', String(cursor));
    wave.setAttribute('aria-valuetext', stamp + ', ' + labels.join(', '));
    const parent = wave.parentElement!;
    parent.style.setProperty('--fraction', String((cursor - start + .5) / count));
  }
  function draw() {
    if (!trace || !wave.clientWidth) return;
    count = Math.round(Number(window.value) * FS);
    const n = trace.target.length;
    start = Math.floor(Math.min(n - count, Math.max(0, start)));
    const end = start + count, { ctx, w, h } = paper(wave);
    const rowHeight = h / signals.length, dx = w / count;
    const stamp = (start / FS).toFixed(2) + '–' + (end / FS).toFixed(2) + ' s';
    scrub.max = String(n - count);
    scrub.value = String(start);
    scrub.disabled = n === count;
    scrub.setAttribute('aria-valuetext', stamp);
    wave.setAttribute('aria-valuemin', String(start));
    wave.setAttribute('aria-valuemax', String(end - 1));
    ctx.fillStyle = '#f2dad1';
    for (const [k, mask] of masks.entries()) {
      if (!mask) continue;
      for (let i = start; i < end;) {
        if (!mask[i]) { i++; continue; }
        const left = i;
        while (i < end && mask[i]) i++;
        ctx.fillRect((left - start) * dx, k * rowHeight, Math.max(1, (i - left) * dx), rowHeight);
      }
    }
    ctx.strokeStyle = rule;
    ctx.beginPath();
    const step = [0.1, .25, .5, 1, 2, 5, 10, 15, 30, 60].find(t => dx * FS * t >= 44)!;
    for (let i = Math.ceil(start / (FS * step)); i * step * FS < end; i++) {
      const x = Math.round((i * step * FS - start) * dx) + .5;
      ctx.moveTo(x, 0); ctx.lineTo(x, h);
    }
    for (let i = .5; i < signals.length; i += .5) {
      const y = Math.round(i * rowHeight) + .5;
      ctx.moveTo(0, y); ctx.lineTo(w, y);
    }
    ctx.stroke();
    let peak = 0;
    for (const [k, row] of signals.entries()) {
      for (let i = start; i < end; i++) if (!masks[k]?.[i]) peak = Math.max(peak, Math.abs(row[i]!));
    }
    const limit = Number(scale.value) || Math.max(1, Math.ceil(peak));
    for (const [k, row] of signals.entries()) {
      const mid = (k + .5) * rowHeight, gain = (rowHeight / 2 - 4) / limit;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, k * rowHeight, w, rowHeight);
      ctx.clip();
      ctx.beginPath();
      ctx.strokeStyle = ctx.fillStyle = pens[k]!;
      const mask = masks[k];
      for (let i = start; i < end; i++) {
        if (mask?.[i]) continue;
        const x = (i - start + .5) * dx;
        const y = mid + row[i]! * gain;
        if (i === start || mask?.[i - 1]) {
          ctx.moveTo(x, y);
          if (i === end - 1 || mask?.[i + 1]) ctx.fillRect(x, y, 1, 1);
        } else ctx.lineTo(x, y);
        if (Math.abs(row[i]!) > limit) ctx.fillRect(x, mid + Math.sign(row[i]!) * (rowHeight / 2 - 2), 2, 2);
      }
      ctx.stroke();
      ctx.restore();
    }
    get('interval').textContent = stamp + ' · ' + step + ' s/div · ±' + limit + ' µV' + (peak > limit ? ' · Off scale' : '');
    read(cursor);
  }
  function redraw() {
    if (!trace) return;
    const target = trace.target, error = view.value === 'error';
    const transform = (x: Float64Array) => error ? x.map((v, i) => v - target[i]!) : x;
    signals = [target, transform(trace.a), transform(trace.b)];
    masks = [undefined, trace.rejectedA, trace.rejectedB];
    for (const id of ['a', 'b']) get(id + '-name').textContent = id.toUpperCase() + (error ? ' error' : '');
    get('hint').textContent = (error ? 'Error is output minus target. ' : '') +
      'Move the cursor or use arrow keys to read samples. Hold Shift to step by a second.';
    draw();
  }
  wave.onpointermove = wave.onpointerdown = event => {
    const rect = wave.getBoundingClientRect();
    read(start + Math.floor((event.clientX - rect.left) * count / rect.width));
  };
  wave.onkeydown = event => {
    const step = event.shiftKey ? FS : 1;
    switch (event.key) {
      case 'Home': read(start); break;
      case 'End': read(start + count - 1); break;
      case 'ArrowLeft': case 'ArrowDown': read(cursor - step); break;
      case 'ArrowRight': case 'ArrowUp': read(cursor + step); break;
      default: return;
    }
    event.preventDefault();
  };
  view.onchange = redraw;
  window.onchange = () => { start = cursor - Number(window.value) * FS / 2; draw(); };
  scale.onchange = draw;
  scrub.oninput = () => {
    cursor += Number(scrub.value) - start;
    start = Number(scrub.value);
    draw();
  };
  new ResizeObserver(draw).observe(wave);
  const showMarkers = markerMenu(get<HTMLSelectElement>('marker'), sample => {
    cursor = sample;
    start = sample - Number(window.value) * FS / 2;
    draw();
  });
  return (data: Trace, markers: readonly Marker[] = []) => {
    showMarkers(markers);
    if (trace?.target.length !== data.target.length) {
      window.replaceChildren();
      for (const t of [1, 2, 5, 10, 15, 30, 60, 120]) {
        if (t * FS <= data.target.length) window.add(new Option(t + ' s', String(t)));
      }
      window.value = '5';
      start = 0;
      cursor = Number(window.value) * FS / 2;
    }
    trace = data;
    redraw();
  };
}

/** Each pair uses one shared mask. Display raw coordinates, including exact ties. */
export function mountTradeoff(canvas: HTMLCanvasElement, pair: HTMLSelectElement, details: HTMLElement) {
  let rows: Row[] = [];
  let locations: { x: number; y: number; index: number }[] = [];
  function inspect() {
    const row = rows[pair.selectedIndex];
    if (!row) return;
    const read = (arm: Row['a']) => [uv(arm.score.residual) + ' residual',
      uv(arm.score.neuralChange) + ' distortion', pct(arm.retained / row.samples) + ' retained'].join(' · ');
    details.textContent = ['Shared ' + pct(row.common / row.samples), 'A  ' + read(row.a), 'B  ' + read(row.b)].join('\n');
    draw();
  }
  pair.onchange = inspect;
  canvas.onclick = event => {
    const box = canvas.getBoundingClientRect();
    let closest = Infinity;
    for (const p of locations) {
      const distance = Math.hypot(event.clientX - box.left - p.x, event.clientY - box.top - p.y);
      if (distance < closest) { closest = distance; pair.selectedIndex = p.index; }
    }
    inspect();
  };
  function draw() {
    if (!rows.length || !canvas.clientWidth) return;
    const { ctx, w, h } = paper(canvas);
    const left = 49, width = w - left - 13, height = h - 59;
    locations = [];
    const points = rows.flatMap((row, index) => [row.a, row.b].flatMap(({ score }, i) =>
      score.residual !== null && score.neuralChange !== null
        ? [{ x: score.residual, y: score.neuralChange, i, index }] : []));
    ctx.fillStyle = soft;
    ctx.fillText('Neural distortion (µV)', left, 12);
    ctx.textAlign = 'center';
    ctx.fillText('Residual (µV)', left + width / 2, h - 2);
    if (!points.length) {
      canvas.setAttribute('aria-label', 'No paired samples');
      ctx.fillText('No paired samples', left + width / 2, h / 2);
      return;
    }
    const maxX = Math.max(.01, ...points.map(p => p.x)) * 1.05;
    const maxY = Math.max(.01, ...points.map(p => p.y)) * 1.05;
    const format = (n: number) => Number(n.toPrecision(3)).toString();
    ctx.strokeStyle = rule;
    for (let i = 0; i <= 4; i++) {
      const x = left + width * i / 4, y = 21 + height * (1 - i / 4);
      ctx.beginPath();
      ctx.moveTo(left, y); ctx.lineTo(left + width, y);
      ctx.moveTo(x, 21); ctx.lineTo(x, height + 21);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(format(i * maxY / 4), left - 8, y + 4);
      ctx.textAlign = i === 4 ? 'right' : 'center';
      if (width > 220 || i % 2 === 0) ctx.fillText(format(i * maxX / 4), x, height + 37);
    }
    for (const { x, y, i, index } of points) {
      const px = left + x / maxX * width, py = 21 + height * (1 - y / maxY);
      locations.push({ x: px, y: py, index });
      if (index === pair.selectedIndex) {
        ctx.fillStyle = i ? 'rgba(63,107,70,.18)' : 'rgba(44,90,160,.18)';
        ctx.beginPath(); ctx.arc(px, py, 8, 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = ctx.fillStyle = pens[i + 1]!;
      ctx.lineWidth = 1.5;
      if (!i) {
        ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.stroke();
      } else {
        ctx.save();
        ctx.translate(px, py); ctx.rotate(Math.PI / 4); ctx.fillRect(-2, -2, 4, 4);
        ctx.restore();
      }
    }
    canvas.setAttribute('aria-label', points.length / 2 + ' pairs. ' +
      'Residual ranges from 0 to ' + format(maxX) + ' µV. Neural distortion ranges from 0 to ' + format(maxY) + ' µV.');
  }
  new ResizeObserver(draw).observe(canvas);
  return (data: Benchmark) => {
    rows = data.rows;
    const suffix = data.plan.sweep?.parameter === 'threshold' ? ' µV' : ' Hz';
    pair.replaceChildren(...rows.map((r, i) => {
      const condition = r.value === null ? '' : ' · ' + data.plan.sweep!.parameter + ' ' +
        (r.value === 0 ? 'off' : r.value + suffix);
      return new Option('Seed ' + r.seed + condition, String(i));
    }));
    pair.selectedIndex = Math.max(0, rows.findIndex(r => r.common > 0));
    inspect();
  };
}
