# Phase 14 | Neural source mixer

Application 0.21.0 · Reference generator 0.18.1 · Preset format `eeg-source-mixer-v1`

## Try a controlled edit

Open **Source mixer**. Its initial state, recording seed and reference come
from Live preview. The mixer generates its own unfiltered 30 s Reference epoch
at 256 Hz. It keeps the same recording while you edit. The live playhead,
filters, optional sleep models and fixed-recording measurements stay separate.

1. Select **Wake (eyes closed)** and **linked mastoid**. Use seed `20260728`.
2. Select **O1** on the scalp map. Click **S** on Alpha to isolate its waveform. Use **Lock scale** on the map.
3. Reduce gain to **0.50×**. Compare the electrode RMS and blue spectrum with the original. Move Peak from **10** to **12.5 Hz**.
4. Switch between **Mix**, **Source** and **Original**. All three use the same window, reference and display sensitivity. Clear solos to restore the other inputs. The arrow beside a source restores its preset values.
5. Save the preset and the mix CSV, reset the mix and reopen the preset. The CSV contains sample number, time in seconds and 19 scalp voltages in µV after referencing. The preset stores the recipe, including mute and solo. Keep the CSV for exact archival use across browser versions.

**M** excludes a source. **S** includes it in the solo group and clears its mute.
More than one source can play in solo. Selecting a muted source previews its
settings without inserting it. **Source** always shows its post-gain signal
before mute or solo. **Mix** always shows the actual output. The map has its
own signal selector. Select leads with a click or the arrow keys.

Loading a new state resets the source settings. Changing the recording seed
keeps the controls. **Reset mix** restores the current state's original signal
at the current seed and reference. The mixer keeps its settings across tab
changes until you close the page.

## What each control changes

| Source | Effect |
| --- | --- |
| Alpha | Retune the damped oscillator, change sharp-mode bandwidth or increase the contrast of its existing burst envelope. |
| Beta and theta | Move the band center. Tilt the projected field forward or back while preserving total energy. |
| Delta | Retune the band and vary signed front-to-back delay. Delay uses fractional sample interpolation with reflection at the leading edge. |
| Spindles | Auto replays native spindle events. A manual rate places a specific number of jittered bursts using a separate stream and N2 templates. Duration scales individual lengths and frequency shift offsets each carrier. **Next spindle** jumps to an onset. |
| Sleep events | Scale the K-complexes in N2 or slow waves in N3 separately from spindles and continuous delta. A short epoch may contain no events. |
| Aperiodic | Reshape the projected spectrum with a common zero-phase transfer derived from the target and original knee spectra. Shape edits preserve aggregate RMS. The power offset applies an additional dB gain. N3 retains its second knee. |
| Infra-slow | Choose broadband voltage or a projected tone scaled to the original aggregate RMS. The separate depth setting changes broadband modulation of the background and rhythms, even while the voltage is muted. Set depth to zero to disable modulation. |
| Connectivity | Add a driver and target using separate lead-field patches. Synchrony controls the shared signal's phase jitter. Lag shifts the target phase. Coupling controls the shared amplitude fraction. These are injection settings. Scalp connectivity also depends on projection and reference. |
| Recording | Control respiratory movement and sensor noise together. Respiratory modulation within cortical sources remains intact. |

## Interpretation and implementation

The original is the released `composeState` output. The worker replays seeded
rhythms, event waveforms and delays, additive infra-slow fields, respiratory
movement and sensor noise. Subtracting these components leaves the aperiodic
field with its original tilt and modulation. This separation is possible
because the simulator has access to its own draws and event truth.

The worker caches individual tracks and sums active components before
rereferencing. Gain, mute and solo reuse the waveforms. Modulation depth is
a shared control and rerenders its dependent sources. Reset uses the original
array to avoid summation roundoff. The recording layer remains separate for
future artifact controls.

Map shading interpolates 30 s electrode RMS using inverse squared distance.
The color range follows the maximum until locked, when higher values saturate.
The chart shows whole-epoch Welch spectra with 4 s Hann windows and 50% overlap.
Only the trace is scrubbed. A 30 s epoch cannot resolve a complete cycle below
1/30 Hz. Use the continuous view for longer observations. These edits are
synthetic experiments with illustrative ranges. Reference calibration and prior
validation do not establish the realism of edited mixtures.

## Verification

- All six states and five references matched released samples byte for byte at neutral settings. Component sums agreed within 10⁻⁹ µV on all 21 leads before referencing. Independent background and muted-source runs checked the separation.
- Tests covered gain, multiple solos, silence, added sources, propagation, modulation, coupling, spectrum shaping, empty epochs, stable event timing, malformed presets, stale worker replies and keyboard navigation.
- Chrome 159.0.8154.58 ran the standalone app offline on Windows. Both archived 0.20.0 fixed-recording reports replayed exactly. Changing a measurement creates a 0.21.0 report.

An independent periodogram of the exported O1 samples in the example above gave the following results. The peak is the strongest 7–14 Hz bin over 30 s. A stochastic resonance can peak slightly away from its target.

| Solo alpha settings | Measured peak | RMS |
| --- | ---: | ---: |
| 10 Hz, 1.00× | 9.93 Hz | 9.947 µV |
| 10 Hz, 0.50× | 9.93 Hz | 4.973 µV |
| 12.5 Hz, 0.50× | 12.40 Hz | 4.715 µV |

Run these checks from the project root with dependencies and Chrome installed.
The offline check compares CSV hashes after reset and preset reload.

```sh
npm run standalone
node docs/validation/mixer-v1/check-offline.mjs
node --test --experimental-strip-types "test/mixer-*.test.ts"
npm run test:browser -- mixer.spec.ts
```
