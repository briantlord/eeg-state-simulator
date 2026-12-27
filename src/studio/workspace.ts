import pkg from '../../package.json' with { type: 'json' };
import { mountCompare } from '../compare/panel.ts';
import { STATE_LABELS } from '../core/types/state.ts';
import { REFERENCE_LABEL } from '../analysis/referencing.ts';
import { mountLab } from '../lab/panel.ts';
import { mountMixer } from '../mixer/panel.ts';
import { durationOf, preset, type Recipe } from '../mixer/model.ts';
import { active, branch, compose, duplicate, history, MAX_BRANCHES, removeBranch, same, start, type Branch } from './project.ts';
import { demo, gallery, help, type Demo } from './gallery.ts';
import { mountInspect } from './inspect.ts';
import { mountFiles } from './exports.ts';
import '../ui/studio.css';

const hints = {
  live: 'Rolling preview · Use its state, seed and reference to start a new mix.',
  fixed: 'Separate continuous recording · Compare filters over one fixed interval.',
  mixer: 'Edit the active branch. Expand Timeline to schedule sources, artifacts and annotations.',
  inspect: 'Inspect the current mix without changing its sources.',
  lab: 'Pipeline A · Measure recovery against the known target. Fit ICA to inspect components.',
  compare: 'Compare A and B over shared retained times. Use Process to edit A.',
  export: 'Download this branch’s recordings or save the entire project.',
};
type Mode = keyof typeof hints;
const modes = Object.keys(hints) as Mode[];
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>('studio-' + id);
const input = (id: string) => el<HTMLInputElement>('studio-' + id);

export function mountWorkspace(live: () => Pick<Recipe, 'state' | 'seed' | 'reference'>,
    preview: (enabled: boolean) => void, openFixed: () => void) {
  const fromLive = () => {
    const { state, seed, reference } = live();
    return start(preset(state, seed, reference));
  };
  const book = history(fromLive());
  const branches = el<HTMLSelectElement>('studio-branch');
  const name = input('name');
  let mode: Mode = 'live', started = false;
  let gesture: object | undefined;
  document.addEventListener('pointerdown', ev => {
    gesture = ev.target instanceof HTMLInputElement && ev.target.type === 'range' ? {} : undefined;
  }, true);
  for (const event of ['pointerup', 'pointercancel', 'keydown']) {
    document.addEventListener(event, () => { gesture = undefined; }, true);
  }

  function status(msg: string, error = false) {
    el('studio-status').textContent = msg;
    el('studio-status').dataset.error = String(error);
  }
  function header() {
    const project = book.snapshot();
    const row = active(project);
    const r = row.experiment.recipe;
    name.value = row.name;
    branches.replaceChildren(...project.branches.map((item, index) =>
      new Option(`${index + 1} · ${item.name}`, String(index))));
    branches.value = String(project.active);
    branches.disabled = project.branches.length < 2;
    branches.hidden = branches.disabled;
    branches.title = row.name;
    button('fork').disabled = project.branches.length >= MAX_BRANCHES;
    button('delete').disabled = project.branches.length <= 1;
    button('delete').hidden = project.branches.length <= 1;
    button('undo').disabled = !book.canUndo;
    button('redo').disabled = !book.canRedo;
    el('studio-record').textContent = `${STATE_LABELS[r.state]} · ${durationOf(r)} s · ${REFERENCE_LABEL[r.reference]} · Seed ${r.seed}`;
  }
  function edited(update: (row: Branch) => void) {
    if (book.edit(update, gesture)) {
      started = true;
      header();
      status('Edited');
    }
  }
  const mixer = mountMixer(el('mixer-mode'), recipe => {
    let cleared = false;
    edited(row => { cleared = compose(row, recipe); });
    if (cleared) status('Recording changed. ICA exclusions cleared.');
  });
  const lab = mountLab(el('lab-mode'), () => book.current().experiment.recipe, () => show('mixer'), (next, origin) => {
    edited(row => {
      if (!same(row.experiment.recipe, next.recipe)) {
        const title = Object.hasOwn(gallery, origin) ? gallery[origin as Demo][1] : 'Imported experiment';
        row.name = title;
        row.b = branch(title, next, origin).b;
      }
      row.experiment = next;
      row.b.target = next.settings.target;
      row.origin = origin;
    });
  });
  const compare = mountCompare(el('compare-mode'), (a, b) => {
    edited(row => {
      row.experiment.settings = a;
      row.b = b;
    });
  });
  const inspector = mountInspect(el('inspect-mode'));
  const files = mountFiles(el('export-mode'), book.snapshot, project => {
    book.commit(project);
    started = true;
    show('mixer', true);
    el<HTMLDetailsElement>('mx-arrange').open = !!active(project).experiment.recipe.timeline;
  }, status, () => {
    const result = compare.snapshot();
    const row = book.current();
    if (result && same(result.plan.recipe, row.experiment.recipe) && same(result.plan.a, row.experiment.settings)
        && same(result.plan.b, row.b)) return result;
    return undefined;
  }, () => el(mode + '-mode').getAttribute('aria-busy') !== 'true');

  let cancelWait: (() => void) | undefined;
  // A and B edits commit on worker success. Switching branches or cloning
  // the old snapshot before that reply silently discarded the last edit.
  function afterEdit(action: () => void) {
    cancelWait?.();
    cancelWait = undefined;
    if (mode === 'lab') {
      cancelWait = lab.whenSettled(() => { cancelWait = undefined; action(); });
    } else if (mode === 'compare') {
      cancelWait = compare.whenSettled(() => { cancelWait = undefined; action(); });
    } else {
      action();
    }
  }
  function show(next: Mode, force = false) {
    if (!force) {
      afterEdit(() => { if (mode !== next) show(next, true); });
      return;
    }
    // Explicit undo, file loads and examples supersede the draft.
    cancelWait?.();
    cancelWait = undefined;
    // Initialize only once. A tab visit may never replace an existing recording.
    if (!started && next !== 'live' && next !== 'fixed') {
      if (next === 'lab' || next === 'compare') book.commit({ active: 0, branches: [demo('blink')] });
      else book.commit(fromLive());
      started = true;
    }
    if (mode === 'live' && next !== 'live') preview(false);
    const previous = mode;
    mode = next;
    for (const key of modes) {
      el('mode-' + key).setAttribute('aria-pressed', String(mode === key));
      el(key + '-mode').hidden = key !== mode;
    }
    el('version').hidden = mode !== 'live';
    el('version').parentElement!.hidden = mode !== 'live';
    el('studio-use-live').hidden = mode !== 'live';
    el('studio-hint').textContent = hints[mode];
    const row = book.current();
    const { recipe } = row.experiment;
    mixer.visible(mode === 'mixer', recipe);
    lab.visible(mode === 'lab', row.experiment, row.origin);
    inspector.visible(mode === 'inspect', recipe);
    compare.visible(mode === 'compare', row.experiment, row.b);
    if (mode === 'export') files.refresh();
    if (mode === 'fixed') openFixed();
    if (mode === 'live' && previous !== 'live') preview(true);
    header();
    if (previous !== mode) window.scrollTo(0, 0);
  }

  function restore(action: () => void, message: string) {
    action();
    started = true;
    show(mode, true);
    status(message);
  }
  function choose(next: Branch, destination: Mode) {
    book.edit(row => Object.assign(row, next));
    started = true;
    status('Loaded · Undo to restore');
    show(destination, true);
    if (destination === 'mixer') el<HTMLDetailsElement>('mx-arrange').open = !!next.experiment.recipe.timeline;
  }
  name.onchange = () => {
    const value = name.value.replace(/[\x00-\x1f]/g, ' ').trim();
    if (value) edited(row => { row.name = value; });
    header();
  };
  name.onkeydown = e => { if (e.key === 'Enter') name.blur(); };
  branches.onchange = () => {
    const index = Number(branches.value);
    branches.value = String(book.snapshot().active);
    afterEdit(() => restore(() => book.select(index), 'Branch selected'));
  };
  button('fork').onclick = () => afterEdit(() => {
    const next = book.snapshot();
    duplicate(next);
    restore(() => book.commit(next), 'Working on a duplicate');
    name.focus();
    name.select();
  });
  button('delete').onclick = () => afterEdit(() => {
    const next = book.snapshot();
    if (next.branches.length <= 1) return;
    removeBranch(next);
    restore(() => book.commit(next), 'Branch deleted · Undo to restore');
  });
  button('undo').onclick = () => restore(book.undo, 'Undone');
  button('redo').onclick = () => restore(book.redo, 'Redone');
  button('use-live').onclick = () => {
    const row = active(fromLive());
    row.name = STATE_LABELS[row.experiment.recipe.state] + ' mix';
    choose(row, 'mixer');
  };
  const size = el<HTMLSelectElement>('studio-size');
  size.onchange = () => {
    el('modes').closest('main')!.dataset.size = size.value;
    window.dispatchEvent(new Event('resize'));
  };

  const dialog = el<HTMLDialogElement>('studio-dialog');
  function present(examples: boolean) {
    el('studio-title').textContent = examples ? 'Example experiments' : 'Using the simulator';
    const content = el('studio-content');
    content.replaceChildren();
    if (examples) {
      const cards = document.createElement('div');
      cards.className = 'studio-gallery';
      for (const id of Object.keys(gallery) as Demo[]) {
        const [stage, title, description] = gallery[id];
        const card = document.createElement('button');
        card.id = 'example-' + id;
        card.innerHTML = `<small>${stage}</small><strong>${title}</strong><span>${description}</span>`;
        card.onclick = () => {
          const row = demo(id);
          dialog.close();
          choose(row, id === 'score' ? 'mixer' : id === 'spindle' ? 'inspect' : stage === 'Compare' ? 'compare' : 'lab');
        };
        cards.append(card);
      }
      content.append(cards);
      const note = document.createElement('p');
      note.textContent = 'Examples replace the active branch. Undo restores its previous settings.';
      content.append(note);
    } else content.innerHTML = help;
    dialog.showModal();
  }
  button('gallery').onclick = () => present(true);
  button('help').onclick = () => present(false);
  button('close').onclick = () => dialog.close();
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || dialog.open ||
        (event.target instanceof HTMLInputElement && !['range', 'checkbox'].includes(event.target.type)) ||
        event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return;
    const key = event.key.toLowerCase();
    const mod = event.ctrlKey || event.metaKey;
    const stage = modes[Number(key) - 1];
    if (event.altKey && stage) show(stage);
    else if (mod && key === 's') button('save').click();
    else if (mod && key === 'z') button(event.shiftKey ? 'redo' : 'undo').click();
    else if (mod && key === 'y') button('redo').click();
    else if (key === '?') present(false);
    else return;
    event.preventDefault();
  });
  for (const key of modes) el('mode-' + key).onclick = () => show(key);
  el('mx-process').onclick = () => show('lab');
  el('lab-compare').onclick = () => show('compare');
  el('studio-edition').textContent = 'Synthetic EEG · v' + pkg.version;
  const hash = location.hash.slice(1);
  show(modes.find(key => key === hash) ?? 'live', true);
  return {
    useFixed(recipe: Recipe) {
      const row = active(start(recipe));
      row.name = STATE_LABELS[recipe.state] + ' · Fixed';
      choose(row, 'mixer');
      status('Matched the fixed recording.');
    },
  };
}
