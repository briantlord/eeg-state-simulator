# Direction of slow scalp gradients

Use the signed score to compare matched forward, reversed and synchronous simulations.
**A passing epoch indicates consistent phase over short windows.** Two unrelated
oscillators can also pass, especially if their frequencies are stable. Timing at
the scalp alone cannot identify a neural pathway or conduction speed.

The [prespecified protocol](../../../prep/fixtures/individual_propagation_v1.json)
defines both electrode sets, the frequency band, all exclusions and the statistic.
The [measurement implementation](../../../prep/reference/propagation_v8.py) uses
only the recorded voltages and channel names. It has no access to the injected
source time series, projection weights or programmed delays.

## Electrode configurations

Each gradient subtracts the average of the second group from the average of
the first. An arbitrary signal added to all electrodes cancels. Anterior and
posterior gradients share no electrodes within a probe.

| Probe | Anterior gradient | Posterior gradient |
| --- | --- | --- |
| Primary | Fp1, Fp2 minus F7, F3, Fz, F4, F8 | T5, P3, Pz, P4, T6 minus O1, O2 |
| Lateral | F7, F8 minus C3, C4 | T3, T4 minus T5, T6 |

The lateral comparison excludes every electrode used in both earlier bipolar
probes. It shares four sites with the primary probe. It spans a shorter distance,
so agreement on direction matters more than agreement on delay. The analysis also
recomputes the primary score after omitting each of its 14 electrodes in turn.
The resulting range measures sensitivity to electrode choice.

## Signed score

Treat each 30-second epoch independently. Crop one second from each end, then
demean and apply a symmetric Hann taper to seven disjoint four-second windows.
For each gradient, require more than 0.1% of its spectral energy in 0.5–1.25 Hz
and more than $10^{-12}$ of the mean broadband scalp energy there. Keep a
window only when both gradients qualify. With fewer than five usable windows,
the epoch contributes zero to the score and has no delay estimate.

Let $A_{if}$ and $P_{if}$ be the Fourier coefficients of the two gradients in
window $i$ at slow-band frequency $f$. For $m$ usable windows, compute

$$
z_i = \frac{\sum_f A_{if} P_{if}^{*}}
{\sqrt{\sum_f |A_{if}|^2 \sum_f |P_{if}|^2}},
\qquad
Q = \frac{\sum_{i\ne j} z_i z_j}{m(m-1)}.
$$

The epoch score is $\operatorname{Im}(Q)$, bounded by −1 and +1. Reversing
time reverses the score. Inverting either gradient's polarity reverses each
$z_i$ and leaves the products unchanged. For a stable, single-frequency lag
the product doubles the phase angle. The score depends on both phase consistency
and lag, so it is neither a fraction of traveling waves nor a linear time scale.

The apparent delay is $\arg(Q)/(4\pi\bar{f})$ seconds, with $\bar{f}$ the average
power-weighted frequency across both gradients and the active windows. Count
delays within ±7.8125 ms or at or beyond ±187.5 ms as zero score. A positive
score means the posterior gradient occurs later within the retained range.
Large delays may alias into that range. This phase estimate has no unique
physical interpretation for overlapping sources.

For the separate consistency screen, enumerate all 128 choices of reversing
individual windows. Reversal conjugates $z_i$. Count the fraction whose
absolute imaginary score meets or exceeds the observed value before applying
the delay cutoffs. Retain a lag only when that fraction is at most 0.05 and
the epoch also passes the power and delay checks. The continuous score retains
weak contributions. This keeps all epochs in the denominator and avoids basing
a directional comparison on different subsets of successful epochs.

Each recording contributes one mean score. Intervals use 4,000 bootstrap draws
of whole recordings. Matched model contrasts should resample paired seeds.
Report the count of recordings contributing a supported lag beside any median
of those recording-level medians.

## Synthetic controls

The [control script](../../../prep/test_propagation_v8.py) uses ten synthetic
recordings with six epochs each per condition. The wave is a 1 Hz plane with
a delay of 50 ms per vertical coordinate unit on the montage diagram. Each
electrode has separate white noise and four independent slow tones. Direction
reversal preserves the nuisance realization. Values below show mean signed
score and 95% recording bootstrap interval. The last column counts epochs
retained by the consistency screen, out of 60 per probe.

| Signal | Primary | Lateral | Retained, primary / lateral |
| --- | ---: | ---: | ---: |
| Forward, amplitude 5 | 0.037 [−0.005, 0.073] | 0.042 [−0.001, 0.084] | 13 / 8 |
| Reversed, amplitude 5 | −0.044 [−0.086, −0.003] | 0.003 [−0.053, 0.063] | 13 / 9 |
| Synchronous field | −0.006 [−0.042, 0.031] | 0.000 [−0.035, 0.033] | 2 / 0 |
| Independent tones | 0.041 [−0.022, 0.107] | 0.024 [−0.056, 0.121] | 20 / 19 |
| Forward, amplitude 20 | 0.587 [0.556, 0.618] | 0.297 [0.274, 0.320] | 45 / 16 |
| Reversed, amplitude 20 | −0.600 [−0.627, −0.571] | −0.299 [−0.326, −0.273] | 49 / 13 |
| Independent tones reset each window | 0.000 [−0.015, 0.016] | −0.005 [−0.014, 0.005] | 1 / 0 |

The amplitude-5 test failed to separate directions reliably. The lateral estimate
even had the wrong sign for the reversed wave. The independent-tone control
showed why numerous consistent epochs can coexist with no actual propagation.
Phases persisting across windows violate the screen's exchangeability assumption.
The stronger waves and window-reset controls were added as follow-up diagnostics
without changing the measurement protocol. A low score can reflect an obscured
wave. A high consistency count alone cannot establish its presence.

Reproduce these controls from the repository root with the project's Python
environment.

```powershell
python -m prep.test_propagation_v8
python -m pytest prep/test_propagation_v8.py -q
```
