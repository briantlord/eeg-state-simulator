# Individual differences in deep sleep

13 December 2026 · EEG State Simulator 0.18.0 · [Open the offline comparison](Individual-Comparison.html)

**Keep Reference as the default.** Individual v8 is useful for experiments on how
regional gains affect sigma power in N3. It brings both median power levels and
the posterior spread closer to the new human estimates. It also loses much of
Adaptive v7's frontal repeatability and increases the error in the spatial
pattern of sigma voltages. For an experiment that relies on stable
frontal rankings, v7 is the better starting point. Neither model has established
population validity.

## What happens across two nights?

Of the [15 remaining paired Sleep Cassette participants](../../../prep/fixtures/individual_nights_v1.json),
six had at least ten eligible deep-sleep epochs on both nights. All 60 signal and
staging files passed verification. Across those six people, frontal power
ranked similarly from night to night. With v8, a person high on the first night
could easily rank low on the second, even with exactly the same participant gains.

The simulated comparison uses 40 new profiles, two independent 300-second
recordings per profile and the same recording seeds for both models. Level is
the median of the participants' two-night means. Spread is the interquartile
range of those means. Change is the median absolute difference within a pair.
The last column is Spearman's correlation between nights.

| Measure | Group | Level | Spread | Change | Rank correlation |
| --- | --- | ---: | ---: | ---: | ---: |
| Frontal sigma (µV²) | Human | 5.14 | 6.28 | 3.22 | 0.886 |
| | Adaptive v7 | 11.74 | 6.24 | 1.73 | 0.802 |
| | Individual v8 | 6.68 | 2.27 | 1.86 | 0.125 |
| Posterior sigma (µV²) | Human | 1.69 | 0.96 | 0.36 | 0.714 |
| | Adaptive v7 | 4.00 | 2.56 | 0.51 | 0.886 |
| | Individual v8 | 2.57 | 1.02 | 0.43 | 0.585 |
| Frontal / posterior sigma (dB) | Human | 3.78 | 2.60 | 1.90 | 0.143 |
| | Adaptive v7 | 4.54 | 0.39 | 0.36 | 0.131 |
| | Individual v8 | 4.11 | 1.75 | 0.65 | 0.614 |

**The two regions also became less coupled across people.** For each person,
average the log of each region's power across the two nights. Pearson correlation
between regions was 0.962 in the six human pairs, 0.963 in v7 and 0.503 in v8.
The change in absolute error was +0.458 (95% interval +0.207 to +0.664).
The error in median absolute night-to-night change in the ratio decreased
by 0.284 dB (interval −0.486 to −0.075). The other eleven intervals for changes
in error include zero. The intervals are exploratory, with no multiple-comparison
adjustment. Each of 4,000 bootstrap draws resamples whole people, independently
for the two populations, keeping the v7 and v8 recordings matched.

The [controls](trait-control.json) help localize the problem. Holding the two
regional offsets fixed gave frontal rank correlation −0.004. Restoring only the
common participant draw brought this to 0.106. Restoring the regional contrast
raised it to 0.125 while moving the ratio spread from 0.65 to 1.75 dB. Removing
the contrast alone would therefore leave most of the frontal deficit in place.
The earlier slow-wave traits stay active in both controls.

### Do the programmed gains predict observed power?

This descriptive follow-up uses the same 40 simulated pairs. Under v7 the
correlation of log gain with two-night mean log power was 0.909 frontally
and 0.970 posteriorly. In v8 those values were 0.442 and 0.902. The v8
frontal gain is stable by construction, but it predicts the recorded frontal
power much less well. A bipolar channel mixes sites with different gains.
The continuous field is only one contributor to sigma-band power.

The gains themselves also decoupled. For equal-variance independent draws,
the covariance of the two log gains is proportional to
0.20² − 0.20 × 0.30 = −0.02. Their expected correlation is therefore
approximately −0.196. The observed correlation in these 40 profiles was
−0.075. This is compatible with positive regional correlation in the recorded
power because the two channels share other sources of variation. The
[comparison](comparison.json) records these coefficients under `gains`.

### Sampling matters

The [same measurement protocol](../../../prep/fixtures/repeat_nights_v1.json)
was used for all paired cohorts. Each night contributes ten 30-second epochs
distributed over stage 3 or 4. Each epoch uses fifteen adjacent two-second
Hann windows. The night value is the median of the ten measurements, including
for the epoch-level dB ratio. Sigma covers 11 Hz up to but excluding 16 Hz.
The synthetic derivations approximate Fpz and Oz with the mean of the adjacent
left and right electrodes. Human Fpz-Cz and Pz-Oz are recorded directly.
Resampling to 100 Hz leaves differences in hardware and acquisition.

Only three people had five uninterrupted minutes on both nights. For these same
three, changing from distributed epochs to consecutive epochs moved the frontal
median absolute change from 4.61 to 1.18 µV². Simulated nights each cover five
continuous minutes. The earlier [Phase 5](../0.16.0/repeat-human.json) and
[Phase 6](../0.17.0/night-test.json) samples gave ratio rank correlations of
0.311 and 0.762 respectively. The viewer keeps these historical samples separate.
Small cohorts and different time coverage limit the precision of the comparison.

## Which direction does the slow field travel?

The [protocol](../../../prep/fixtures/individual_propagation_v1.json) measures
phase in separate short windows on two anterior and posterior scalp gradients.
Positive scores indicate later posterior activity. We reversed, synchronized
and removed the injected field in ten additional matched profiles. The primary
score used 14 electrodes. The lateral probe excluded every electrode used in
either of the two older bipolar tests. The two new probes overlap one another.

| Score | Forward | Reverse | Synchronous | Removed | Forward minus reverse, 95% interval | Positive pairs |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Multichannel | 0.136 | −0.099 | 0.024 | −0.031 | 0.235 [0.179, 0.297] | 10/10 |
| Lateral | 0.041 | 0.004 | 0.022 | 0.021 | 0.037 [0.027, 0.048] | 10/10 |
| Original bipolar | 0.090 | −0.090 | −0.005 | −0.015 | 0.180 [0.085, 0.285] | 8/10 |
| Fz / Pz bipolar | 0.005 | 0.015 | 0.020 | 0.005 | −0.010 [−0.075, 0.060] | 3/10 |

Of the two new probes, only the primary mean changed sign.
Omitting any single primary electrode left the forward mean between 0.091 and
0.171 and the reverse mean between −0.131 and −0.066. The bipolar scores count
directional estimates per side and epoch. Their units differ from the continuous
scores. Interpret contrasts within each row.

The response to the controlled reversal shows sensitivity to the programmed
delay. Specificity remains limited. Independent fixed tones passed the primary
consistency screen in 20 of 60 epochs. Timing at the scalp cannot by itself
establish neural propagation or conduction speed. See the [probe design and
negative controls](Propagation.md) and [per-seed results](controls.json).

## Full-scalp comparison

The [preflight plan](../../../prep/fixtures/scalp_v8.json) reserved the three
remaining ANPHY-Sleep recordings, EPCTL27 through EPCTL29. Respectively 136,
109 and 176 epochs met the criteria. Each record contributes ten epochs
selected by time rank. Each has matching sleep scores and all 83 artifact
mask entries clear. The [preparation](../../../prep/reference/scalp_v8.py)
checks archive, score, signal, header, timing and epoch selection before
publishing the [derived measurements](scalp.json).

Each window includes ten seconds of context on both sides for resampling
from 1,000 to 256 Hz, referencing to the 19-lead scalp average and zero-phase
filtering at 0.5–45 Hz. The analysis crops back to the central 30 seconds and
keeps windows separate. For each band, compare the group means of unit-trace
voltage covariance matrices by Frobenius distance. Lower is closer. Spatial
summary error is a separate measure. Both are sensitive to the choice of the
three human participants.

| Panel | Full distance | Delta distance | Sigma distance | Spatial error |
| --- | ---: | ---: | ---: | ---: |
| V7 prototype | 0.213 | 0.229 | 0.131 | 0.230 |
| V8 prototype | 0.215 | 0.229 | 0.212 | 0.238 |
| V7 profiles | 0.237 | 0.256 | 0.116 | 0.254 |
| V8 profiles | 0.239 | 0.256 | 0.201 | 0.260 |

**V8 lost some of v7's agreement with the human sigma map.** The sigma
distance rose 72.6% for profiles (absolute change +0.084, 95% interval
+0.050 to +0.099) and 61.5% for prototypes (+0.081, +0.055 to +0.091).
The direction persisted after dropping any one of the three human participants.
The prototype result shows that the fixed regional offsets alone can worsen
the map. Delta was essentially unchanged. The median correlation of sigma log
power across electrodes moved slightly closer to the human estimate (0.726
to 0.712 against 0.552), despite the larger voltage covariance error.

The mean human direction score was 0.004 on the primary probe and −0.036
on the lateral probe. Only one of the 30 human epochs passed each consistency
screen. The simulated forward profiles scored 0.136 and 0.041 respectively.
These data support a response to the simulated intervention, with little
evidence for matching direction in the three human recordings.

## Additional slow-wave comparison

The [HMC reserve](reserve.json) contains ten additional nights (SN067–SN076).
Of 1,053 sampled N3 epochs, 985 passed quality screening. Each person has the
same weight regardless of the number of epochs. The matched simulated profiles
use the same ten participants and recording seeds as the reversal experiment.

| Panel | Detected waves/min | Peak-to-peak (µV) | Four-lead power (µV²) | Sigma (µV²) | Joint error |
| --- | ---: | ---: | ---: | ---: | ---: |
| Human | 2.19 | 97.93 | 371.34 | 7.26 | — |
| V7 prototype | 2.80 | 110.55 | 521.13 | 8.32 | 0.125 |
| V8 prototype | 2.80 | 109.76 | 517.51 | 6.00 | 0.133 |
| V7 profiles | 2.50 | 111.86 | 492.05 | 9.87 | 0.149 |
| V8 profiles | 2.50 | 110.55 | 489.09 | 5.87 | 0.142 |

The joint error uses the existing combined spectral, proxy and detector score.
For profiles, v8 minus v7 was −0.006 (95% interval −0.051 to +0.048). For
prototypes it was +0.008 (−0.037 to +0.044). The direction also differed
between the 35 Hz and 128 Hz acquisition subgroups. The event schedule and
auxiliary physiology matched for each seed. A detector still sees the events
against a changed continuous background.

## How the model was fit

The [development input](../0.17.0/night-development.json) contains 13 eligible
Sleep Cassette pairs. The new human cohorts contributed no observations to
either fit. The [design](../../../prep/fixtures/individual_fit_v8.json)
separates training, two-night evaluation and the ten direction profiles.

For a fixed participant seed, take independent standard normal draws from the
sigma and sigma-contrast streams and transform each with `2 tanh(z / 2)`.
Call the results *u* and *v*. The [frozen model](../../../prep/fixtures/individual_model_v8.json)
uses the following amplitude multipliers.

- Frontal gain = exp(−0.6 + 0.2 u + 0.2 v).
- Posterior gain = exp(−0.4 + 0.2 u − 0.3 v).

The common draw moves the two gains together. The contrast moves them in
opposite directions. This does not guarantee positive correlation of the gains.
Without a participant seed both draws are zero, so the prototype retains gains
of about 0.55 and 0.67. The model interpolates linearly along the montage,
using midpoint gains at the mastoids. It keeps the v7 spatial maps, sigma
envelope, delayed slow field and earlier slow-wave traits. The v7 global sigma
multiplier stays at one. Changes affect continuous N3 activity before events.

Each of 48 training profiles has two distinct 300-second recording seeds.
The [basis](basis.json) stores a quadratic power function per epoch and lead,
derived from baseline and separately doubled frontal and posterior gains.
Its six coefficients include all cross terms. The [first search](initial-fit.json)
compared 6,216 recipes. It weighted errors in level, spread, change and rank
correlation by 0.20, 0.35, 0.20 and 0.25, averaging each over the three endpoints.
Positive quantities use absolute log ratios. Ratio level uses absolute dB error
divided by four. Ranks use absolute differences. The offset penalty equals
0.10 times the sum of squared offsets.

The first optimum reversed the regional log-power correlation (−0.547 against
+0.573 in development). Before measuring the confirmation data, the
[amendment](../../../prep/fixtures/individual_joint_v1.json) expanded the grid
and added 0.20 times absolute correlation error. The [final fit](fit.json)
searched 22,815 settings and recovered +0.520 in training. The two loss values
are on different scales. For each optimum, 96 direct runs reproduced the
predicted sigma endpoints within 9 × 10⁻¹⁵. A separate run reproduced the
frozen model byte for byte.

**The warning was visible in training.** The fitted frontal rank correlation
was 0.074 against 0.374 in development. The combined loss allowed the model to
trade frontal stability for better estimates elsewhere. A next fit should
compare a partially pooled regional model with a common-gain baseline on
development resamples. Specify acceptable losses in stability and cross-region
correlation before choosing the model. Confirmation now needs new paired data.
Reusing these six participants for selection would compromise that test.

## Verification and replay

The [compatibility check](identity.json) matched all 42 legacy recordings
against 0.17.0, including events, auxiliary physiology and truth. It also
checked the signal and truth hashes of 34 archived cases. The [Reference gate run](gates.json) has ten
passing arms. The four positive arms G1a, G1b, G3 and G5 remain descriptive.
These checks protect existing behavior. They do not certify v8's physiology.

With the project's Python dependencies installed, replay the
[comparison](comparison.json) offline from the repository root. The tests also
recompute both searches and check the embedded data in the viewer.

```powershell
python -m prep.reference.individual_report --archive
python -m pytest prep/test_individual_report.py prep/test_propagation_v8.py prep/test_scalp_v8.py -q
```

A full reconstruction requires the project Node dependencies, Python 3.11,
the optional ANPHY dependencies, access to the named public data and space
for the source archives, extracted signals and temporary simulations. Allow
at least 45 GB free. Start with fresh external cache directories. HMC uses its
own ignored cache. Stop on any error. The fitting command uses the archived
development measurements. See [Phase 6](../0.17.0/README.md) to recreate them.
New numerical outputs go under `prep/out/phase7`. The viewer embeds the
verified release archive and does not load these working files.

```powershell
python -m pip install -r requirements-anphy.txt
$nights = Join-Path $env:TEMP "eegsim-nights-v8"
$scalp = Join-Path $env:TEMP "eegsim-scalp-v8"
$lock = "8ada8bc0b18a77644c0a424aa41d876c19d49d422bd6f188aec759f99de54301"
python -m prep.reference.individual_fit --workers 4
if ($LASTEXITCODE -ne 0) { throw "Fit failed" }
if ((Get-FileHash prep/out/phase7/candidate.json).Hash -ne $lock) { throw "Fit differs" }
python -m prep.reference.individual_fit --controls $lock
python -m prep.reference.individual_fit --trait-control $lock
python -m prep.reference.individual_evaluate --model-sha256 $lock
python -m prep.reference.individual_nights --cache $nights --fetch --model-sha256 $lock
python -m prep.reference.individual_reserve --workers 2
python -m prep.reference.individual_reserve --evaluate --model-sha256 $lock
python -m prep.reference.scalp_v8 --cache $scalp --fetch --workers 3
python -m prep.reference.scalp_v8 --cache $scalp --measure --workers 3 --model-sha256 $lock
python -m prep.reference.individual_report
python -m prep.runner --tier all --seeds 6
```

The [export observations](paired.json), [two-night simulations](repeat-synthetic.json)
and [human pairs](night-test.json) include derived values and provenance.
See the [data attributions](../../../LICENSE-DATA.md). Human waveforms remain
outside this archive.
