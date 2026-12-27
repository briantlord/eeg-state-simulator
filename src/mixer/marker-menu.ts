import { FS, type Marker } from './model.ts';

/** Select the same integer sample in both views. Options use plain text even
 * when a user supplies markup or unusual characters in a saved annotation. */
export function markerMenu(menu: HTMLSelectElement, jump: (sample: number) => void) {
  menu.style.maxWidth = 'min(25ch, 100%)';
  menu.onchange = () => {
    if (menu.value) jump(Number(menu.value));
    menu.value = '';
  };
  return (markers: readonly Marker[]) => {
    menu.hidden = markers.length === 0;
    menu.replaceChildren(new Option('Jump to marker', ''));
    for (const { sample, label } of [...markers].sort((a, b) => a.sample - b.sample)) {
      const stamp = (sample / FS).toFixed(3); // @lit-ok display precision in seconds
      menu.add(new Option(stamp + ' s · ' + label, String(sample)));
    }
  };
}
