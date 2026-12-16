# Phase 10 | Fixed recording and paired high-pass experiment

**Application 0.20.0 · Generator 0.18.1 · 13 December 2026**

Use **Fixed recording** to compare two high-pass settings on one continuous synthetic recording. Choose **Generate recording** for a fresh simulation or **Replay saved report** to check an earlier result. **Live preview** retains its own playhead and 90-second display segments.

## Try the experiment

1. Open **Fixed recording**, leave the starting settings unchanged and generate 300 seconds. Select Fz with linked mastoids. Leave A at 0 (bypass) and B at 0.5 Hz. The filters share a reference, source signal, sampling rate and analyzed interval.
2. Compare the traces against the belt. Click a trace or use the shared sample slider. Narrow the time view or change sensitivity. The spectrum and amplitude estimates still describe the entire retained interval.
3. Hide **Show generator truth**. Predict how much of the measured breathing-related voltage comes from electrode motion. Reveal the isolated contribution and compare it with the fit to the complete mixture.
4. Set the crop to 60–180 s. Both arms keep their original filtering history. Try identical cutoffs as a control. Then try B at 0.005 Hz to see why a long settling time can leave no supported samples.
5. Save the JSON report with the samples. Reload that report in the same application and browser. The app replaces the active recording only after exact replay succeeds.

## A worked example

The [full report](report.json) and [crop report](crop.json) share the same 21-lead SHA-256 digest. Each used the Reference model, eyes closed, seed 20260728, natural breathing, 256 Hz and the released mechanisms. All 30,720 CSV data rows in the crop matched the corresponding rows in the longer comparison, including both filtered values, belt and phase.

| Matched measurement | A, bypass | B, 0.5 Hz |
| --- | ---: | ---: |
| Fitted breathing-related voltage in the EEG mixture | 9.057 µV | 0.763 µV |
| Fitted voltage from the isolated movement component | 8.998 µV | 0.755 µV |
| Modulation of the fitted spectral exponent χ | 0.01121 | 0.01131 |

For this recording the higher cutoff substantially reduced the direct breathing-related voltage. The estimated modulation of χ changed little. This comparison describes a synthetic realization. It cannot establish that the same effects occur in a human recording or that the fitted harmonic identifies a neural source.

**Filter support.** The full record contained 76,800 samples. The fourth-order Butterworth high-pass in each direction required 1,471 samples at each end under the project's pole-decay guard. The shared interval was [1471, 75329), comprising 73,858 samples. A requested crop in seconds is rounded to the nearest sample. Both filters run on the complete referenced signal before the shared supported crop is taken. The measurement is unavailable with fewer than four supported seconds or inadequate respiratory phase coverage. Short intervals can still be noisy. The zero-phase result uses future context.

**Voltage and modulation.** A sinusoid fitted to the true respiratory phase with an intercept measures a voltage amplitude. The movement-only comparison reconstructs the injected belt waveform, signed projection and reference, then follows the same filtering path. The fit to the complete mixture also includes unrelated activity. Separately, χ is the fitted 2–40 Hz log-power slope exponent in 2 s windows at 0.25 s hops. Its estimated modulation is dimensionless. Mixing, windowing and a high-pass entering the slope band can affect the estimate. The nominal source modulation depth is not a predicted scalp value.

**Spectrum.** Each arm uses the same sample interval, physical axes and mean-removed Hann periodogram. The first resolvable frequency is 1 / retained duration. Zero padding changes plotted bin spacing. It adds no frequency resolution. The shared trace window may show only a small part of the analyzed interval.

## What to save

| Download | Contents |
| --- | --- |
| Report JSON | Versioned recipe, released defaults, model fingerprints, comparison settings, intervals, estimates, units and SHA-256 digests. Contains generator truth even when hidden in the interface. |
| Paired samples CSV | Absolute sample index and time in seconds, referenced raw EEG, A and B in µV, belt and phase. Only the shared retained interval is exported. |
| Full EEG F64 | All 19 original scalp leads followed by A1 and A2 before referencing. Channel-major little-endian float64, one complete time series per lead. Channel order and sample count are in the report. |

The existing command-line epoch export and batch formats are unchanged. These three browser files are specific to the fixed experiment. They contain synthetic data. The browser keeps the current record in memory until the page closes or a replacement succeeds.

## Reproduction and independent checks

Use the project's installed dependencies. The following commands assume the example downloads were saved under the names shown.

```sh
npm run standalone
node docs/validation/0.20.0/check-offline.mjs
npm run replay -- report.json samples.csv raw.f64
python docs/validation/0.20.0/check_pair.py report.json samples.csv raw.f64
```

The [offline check](check-offline.mjs) loads both archived reports with networking disabled. Exact replay requires a matching runtime. See the runtime comparison below. The replay command checks report structure and settings. When supplied, the CSV and F64 check the decoded sample digests, times, measured voltage amplitudes and referenced derivation. The independent [NumPy and SciPy check](check_pair.py) is for the linked-mastoid example. It reconstructs Fz from the full raw file, uses a separate Butterworth implementation with no padding and fits breathing phase by least squares. The [largest absolute voltage difference](independent.json) was 5.55 × 10⁻¹² µV or less.

**Exact regeneration depends on the runtime.** In Chrome 159.0.8154.58 on Windows, the standalone HTML replayed the production site's report with exactly matching results while offline. The same recipe in Node 25.5.0 differed by up to 3.73 × 10⁻¹¹ µV across the original lead samples. The strict `--regenerate` option correctly rejected that change. Use it for matched runtimes. Keep the original data files when byte identity matters. A checksum compares data with the supplied report and does not establish who created the report.

All [14 validation arms](gates.json) matched Phase 9 apart from run identifiers and timing. Ten passed and four remain descriptive. Local verification covered 222 Node tests, 362 Python tests, 22 Chrome tests, the 299-row registry, 94 projection entries, calibration, literal checks, TypeScript and the production build. A separate offline smoke test loaded all three workers without any HTTP requests. Other browsers and Linux CI remain untested.

## Release 1.1.0 runtime comparison

The original [report](report.json) and [crop](crop.json) remain unchanged. Chrome 159.0.8154.58 on Windows x64 reproduced both. On Linux x64, Chromium 153.0.8010.12 and Chrome 158.0.8127.88 agreed with each other on both the [full recording](linux-x64-1.1.0/report.json) and [crop](linux-x64-1.1.0/crop.json). The Linux reports record the 1.1.0 application identity. Both runs used the same seed, recording and comparison settings as the original reports. See the [browser comparison](https://github.com/briantlord/eeg-state-simulator/actions/runs/49879086419).

The largest difference in recovered amplitude across these reports was 7.78 × 10⁻¹⁴ µV or less. This is a comparison of summary measures. It does not bound the largest single-sample difference. The raw sample digests differ. The offline check requires exact reproduction of the appropriate pair and explicit rejection of both mismatched reports. The 10⁻¹² bound in that test compares summary measures across platforms only. The application still checks sample hashes and every reported value exactly.
