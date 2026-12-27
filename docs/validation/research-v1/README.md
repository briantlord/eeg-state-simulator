# Phase 11 | Python analysis and offline replay

13 December 2026. The Python research report format now has its own version,
`eeg-research-v1`. The browser remains at 0.20.0 and the generator at 0.18.1.
Existing exports, historical results and the Reference scoring baseline are unchanged.

## What reproduced

All **400 synthetic five-minute recordings** from the three paired-night archives
matched their original channel-major SHA-256 values. The eight endpoints for
every recording also matched exactly after canonical JSON serialization.
That covers 3,200 scalar values. No data were fitted or added to the cohorts.

| Original release | Synthetic conditions | Records | Matching signals | Matching sets of endpoints |
| --- | --- | ---: | ---: | ---: |
| [0.16.0](../0.16.0/repeat-synthetic.json) | Regional v5, Traveling v6, neutral v6 | 120 | 120 | 120 |
| [0.17.0](../0.17.0/repeat-synthetic.json) | Traveling v6, Adaptive v7, neutral v7 | 120 | 120 | 120 |
| [0.18.0](../0.18.0/repeat-synthetic.json) | Adaptive v7, Individual v8 | 160 | 160 | 160 |

The [replay record](archive.json) also covers all eight simulated group summaries
and the primary and contiguous [human summaries](../0.16.0/repeat-human.json).
The human replay rebuilt eligibility, exclusions and paired statistics from
saved night-level measurements. Each selection included 18 of the same 20
screened participants. It did not reopen human EEG, reselect sleep epochs or
provide independent confirmation. In particular, the earlier concern about
Individual v8 frontal stability remains.

## Run an analysis

Use the project root and the pinned Python environment from the
[setup instructions](../../../README.md#development-and-verification).
Commands print JSON by default. `--out` creates a new file and refuses to
overwrite an existing one. Keep output files outside the verified input directory.

```sh
python -m prep.research inspect prep/out/run_n3
python -m prep.research measure prep/out/run_n3 --out prep/out/n3-result.json
python -m prep.research verify prep/out/run_n3 prep/out/n3-result.json
```

Use `--batch` on a dataset directory to verify receipts and process records
in index order. The CLI retains each small result and releases earlier signals.
The Python iterator lets a large study write results incrementally.

For the Phase 10 example, extract the original files and give both paths.

```sh
python -m prep.research measure report.json --fixed-raw raw.f64 --out measured.json
python -m prep.research verify report.json measured.json --fixed-raw raw.f64
```

The [example result](fixed.json) uses the unfiltered 21-channel recording.
The reader checks the declared layout, recipe consistency, release settings and
raw checksum. A matching checksum cannot authenticate the recipe or verify
the separate A/B filter estimates. The example is eyes-closed wakefulness.
Its band powers illustrate the interface and carry no claim about deep sleep.

`inspect` accepts any supported duration. `measure` requires the full 300 s
at 256 Hz. It constructs the two bipolar leads from the original electrodes,
resamples each 30 s block independently to 100 Hz, then calculates median
frontal and posterior delta, sigma and total power plus two front-to-back
contrasts. See the [frozen protocol](../../../prep/fixtures/repeat_nights_v1.json)
for the exact derivations, spectra and paired bootstrap. Shorter and longer
inputs fail explicitly. One recording alone cannot estimate repeatability.

## Reuse one recording

```python
from prep.epochio import load_recording
from prep.research import analyze

recording = load_recording("prep/out/run_n3")
signal, labels = recording.concatenated()
first = recording.epoch(0).signal
result = analyze(recording)
```

The array is read-only and the epochs share its storage. These calls work
after the source is moved. The snapshot records the bytes validated when
it opened. Use the existing `load_run` when later file changes must be
detected or memory is tight. Loading a 300 s snapshot temporarily takes about
twice its 12.3 MiB signal size plus metadata. The same option is available
through `generate(..., materialize=True)` and `iter_batch(..., materialize=True)`.

| Signal layout | Byte order from outermost to innermost | Historical use |
| --- | --- | --- |
| `eeg-f64le-channel-sample-v1` | channel, continuous sample | Browser raw EEG and paired-night signals |
| `eeg-f64le-epoch-channel-sample-v1` | epoch, channel, sample within epoch | Legacy Run.digest(), G2 and earlier epoch-based comparisons |

Both hashes cover only little-endian float64 samples in microvolts. They may
coincide for a single epoch. Preserve the labels, shapes and layout names.
The browser reader divides the original continuous samples into virtual 30 s
epochs for the second hash. Neither layout changes the waveform.

The [measurement definition](../../../prep/fixtures/repeat_measurement_v1.json)
pins executable syntax for the four calculation functions plus their settings.
Comments and unrelated job code are excluded. A changed estimator requires a new
version. Reports store the numerical library versions and separate digests for
the samples, definition, metrics and complete record. `verify` recomputes the
report from the source and compares canonical JSON exactly. A numerical library
change can invalidate this strict check. Archive replay permits absolute or
relative floating-point error up to 1e-10 while checking counts, labels, nulls
and waveform hashes exactly. The saved run matched even under the stricter
canonical result comparison.

## Reproduce the checks

```sh
python -m prep.research replay
python -m prep.research replay --waveforms first
python -m prep.research replay --waveforms all --workers 6
python docs/validation/research-v1/benchmark.py --work prep/out/reader-benchmark
python docs/validation/research-v1/workflow_audit.py
```

The first command checks four pinned archives and recomputes summaries
without Node, human EEG, network access or new synthesis. The next two also
require the local Node exporter. They regenerate one signal per arm or all
400 in disposable directories. Neutral arms omit the participant trait while
retaining the original pairing IDs. Worker count defaults to one. For the
workflow audit, keep the system temporary directory outside the project and
use one BLAS thread. Its optional `--baseline` accepts a trusted earlier checkout.

| Measured workload | File-backed | Snapshot |
| --- | ---: | ---: |
| Signal reads, one 300 s Individual v8 run | 31 | 10 |
| All verified file reads | 154 | 24 |
| Bytes returned by those reads | 44,570,604 | 13,426,917 |
| Median time for the reader workload | 179.6 ms | 66.6 ms |
| Signal reads across six sampled workflows | 200 | 77 |

The [reader benchmark](benchmark.json) used one warm-up per reader and six
alternating pairs. It includes verification, concatenation, first-epoch truth,
both signal hashes, events and physiology. Synthesis and result comparisons
are excluded. OS caching was allowed. Timings are local to this machine.
The [workflow audit](workflows.json) covered 77 epochs, eight complete archived
rows from v4 through v8 and one two-arm N2 spectral comparison. All selected
outputs matched the pre-migration checkout. These samples do not cover every
historical study panel.

The [six-seed harness](gates.json) matched [Phase 10](../0.20.0/gates.json)
except for creation time, job ID and durations. Ten arms passed. Positive
G1a, G1b, G3 and G5 remain descriptive. The archived Traveling, Adaptive and
Individual comparison reports passed their original independent replay checks.
Windows verification passed 439 Python tests, 222 Node tests, 22 Chrome tests,
TypeScript, the production build, literal checks, calibration, the 299-row
registry and all 94 projection entries. The local environment used Python
3.11.9, Node 25.5.0 and Chrome 159.
A clean Linux run remains outstanding.
