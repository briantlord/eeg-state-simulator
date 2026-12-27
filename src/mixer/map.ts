/**
 * Whole-record RMS at the electrodes. Only the display between electrodes
 * uses inverse-distance interpolation. No inferred sources feed the mixer.
 *
 * @lit-ok-file: head drawing geometry, pen colours, pixel grid, display precision
 * and keyboard navigation. Electrode coordinates come from the shared montage.
 */
import { rms } from '../core/generators/infraslow.ts';
import { CHANNEL_POSITIONS as leads } from '../core/generators/projection.ts';
import type { Signals } from './model.ts';

const palette = [[247, 245, 239], [194, 218, 232], [115, 165, 201], [55, 108, 164], [22, 54, 100]];
const scale = palette.map(rgb => 'rgb(' + rgb.join(',') + ')');

function paint(ctx: CanvasRenderingContext2D, image: ImageData, values: number[], max: number) {
  const { data, width, height } = image;
  for (let row = 0; row < height; row++) {
    const y = 1 - 2 * (row + 0.5) / height;
    for (let col = 0; col < width; col++) {
      const x = 2 * (col + 0.5) / width - 1;
      if (x * x + y * y > 1) continue;
      let sum = 0;
      let norm = 0;
      for (let i = 0; i < leads.length; i++) {
        const lead = leads[i]!;
        const d2 = (x - lead.x) ** 2 + (y - lead.y) ** 2;
        const weight = 1 / Math.max(Number.EPSILON, d2);
        sum += weight * values[i]!;
        norm += weight;
      }
      const t = max ? Math.min(1, sum / norm / max) * (palette.length - 1) : 0;
      const base = Math.min(palette.length - 2, Math.floor(t));
      const lo = palette[base]!;
      const hi = palette[base + 1]!;
      const pixel = (row * width + col) * 4;
      for (let k = 0; k < 3; k++) data[pixel + k] = lo[k]! + (hi[k]! - lo[k]!) * (t - base);
      data[pixel + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
}

function format(value: number): string {
  return value === 0 ? '0' : Number(value.toPrecision(3)).toString();
}

/** Prefer a nearby electrode in the requested direction, penalizing sideways drift. */
function neighbor(from: number, dx: number, dy: number): number {
  const current = leads[from]!;
  let best = from;
  let distance = Infinity;
  leads.forEach((lead, i) => {
    const x = lead.x - current.x;
    const y = lead.y - current.y;
    const forward = x * dx + y * dy;
    const sideways = Math.abs(x * dy - y * dx);
    if (forward <= 0 || sideways > forward) return;
    const score = forward + 2 * sideways;
    if (score < distance) {
      distance = score;
      best = i;
    }
  });
  return best;
}

export function mountMap(host: HTMLElement, select: (channel: number) => void) {
  host.classList.add('mx-map');
  host.innerHTML = `
    <div class="mx-head" role="group" aria-label="Scalp leads. Use arrow keys to move between electrodes.">
      <canvas width="224" height="224" aria-hidden="true"></canvas>
      <svg viewBox="0 0 250 250" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M110 26 Q118 15 123 10 Q125 8 127 10 Q132 15 140 26"/>
        <path d="M28 100 C3 90 3 160 28 150 M222 100 C247 90 247 160 222 150"/>
        <circle cx="125" cy="125" r="100"/>
      </svg>
    </div>
    <div class="mx-scale" title="Interpolated channel RMS. Scale follows the largest electrode value.">
      <span>0</span><span class="mx-ramp"></span><span class="mx-max"></span>
    </div>`;
  const head = host.querySelector('.mx-head')!;
  const ramp = host.querySelector<HTMLElement>('.mx-ramp')!;
  const end = host.querySelector('.mx-max')!;
  const canvas = host.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(canvas.width, canvas.height);
  const buttons = leads.map(({ label, x, y }, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.lead = label;
    button.textContent = label;
    // The head occupies the central 80% of the square, nose towards +y.
    button.style.left = (50 + 40 * x) + '%';
    button.style.top = (50 - 40 * y) + '%';
    button.addEventListener('click', () => select(i));
    button.addEventListener('keydown', event => {
      let target: number;
      switch (event.key) {
        case 'ArrowLeft': target = neighbor(i, -1, 0); break;
        case 'ArrowRight': target = neighbor(i, 1, 0); break;
        case 'ArrowUp': target = neighbor(i, 0, 1); break;
        case 'ArrowDown': target = neighbor(i, 0, -1); break;
        case 'Home': target = 0; break;
        case 'End': target = leads.length - 1; break;
        default: return;
      }
      event.preventDefault();
      buttons[target]!.focus();
      select(target);
    });
    head.append(button);
    return button;
  });
  let previous: number[] = [];
  let lastLimit: number | undefined;
  return {
    update(signals: Signals, channel: number, limit?: number): void {
      const values = leads.map((_, i) => rms(signals[i]!));
      buttons.forEach((button, i) => {
        button.tabIndex = i === channel ? 0 : -1;
        button.setAttribute('aria-pressed', String(i === channel));
      });
      if (limit === lastLimit && values.every((value, i) => value === previous[i])) return;
      lastLimit = limit;
      previous = values;
      const peak = Math.max(...values);
      const max = limit ?? peak;
      host.querySelector<HTMLElement>('.mx-scale')!.title = limit === undefined
        ? 'Scale follows the strongest electrode.'
        : 'Locked scale. Stronger signals saturate at the darkest blue.';
      buttons.forEach((button, i) => {
        button.title = leads[i]!.label + ' · ' + format(values[i]!) + ' µV RMS';
        button.setAttribute('aria-label', button.title);
      });
      ramp.style.background = max ? 'linear-gradient(to right,' + scale.join(',') + ')' : scale[0]!;
      end.textContent = (peak > max ? '\u2265' : '') + format(max) + ' µV';
      paint(ctx, image, values, max);
    },
  };
}
