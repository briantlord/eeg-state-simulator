# Phase 16 · Processing lab

Application 0.23.0, Reference generator 0.18.1 · 13 December 2026

Open `prep/out/phase16/EEG-Simulator-0.23.0.html` in Chrome and choose
**Processing lab**. For a custom recording, open **Source mixer**, adjust
the sources and artifacts, then choose **Process mix**. The lab takes a
snapshot of the 30 s mix at 256 Hz. The original source controls stay intact.

## Three experiments to try

1. **Blinks + 60 Hz hum** starts with a 60 Hz notch. View Fp1, choose
   **Fit ICA**, then **Inspect**. Look for repeated, brief deflections with
   large frontal weights. Try excluding IC 1. Compare the red error trace,
   residual contamination and neural distortion. **Clear exclusions** restores
   the filtered mixture. **Reset** removes all processing.
2. **Muscle bursts + pops** starts with a 90 µV limit and 100 ms padding
   on each side. Reduce the limit, then compare time retained with neural
   energy rejected. Setting the limit to zero disables rejection.
3. **No added artifacts** is a negative control. Keep **Before added artifacts**
   as the target. Any error introduced by a filter or component exclusion
   reflects a change to the underlying recording. **Drift + ECG pickup** offers
   a second filter exercise with a 0.5 Hz high-pass.

The chart uses negative voltage up. Choose a shared scale and window,
then click the overview or drag the slider to move through time. Use the
arrow keys on the trace to examine samples. Scores cover the whole retained
recording regardless of zoom. The lead selector controls the traces and CSV.
The score switch selects either all 19 leads together or the displayed lead.

## What the lab measures

Let X be the delivered mixer output, S the same active neural tracks alone
and T the selected target. **Before added artifacts** keeps the original
Recording layer when audible, including sensor noise and breathing movement.
**Neural signals only** uses S. Both targets respect the mixer's gains, mute,
solo, bypass and reference decisions. An isolated artifact can have a zero
neural target. Changing T leaves the processed EEG and rejection times intact.

The processor P applies the following operations to all 7,680 samples.

1. Apply the selected fourth-order Butterworth high-pass and low-pass sections
   and a 50 or 60 Hz notch (Q = 30 per pass). Run the cascade forward and
   backward with odd reflection at the edges. This squares the one-pass
   magnitude response. Filtering is offline and edges can contain transients.
2. If enabled, fit deflationary cubic FastICA on the **filtered X only**.
   The fit centers channels and whitens with a covariance eigendecomposition,
   dropping directions at a relative eigenvalue floor of 1e-10. The algorithm
   uses deterministic starts, a cosine tolerance of 1e-6 and up to 150
   iterations per direction. The inspector flags unconverged directions.
   Components are ordered by absolute excess kurtosis. Fitting alone removes
   nothing. Excluding selected directions subtracts their centered projections
   while preserving channel means. A filter change clears the exclusions.
3. Apply the same filters and fixed exclusions to T and S. The optional
   simulator hint displays the absolute Pearson correlation between each
   fitted activation and the filtered difference X − T projected onto that
   direction. Correlation can reflect a mixture of sources. A high value
   alone does not establish that a component can be discarded safely.

The following quantities are evaluated sample by sample.

| Quantity | Definition |
| --- | --- |
| Input error | X − T |
| Output error | P(X) − T |
| Residual contamination | P(X) − P(T) |
| Target change | P(T) − T |
| Neural distortion | P(S) − S |

Residual contamination plus target change equals output error exactly up
to floating-point roundoff. Their RMS values generally do not add. The
reported neural distortion is conditional on the fit learned from X.
Fitting ICA to S separately would answer a different question.

**Rejection runs last.** If any processed lead exceeds the absolute limit,
the lab excludes that time on all leads, extending each side by the selected
padding rounded to the nearest sample. Both error scores and all change
scores use the same remaining times. The pooled value is the square root
of mean squared voltage over retained samples and leads. Neural distortion
as a percentage uses the retained neural RMS as denominator. Rejected
neural energy is the fraction of full-recording neural sum of squares in
excluded intervals. Undefined scores appear as dashes and JSON nulls.
Rejecting difficult intervals can lower the scores without improving the
remaining samples. Check the retained fraction before comparing settings.

## Reproduction and checks

**Save report** writes the recipe, processing settings, selected lead, per-lead
and pooled scores and the fitted scalp maps of excluded components. **Open file**
accepts the report or a Phase 14 or 15 mixer preset. Loading a report recomputes
the results. Excluded indices are zero-based in JSON. The app checks the
version and exact excluded maps before accepting a restored exclusion.
Keep the original app and browser version for reproduction. **CSV** includes
the target, input and rejection mask at every original timestamp. The five
output fields are empty for rejected samples.

Run `npm run standalone` followed by
`node docs/validation/lab-v1/check-offline.mjs`. With the network disabled in
Chrome 159.0.8154.58 on Windows, the checker read 57 CSV exports, verified
timestamps, masks and the error identity, recomputed each per-lead and pooled
RMS score from exported voltage columns, and reproduced the saved ICA report
byte for byte. The examples use the eyes-closed wake preset, seed 20260728
and linked mastoids.

| Condition | Input RMS error | Output RMS error | Residual RMS | Neural distortion RMS | Retained |
| --- | ---: | ---: | ---: | ---: | ---: |
| Blinks and hum, notch | 19.37 µV | 5.14 µV | 5.07 µV | 0.83 µV | 7,680 |
| Same recording, notch and IC 1 excluded | 19.37 µV | 2.75 µV | 1.38 µV | 2.15 µV | 7,680 |
| Muscle bursts and pops, rejection only | 3.31 µV | 3.31 µV | 3.31 µV | 0.00 µV | 7,228 |

A separate stress check covered all 30 combinations of state and reference
with seed 123456, all eight artifacts enabled, 0.5 and 40 Hz cutoffs, a
60 Hz notch, IC 1 and 2 excluded and a 150 µV limit. Switching targets
preserved the processed samples and rejection mask exactly in every case.
The maximum discrepancy in the error identity was below 3 × 10⁻¹⁴ µV.
Six of the 558 fitted directions failed the convergence criterion. Use
the inspector warnings when deciding which components to exclude.

Excluding IC 1 in this particular example increased neural distortion from
7.35% to 19.14% of neural RMS. The rejection example discarded 5.94% of
neural energy. These checks establish internal consistency for synthetic
signals. Short recordings, correlated sources and imperfect convergence
can make components unstable. A component number has no fixed meaning
across recordings, settings or browser versions.
