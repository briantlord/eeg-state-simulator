# Scientific checks for EEG Simulator 1.1.0

**Keep a branch with no exclusions.** Removing the first independent
component reduced error in 166 of 234 cases with added artifacts. It
increased error in all 18 clean controls and all three N3 blink-only
recordings. Check residual interference and neural change together
before accepting an edit.

## Reproduce the checks

From the project root, run the following command.

```sh
node --experimental-strip-types --no-warnings docs/validation/release-v1/verify-science.mts --out prep/out/phase22/verification/science.json
```

The script needs no network, external datasets or Python environment.
It exits with an error on the first failed numerical or structural check.
It writes the JSON report only after all checks succeed. Use the command's
exit status to distinguish a fresh success from a previous report.
The report contains per-recording values, per-condition summaries,
nonconverged IC numbers, versions, seeds and thresholds.

This run used app 1.1.0, Node 25.5.0 and Reference generator 0.18.1. The fixed design
crossed seeds 17041, 38711 and 90149 with eyes-open wake, eyes-closed wake,
N1, N2, N3 and REM. Each recording had 19 scalp channels, 30 seconds and
7,680 samples per channel at 256 Hz. The artifact seed equaled the signal
seed. Each configuration was evaluated on the same underlying synthetic
recording as its controls. Repeated configurations therefore share signals.
The counts describe these fixtures only. They do not estimate a success
rate on human recordings.

## Checks that must pass

The maximum allowed absolute voltage discrepancy was 10⁻⁹ µV. The
largest observed discrepancies were 1.71 × 10⁻¹³ µV for faders,
1.14 × 10⁻¹³ µV for referencing and 4.62 × 10⁻¹³ µV for insert levels. The addition and
doubling checks had zero discrepancy. Sample indices, interval bounds,
counts and no-op copies were checked exactly.

- **Source control.** For every available source fader under linked
  mastoids, raising gain from one to two had to add exactly one copy of
  the isolated track within tolerance. Manual spindle density of 12 per
  minute had to yield six onsets. Of 168 fader tests, 166 had nonzero
  source energy. Two N2 sleep-event tracks had no events. Their unchanged
  output counts only as a no-op check.
- **Frequency.** The harness independently measured isolated alpha on O1
  and O2 by pooling squared Fourier amplitudes across three 10-second
  windows, from 6 to 15 Hz in steps of 0.1 Hz. Each power centroid had
  to be within 1 Hz of the dial and move upward by more than 2.5 Hz
  between 8 and 12 Hz settings. The observed ranges were 8.04–8.25 Hz
  and 11.41–11.85 Hz.
- **Injection.** All 144 state, seed and insert combinations had to add
  the isolated trace to the original voltages and double it when the level
  moved from 30 to 60 µV, preserving timing. The checks used raw scalp
  voltages before rereferencing. Scheduled events had to fit their expected
  time slots, have the specified widths and leave no signal outside those
  intervals. Each insert was also placed at samples [785, 1041) and checked
  for coverage, active signal and silence outside the clip.
- **Reference.** All eight inserts were added directly to the 21 raw
  generator channels, including A1 and A2. A separate calculation compared
  all 19 outputs sample by sample across 90 cases. It used the raw signal,
  linked mastoids, the opposite mastoid by horizontal position with linked
  mastoids on the midline, the 19-channel average and the four nearest
  scalp neighbors by squared montage distance. It reused the raw generators
  and montage but did not call the app's reference transform.
- **Preservation.** For each of the 252 ICA test cases, disabled processing
  and fitting without exclusions each had to preserve every mixed sample
  byte for byte, with all time points retained. All passed.
- **ICA arithmetic.** The expected fit rank was 18 for average and
  Laplacian reference and 19 otherwise. After exclusion, subtracting
  the first map times its activation had to reproduce the output.
  Residual contamination plus target change had to reproduce the error.
  Pooled RMS scores were recalculated from the voltages. Without added
  artifacts the input error and residual had to be zero. No warning or
  poor result was dropped.

### What the insert levels mean

| Insert | Independent timing or voltage check |
| --- | --- |
| Blink | Positive peaks at Fp1 and Fp2 with lower magnitude at O1 |
| Saccade | Rightward shift with negative F7, positive F8 and zero at Fz |
| EMG | Burst RMS at T3 and no T4 signal at full left balance |
| ECG | Actual recording's R markers delayed 125 ms, waveform scaled by anterior position at 90° with no wrap |
| Electrode pop | Absolute onset peak at F3 and 1/e of that level after 500 ms |
| Drift | Zero mean and requested full-record RMS at F3 |
| Poor contact | Requested RMS within each noisy interval at F3 |
| Mains | Fourier amplitude at 50 Hz for each seeded electrode gain, second harmonic at one quarter amplitude and the RMS of both tones combined |

The three local electrode faults had to leave all other raw scalp channels
silent in the isolated insert. Mains uses a nominal peak with lead-specific
gain. The check reads the same seeded gain stream and independently measures
the resulting voltage spectrum.

## ICA outcomes

Version 1.1.0 fits all directions together using symmetric FastICA with
a tanh nonlinearity. The fit sees the observed mixture only. The solver
allows 200 iterations and checks whether one minus the absolute cosine
between successive directions falls below 10⁻⁴ for every direction. If the
fit falls short, it keeps the iteration with the smallest worst-direction
change and flags directions that missed the tolerance.

The fixed stress test removed IC 1, ranked by absolute excess kurtosis,
regardless of its scalp map, truth correlation or convergence warning.
It applied no filters or time rejection. The target included the original
Recording layer and omitted all eight optional inserts. These outcomes
are descriptive. The app requires the user to decide which ICs to exclude.

Each row in the first table covers 18 linked-mastoid fits at default insert
levels. Improved counts strict decreases in RMS error. The voltage and
percentage columns report medians.
Error reduction is 100 × (1 − output error / input error) within a recording,
so its median cannot generally be recovered from the two RMS medians.
Neural change divides RMS change in the isolated neural layer by its
original RMS, using the same fitted projection as for the observation.
A warning means at least one direction in the fit missed convergence.

| Added inserts | Improved | Input error µV | Output error µV | Error reduction | Neural change | Fits with warnings |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| None | 0 | 0.00 | 4.25 | Undefined | 35.55% | 0 |
| Blink | 15 | 4.98 | 2.94 | 40.96% | 20.88% | 2 |
| Saccade | 14 | 5.08 | 1.94 | 61.70% | 14.99% | 0 |
| EMG | 12 | 4.40 | 4.24 | 4.05% | 25.85% | 1 |
| ECG | 0 | 1.33 | 5.07 | −280.07% | 30.95% | 2 |
| Pop | 17 | 4.44 | 1.56 | 64.96% | 9.63% | 0 |
| Drift | 6 | 9.18 | 10.48 | −14.20% | 31.90% | 3 |
| Poor contact | 16 | 2.75 | 1.32 | 52.07% | 10.24% | 1 |
| Mains | 0 | 2.99 | 6.01 | −75.16% | 39.51% | 1 |
| All eight | 16 | 13.78 | 13.21 | 4.34% | 11.80% | 1 |

The following table repeats the linked-mastoid result for all eight inserts
and adds 18 fits for each of four other references.

| Reference | Improved | Error reduction | Neural change | Fits with warnings |
| --- | ---: | ---: | ---: | ---: |
| As generated | 17 | 4.32% | 13.81% | 1 |
| Linked mastoids | 16 | 4.34% | 11.80% | 1 |
| Contralateral | 18 | 3.09% | 10.69% | 3 |
| Average | 17 | 4.94% | 13.56% | 0 |
| Laplacian | 18 | 6.63% | 25.08% | 1 |

### When a converged fit makes the recording worse

All three N3 blink-only cases started at 4.98 µV RMS error. Removing IC 1
increased error to 6.48, 6.78 and 9.45 µV for seeds 17041, 38711 and 90149,
respectively. IC 1 converged in all three. At seed 90149 every direction
converged, yet the exclusion changed the isolated neural signal by 26.45%
of its RMS.

To reproduce that case, use a 30 s N3 Reference mix with linked mastoids
and both seeds set to 90149. Enable only Blinks among the added artifacts
and leave its controls at their defaults. In Process, use **Before added
artifacts** as the target, leave filters and rejection off, fit ICA, and
compare the scores before and after excluding IC 1.

### Comparison with 1.0.0

| Measure | 1.0.0 | 1.1.0 |
| --- | ---: | ---: |
| Cases improved by excluding IC 1, out of 234 with added artifacts | 165 | 166 |
| Fits with at least one warning, out of 252 | 77 | 16 |
| Directions that missed convergence, out of 4,752 | 98 | 213 |
| Fits where IC 1 missed convergence, out of 252 | 0 | 7 |

Warnings occurred in fewer fits but affected more directions in total.
The earlier solver estimated one direction at a time with a cubic
nonlinearity, up to 150 iterations per direction and a tolerance of 10⁻⁶.
The solver, iteration budget and stopping rule changed together. Warning
counts alone cannot establish better source separation.

These tests measure internal consistency and the consequences of one
fixed exclusion rule. They do not establish physiological realism or
validate artifact removal on measured EEG.

## Historical results for 1.0.0

These tables retain the earlier solver's results for the same design.
Use the 1.0.0 source checkout to reproduce them.

| Added inserts | Improved | Input error µV | Output error µV | Error reduction | Neural change | Fits with warnings |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| None | 0 | 0.00 | 5.22 | Undefined | 35.58% | 7 |
| Blink | 15 | 4.98 | 3.02 | 39.28% | 21.43% | 8 |
| Saccade | 14 | 5.08 | 1.96 | 61.33% | 15.61% | 9 |
| EMG | 13 | 4.40 | 4.25 | 3.31% | 27.61% | 4 |
| ECG | 0 | 1.33 | 4.87 | −265.10% | 33.08% | 4 |
| Pop | 17 | 4.44 | 1.63 | 63.29% | 10.04% | 7 |
| Drift | 3 | 9.18 | 9.98 | −8.78% | 25.50% | 6 |
| Poor contact | 15 | 2.75 | 1.32 | 51.95% | 10.31% | 5 |
| Mains | 0 | 2.99 | 6.04 | −79.15% | 35.08% | 2 |
| All eight | 17 | 13.78 | 13.25 | 4.47% | 12.56% | 3 |

The same all-eight condition was repeated under four other references.
In the table below the linked-mastoid row is the same set of 18 fits
as in the first table. Each other row adds 18 fits.

| Reference | Improved | Error reduction | Neural change | Fits with warnings |
| --- | ---: | ---: | ---: | ---: |
| As generated | 18 | 3.94% | 13.99% | 8 |
| Linked mastoids | 17 | 4.47% | 12.56% | 3 |
| Contralateral | 17 | 3.15% | 11.29% | 7 |
| Average | 18 | 4.55% | 13.58% | 3 |
| Laplacian | 18 | 6.13% | 25.23% | 4 |

In the 1.0.0 control checks the largest fader and reference discrepancies
were both 1.14 × 10⁻¹³ µV. The largest insert-level discrepancy was
4.62 × 10⁻¹³ µV.
