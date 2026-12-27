# Phase 19 · Compare processing pipelines

[Back to the studio guide](README.md)

**Compare** runs two processing methods on the same synthetic recording and
the same target. Use **Process** to configure A, then choose **Compare** and
edit B. **Copy A to B** gives you a control before changing one setting.
**Reset B** switches processing off in B.

Start with a single comparison. Look at the traces for each method, then check
how much data both retained. Choose a lead and frequency band to inspect
spectral and event measures. The **Source** selector changes which simulated
track is measured in isolation. It leaves the mixture and the ICA fit intact.

## Experiment 1 · Does removing a blink damage alpha?

1. In **Process**, select **Blinks + 60 Hz hum**. Keep the 60 Hz notch.
   Choose **Before added artifacts** as the target. Leave ICA off in A.
2. In **Compare**, choose Fp1, alpha and the Alpha source. Use **Copy A to B**.
   A and B should match.
3. Enable **Fit ICA** in B and exclude IC 1. Compare the processed and error
   traces. Check neural distortion and the isolated Alpha change.
4. For a repeated test, choose five seed pairs, keep B's settings fixed and
   explicitly opt into reapplying the same kurtosis rank. Run the benchmark.
   Inspect the convergence warnings and download the CSV.

The following measurements came from the comparison engine in Node 25.5.0
on Windows. Both seeds started at 20260728 with linked mastoids and the
30 s eyes-closed wake preset. These are example results, not pass thresholds.

| First recording | A · notch | B · notch and IC 1 excluded |
| --- | ---: | ---: |
| Output error, 19 leads | 5.14 µV RMS | 2.75 µV RMS |
| Neural distortion, 19 leads | 0.83 µV RMS | 2.15 µV RMS |
| Isolated Alpha change, 19 leads | 0.035 µV RMS | 0.138 µV RMS |
| Fp1 alpha peak | 10 Hz | 10 Hz |
| Fp1 alpha power, target 11.15 µV² | 12.59 µV² | 9.30 µV² |
| Fp1 error within six blink windows | 54.22 µV RMS | 6.70 µV RMS |
| Shared samples | 7,680 | 7,680 |

Both methods found the target peak frequency. B reduced blink-window error
but altered more neural activity. The Fp1 spectrum measures the complete
processed mixture, so it can change even when the isolated Alpha track
changes little.

Across five seed pairs the median errors were 5.13 and 2.75 µV RMS.
Median neural distortion was 0.83 and 2.15 µV RMS. In this run, IC 11 in
the second fit and IC 17 in the fifth fit did not converge. Neither was the
excluded component. Check the CSV before drawing conclusions about ICA.

## Experiment 2 · What did rejection actually recover?

Select **Muscle bursts + pops** in **Process** and choose **Reset** to remove
the example's preset rejection in A. In **Compare**, reset B and use 100 ms
of padding. Choose one seed pair and vary the rejection limit in B over
`0,90,50,30` µV. Zero disables rejection.

| B limit | Shared samples | A error | B error | Neural energy rejected by B | Shared spectral windows |
| --- | ---: | ---: | ---: | ---: | ---: |
| Off | 7,680 | 6.23 µV | 6.23 µV | 0% | 14 |
| 90 µV | 7,228 | 3.31 µV | 3.31 µV | 5.94% | 5 |
| 50 µV | 5,396 | 0.80 µV | 0.80 µV | 38.51% | 1 |
| 30 µV | 578 | 0.10 µV | 0.10 µV | 96.15% | 0 |

A never changed. Its score changed because the two methods shared a
different subset of times in each row. Rejection alone left every retained
voltage unchanged. At the strictest limit there was no intact four-second
window for estimating power, even though some individual samples remained.

## Reading the measurements

- **Shared time.** Each pipeline rejects an entire time point when any
  processed channel exceeds its absolute limit, including its selected
  padding. Each trace shows that pipeline's own gaps. Paired measurements
  use the intersection of their retained samples. With no overlap, matched
  scores are undefined. The summary counts only pairs with overlap as valid.
- **Coverage.** Time retained and neural energy lost use each pipeline's
  own mask. Energy loss is the fraction of the original neural sum of
  squares inside rejected samples. A pipeline may lose disproportionate
  neural energy by rejecting brief, large deflections.
- **Recovery.** Voltage scores pool squared differences across 19 scalp
  channels and shared times before taking the square root. The target is
  either the mix before added artifacts or the neural tracks alone.
  The [processing guide](../lab-v1/README.md) defines residual interference,
  target change and neural distortion. Their signed signals combine linearly.
  Their RMS values generally do not.
- **Source change.** Measure the selected active track after automation,
  gain and reference. Apply the same filters and ICA exclusions fitted on
  the contaminated recording. Compare the resulting isolated track with
  its original voltages. Relative change divides by the original source RMS
  on shared samples. A muted source or zero retained source energy leaves
  its scores undefined. This test uses known simulated source contributions.
- **Spectrum.** On the chosen lead, use four-second symmetric Hann windows
  with 50% overlap, mean removal and 0.25 Hz bin spacing. Keep only complete
  windows within the shared mask on the original time grid. Average the
  periodograms first, then select the largest in-band bin and sum in-band
  power density times the bin width. Both band endpoints are included.
  The registered bands are delta 0.5–2 Hz, theta 4–7 Hz, alpha 8–12 Hz,
  sigma 11–16 Hz and beta 15–25 Hz. Zero power gives no peak.
- **Event windows.** Use active artifact spans, a quarter second on either
  side of ECG R markers and timeline markers, and one second from each
  active spindle onset. Windows clip at the recording boundaries. Drop a
  window if either method rejected any part. At the chosen lead, compare
  the time of the largest absolute voltage against the corresponding peak
  in the target. Use the earliest tied peak, omit either-waveform-zero
  cases from timing and report mean absolute shift in milliseconds.
  Event RMS error pools the samples inside usable windows. Overlapping
  annotations each contribute a window. These are measures of signal
  preservation inside known windows. They do not estimate detector accuracy.

## Reproduction and limits

A benchmark accepts up to 20 seed pairs and ten distinct values for one
setting in B. Both seeds increase by one per trial. The engine checks the
entire range before starting. Every B setting in a trial sees the same input
and unchanged A. Each pair has its own common mask. The table reports
medians by B setting, while **Download CSV** preserves individual pairs.
Blank values indicate undefined measurements. Save the project alongside
the CSV to retain the complete source, artifact and timeline configuration.

ICA fits depend on the observed samples and filters. For repeated seeds
or filter sweeps that change a fit with exclusions, the simulator requires
explicit consent to reuse ranks ordered by absolute excess kurtosis.
A given rank can identify a different source in another fit. The CSV lists
excluded and unconverged ICs with one-based display numbers. Rejection
threshold changes alone do not alter a fit. A sweep is a sensitivity test
on synthetic data. Review coverage, unconverged components and individual
trials before interpreting a median.

Run `node --test --experimental-strip-types test/compare.test.ts` from the
project root for the focused checks. They include disjoint masks, a known
two-tone spectrum, injected peak delays, source projection with the observed
ICA fit, invalid seed ranges, paired sweep progress and a late event in a
60 s timeline.
