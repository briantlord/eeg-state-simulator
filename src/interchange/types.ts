import type { Recipe, Signals } from '../mixer/model.ts';

/** Zero-based sample times, exclusive end. Points have identical start and end. */
export interface Annotation { start: number; end: number; label: string; kind: string; track: string }
export interface Recording { signals: Signals; events: Annotation[]; recipe: Recipe; name: string }
