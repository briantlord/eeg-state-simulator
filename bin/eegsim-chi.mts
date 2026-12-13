#!/usr/bin/env node
/**
 * Run the SHIPPED coupling estimator over an exported epoch directory (DECISIONS D7).
 *
 *   node --experimental-strip-types bin/eegsim-chi.mts \
 *        --run prep/out/g4/s90000 --channel Fz --reference linked-mastoid \
 *        --freqs 0.1,0.15,0.25,0.35
 *
 * Emits JSON: the modulation depth of chi-hat(t) at each requested frequency.
 *
 * WHY THIS EXISTS RATHER THAN A PYTHON MIRROR. G5 reimplements `aasm.ts` in Python and says
 * so, which is defensible there: the AASM rule is external, published, and short, so two
 * implementations agreeing is worth something. G4 is the opposite case. It is class C — the
 * estimator IS the thing under test — and its stated purpose is to check that the filter
 * demonstration measures coupling rather than leakage. The demonstration uses
 * `chiOverTime`/`modulationDepth`. A Python mirror that silently drifted from those would
 * leave the gate green while covering nothing, which is the specific failure the harness spec
 * warns about when it says a stated check that does not exist is worse than none.
 *
 * So the boundary stays where D7 put it — the harness reads an exported epoch directory — and
 * the estimator on the far side of it is the shipped one. `/prep` does statistics only.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chiOverTime, modulationLine } from '../src/analysis/coupling.ts';
import { readVerifiedSignals, type RunManifest } from '../src/io/epoch_dir.ts';
import { applyReference, REFERENCE_LABEL, type ReferenceMode } from '../src/analysis/referencing.ts';

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    out[a.slice(2)] = next !== undefined && !next.startsWith('--') ? (i++, next) : 'true';
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const runDir = resolve(args['run'] ?? '');
const manifest = JSON.parse(readFileSync(join(runDir, 'manifest.json'), 'utf8')) as RunManifest;
// The exporter slices one continuous synthesis. Read each verified buffer directly
// into its position, preserving cross-epoch continuity without reopening files.
const channels = readVerifiedSignals(runDir, manifest);
const total = channels[0]!.length;
const mode = (args['reference'] ?? 'linked-mastoid') as ReferenceMode;
if (!Object.hasOwn(REFERENCE_LABEL, mode)) throw new Error('Unknown reference mode');
const ref = applyReference(channels, mode);
const label = args['channel'] ?? 'Fz';
const idx = ref.labels.indexOf(label);
if (idx < 0) throw new Error(`no channel '${label}' after referencing; have ${ref.labels.join(',')}`);

const { chi, fsEst } = chiOverTime(ref.channels[idx]!, manifest.fs);
const freqs = (args['freqs'] ?? '0.1,0.25').split(',').map(Number);
const lines = Object.fromEntries(freqs.map((f) => {
  const line = modulationLine(chi, fsEst, f);
  if (!(f > 0 && f < fsEst / 2) || !Number.isFinite(line.depth)) {
    throw new Error(`Invalid or unsupported chi modulation frequency: ${f}`);
  }
  return [String(f), line];
}));

process.stdout.write(
  JSON.stringify({
    run: runDir,
    channel: label,
    reference: mode,
    fs: manifest.fs,
    samples: total,
    durationS: total / manifest.fs,
    chiSamples: chi.length,
    fsEst,
    depths: Object.fromEntries(Object.entries(lines).map(([f, line]) => [f, line.depth])),
    lines,
  }),
);
