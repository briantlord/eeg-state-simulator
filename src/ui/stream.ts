/**
 * The live streaming buffer.
 *
 * The buffer provides scroll-back and a stable interval for comparing analyses.
 *
 * Segments are generated ahead of the playhead and consumed in order. Each segment is one
 * `composeState` call, so within a segment the signal is exactly what the exporter would
 * write. ACROSS a segment boundary there is a discontinuity, and that is a deliberate,
 * bounded compromise:
 *
 *   The harness never reads this buffer. It reads exported epoch directories, which are
 *   generated as one continuous run precisely because a block-rate artefact there landed on
 *   g4_f2 (Finding 8). The display's boundary occurs once per `display_buffer_s` and is
 *   crossfaded; nothing scientific is measured across it.
 *
 * If that ever stops being true — if a gate or a published number is ever computed from the
 * live view — this buffer must be replaced by continuous synthesis, not patched.
 */
import {
  composeState,
  releasedInfraSlowDriverIds,
  releasedInfraSlowTemporalConfig,
  type ComposeOptions,
  type ComposeResult,
} from '../core/generators/compose.ts';
import {
  createInfraSlowController,
  synthesizeInfraSlowChunk,
  type InfraSlowControllerState,
} from '../core/generators/infraslow.ts';
import {
  createRespiratoryState,
  respiratoryRateForState,
  synthesizeRespirationChunk,
  type RespiratoryState,
} from '../core/generators/respiration.ts';
import {
  createCardiacState,
  synthesizeEcgChunk,
  type CardiacState,
} from '../core/generators/cardiac.ts';
import type { StateId } from '../core/types/state.ts';
import { scalarValue } from '../core/registry.ts';
import { releasedOptions } from '../core/release.ts';
import { assertSeed } from '../core/validation.ts';
import { isRegionalModel } from '../core/spectrum.ts';
import { chainSections, filterInterval, FilterPass, type FilterSpec } from '../core/filters/hpf.ts';

export interface StreamOptions extends ComposeOptions {
  readonly seed: number;
  readonly state: StateId;
}

export interface FilteredSegments {
  readonly current: Float64Array[];
  readonly previous: Float64Array[] | null;
  /** Absolute stream sample where the shared forward pass began. */
  readonly filterStart: number;
  readonly interval: ReturnType<typeof filterInterval>;
}

interface FilterHistory {
  readonly key: string;
  readonly passes: FilterPass[];
  readonly origin: number;
  previous: Float64Array[] | null;
  current: Float64Array[];
  view: FilteredSegments | null;
}

export class SignalStream {
  private readonly fs = scalarValue('fs');
  private readonly segmentS = scalarValue('display_buffer_s');
  private readonly crossfadeS = 0.25; // @lit-ok display crossfade duration (s); continuity only, nothing scientific measured across it (see file header)

  private segIndex = 0;
  private current: ComposeResult;
  private respirationState: RespiratoryState;
  private cardiacState: CardiacState;
  private infraSlowState: InfraSlowControllerState | null;
  private next: ComposeResult | null = null;
  // Zero-phase filtering already consumes "next". Precompute its successor
  // before the visible join without moving the playhead or the filter state.
  private afterNext: ComposeResult | null = null;
  private generated = 0;
  private earliestOrigin = 0;
  private history: FilterHistory | null = null;
  /**
   * The segment before `current`, kept so the display window can span a segment join.
   *
   * WITHOUT IT THE TRACE FREEZES FOR A FULL WINDOW AT EVERY BOUNDARY. `positionS` wraps to ~0 at
   * a roll, and app.ts clamped the window start at zero, so for `windowS` seconds afterwards the
   * window stopped moving and the picture stood still -- reported as "the scroll stops after
   * about 90 s", which is exactly `display_buffer_s`. Holding one segment of history lets the
   * window keep sliding across the join instead of being pinned to the start of the new segment.
   */
  private prev: ComposeResult | null = null;

  /** Seconds elapsed since the stream started. Monotonic; never wraps. */
  private elapsed = 0;

  private opts: StreamOptions;

  constructor(opts: StreamOptions) {
    assertSeed(opts.seed);
    this.opts = { ...releasedOptions(opts), seed: opts.seed, state: opts.state };
    this.respirationState = this.makeRespiratoryState();
    this.cardiacState = this.makeCardiacState();
    this.infraSlowState = this.makeInfraSlowState();
    this.current = this.generate(0);
  }

  private makeRespiratoryState(): RespiratoryState {
    return createRespiratoryState(
      this.opts.seed,
      this.opts.state,
      this.fs,
      this.opts.respRatePerMin ?? (
        this.opts.respirationMode === 'regular'
          ? respiratoryRateForState(this.opts.state)
          : undefined
      ),
    );
  }

  private makeCardiacState(): CardiacState {
    return createCardiacState(this.opts.seed, this.opts.state, this.fs);
  }

  private makeInfraSlowState(): InfraSlowControllerState | null {
    if (this.opts.infraSlow === false || this.opts.infraSlowFixture !== undefined ||
        (this.opts.infraSlowCortical === false && this.opts.infraSlowModulation === false)) {
      return null;
    }
    return createInfraSlowController(
      this.opts.seed,
      releasedInfraSlowDriverIds(),
      releasedInfraSlowTemporalConfig(),
      this.fs,
    );
  }

  private advanceControllers() {
    const n = Math.round(this.segmentS * this.fs);
    const respiratory = synthesizeRespirationChunk(this.respirationState, n);
    this.respirationState = respiratory.state;
    const cardiac = synthesizeEcgChunk(this.cardiacState, respiratory.result);
    this.cardiacState = cardiac.state;
    const infraSlow = this.infraSlowState
      ? synthesizeInfraSlowChunk(this.infraSlowState, n)
      : null;
    if (infraSlow) this.infraSlowState = infraSlow.state;
    return { n, respiratory, cardiac, infraSlow };
  }

  private generate(index: number): ComposeResult {
    // Segment index enters the seed so consecutive segments are different signal rather than
    // a visible loop, while the whole stream stays a pure function of (seed, state, index).
    const { n, respiratory, cardiac, infraSlow } = this.advanceControllers();
    this.generated++;
    return composeState(
      (this.opts.seed + index * 7919) >>> 0, // @lit-ok wrap only the derived segment offset in the uint32 seed space
      this.opts.state,
      n,
      this.fs,
      {
        ...this.opts,
        respirationOverride: respiratory.result,
        cardiacOverride: cardiac.result,
        ...(infraSlow ? { infraSlowOverride: infraSlow.drivers } : {}),
      },
    );
  }

  get channels(): readonly Float64Array[] {
    return this.current.channels;
  }

  get segment(): ComposeResult {
    return this.current;
  }

  /** Number of actual synthesis calls, including resets and prefetch. */
  get generations(): number {
    return this.generated;
  }

  get events() {
    return this.current.events;
  }

  get truth() {
    return this.current.truth;
  }

  /**
   * The respiratory phase that drove this segment, sample-aligned to `channels`.
   *
   * Exposed because Demo 1 measures coupling AGAINST THE KNOWN PHASE rather than one recovered
   * from the signal — recovering it would let estimator error into the reference and confound
   * the loss being demonstrated. This is ground truth, and it is only available because we
   * generated it.
   */
  get respirationPhase(): Float64Array {
    return this.current.respirationPhase;
  }

  /** Respiration belt and surface ECG, for the auxiliary display lanes. */
  get respirationBelt(): Float64Array {
    return this.current.respirationBelt;
  }

  get ecg(): Float64Array {
    return this.current.ecg;
  }

  get rPeaks(): readonly number[] {
    return this.current.rPeaks;
  }

  get segmentSeconds(): number {
    return this.segmentS;
  }

  /** Playhead position within the current segment, in seconds. */
  get positionS(): number {
    return this.elapsed % this.segmentS;
  }

  get elapsedS(): number {
    return this.elapsed;
  }

  /** Index of the segment on screen. Used as a cache key by the display. */
  get segmentIndex(): number {
    return this.segIndex;
  }

  /** The previous segment, or null before the first roll. */
  get previous(): ComposeResult | null {
    return this.prev;
  }

  /** Changing cutoffs restarts the forward pass at the earliest retained raw segment. */
  private forwardHistory(spec: FilterSpec): FilterHistory {
    const key = JSON.stringify(spec);
    if (this.history?.key !== key) {
      const sections = chainSections(spec, this.fs);
      const passes = this.current.channels.map(() => new FilterPass(sections));
      const forward = (seg: ComposeResult) => seg.channels.map((ch, i) => passes[i]!.push(ch));
      const previous = this.prev ? forward(this.prev) : null;
      this.history = {
        key, passes, origin: this.segIndex - (previous ? 1 : 0), previous,
        current: forward(this.current), view: null,
      };
    }
    return this.history;
  }

  /**
   * Both sides of the visible join share one forward pass. The zero-phase preview
   * additionally reverses through one real future segment before the current and
   * previous ones. Very slow filters can still lack context, reported in interval.
   */
  filtered(spec: FilterSpec): FilteredSegments {
    const h = this.forwardHistory(spec);
    if (h.view) return h.view;
    const n = this.current.channels[0]!.length;
    let { current, previous } = h;
    const sections = chainSections(spec, this.fs);
    const lookAhead = spec.type === 'zeroPhase' && sections.length > 0;
    if (lookAhead) {
      const next = this.prefetch();
      const backward = h.passes.map((pass, i) => {
        const future = pass.fork().push(next.channels[i]!);
        const reverse = new FilterPass(sections);
        reverse.push(future.reverse());
        return reverse;
      });
      // Preserve the cached forward outputs so they can roll into history unchanged.
      const reverse = (ch: Float64Array, i: number) => backward[i]!.push(ch.slice().reverse()).reverse();
      current = current.map(reverse);
      previous = previous?.map(reverse) ?? null;
    }
    const before = (this.segIndex - h.origin) * n;
    h.view = { current, previous, filterStart: h.origin * n,
      interval: filterInterval(n, spec, this.fs, before, lookAhead ? n : 0) };
    return h.view;
  }

  /**
   * Match a different model to the visible stream, including the sample where
   * the filter last started. A user can change a cutoff and then change it back,
   * so an identical filter specification alone does not prove equal history.
   */
  matchPlayhead(source: SignalStream, spec: FilterSpec): void {
    const { key, origin } = source.forwardHistory(spec);
    if (this.segIndex > source.segIndex) this.reset();
    if (this.history?.key !== key || this.history.origin !== origin) {
      // Start while the original first input is still available as the previous
      // segment. Regenerate if the target has already discarded that segment.
      this.history = null;
      const join = Math.min(origin + 1, source.segIndex);
      if (this.segIndex > join) this.reset();
      if (this.segIndex < join) this.advanceTo(join * this.segmentS);
      this.forwardHistory(spec);
    }
    // Copy the absolute time to avoid accumulating floating point differences
    // at sample boundaries. Backward scrubs stay inside the current segment.
    this.advanceTo(source.elapsedS);
  }

  /**
   * Worker replay in bounded steps. `origin` is the segment at which the
   * shared forward pass began. Return false to yield between syntheses.
   * A request interrupted between steps can safely resume or change target.
   */
  alignStep(index: number, origin: number, spec: FilterSpec): boolean {
    const same = this.history?.key === JSON.stringify(spec) && this.history.origin === origin;
    if (index < this.segIndex || origin < this.earliestOrigin || (!same && this.segIndex > origin + 1)) {
      this.reset();
      return false;
    }
    if (!same) {
      this.history = null;
      // Before the filter origin the only cross-segment EEG dependence is
      // the last sample of the preceding segment. Its own leading join never
      // affects that sample. Replay just the controllers in the older gap,
      // then synthesize one bridge to recover that exact final sample.
      const firstUnused = this.segIndex + 1 + Number(!!this.next) + Number(!!this.afterNext);
      if (firstUnused < origin - 1) {
        const bridge = Math.min(origin - 1, firstUnused + 8); // @lit-ok limit controller-only work per worker turn
        for (let i = firstUnused; i < bridge; i++) this.advanceControllers();
        this.current = this.generate(bridge);
        this.segIndex = bridge;
        this.elapsed = bridge * this.segmentS;
        this.earliestOrigin = bridge + 1;
        this.prev = this.next = this.afterNext = null;
        return false;
      }
      // Starting at origin+1 includes exactly the retained previous segment.
      if (this.segIndex === origin + 1 || (origin === 0 && this.segIndex === 0)) {
        this.forwardHistory(spec);
      }
    }
    if (this.segIndex < index) {
      this.advanceTo((this.segIndex + 1) * this.segmentS);
      return false;
    }
    return true;
  }

  /** Only warm what the next rendered segment will actually need. */
  warm(spec: FilterSpec): void {
    const next = this.prefetch();
    if (!this.afterNext && spec.type === 'zeroPhase' && chainSections(spec, this.fs).length) {
      this.afterNext = this.joined(this.segIndex + 2, next);
    }
  }

  /** Advance the playhead by `dt` seconds, rolling to the next segment when due. */
  advance(dt: number): void {
    if (!Number.isFinite(dt) || dt < 0) throw new Error('Stream advance must be finite and non-negative');
    this.advanceTo(this.elapsed + dt);
  }

  private advanceTo(elapsed: number): void {
    this.elapsed = elapsed;
    const after = Math.floor(this.elapsed / this.segmentS);
    // Consume every segment in order, including after a long suspended frame. Stateful
    // physiology must advance through skipped records; a prefetched segment belongs to index+1.
    while (this.segIndex < after) {
      const next = this.prefetch();
      this.segIndex++;
      this.prev = this.current;
      this.current = next;
      this.next = this.afterNext;
      this.afterNext = null;
      const h = this.history;
      if (h) {
        h.previous = h.current;
        h.current = next.channels.map((ch, i) => h.passes[i]!.push(ch));
        h.view = null;
      }
    }
    if (this.next === null && this.positionS > this.segmentS * 0.75) { // @lit-ok display prefetch trigger
      this.prefetch();
    }
  }

  /**
   * Decay the boundary offset to join the last displayed EEG sample. This is a presentation
   * correction, not continuous synthesis; scientific long records use fullband.ts/export.
   * The old zero taper manufactured a hard step from the previous sample to zero.
   */
  private prefetch(): ComposeResult {
    return this.next ??= this.joined(this.segIndex + 1, this.current);
  }

  private joined(index: number, last: ComposeResult): ComposeResult {
    const next = this.generate(index);
    const n = Math.round(this.crossfadeS * this.fs);
    // Respiration and ECG are deliberately absent: their controllers are continuous across
    // chunks, and a taper to zero would manufacture the joins R1/R2 removed.
    const tracks = next.channels;
    for (let c = 0; c < tracks.length; c++) {
      const ch = tracks[c]!;
      const previous = last.channels[c]!;
      const offset = previous[previous.length - 1]! - ch[0]!;
      for (let i = 0; i < n && i < ch.length; i++) {
        ch[i] = ch[i]! + offset * 0.5 * (1 + Math.cos((Math.PI * i) / n));
      }
    }
    return next;
  }

  /** Seek within the current segment. Used when paused. */
  seekTo(positionS: number): void {
    if (!Number.isFinite(positionS)) throw new Error('Stream seek must be finite');
    this.elapsed = this.segIndex * this.segmentS +
      Math.max(0, Math.min(this.segmentS - 1 / this.fs, positionS));
  }

  /** Rebuild from scratch, e.g. after a state or seed change. */
  reset(opts: Partial<StreamOptions> = {}): void {
    const updated = { ...this.opts, ...opts };
    // A partial reset can switch models. Drop only a previously inherited participant
    // so an explicitly conflicting request still fails the generator's validation.
    if (!isRegionalModel(updated.spectralModel) && opts.participantSeed === undefined) {
      delete updated.participantSeed;
    }
    assertSeed(updated.seed);
    this.opts = updated;
    this.history = null;
    this.segIndex = 0;
    this.earliestOrigin = 0;
    this.elapsed = 0;
    this.next = null;
    this.afterNext = null;
    // History goes too. Keeping it would splice signal from before the reset into the left of the
    // first window -- the old seed's trace bleeding into the new one's.
    this.prev = null;
    this.respirationState = this.makeRespiratoryState();
    this.cardiacState = this.makeCardiacState();
    this.infraSlowState = this.makeInfraSlowState();
    this.current = this.generate(0);
  }
}
