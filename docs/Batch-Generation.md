# Large local synthetic datasets

`npm run batch` drives the headless generator in separate Node processes. No browser, Python,
network service, or reference recordings are needed. It scales the number of independent
records while limiting record duration and concurrent workers. It does not turn the simulator
into a physiological population model: all seeds use the same template anatomy and the model's
existing realism limitations still apply.

## Plan, generate, resume

Run from the repository root. Start with a pilot:

```sh
npm run batch -- --out prep/out/datasets/pilot --records 6 --epochs 2 --workers 2 --max-gib 1 --dry-run
npm run batch -- --out prep/out/datasets/pilot --records 6 --epochs 2 --workers 2 --max-gib 1
```

This generates six independent 60-second records, one per state. Each contains two contiguous
30-second epochs. It writes about 15 MiB of binary signals plus truth and metadata. The dry run
prints raw signal size, a conservative disk reservation, estimated worker RAM, total simulated
hours, and the seed range. It creates no files and does not generate signals.

For a much larger run, first check the plan:

```sh
npm run batch -- --out prep/out/datasets/large --records 10000 --epochs 10 --workers 4 --max-gib 400 --min-free-gib 10 --dry-run
```

This represents approximately 833 simulated hours and 120 GiB of raw EEG, spread across 10,000
five-minute records. Remove `--dry-run` to generate. Actual wall time depends on hardware and
storage; benchmark a pilot on the intended drive. For large jobs, point `--out` at a dedicated
local data drive outside cloud-synchronized folders. Paths are resolved from the current working
directory. `prep/out/` is Git-ignored but may still be synchronized by OneDrive.

Repeat the same command with `--resume` after interruption. Resume hashes every completed
record, retains it unchanged, and generates missing records. Change worker count or storage
limits freely, but keep the data recipe unchanged. To extend a dataset, create a second output
directory with a non-overlapping seed range rather than changing its record count.

Use `--verify` in place of `--resume` to verify that every expected record is complete and its
file hashes and export metadata agree. This verifies integrity, not physiological realism.

### Reading older datasets

Starting with 0.18.1, each record has a `checksums.json` inventory that is also
covered by the batch receipt. Use the original version, platform, Node runtime
and recipe for batch verification and resume. A new version needs a new
output directory. Python still reads older supported batches after verifying
the original batch receipts. For old standalone exports that lack an inventory,
the reader can detect changes only after its first validated read.

## Controls and reproducibility

| Option | Meaning |
| --- | --- |
| `--out`, `--records` | Required destination and finite record count. New runs refuse existing directories. |
| `--epochs` | 1–20 contiguous 30-second epochs per record; default 10. Memory depends on this length. |
| `--seed` | Initial unsigned 32-bit seed; default 20260728. Record `i` uses `seed + i`; wraparound is rejected. |
| `--states` | Comma-separated state IDs, default all six. Assignment cycles through this list. |
| `--profile` | `released` (default) or `isolated`, using the existing exporter's profile definitions. |
| `--spectral-model` | `reference` (default), `hmc-v3`, `hmc-v4`, `regional-v5`, `traveling-v6`, `adaptive-v7` or `individual-v8`. All experimental models share the N1, N2 and REM fit. Wake stays on Reference. |
| `--participant-seed` | Optional integer from 0 to 4294967295 with `regional-v5`, `traveling-v6`, `adaptive-v7` or `individual-v8`. Applies one participant to the batch. Omit for the prototype. Individual v8 keeps its fixed regional offsets. It affects the signal only in N3. |
| `--workers` | Concurrent exporter processes, 1–32; default 1. Each exits after one record, releasing its memory. |
| `--max-gib` | Conservative dataset admission budget; default 10 GiB. An over-budget plan is refused. |
| `--min-free-gib` | Disk space to leave available; default 2 GiB. Checked before launching each record. |
| `--dry-run`, `--resume`, `--verify` | Mutually exclusive operating modes. With none, create and generate a new dataset. |

Completed records are independent of worker scheduling. Recipe identity includes the model
(registry, projection, electrode montage and implementation),
calibration and exporter source hashes, Node version, operating system, architecture, and all
generation arguments. Resume fails if those change. Keep the original checkout/runtime to
resume an older run. Source identity is checked again before publishing each generated record.
No machine username, absolute output path or private Git email is stored in dataset metadata.

Records are independent realizations, with run-relative event times. Do not concatenate record
boundaries as though they were continuous physiology. There are no automated hypnograms or
state transitions. Seeds are not independent human anatomies. When constructing train/test
sets, keep all epochs from one record together to avoid splitting adjacent signal across sets.

## Files and reading

```text
dataset.json                 immutable recipe and reproduction fingerprints
progress.json                last progress snapshot; completion receipts are authoritative
record_0000000000/
  complete.json              seed, state, recipe identity, per-file SHA-256 and sizes
  manifest.json
  events.json
  physiology.json
  epoch_00000/signal.f64
  epoch_00000/sidecar.json
  ...
record_0000000001/ ...
```

Signals remain channel-major little-endian float64 in microvolts, 21 channels at 256 Hz.
Version 0.18.0 retains event schema 3 and epoch/physiology schema 9. EEG is exported before display
filtering/referencing; auxiliary respiration/ECG waveforms are still represented by their truth
metadata rather than additional signal channels. Bulk runs omit CSV. The standalone exporter
still writes CSV by default; add `--csv false` to omit it there too.

The chosen spectral model participates in the batch recipe. Supply the same option to
`--verify` and `--resume`, including any participant seed. The manifest records the request.
Only the affected sleep records carry `truth.spectralModel` in their epoch sidecars.
In N3, HMC v4, Regional v5, Traveling v6, Adaptive v7 and Individual v8 also carry `truth.slowWaveModel`. Their event schedule differs from v3.
All four regional variants include `truth.regionalModel` in N3. Traveling v6 adds
`truth.travelingModel` for its continuous sources. Adaptive v7 carries that base
recipe plus `truth.adaptiveModel` with the effective overrides and realized sigma gain.
Individual v8 inherits these settings with the v7 sigma gain held at one.
Its `truth.individualModel` includes the frozen recipe and realized `frontalGain`
and `posteriorGain`. Use `--spectral-model individual-v8 --participant-seed 78501`
for a repeatable profile. Seed zero is a valid profile and differs from omission.
To simulate multiple people, use separate
batch directories and hold each participant seed fixed as the recording seed changes.
Use separate output directories and matched seeds, states, durations and profiles to compare
models. Assign all versions of each seed to the same train or test split.
For participant generalization, also keep each participant in one partition. Use disjoint
recording seeds across partitions to avoid reusing the same random realization.
Use unique recording seeds for every participant and night when estimating repeatability.
See [the paired-night comparison](validation/0.18.0/README.md) for an example.

Use the dataset reader to enforce the recipe, expected record inventory and SHA-256 receipts.
It checks each record before yielding it. Iterate through the entire dataset to verify every
receipt, or run the batch CLI with `--verify` before starting an analysis.

```python
from pathlib import Path
import numpy as np
from prep.epochio import iter_batch

dataset = Path('prep/out/datasets/pilot')
for run in iter_batch(dataset):
    for epoch in run.epochs():
        assert np.isfinite(epoch.signal).all()
        # Analyze epoch.signal (channels × samples) and epoch.truth here.
```

For repeated analysis, use the in-memory option. The iterator verifies one
record at a time and keeps the same checks on dataset identity and receipts.
Epoch slices share the continuous, read-only EEG buffer.

```python
from prep.epochio import iter_batch

for recording in iter_batch(dataset, materialize=True):
    data, labels = recording.concatenated()
    print(recording.seed, data.shape, recording.digests["continuous"]["sha256"])
```

A 300 s record uses about 12.3 MiB for 21 leads at 256 Hz in float64.
Assembling a snapshot briefly needs about twice the signal size. Release
references to past records and their views to keep memory bounded. Use the
default reader when you want subsequent reads to detect source changes.
For the two-epoch pilot, run `python -m prep.research inspect prep/out/datasets/pilot --batch`.
The [measurement command](validation/research-v1/README.md) requires ten epochs
per record. The CLI collects the small per-record results into one JSON report.

For direct memory mapping of a single epoch, read its sidecar's `shape` and use
`np.memmap(path, dtype='<f8', mode='r', shape=shape)`. This avoids loading an entire dataset.

## Failure and resource boundaries

Records are generated under unique `.partial-*` directories, validated, checksummed and then
renamed into place on the same filesystem. A record without its verified completion receipt is
never accepted as complete. Corrupted completed records cause an error and are preserved for
inspection. Interrupted partial directories are also retained and counted against the budget;
resume starts a fresh attempt for a missing record.

Ctrl+C stops workers; completed records remain. A power loss or forced process termination can
leave `.batch.lock`. Confirm the PID recorded there and any exporter children have stopped,
then remove only that lock file before resuming. Never remove a live batch's lock. Only one
orchestrator may own a dataset directory.
An abrupt failure during a progress-file write can also leave a `progress.json.tmp-*` file;
inspect and move it outside the dataset before resuming if reported as an unexpected file.

RAM estimates and disk reservations are conservative admission checks, not OS-enforced quotas.
Other applications, filesystem overhead, or unexpectedly large metadata can still exhaust
resources; a failed record stays partial. Reduce worker count or epochs when RAM is constrained.
Resume and verification re-read all completed data for integrity, which can take substantial
time for a large corpus. A generation run is finite and runs only while its local process is
active; these commands do not install an unattended service or schedule future generation.
