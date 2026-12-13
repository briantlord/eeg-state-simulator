# EEG State Simulator 0.12.0 — Phase 1 validation

13 December 2026 | Released profile `physiology-v1` | Epoch and physiology schema 9 | Event schema 3

**All ten checks with acceptance criteria passed.** Four additional positive arms report
measurements without a pass threshold. The [scientific report](gates.json) includes every
arm, tool version, threshold and per-seed result. Earlier [0.11.1 results](../0.11.1/README.md)
remain separate. Exact reproduction requires the generator version, seed, state, requested
duration, options and runtime. Some waveforms changed in this release.

## Signal checks

The [signal probes](phase1-probes.mjs) produce [these measurements](measurements.json).
The baseline used the pre-change 0.11.1 workspace with the same probe inputs. Units are
microvolts for voltage and squared microvolts for mean square.

| Check | 0.11.1 | 0.12.0 |
| --- | --- | --- |
| Unshaped tail of a 10 Hz tone at 30, 90, 120, 300 and 600 s | 14, 26, 56, 44 and 88 s | 0 s for each duration |
| Default filtered N3 scroll join, linked mastoids, seed 20260728, maximum / RMS adjacent difference | 34.595 / 15.215 µV | 2.003 / 1.185 µV |
| N2 ECG, seed 339, maximum second-half difference between two 90 s chunks and one 180 s run | 28.967 µV | 0 µV |
| N3 first cortical infra-slow mode, 30 s, reported band powers | 31.767 and 13.886 before weighting | 15.883 and 6.943 after weighting |
| N3 infra-slow gain targets | Delta only | Seven delta modes and five theta modes |

The new band powers plus the −6.262 cross term give 16.564 µV², or 4.070 µV RMS.
The [cardiac replay](cardiac.json) also found zero maximum split error across six states
and 20 seeds each, with 1,200 s records split at 43% of their length. That broader check
also passed before the repair. The targeted seed 339 test caught the boundary defect.
These checks concern
numerical continuity. They do not establish the realism of heart rate distributions.

## What the display can support

The remaining voltage step at a scroll join is an adjacent-sample difference. In a separate
test the filtered previous and current segments matched the corresponding samples from a
single pass over all three available segments, including look-ahead, on every channel.
The scroll still stitches generated segments. Use one continuous export for analysis.

At 256 Hz the default fourth-order 0.005–100 Hz zero-phase chain requires 574.58 s of
context on each side under the pole-decay criterion. For a 0.008 Hz test signal the ideal
amplitude gain is 0.97725. The RMS ratios measured over an isolated 90 s interval are
0.42118 for sine and 0.34404 for cosine. With the required context on both sides and only
the middle 90 s measured, the ratios are 0.97685 and 0.97652. The scroll explicitly labels
insufficient context and hides unsupported low-frequency measurements.

The separate full-band comparison uses a fixed 0.1 Hz high-pass and the same 0.8 Hz low-pass
on both arms. Excluding 28.73 s from each end leaves 62.54, 242.54 and 542.54 s in the
120, 300 and 600 s views. The shortest interval has nominal frequency spacing of 0.016 Hz
and cannot resolve the 0.008 Hz lower edge.

## Interpretation of the scientific checks

| Arm | Observation | Interpretation |
| --- | --- | --- |
| G1a / G1b | The isolated 1 and 8 Hz N3 sources gave median fitted knees of 0.96 and 7.90 Hz. The complete N3 mixture gave 0.95 Hz. | The single fit describes the mixture. Both positive arms remain descriptive. |
| G2 | Five repeat pairs were identical and the five distinct seeds differed. | The deterministic check caps its six-seed request at five. |
| G3 | Median all-event spindle F1 at Cz was 0.549. Matches included 16/52 fast and 90/222 slow injections. | External detector recovery is descriptive. No cutoff was added. |
| G4 | The enlarged positive control detected the intended frequency in 12/12 pairs. No off-frequency comparison met both failure criteria. | The null tests increases and decreases with a two-sided sign test and a median absolute depth difference above 0.048. Complex phase changes are reported separately. |
| G5 | 16/36 N3 epochs met the C3-A2 proxy, alongside 0/36 N2 and 1/36 attenuated N3. | The positive result is descriptive. The calibration seed was excluded. |
| G6 | All four structural maxima passed. Posterior/frontal alpha ratios were 2.30 for absolute leading-mode weights and 6.78 for independent equal-variance mode power. | These ratios describe projection templates. They do not establish scalp covariance in people. |

The stored calibration replayed at **3.4836158752441406 dB** and 20.3385% occupancy
on its named 30 s fixture. That fixture holds infra-slow gain neutral. Its score depends
on record duration and is distinct from the held-out synthetic G5 result.

See the [isolated coupling probe](isolated-coupling.json) and [released-strength pairs](released-coupling.json).
In N2, median estimated exponent coupling at Fz was 0.17259 with exponent modulation
enabled and 0.17779 with it disabled. Only one of six seeds increased. Other respiratory
mechanisms remain active, so the observed magnitude alone cannot identify the mechanism.

## Development comparison

The [replay](development-replay.json) uses six new synthetic realizations per state
with the frozen seeds and archived HMC development statistics. Each record lasts 300 s.
The summary compares median robust amplitude and median band power relative to 0.5–30 Hz
in the four prespecified derivations. Each cell lists **simulator / HMC**.

| State | Robust amplitude, µV | Relative delta | Relative theta |
| --- | ---: | ---: | ---: |
| Wake, eyes closed | 10.33 / 12.37 | 19.0% / 87.5% | 14.5% / 3.1% |
| N1 | 11.71 / 11.62 | 13.5% / 81.4% | 49.3% / 6.2% |
| N2 | 13.01 / 13.75 | 48.9% / 75.6% | 38.9% / 10.3% |
| N3 | 26.70 / 20.94 | 87.3% / 83.6% | 9.0% / 8.6% |
| REM | 13.48 / 10.42 | 9.8% / 74.1% | 37.6% / 10.8% |

The [archived development analysis](../0.11.0/README.md) covers 19 clinical nights.
Eligibility varies by stage. HMC wake labels do not specify eye closure. Recording artifacts,
population and channel selection can change the observed power distribution. These values
are diagnostic comparisons. No model parameters were fitted, and the five reserved nights
were excluded. Two independent replays produced byte-identical reports.

## Software and reproduction

Windows, Node 25.5.0, Python 3.11.9. Registry fixed point, projection fixed point, literal
checks, TypeScript, production build, 142 Node tests, 92 Python tests, four browser tests
and all scientific arms completed. The local forward-model rebuild reproduced all 94 entries
across 21 channels. Calibration and privacy checks passed.

The nine verification steps ran individually. Browser tests used installed Chrome and a
separately managed Vite server because the default Edge launch failed in this environment.
During stress testing, Windows denied directory renames under a watched temporary tree.
Staging directories now bypass the development watcher, and publication briefly retries
Windows sharing errors. Ten consecutive exports succeeded under the watcher. The final
scientific run used a separate temporary directory outside the served project.
No clean Linux run or extended exploratory G4 amplitude sweep was performed.

Run from the project root after [environment setup](../../../README.md).
The following commands write fresh results under `prep/out` or print them to stdout.

```sh
npm run verify
npm run calibration:check
python -m prep.runner --tier all --seeds 6
node --experimental-strip-types --no-warnings docs/validation/0.12.0/phase1-probes.mjs
node --experimental-strip-types --no-warnings prep/reference/r2_cardiac_controller.mts --duration 1200 --seeds 20
node --experimental-strip-types --no-warnings prep/reference/r3_eeg_coupling.mts --duration 180 --seeds 3
node --experimental-strip-types --no-warnings prep/reference/released_coupling.mts
python docs/validation/0.12.0/replay.py
```

For the input data, attribution and limitations see [data terms](../../../LICENSE-DATA.md).
Use the [migration contract](../../Scoring-Contract.md) and [batch guide](../../Batch-Generation.md)
when working with earlier exports. Keep the original software revision for resuming old batches.
