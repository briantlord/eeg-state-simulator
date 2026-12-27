#!/usr/bin/env node
/** @lit-ok-file: CLI batch size, seed and storage defaults; no physiological constants. */
import { resolve } from 'node:path';
import { defaultStates, planBatch, runBatch, type BatchConfig, type BatchLimits } from '../src/io/batch.ts';
import { spectralNotice, spectralOption } from '../src/io/epoch_dir.ts';

const HELP = `Local synthetic dataset generator (no network services required).
  npm run batch -- --out prep/out/datasets/pilot --records 6 --epochs 2 --workers 2 --max-gib 1
  Add --dry-run to estimate without writing, --resume to continue, or --verify to check all hashes.

Required: --out PATH --records N
Options: --epochs 1..20 (default 10), --seed uint32 (default 20260728),
         --states wake_eo,wake_ec,n1,n2,n3,rem (default all),
         --profile released|isolated (default released), --workers 1..32 (default 1),
         --spectral-model reference|hmc-v3|hmc-v4|regional-v5|traveling-v6|adaptive-v7|individual-v8 (default reference, wake always uses reference),
         --participant-seed uint32 (regional-v5, traveling-v6, adaptive-v7 or individual-v8 only, applies to N3 across the entire batch,
           omit for the standard prototype),
         --max-gib N (default 10), --min-free-gib N (default 2).
Each record is continuous; records are independent and are never joined into a hypnogram.
No CSV copies. Existing epochs remain compatible with prep.epochio.
Interrupted partials are retained; a hard crash can leave .batch.lock. See docs/Batch-Generation.md.`;

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || (args.length === 1 && args[0] === '--help')) { console.log(HELP); return; }
  const values: Record<string, string> = {};
  const flags = new Set(['dry-run', 'resume', 'verify']);
  const known = new Set(['out', 'records', 'epochs', 'seed', 'states', 'profile', 'spectral-model', 'participant-seed',
    'workers', 'max-gib', 'min-free-gib', ...flags]);
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!.slice(2);
    if (!args[i]!.startsWith('--') || !known.has(key) || values[key] !== undefined) throw new Error('Unknown or duplicate batch argument; use --help');
    if (flags.has(key)) values[key] = 'true';
    else {
      const value = args[++i];
      if (!value?.trim() || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
      if (['records', 'epochs', 'workers', 'seed'].includes(key) && !/^\d+$/.test(value)) {
        throw new Error(`--${key} must be an unsigned integer`);
      }
      if (['max-gib', 'min-free-gib'].includes(key) && !/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
        throw new Error(`--${key} must be a nonnegative decimal number`);
      }
      values[key] = value;
    }
  }
  if (!values['out'] || !values['records']) throw new Error('--out and --records are required');
  if ([...flags].filter(f => values[f]).length > 1) throw new Error('Choose only one of --dry-run, --resume, --verify');
  const config: BatchConfig = {
    records: Number(values['records']), epochs: Number(values['epochs'] ?? 10), seed: Number(values['seed'] ?? 20260728),
    states: values['states'] ? values['states'].split(',') as BatchConfig['states'] : defaultStates(),
    profile: (values['profile'] ?? 'released') as BatchConfig['profile'],
    ...spectralOption(values['spectral-model'], values['participant-seed']),
  };
  const limits: BatchLimits = { workers: Number(values['workers'] ?? 1), maxGiB: Number(values['max-gib'] ?? 10), minFreeGiB: Number(values['min-free-gib'] ?? 2) };
  const plan = planBatch(config, limits);
  const notice = spectralNotice(config.spectralModel, config.states.slice(0, config.records));
  if (notice) console.warn(notice);
  if (values['dry-run']) { console.log(JSON.stringify(plan, null, 2)); return; }
  await runBatch(resolve(values['out']), config, limits, values['verify'] ? 'verify' : values['resume'] ? 'resume' : 'new');
}
try { await main(); } catch (error) {
  console.error(error instanceof Error ? error.message : 'Batch failed');
  process.exitCode = 1;
}
