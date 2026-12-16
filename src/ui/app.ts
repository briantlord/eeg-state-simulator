/**
 * Application entry point.
 *
 * Mounts the live Generate preview, the Fixed recording view, and the Studio
 * workspace (Compose, Inspect, Process, Compare).
 */
import '../tokens/tokens.css';
import { mountWorkspace } from '../studio/workspace.ts';
import { mountFixedPanel } from './fixed-panel.ts';
import { mountLivePanel } from './live-panel.ts';

const live = mountLivePanel();
let studio: ReturnType<typeof mountWorkspace>;
const openFixed = mountFixedPanel(
  () => live.getFixedSnapshot(),
  (recipe) => studio.useFixed(recipe),
);
studio = mountWorkspace(
  () => live.getUi(),
  (enabled) => live.setActive(enabled),
  openFixed,
);
