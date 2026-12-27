import { defaults, experiment, type Experiment, type Settings } from '../lab/model.ts';
import { durationOf, type Recipe } from '../mixer/model.ts';

/** Every setting that can change the signal or the comparison belongs to a
 * branch. View controls and the live preview never write to this history. */
export interface Branch {
  name: string;
  experiment: Experiment;
  b: Settings;
  origin: string;
}
export interface Project { active: number; branches: Branch[] }
export const MAX_BRANCHES = 12; // @lit-ok bound worker refits and file size
export const NAME_LENGTH = 64; // @lit-ok editable branch title
const HISTORY = 50; // @lit-ok bounded undo steps, no voltage arrays retained
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function branch(name: string, input: Experiment, origin = 'mixer'): Branch {
  const b = defaults();
  b.target = input.settings.target;
  return { name, experiment: structuredClone(input), b, origin };
}
export function start(recipe: Recipe): Project {
  return { active: 0, branches: [branch('Untitled experiment', experiment(recipe))] };
}
export function active(p: Project) { return p.branches[p.active]!; }

function withoutMarkers(r: Recipe) {
  const { timeline, ...rest } = r;
  return { ...rest, seconds: durationOf(r), clips: timeline?.clips ?? [] };
}
/** New observations invalidate fitted directions. Keep both filter chains. */
export function compose(row: Branch, next: Recipe) {
  if (same(row.experiment.recipe, next)) return false;
  const invalidate = !same(withoutMarkers(row.experiment.recipe), withoutMarkers(next));
  const removed = invalidate && (row.experiment.settings.excluded.length > 0 || row.b.excluded.length > 0);
  if (invalidate) {
    row.experiment.settings.excluded = [];
    row.b.excluded = [];
  }
  row.experiment.recipe = structuredClone(next);
  row.origin = 'mixer';
  return removed;
}
export function duplicate(p: Project) {
  if (p.branches.length >= MAX_BRANCHES) throw new Error('This project has reached its branch limit.');
  const copy = structuredClone(active(p));
  const suffix = ' · ' + (p.branches.length + 1);
  copy.name = copy.name.slice(0, NAME_LENGTH - suffix.length) + suffix;
  p.active = p.branches.push(copy) - 1;
}
export function removeBranch(p: Project) {
  if (p.branches.length <= 1) throw new Error('Cannot delete the only branch.');
  p.branches.splice(p.active, 1);
  p.active = Math.min(p.active, p.branches.length - 1);
}

export function history(initial: Project) {
  let data = structuredClone(initial);
  const past: Project[] = [], future: Project[] = [];
  let gesture: object | undefined;
  function commit(next: Project, key?: object) {
    if (same(data, next)) return false;
    if (!key || gesture !== key) {
      past.push(data);
      if (past.length > HISTORY) past.shift();
    }
    gesture = key;
    future.length = 0;
    data = structuredClone(next);
    return true;
  }
  function travel(from: Project[], to: Project[]) {
    gesture = undefined;
    if (!from.length) return;
    to.push(data);
    data = from.pop()!;
  }
  return {
    snapshot: () => structuredClone(data),
    current: () => structuredClone(active(data)),
    get canUndo() { return !!past.length; },
    get canRedo() { return !!future.length; },
    undo: () => travel(past, future),
    redo: () => travel(future, past),
    commit,
    edit(update: (row: Branch) => void, key?: object) {
      const next = structuredClone(data);
      update(active(next));
      return commit(next, key);
    },
    select(i: number) {
      if (!Number.isInteger(i) || !data.branches[i]) throw new Error('Unknown branch.');
      gesture = undefined;
      data = { ...data, active: i };
    },
  };
}
