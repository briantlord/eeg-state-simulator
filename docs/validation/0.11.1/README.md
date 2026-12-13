# EEG simulator 0.11.1 — spindle and respiratory corrections

13 December 2026 · Baseline `1c226a2` · Released profile `physiology-v1`

**Use 0.549 as the median F1 for all injected spindles in this fixture.** The earlier
0.569 score excluded every fast spindle. For respiratory amplitude, recompute estimates
from the signal and phase arrays. The error depends on phase coverage, so subtracting
a fixed percentage from earlier measurements will give incorrect results.

The [measurements](measurements.json) include the G3 results by seed, paired controls,
signal hashes and software versions. The [schema and scoring contract](../../Scoring-Contract.md)
explains replay and migration. The [previous evidence](../0.11.0/README.md) remains intact.

## Which spindles reached the detector?

YASA 0.7.0 analyzed the same six continuous 600 s N2 traces at Cz, seeds 1000–1005.
The old selector looked for Cz in a list derived from each patch's leading template.
The fast-spindle template weight there was 0.24536, below the display cutoff of 0.25.

| Inclusion rule | Slow | Fast | YASA detections | Matches | Median F1 per seed |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0.11.0 template list | 222 | 0 | 106 | 92 | 0.5694 |
| 0.11.1 all injections with observed samples | 222 | 52 | 106 | 106 | 0.5492 |

In the corrected comparison, **90/222 slow spindles (40.5%)** and **16/52 fast spindles
(30.8%)** matched. The two populations compete for the same detections. The net gain of 14
matches includes two fewer slow matches. Each detection can match only once, and the overlap
must exceed 20% of the injection's observed duration. One spindle was clipped at the run end.
Pooled counts and the median of six F1 scores summarize different quantities.

With all graphoelements suppressed, the detector returned zero spindles in all six records
(paired sign test, one-sided p = 0.015625). This control removes K-complexes too. It establishes
a difference between the two mixtures. It cannot isolate spindle morphology or establish human
scorer agreement. G3 recovery remains descriptive.

**Matched events had higher median isolated peak-to-peak voltage at Cz in every seed.**
The median of the six within-seed medians was 45.8 µV for matches and 34.4 µV for misses.
These are isolated contributions before reference changes or detector filtering. They help
explain why recoverability at a single electrode varies with projection.

## What happens when the signal has no respiratory modulation?

Each test paired natural respiratory phase with a 300 s unit sine at 10 Hz sampled at 256 Hz,
seed 20260728. Both builds used the same 8–12 Hz filter and running RMS. A separate test used
a constant 1 µV input. The new joint fit removes the constant component from the phase estimate.

| Phase source | Old apparent depth | Corrected depth | Old DC response | Corrected DC response |
| --- | ---: | ---: | ---: | ---: |
| Wake, eyes closed | 35.71% | 0.0375% | 0.3575 µV | 0 µV |
| N2 | 33.38% | 0.0446% | 0.3341 µV | 0 µV |
| N3 | 35.08% | 0.0354% | 0.3507 µV | 0 µV |

Known-depth and phase controls also pass with unequal breathing times. Across 18 paired
180 s R3 records, the largest change in recovered periodic depth at Pz was 0.000788
(0.079 percentage points). Paired subtraction already canceled much of the bias.

The released exponent probe already estimated an intercept. Its 18 pairs agreed with the
archive to within 3 × 10⁻¹⁵ in depth. In N2 the median estimated depth was 0.17259 with
exponent modulation enabled and 0.17779 with it disabled. Only one of six pairs increased.
Other respiratory mechanisms remain active, so the readout cannot identify the cause on its own.

## Verification and reproduction

The six state checks used seed 1000, 90 s per state except 600 s in N2. SHA-256 over the 21
channel arrays was identical across builds for each test. All six G3 records also matched
the original build byte for byte after concatenating the exported epochs. Replaying serialized events in N2
and N3 reconstructed every full-minus-suppressed sample to within 10⁻¹⁰ µV. The calibration
remains 3.4836158752441406 dB with fixture occupancy 0.20338541666666668.

On Windows, 119 Node tests, 59 Python tests and three Chrome browser tests passed. The browser
run used a local Vite server and Chrome in place of the default Edge launcher. Registry and
cached projection checks, numeric-literal lint, type checking, calibration replay and the
production build passed. In the full validation run, all ten arms with acceptance criteria
passed. The positive G1a, G1b, G3 and G5 arms remain descriptive. The previous human-recording
cohorts were left unchanged.

Run from the repository root with the project Python environment active. The test suite
contains the steady-carrier and event-replay controls. The final three commands regenerate
the scientific measurements in `prep/out`.

```sh
node --experimental-strip-types --no-warnings --test test/event-truth.test.ts test/phase-harmonic.test.ts
python -m pytest prep/test_g3_spindles.py prep/test_epochio.py -q
python -m prep.runner --tier all --seeds 6
node --experimental-strip-types --no-warnings prep/reference/r3_eeg_coupling.mts --duration 180 --seeds 3
node --experimental-strip-types --no-warnings prep/reference/released_coupling.mts
```
