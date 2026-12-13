# Phase 13 | What changes sigma power from night to night?

13 December 2026 · [Explore the paired recordings offline](Sigma-Comparison.html)

**Slow spindle events accounted for most of the instability in the simulated
frontal measurements.** The continuous field controlled by the Pooled v9
participant gains carried much of the stable ranking. Keep those gains frozen
while investigating how to model spindle traits across nights.

This is a diagnosis of the simulator. It does not establish how much
night-to-night variation people should have. Disabling spindles was a
controlled experiment. They remain enabled in the model.

## What changed when we removed each source?

The correlations below compare participants' rank order on two nights.
The last two columns give the median absolute power difference between nights,
in µV². The [interactive comparison](Sigma-Comparison.html) gives levels,
spread, paired intervals, event counts and the individual profile values.

| Signal or calculation | Frontal ρ | Posterior ρ | Frontal change | Posterior change |
| --- | ---: | ---: | ---: | ---: |
| Full signal | 0.643 | 0.793 | 1.759 | 0.428 |
| Without both spindle classes | 0.979 | 0.970 | 0.274 | 0.101 |
| Without slow spindles | 0.973 | 0.954 | 0.326 | 0.132 |
| Without fast spindles | 0.650 | 0.819 | 1.339 | 0.365 |
| Without nonspindle events | 0.641 | 0.793 | 1.814 | 0.448 |
| Without any discrete events | 0.980 | 0.970 | 0.277 | 0.096 |
| Without the gain-sensitive field | 0.031 | −0.008 | 1.752 | 0.397 |
| Without spindle × remaining signal products | 0.640 | 0.794 | 1.837 | 0.423 |
| Gain-sensitive field alone | 0.985 | 0.981 | 0.215 | 0.045 |

Removing both classes raised frontal stability by 0.336 (paired 95% interval
0.194 to 0.516). The median absolute change fell by 1.485 µV² (interval for
the signed difference −2.265 to −1.011), an 84% reduction. The median power
level also fell from 7.94 to 4.64 µV². Improving stability by simply deleting
the events would materially change the signal.

Removing only slow spindles raised frontal stability by 0.330 (0.184 to 0.510).
The change after removing only fast spindles was 0.007 (−0.055 to 0.069).
Removing only the products between spindle voltage and all other voltages
changed stability by −0.004 (−0.039 to 0.034).

The same pattern appeared when averaging all ten epochs. Frontal stability
was 0.549 with the complete signal, 0.886 without slow spindles and 0.558
without fast spindles. The [Phase 12](../pooled-v9/README.md) estimate of
0.517 and this phase's full-signal estimate of 0.643 use different participants
and recording seeds. The generator did not change between studies.

## Which terms account for the power changes?

The combined spindle term accounted for **93.8%** of the squared frontal
power change (paired 95% interval 76.6% to 105.0%). The slow spindle power
term alone contributed 91.1%, excluding its products with other voltages. The background share was 9.5%. Spindle interactions with the rest
of the signal offset about 3.3%. The posterior spindle share was 97.4%.
With all ten epochs weighted equally, the spindle shares were 98.3%
frontally and 92.3% posteriorly. These are signed allocations, so individual
intervals can extend past 100%.

### A profile worth inspecting

Choose **81147** in the viewer and compare the full signal with the signal
without slow spindles. This was the largest absolute frontal change. The two
night powers were 9.05 and 21.22 µV². With slow spindles removed the same
recordings gave 6.30 and 5.95 µV². The gain-sensitive field alone gave 3.84
and 3.80 µV². Slow spindle counts rose from 13 to 18.

Two post hoc checks appear in [the numerical report](comparison.json).
When each profile was omitted in turn, the increase in frontal stability after
removing slow spindles ranged from 0.295 to 0.345. Across all profiles, signed
changes in slow spindle count and full frontal power had Spearman ρ of 0.577.
Count, amplitude, duration and timing varied together. These associations
cannot separate their individual contributions.

## What to change next

The [spindle generator](../../../src/core/generators/graphoelements.ts)
draws rate, class and amplitude using recording-level randomness. The
continuous sigma gains are participant-specific. On a new development panel,
separate stable participant differences from night variation in spindle
density first, then test amplitude and duration independently. Keep both
spindle classes. Evaluate the resulting rank stability alongside event rates,
waveform distributions, absolute power, regional association and within-person
variation. Maximizing stability alone would reward unrealistic repetition.
Independent paired human recordings are still needed to set and confirm targets.

## Design and limits

The [analysis plan](../../../prep/fixtures/sigma_stability_v1.json) specified
64 fresh development profiles (81101–81164) with two 300 s N3 recordings each
(81201–81328). These identities are separate from the Phase 12 comparison and
the earlier training profiles. The model remains
[frozen Pooled v9](../../../prep/fixtures/pooled_model_v9.json). The study uses
synthetic recordings only. The primary comparison removes both spindle classes
and examines frontal rank stability and the typical absolute night change.
The remaining contrasts are diagnostic.

The [generator probe](../../../prep/reference/sigma_panel.mts) produces three
matched runs for each recording seed. It makes the original EEG, a recording
with all discrete events muted at summation, and a muted recording with both
continuous sigma gains doubled. The same event list, respiration, ECG, regional
traits and other settings must be present each time. Only the intended gain
and event switches can change. The probe uses the same frozen model, event
projections and random streams as Phase 12.

| Voltage component | How it is isolated |
| --- | --- |
| Gain-sensitive field | Double both gains and subtract the ordinary event-free signal. This difference isolates the linear dependence on the gains. |
| Residual background | Subtract that field from the event-free signal. This retains other ongoing activity, sensor noise and artifacts. |
| Fast spindles | Replay fast spindle events with their original waveforms, onset samples, scalp weights, delays and gain. |
| Slow spindles | Replay the slow spindle class separately. |
| Other events | Replay the remaining discrete graphoelements, including slow oscillations. |

The first two components together form the event-free background. The
gain-sensitive field is only the part controlled by the regional sigma gains.
Other sources can also contain 11–16 Hz energy. Removing events preserves
the original event schedule and continuous activity. It does not simulate
how a living brain would compensate for their absence.

## From voltage to a night measurement

Frontal voltage uses mean(Fp1, Fp2) minus Cz. Posterior voltage uses Pz
minus mean(O1, O2). The [power calculation](../../../prep/reference/sigma_power.py)
uses the [paired-night protocol](../research-v1/README.md) with ten 30 s epochs,
separate reflected resampling from 256 Hz to 100 Hz per epoch, and fifteen
nonoverlapping two-second Hann windows per epoch. Each window is demeaned.
Sigma includes 11 Hz and excludes 16 Hz.

The calculation retains five individual powers and ten signed pairwise
products per lead per epoch. For each frequency bin and window,

```text
|X + Y|² = |X|² + |Y|² + 2 Re(X conjugate(Y))
```

A positive product reinforces the combined signal. A negative product
reflects cancellation. Removing a voltage removes its own power and every
product containing it. Each reconstructed condition gets its own median
across the ten epochs. The condition without spindle cross terms instead
sums the power of the combined spindle signal and the remaining signal,
keeping the product between fast and slow spindles. This is a calculation
on power, with no corresponding replayed waveform.

The five signed groups in the viewer partition the full signal's power.
Background includes its internal cross term, and spindles include theirs.
The spindle cross group covers both spindle types against all remaining
voltages. The final cross group covers nonspindle events against background.
To make the components add to the full median, each receives the same weights
as the full EEG's two central epochs, with equal weights across ties at each
rank. Subtracting that allocation from the median generally gives a different
answer than removing the voltage and reranking the epochs.

For each group, multiply its signed night change by the signed full change
for each profile. Sum these products and divide by the sum of squared full
changes. These shares sum to one. Negative shares offset other changes.
A few large differences can carry substantial weight. The shares describe
squared changes in power and do not partition rank correlations. A secondary
analysis replaces the night median with the mean across all ten epochs.

The [paired analysis](../../../prep/reference/sigma_stats.py) uses Spearman's
correlation across profiles and the median absolute change within a profile.
Contrasts are condition minus full signal. Percentile 95% intervals use 4,000
resamples with replacement of whole profiles. Both nights, both leads and
all conditions stay together. They measure sampling variation in the
simulations and exclude uncertainty in the model and measurement assumptions.

## Reproduction

Use the [project environment](../../../README.md#development-and-verification)
from the repository root. The offline check verifies the input identities
and recomputes the nine conditions, both aggregation methods, paired intervals,
and viewer from the [per-epoch terms](records.json). It does not regenerate
raw EEG. The [comparison](comparison.json) includes the complete night measures,
signed groups, term-level allocations, protocol, checks and measurement identities.

```sh
python -m prep.reference.sigma_report --archive
```

To regenerate the panel and reports locally, run

```sh
python -m prep.reference.sigma_evaluate --workers 6
python -m prep.reference.sigma_report
```

These commands use disposable raw files and write numerical results and
an offline viewer under `prep/out/phase13`. The archived files remain unchanged.
Use fewer workers to reduce peak memory. To keep one recording and inspect
the actual voltage components, give the recording seed, participant seed and
a new output directory.

```sh
node --experimental-strip-types --no-warnings prep/reference/sigma_panel.mts 81201 81101 sigma-example
```

Both files contain little-endian float64 microvolts. `full.f64` stores
21 channels by 76,800 samples. `parts.f64` stores six arrays of two bipolar
leads by 76,800 samples in the order listed in `meta.json`. The sixth is the
independently generated event-free signal and serves as a check on the first
two components. Raw sample digests are runtime-specific.

## Verification

All 128 original EEG recordings reconstructed across the 21 leads.
The largest voltage discrepancy was 1.14 × 10⁻¹³ µV. The largest discrepancy
between the reconstructed power and the independent Welch checks was
3.56 × 10⁻¹⁴ µV² or less. The panel contained 1,761 slow spindles, 468 fast
spindles and 3,928 other events. The tests also check a separate gain setting,
known cancellation examples, direct voltage removal, event delays, tied
epoch powers, invalid inputs and archive replay.

The [six-seed Reference checks](gates.json) reproduced the
[previous results](../pooled-v9/gates.json) except for identifiers and timing.
Ten arms passed. Positive G1a, G1b, G3 and G5 remain descriptive. On Windows,
502 Python tests, 226 Node tests and 24 Chrome tests passed, along with
TypeScript, the production build, literal checks, the registry, calibration
and projection checks. Local versions were Python 3.11.9, Node 25.5.0 and
Chrome 159. A clean Linux run remains outstanding.
