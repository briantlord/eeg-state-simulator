# Phase 12 | Partially pooled N3 participant effects

13 December 2026 · [Open the offline comparison](Pooled-Comparison.html)

**Keep Reference as the baseline and Pooled v9 as a research option.** V9
substantially improved both measures targeted after v8, but passed seven of
eight simulation checks. Frontal night-to-night stability was **0.517**, below
the specified **0.550** minimum. For an experiment requiring stable frontal
rankings, Adaptive v7 remains the stronger choice. Its simulation still produces
higher power levels and less variation in the frontal-to-posterior ratio.

## Results from 512 simulated recordings

Each row uses the same 64 new profiles and two matched nights. The first two
columns give Spearman correlations between nights. Regional correlation refers
to the association between frontal and posterior log power across people.

| Condition | Frontal ρ | Posterior ρ | Regional r | Frontal level, µV² | Posterior level, µV² | Ratio spread, dB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Adaptive v7 | 0.691 | 0.853 | 0.967 | 11.19 | 4.00 | 0.55 |
| Individual v8 | 0.090 | 0.651 | 0.510 | 6.70 | 2.49 | 1.79 |
| **Pooled v9** | **0.517** | **0.732** | **0.843** | **7.59** | **2.42** | **1.26** |
| V9 with common effect only | 0.503 | 0.701 | 0.966 | 7.71 | 2.50 | 0.70 |

Compared with v8, frontal rank stability rose by 0.427 (paired 95% interval
0.274 to 0.585) and regional correlation rose by 0.334 (0.215 to 0.469).
Posterior stability increased by 0.082, with an interval that includes zero
(−0.018 to 0.204). The improvements came with a tradeoff. Frontal power rose
by 0.89 µV² and ratio spread decreased by 0.53 dB. Compared with v7, frontal
stability remained lower by 0.173 (interval −0.274 to −0.091).

The control helps separate the effects. Restoring the regional contrast
raised ratio spread by 0.56 dB (0.13 to 0.90) while changing frontal stability
by only 0.014 (−0.043 to 0.076). Removing that contrast alone left stability
below target. Both regional delta levels changed by less than 0.001% from v8.
The [full results](comparison.json) retain every criterion and interval.

### Where the missed target shows up

In the viewer, select profile **79111** and switch models. Under v9 frontal
power falls from 23.43 to 4.82 µV². Its ascending rank falls from 63 to 17
out of 64. The same profile also changes sharply in v7, v8 and the common-only
control. In a post hoc check, omitting each profile in turn gave v9 correlations
from 0.494 to 0.556. Only one omission reached 0.550. The primary analysis
retains all profiles, with the original settings and threshold.

### How to interpret the result

The new seeds test reproducibility of simulated participant differences.
There is **no new independent human confirmation**. The development sample
itself had frontal ρ of 0.374 and regional r of 0.573. The engineering targets
ask for stronger stability and coupling than those two estimates. Higher
correlations alone therefore cannot establish closer agreement with humans.
The comparison covers two regional derivations, leaving 19-channel covariance
and event morphology open.

The next useful experiment is to separate the continuous sigma field from
the contributions of discrete events and their cross terms on fresh
development seeds. That can show which source drives the large night changes
before another model is fitted. Keep these 64 profiles as a reported test set.
New paired human recordings are needed for independent confirmation.

## How the model works

Adaptive v7 gives a participant one sigma gain. Individual v8 gives each region a
common participant effect and opposite sides of a contrast. In v8 the contrast
can easily overwhelm the shared effect. Pooled v9 strengthens the common effect
and shrinks both contrast coefficients together. This is partial pooling of
simulated log gains with fixed, development-derived coefficients. It does not
estimate the traits of an individual human from their EEG.

Let `u` and `v` be the existing independent, bounded participant draws for
sigma and its regional contrast. The same two values are used on both nights.
The [frozen model](../../../prep/fixtures/pooled_model_v9.json) specifies

```text
log(frontal gain)   = −0.30 + 0.38 u + 0.14 v
log(posterior gain) = −0.50 + 0.38 u − 0.21 v
```

V9 retains 70% of the v8 contrast. With equal-variance draws, the implied
correlation of the programmed log gains rises from −0.196 to +0.654. The
observed regional correlation also depends on electrode mixing, background
activity and events. The continuous sigma field uses the existing
scalp-referenced interpolation. Spindles and other discrete events bypass
that adjustment. The common-only control keeps both intercepts and the
shared effect while setting both contrast coefficients to zero.

## Selection and separation of data

The [protocol](../../../prep/fixtures/pooled_fit_v9.json) locks the search
space, scores, checks and fresh seed groups. The original development results
helped define the constraints. The numerical targets came only from the
[13 eligible development pairs](../0.17.0/night-development.json). The earlier
human test, scalp and reserve cohorts were excluded from selection. Prior
findings motivated this experiment, so those same studies cannot serve as
fresh human confirmation.

The fit reused the [quadratic power basis](../0.18.0/basis.json) for 48
development profiles and 96 simulated nights. Of 696 candidate settings,
299 met the full set of development constraints. Eligible candidates had to
maintain frontal and posterior rank stability, regional correlation and a
minimum spread in the power ratio. Both region levels had to move closer
to the development targets than v7. Six additional checks each omitted eight
simulation profiles.

The score averages the v8 loss across 13 leave-one-person-out human targets
and the seven simulation panels. Within the fixed eligible set, the same
recipe ranked first for each reduced human target. The eligibility screen
used the complete development panel. This sensitivity analysis does not
estimate performance on independent people. The [selection record](fit.json)
includes the five best eligible settings and 96 direct waveform comparisons.
The largest absolute discrepancy between predicted and directly measured
training endpoints was below 9 × 10⁻¹⁵.

## What the measurements mean

For each of 64 new simulated participants, the generator produced two
independent 300 s N3 recordings per condition. Participant seeds run from
79101 through 79164 and recording seeds from 79201 through 79328. Each seed
is matched across all four conditions. The [panel runner](../../../prep/reference/pooled_panel.mts)
checks identical events, breathing, ECG, slow-wave traits and graphoelement
gain before accepting each matched set. V7 and v8 use their named release
paths. Pooled v9 and the common-only control use research overrides.

Each night uses ten 30 s epochs. The [paired-night measurement](../research-v1/README.md)
uses the mean of Fp1 and Fp2 minus Cz for frontal power and Pz minus the mean
of O1 and O2 for posterior power. Sigma spans 11 Hz to below 16 Hz. The night
ratio is the median of epoch-level dB ratios. Level and spread are the median
and interquartile range across the participants' two-night means. Within-person
change is the median absolute difference between nights.

Night stability is Spearman's correlation of first- and second-night values.
Regional association is Pearson's correlation across participants between
the two regions' mean log powers. It is a two-region statistic and cannot
establish full-montage spatial realism or neural connectivity.

The 95% percentile intervals use 4,000 paired bootstrap resamples of whole
simulated participants. Both nights and all four conditions stay together.
They describe simulation sampling variation given the frozen recipe. They
exclude uncertainty in human targets, model selection and measurement
assumptions. The eight criteria are engineering checks without a multiplicity
adjustment.

## Reproduce the experiment

Run from the project root using the [project environment](../../../README.md#development-and-verification).
For a fast offline check, recompute the selection, paired summaries, screening
results and viewer from numerical records. No human EEG or new synthesis is
needed.

```sh
python -m prep.reference.pooled_report --archive
```

For a single matched set, supply the recording seed, participant seed, a new
output directory under an existing parent and the frozen model file.

```sh
node --experimental-strip-types --no-warnings prep/reference/pooled_panel.mts 79201 79101 pooled-example prep/fixtures/pooled_model_v9.json
```

The four raw files are little-endian float64 microvolts in channel-major
order. Use the accompanying metadata for labels, dimensions, gains and hashes.
These are direct research outputs. The browser and standard epoch exporter
retain their existing model choices.

```python
from pathlib import Path
import json
import numpy as np
from prep.measurements import measure_repeat
from prep.signal_identity import signal_identity

folder = Path("pooled-example")
meta = json.loads((folder / "meta.json").read_bytes())
raw = (folder / "pooled-v9.f64").read_bytes()
x = np.frombuffer(raw, dtype="<f8").reshape(len(meta["channels"]), meta["n"])
hashes = signal_identity(x, meta["channels"], 30 * meta["fs"])
assert hashes["continuous"]["sha256"] == meta["arms"]["pooled-v9"]["sha256"]
print(measure_repeat(x, meta["channels"], meta["fs"])["metrics"])
```

To repeat the full fit and the evaluation, use the commands below. These
write to `prep/out/phase12` and leave the frozen model and numerical archive
unchanged. Each worker temporarily writes about 49 MiB of raw samples per
matched set. Reduce the worker count on smaller machines.

```sh
python -m prep.reference.pooled_fit --verify --workers 6
python -m prep.reference.pooled_evaluate --model-sha256 2c7ef3d5f4800f9de2b34ff43ab85bcd951ccbdc58f45deb2b0071dafce11f91 --workers 6
python -m prep.reference.pooled_report
```

The [night-level measurements](records.json) include separate continuous and
epoch-order signal hashes, observed power, injected gains and result digests.
Exact sample hashes can vary with runtime math. The [comparison](comparison.json)
includes every matched difference and bootstrap interval. Neither archive
contains raw EEG.

## Verification

The [six-seed release checks](gates.json) reproduced the [Phase 11 values](../research-v1/gates.json)
apart from job ID, timestamps and elapsed time. Ten arms passed and four
remained descriptive. They exercise the released Reference model. The eight
v9 checks above assess the experimental model separately.

On Windows, 468 Python tests, 224 Node tests and 23 Chrome tests passed.
The production build, TypeScript, literal checks, registry, projection and
calibration passed. The viewer was tested offline at desktop and mobile widths.
Local versions were Python 3.11.9, Node 25.5.0 and Chrome 159. There was no
Linux rerun. Application 0.20.0 and generator 0.18.1 remain unchanged.
