# Slow-wave scoring and calibration contract

Scorer identity: `central-halfwave-cascade-v2`. Implementations: `src/analysis/aasm.ts` and
`prep/gates/g5_aasm_n3.py`. This is an operational slow-wave occupancy proxy. It does not replace
visual sleep scoring or claim that a central derivation is the universal recommended montage.
The [AASM montage clarification](https://aasm.org/wp-content/uploads/2017/11/Summary-of-Updates-in-v2.1-FINAL.pdf)
distinguishes recommended frontal measurement from central measurement under specified acceptable
montages. The project's named calibration remains C3-A2 for continuity with its stated fixture.

1. Subtract the contralateral mastoid from the named scalp channel. Default: C3-A2.
2. Read the scoring band, order, amplitude threshold, and occupancy threshold from the registry.
3. Cascade an even-order Butterworth high-pass at the lower edge with an equally ordered
   low-pass at the upper edge. This is explicitly different from a frequency-transformed
   Butterworth bandpass. TypeScript uses biquad sections; Python independently designs the
   two filters with SciPy and concatenates their second-order sections.
4. Use forward/reverse filtering with odd reflection and steady-state initial conditions.
   Padding is explicitly `3 * (2 * sectionCount + 1)` samples. This matches the even-order
   convention documented for [SciPy sosfiltfilt](https://docs.scipy.org/doc/scipy/reference/generated/scipy.signal.sosfiltfilt.html).
   Reject non-finite input and records no longer than the required padding.
5. Split the filtered signal at changes of `sample < 0`; zero is nonnegative. Include the
   final sample in the last half-wave. Ignore half-waves shorter than two samples.
6. Count a half-wave's samples when twice its maximum absolute amplitude meets the registry's
   peak-to-peak threshold. Divide by the complete epoch sample count. This is the project's
   operational amplitude/occupancy approximation, not a claim of equivalence to expert labels.

The TypeScript and SciPy test compares filtered samples as well as final occupancy for silence,
multiple sine amplitudes, offset/edge transients, and the actual calibration record. Floating-point
sample agreement uses numerical tolerances; occupancy must agree exactly for these fixtures.

## Calibration and release configuration

`src/core/profile.ts` owns the released mechanisms. `src/core/release.ts` supplies the calibrated
SNR to the browser, continuous overview, and exporter. Low-level `composeState` remains available
for explicitly constructed experiments. The exporter's `--profile isolated` is a named fixture
with movement, amplitude, and exponent respiratory modulation off; G4 requests it explicitly.
Individual overrides remain independent, including `--respiration-mode natural|regular`.

Calibration uses the released configuration on its named N3 seed/epoch, with infra-slow gain held
neutral. This isolates the carrier/event amplitude from the phase of a partially observed slow
gain cycle. G5 restores released modulation and uses other seeds. Bisection finds a passing point
within a bracket; interference means global monotonicity or a global minimum is not asserted.

The calibration retains full precision and replays the exact serialized value before returning
success. It records the scoring version, generator version, profile, resolved fixture options,
and content fingerprints. `npm run calibration:check` replays the checked-in artifact without
writing; `npm run build` runs that check before bundling. Verification also replays it. Registry, projection,
and implementation fingerprints canonicalize CRLF to LF so Windows checkouts agree with Linux.
The separate calibration-file SHA-256 identifies the actual exported artifact bytes.

Exports record the resolved options, profile and provenance in the manifest. A stale calibration
is an error, not a fallback to 0 dB. The initial clinical segment is tested byte-for-byte against
the exporter at identical seed, state and duration. Later clinical segment joins receive a
presentation-only boundary correction; scientific analysis uses one continuous exported record
or the continuous full-band view.

## Schema migration

Generators **0.12.0 through 0.18.0** write epoch/physiology schema **9** and event schema **3**. Recreate
earlier exports with their original seed, state, duration and options to obtain the new fields.
Keep previously generated batch datasets separate. A record's fingerprint changes with the
registry, projection, montage and implementation. Use the original revision to resume a
previous batch. Python reads schemas 7, 8 and 9 with version-specific checks. The current
exponent CLI requires schema 9. Use the matching CLI for earlier exports.

### Experimental sleep spectra

Version 0.13.0 adds an optional `spectralModel` setting. An absent setting selects the
reference. A value of `hmc-v3` requests the frozen experimental fit. The option in the
manifest records the request. Only sleep sidecars identify the applied fit under
`truth.spectralModel`. Its `backgroundRmsUv` is the nominal source RMS after applying
both the baseline and the fitted background multipliers. The RMS for each periodic source
includes its fitted multiplier before SNR and physiological modulation. The two aperiodic
components use the same exponent and their legacy `rmsFraction` values denote variance shares.

The calibration and scientific regression suite exercise Reference. The paired spectral
study uses different seeds and durations and evaluates both choices. HMC v3 N3 reached the
occupancy criterion in zero of 60 five-minute-test epochs. Keep Reference for the scoring
demonstration. See [the paired checks](validation/0.13.0/README.md).

Version 0.14.0 adds `hmc-v4`. Its only difference from HMC v3 outside N3 sleep is model
identity. Both requests yield Reference during wake. In N3 the epoch sidecar also contains
`truth.slowWaveModel`, the seven parameters in the [locked model](../prep/fixtures/n3_model_v4.json).
The slow background and continuous delta receive a shared, bounded, time-varying gain.
Reported RMS and variance shares describe nominal sources before this gain. Observed
signal power also depends on the gain history, source mixing and reference.

Version 0.15.0 adds `regional-v5`. Its N3 runs retain v4 event timing and carry
`truth.regionalModel` with the frozen recipe, participant seed and four amplitude traits.
The seed is null for the neutral prototype. Zero is a valid individual. The effective
slow gain for a region is its trait times the global trait times the recipe's slow scale,
before accounting for envelope shape and whole-record energy normalization. Static
projection weights identify templates. The recipe specifies the relative power assigned
to each template. See [the regional comparison](validation/0.15.0/README.md).

Version 0.16.0 adds `traveling-v6`. In N3, `truth.travelingModel` gives the
[frozen recipe](../prep/fixtures/traveling_model_v6.json). The effective delay per step in samples
is `round(stepSeconds × fs)`. The anterior-to-posterior path has two steps. Forward and
reverse components affect continuous delta carriers before projection. The mode exponent
acts within each spatial family. The sigma correction acts only on the background.
The v5 participant gains and scheduled event list are preserved. Do not interpret a
scheduled slow oscillation as an observed traveling event. See [Phase 5](validation/0.16.0/README.md).

Version 0.17.0 adds `adaptive-v7`. Only N3 carries `truth.adaptiveModel`. Its
`recipe` gives the scalar coefficients and `sigmaGain` the realized multiplier.
The reader checks both against the fixed model and participant seed. The two
19 × 19 residual maps and three signed 21-channel fields live in the
[frozen fixture](../prep/fixtures/adaptive_model_v7.json) covered by the source fingerprint.
The inherited v6 recipe describes the base. Use `adaptiveModel.recipe.flatten`,
`baseWaveShare` and `forwardShare` for the effective settings. The v7 slow field
uses the v6 delay step. The two spatial maps operate on continuous neural activity
before scheduled events. A stored source RMS describes the signal before those maps.
See the [direction controls](validation/0.17.0/README.md).

Version 0.18.0 adds `individual-v8`. Only its N3 records carry
`truth.individualModel`. It contains `recipe`, `frontalGain` and `posteriorGain`.
The [frozen coefficients](../prep/fixtures/individual_model_v8.json) and
participant seed determine both amplitude gains. The reader checks the
inherited adaptive model with `sigmaGain` equal to one. The earlier
`regionalModel` still uses the actual participant seed. A blank participant
keeps the fixed frontal and posterior offsets. Zero selects a participant.
Changing the recording seed preserves these gains and produces a new
realization. See the [two-night controls](validation/0.18.0/README.md).

V4, v5, v6, v7 and v8 N3 slow oscillations have `params.trainFollower`. A value of 1 means the event
starts at the end of the preceding draw in the same slow-oscillation substream. Find its
parent by decrementing the last ordinal of the event ID. Another event can intervene in
time order. Rounding start and duration separately can leave a one-sample gap or overlap.
Followers carry the realized respiratory phase with `respCoupled=0` and `respHazardKappa=0`.
They inherit timing from the train and cannot be treated as an independent uncoupled control.
A fitted source may exceed the reference frequency and amplitude bounds. Use the actual
event metadata for replay. See the [schedule audit](validation/0.14.0/schedule.json).

The [Phase 3 comparison](validation/0.14.0/README.md) reports the central half-wave proxy,
YASA detections and scheduled injections separately. Neither detector establishes a clinical
sleep stage. The primary unit is a participant or matched seed, with separate epoch counts.

### Infra-slow truth

For each cortical source mode, `realizedBandPowerUv2` now contains the two **weighted**
mean squares. Add both values and `realizedBandCrossTermUv2` to reconstruct
`realizedAdditiveMeanSquareUv2`. Its square root is `realizedAdditiveRmsUv`. A finite
window can give a negative cross term. Do not multiply these powers by the allocation
fractions a second time. Older exports reported unweighted powers.

Each modulation entry records the target source, target mode IDs, driver mode IDs and
realized gain RMS. The released N3 configuration includes both delta and theta.
The calibration fixture still disables this modulation. G5 evaluates the released setting.

### Scheduled events and sampled support

Use the run-level `events.json` for counting. Each `id` combines seed, named stream and draw
ordinal within a run. Epoch sidecars repeat a crossing event with the same ID and run-relative
sample indices. Each event retains its continuous `onset` and `duration` for scheduling and
physiological phase. The nominal source scale `amplitude` is in µV.

The `projection` object gives the undelayed start and source length in samples, sampling rate,
signed weights and integer delays in manifest order. For channel `c`, source sample `i` lands at
`startSample + delaySamples[c] + i`. The half-open interval
`[observedStartSample, observedEndSample)` bounds all nonzero-weight channels after clipping to
the recording. Empty support contributes no samples. A run boundary can set `truncated`.
The display list `channels` contains absolute weights above 25% of the event's largest absolute
weight, strongest first. The epoch-level `projectionWeights` field retains static patch
templates for G6.

Call `replayEventWaveform(event)` from the generating version of
[`graphoelements.ts`](../src/core/generators/graphoelements.ts) for the isolated source. Spindles
carry the random-stream state needed for the phase and frequency jitter. Multiply by
`projection.weights[c]` and `truth.graphoelementGain`, clip to the record, then sum events
before re-referencing. The isolated voltage range at the recorded channel is
`projection.peakToPeakUv[c] * truth.graphoelementGain`. Compute a re-referenced range from the
replayed voltages. Subtracting two peak-to-peak values would discard polarity and delays.
Matched nulls retain the identical schedule with `graphoelementsSuppressed` true and zero gain.

### G3 spindle recovery

YASA sees a continuous Cz record. Every unsuppressed fast or slow spindle with recorded samples
enters the comparison. The random `inclusionTag` and the display list have no role in eligibility.
Process injections by onset and assign the unused detection with greatest overlap if it covers
strictly more than 20% of the observed injection. Both subtypes share one assignment. Report the
median of the per-seed F1 scores and pooled recall by subtype. A missed detection can reflect
a weak projection at Cz. The matched null removes all graphoelements, including K-complexes.
For legacy event lists the scorer uses the clipped scheduled times. Exact replay requires schema 3.

### Respiratory harmonics

Fit a baseline and both phase components jointly. With response
`a + b cos(phase) + c sin(phase)`, the voltage amplitude is `hypot(b, c)` in µV. For band
amplitude, fit the running RMS envelope and divide the harmonic magnitude by its fitted baseline
`a`. The reported time mean can differ from that baseline when breath timing is asymmetric.
The peak phase is `atan2(c, b)` for a nonzero harmonic. Unsupported fits return unavailable
values. A constant voltage has zero harmonic amplitude. An absent carrier has undefined
fractional depth. The RR summary and paired exponent probes share the same regression.
