# Phase 6 · Adaptive v7 for N3

[Interactive comparison](Adaptive-Comparison.html) · [Model](../../../prep/fixtures/adaptive_model_v7.json) · [Results](comparison.json) · [Reference checks](gates.json)

**Use Adaptive v7 for experiments on how N3 voltages covary across the scalp.**
It gave the closest covariance matrices among the six models on four new
participants. Retain Reference for the original scoring exercise. V7 makes
sigma power repeatable across recordings of the same simulated participant,
but exaggerates differences between participants. The delay experiment also
depends on which electrodes are used.

## What changed on independent recordings

### Scalp covariance improved in all three bands

All entries are distances from the human average. Smaller values are closer.
The last column shows the 95% bootstrap interval for v7 minus v6 in distance units.

| Band | Regional v5 | Traveling v6 | Adaptive v7 | Reduction vs v6 | Interval for change |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0.5–45 Hz | 0.262 | 0.273 | 0.176 | 35.4% | −0.107 to −0.080 |
| Delta | 0.268 | 0.272 | 0.174 | 36.1% | −0.111 to −0.079 |
| Sigma | 0.247 | 0.313 | 0.083 | 73.4% | −0.233 to −0.167 |

The result held in all four leave-one-person-out checks. Removing the sigma
map raised sigma distance to 0.248. Removing the delta map raised delta distance
to 0.252. The older spatial summary error also fell from 0.232 to 0.211.

**Voltage covariance and power fluctuations tell different stories.** Median
sigma log-power correlation was 0.554 in humans, 0.649 in v6 and 0.696 in v7.
The model now overstates how much different electrodes' sigma powers move
together. Effective rank moved from 2.78 to 2.56 against a human median of 3.09.
Mean scalp power was closer at 286 µV² versus 291 in humans and 233 in v6.

### The participant trait worked, with too much spread

These are Spearman rank correlations across nights. The primary human analysis
included 12 of 20 pairs. Each synthetic column uses the same 20 profiles and
40 separate recording seeds. In the fixed-sigma control only the new participant
multiplier is set to one.

| Measure | Human | V6 | V7 fixed sigma | V7 |
| --- | ---: | ---: | ---: | ---: |
| Frontal sigma power | 0.818 | 0.150 | −0.003 | 0.847 |
| Posterior sigma power | 0.657 | 0.212 | 0.262 | 0.940 |
| Frontal to posterior sigma ratio | 0.762 | 0.126 | 0.149 | 0.065 |

The common gain accounts for much of the repeatability in absolute power.
It largely cancels in the ratio. Between-person frontal sigma power had an
interquartile range of 8.45 µV² in v7 versus 3.24 in humans. Posterior values
were 3.66 and 1.34 µV². Rank agreement alone would hide that discrepancy.

The estimates are sensitive to window choice. Among the seven people who
qualified for a continuous five-minute block on both nights, frontal and posterior
correlations were both 0.107 using those blocks. A follow-up calculation using
the same seven people's windows distributed across each night gave 0.643 and
0.393. Both sample composition and window choice matter. The intervals for
the change in absolute rank-correlation error between v6 and v7 include zero
at both sites. The [viewer](Adaptive-Comparison.html) shows the pairs, intervals
and spread for each selection.

### The imposed direction was detectable on one electrode configuration

Reversing the delay changed the directional score from +10.5% to −6.0% on the
standard probe, a **16.5 percentage point** difference (paired 95% interval
1.0 to 35.5). Six of ten matched seeds favored the expected order, one tied
and three went the other way. Replacing the inner electrodes with Fz and Pz
gave **zero** difference (−8.5 to 11.0 points). The synchronous control scored
+4.5% on the standard probe.

Only 29 of 200 v7 side-epochs and 13 of 80 human side-epochs passed the screen.
The median of recording-level signed lags among those with support was +85.9 ms
in v7 versus −46.9 ms in humans. With the slow field removed, 116 of 200 passed
and the pooled median was just +3.9 ms. The screen can pick up strong near-zero
alignment. Neither passing it nor measuring one positive lag demonstrates a
realistic traveling wave.

### Slow-wave results remain uncertain

The four-lead HMC panel retained 1,084 of 1,146 N3 epochs across ten nights.
The median detector rate was 3.20 waves/min in humans, 3.00 in v6 and 3.10 in
v7. Median peak-to-peak amplitudes were 103.4, 110.0 and 102.5 µV respectively.
Four-lead sigma power in v7 remained low at 7.91 µV² against 10.34 µV² in humans.

Joint error fell from 0.182 to 0.153, with a paired 95% interval of −0.073 to
+0.036 for the change. Regional v5 scored 0.147. The smaller v7 error versus
v6 also appeared with all epochs retained and in both acquisition subgroups.
The uncertainty is too large to claim an overall slow-wave advantage.

## Next modeling decision

Keep the band maps fixed for the next experiment. Test separate, correlated
frontal and posterior sigma gains with a weaker common factor. Fit the
between-person spread, within-person change and front-to-back ratio together,
then evaluate on new participants. Measure direction with a separate electrode
configuration chosen before fitting. Keep all Phase 6 evaluation participants
out of future tuning.

## How the fit works

[Adaptive v7](../../../prep/fixtures/adaptive_model_v7.json) is a fixed population
model. The name refers to the development fit. It does not learn from the user,
the evaluation recordings or a generated epoch. Outside N3 the experimental
models generate the same signals. The timing of injected N3 events still comes
from HMC v4. Regional gains come from v5 and the background sigma envelope comes
from v6. V7 disables v6's broadband flattening and original delayed mixture.

### Voltage covariance

The [development panel](development.json) contains EPCTL04, EPCTL07 and EPCTL09
from ANPHY-Sleep. The analysis re-read the ten previously selected 30-second
windows per person, reproducing all 4,470 epoch features, 447 medians and 447
interquartile ranges from [Phase 4](../0.15.0/development.json). It added signed
voltage covariances and lag estimates computed on those same samples.

The [measurement code](../../../prep/reference/traveling_metrics.py) uses 19
common-average referenced electrodes. Each epoch contributes a trace-one matrix.
The full band uses centered 0.5–45 Hz signals. Delta (0.5–4 Hz) and sigma
(11–16 Hz) use integrated real cross spectra in two-second Hann windows, excluding
the upper edge. Each recording has equal weight. Matrix distance is the Frobenius
norm of the difference, counting both triangles and the diagonal. Normalization
removes absolute power, which the HMC comparison measures separately.

For each narrow band, [the fit](../../../prep/reference/adaptive_model.py) shrinks
both the simulation and human covariance 12% toward isotropy in the 18-dimensional
common-average subspace. It solves for a positive symmetric transform that
maps the first regularized covariance to the second. In the generator, both
residuals use the same continuous input. The selected coefficients are 1.00
for delta and 1.25 for sigma. Filtering, unmapped bands, the added slow field
and scheduled events all affect the final covariance. The result is a statistical
adjustment at the scalp and does not identify cortical generators.

### Selection and timing

The [protocol](../../../prep/fixtures/adaptive_fit_v7.json) specifies 80 candidates
on four 300-second training seeds. Each candidate's loss averages full, delta and
sigma matrix distance and adds 0.10 times the absolute discrepancy in the median
fraction of usable lags. Among nonzero waves within 0.015 of the best loss, the
selection favors the largest directional change under reversal. The selected
candidate scored 0.13054 versus 0.11966 for the minimum. The stronger delta
correction in the latter produced less separation under reversal. The [training
record](fit.json) includes both. Replaying the selected candidate through the
generator agreed with the linear combination used in fitting to within
0.000001 µV on all four recordings.

Three signed fields combine seven lead-field modes each. A ridge fit targets
positive frontal poles, a positive vertex and negative occipital poles. The
independent forward and reverse histories carry 90% and 10% of the input variance
respectively. The selected amplitude is 1.5 µV RMS per history before the source
gain, mixing and projection. The 0.5–1.25 Hz inputs have two ten-sample steps at
256 Hz, or 78.125 ms end to end. These values are model choices.

The timing screen compares Fp1−F3 with P3−O1 and Fp2−F4 with P4−O2. The strongest
absolute alignment must exceed the 95th percentile of 199 phase rotations and
lie strictly inside ±187.5 ms. Estimates within two samples of zero do not count
toward either direction. The signed score divides the number of posterior-later
estimates minus posterior-earlier estimates by **all** side-epochs. A separate
sensitivity check substitutes Fz and Pz for the inner electrodes. It retains
the same poles. Both electrode choice and the use of this score in development
limit what we can infer from the original probe.

### Participant gain

The [paired development data](night-development.json) use the first 20 complete
Sleep Cassette pairs after SC420, with 13 eligible for the primary measurement.
For each bipolar lead, the cross-night covariance of log sigma power estimates
its persistent variance. The fit averages the two estimates, converts power to
amplitude and adjusts for attenuation measured by applying a 1.25× gain to four
synthetic runs. It accounts for the standard deviation of the bounded normal
draw. The resulting coefficient is 0.3442. The multiplier is
`exp(0.3442 × 2 × tanh(z / 2))`, where a dedicated substream of the participant
seed supplies the standard normal draw. The neutral prototype uses one.

The trait scales ongoing sigma. Scheduled spindles, other events, sensor noise,
respiratory artifacts and injected connectivity controls bypass the maps.
The [isolated control](trait-control.json) holds all regional gains fixed and
sets this one multiplier to unity. The broader neutral control removes the
participant seed entirely. All 40 direct runs with the trait on must match
the corresponding exported EEG bytes before reporting the isolated contrast.

### Independent evaluation

The model was frozen before measuring the following panels.

- [ANPHY-Sleep](scalp.json) includes EPCTL22, 24, 25 and 26. EPCTL23's scoring
  began 30 seconds off the required grid. The [roster](../../../prep/fixtures/scalp_v7.json)
  fixes the exclusion and intervals before outcome measurement.
- [Sleep-EDF](night-test.json) includes the next 20 complete pairs, SC443–463
  excluding SC452. The primary analysis selects the midpoint of each tenth of
  all eligible stage 3/4 epochs. The continuous analysis uses ten adjacent epochs
  centered in the longest eligible block. Fpz and Oz are approximated in the
  synthetic data by averaging left and right neighbors. Both arms use the same
  100 Hz bipolar power measurement.
- [HMC](reserve.json) includes the first ten published pairs after SN055.
  SN064 is absent from the published index. All ten participants contributed
  to the screened and unscreened comparisons.
- [Sixty prototype exports](paired.json) cross ten held-out seeds with six models.
  The [direction and map controls](controls.json) reuse those seeds. The
  [120 two-night exports](repeat-synthetic.json) cross 20 participant profiles,
  two independent recording seeds per person and three settings. No recording
  seed is reused between people, between nights or across phases of this fit.
  Conditions share seeds for paired comparisons. Event and auxiliary records
  match across comparable conditions.

Uncertainty intervals use percentile bootstrap resampling by person and matched
simulation seed. The two nights stay together. The intervals describe sampling
variability conditional on this fit. They omit training uncertainty and adjustment
for testing multiple outcomes. See the [full numerical results](comparison.json)
for leave-one-person-out estimates and acquisition subgroups.

## Release checks

The SHA-256 of the frozen recipe and matrices is
`01fa37b0521e31e5c652b51c310a82077848e0d1b72ff5962195362414cd2b81`.
A separate run from the archived development measurements reproduced that
digest on Windows. The calibrated SNR remained 3.4836158752441406 dB.
All 179 Node, 295 Python and eight Chrome tests passed. TypeScript, production
build, registry generation, numeric literals, calibration and all 94 projection
entries passed their checks. The standalone comparison was exercised at 375
and 1280 pixels, including its selectors and all five views.

The [compatibility results](identity.json) cover 34 matched recordings against
0.16.0, including the older experimental options. Each signal, auxiliary channel,
event list and source truth matched. The [six-seed Reference run](gates.json)
passed all ten scored arms. G1a, G1b, G3 and G5 retain descriptive status on
their positive arms. These checks apply to Reference. The independent results
above assess Adaptive v7. A clean Linux run remains outstanding.

## Reproducing the comparisons

The [comparison](Adaptive-Comparison.html) runs offline. To rebuild its numerical
tables and check the bundled viewer with the project's Python environment, run

```powershell
python -m prep.reference.adaptive_report --archive
python -m pytest prep/test_adaptive_report.py -q
```

The following full run needs the ANPHY dependencies, Node dependencies, access
to the named public repositories and enough working space for the original ZIPs,
extracted signals, and simulations. Allow about 80 GB. Use new cache folders
outside the project. Stop on any error. Files written under `prep/out/phase6`
are separate from the published archive. The HMC data have a separate ignored
cache in `prep/realdata`. The controls and release exports use the committed
model. A new fit must match its SHA-256 before comparing results.

```powershell
python -m pip install -r requirements-anphy.txt
$dev = Join-Path $env:TEMP "eegsim-dev-v7"
$scalp = Join-Path $env:TEMP "eegsim-scalp-v7"
$nights = Join-Path $env:TEMP "eegsim-nights-v7"
$lock = "01fa37b0521e31e5c652b51c310a82077848e0d1b72ff5962195362414cd2b81"
python -m prep.reference.fetch_anphy_v2 --cache $dev --cohort development --workers 2
python -m prep.reference.adaptive_development --cache $dev
python -m prep.reference.adaptive_nights --cache $nights --cohort development --fetch
python -m prep.reference.adaptive_fit --workers 4
if ($LASTEXITCODE -ne 0) { throw "Fit failed" }
if ((Get-FileHash prep/out/phase6/candidate.json).Hash -ne $lock) { throw "Fit differs" }
python -m prep.reference.adaptive_fit --controls $lock
python -m prep.reference.adaptive_fit --trait-control $lock
python -m prep.reference.adaptive_evaluate --model-sha256 $lock
python -m prep.reference.adaptive_reserve --workers 2
python -m prep.reference.adaptive_reserve --evaluate --model-sha256 $lock
python -m prep.reference.adaptive_nights --cache $nights --cohort test --fetch --model-sha256 $lock
python -m prep.reference.scalp_v7 --cache $scalp --fetch
python -m prep.reference.scalp_v7 --cache $scalp --measure --model-sha256 $lock
python -m prep.reference.adaptive_report
python -m prep.runner --tier all --seeds 6
```

Check [identity.json](identity.json) for the legacy comparison command against
an extracted, trusted 0.16.0 tree. See [data attribution](../../../LICENSE-DATA.md)
for the datasets. These files contain derived measurements and identifiers.
The human waveforms stay outside the archive.
