import { MAX_PADDING, MAX_THRESHOLD } from '../lab/model.ts';

/** Static markup only. All values from experiments are assigned as text or form values. */
export const layout = `
  <div class="cp-row cp-head">
    <div><h2>Compare pipelines</h2><p id="cmp-record"></p></div>
    <div class="cp-row cp-options">
      <label>Shared target <select id="cmp-target">
        <option value="underlying">Before added artifacts</option>
        <option value="neural">Neural signals only</option>
      </select></label>
      <label>Lead <select id="cmp-lead"></select></label>
      <label>Band <select id="cmp-band"></select></label>
      <label>Source <select id="cmp-source"></select></label>
    </div>
  </div>
  <div class="cp-row cp-notice">
    <span id="cmp-status" role="status" aria-live="polite"></span>
    <progress hidden id="cmp-progress" aria-label="Comparison progress"></progress>
    <button hidden id="cmp-cancel">Cancel</button><button hidden id="cmp-retry">Retry</button>
  </div>
  <div class="cp-pipelines">
    <div class="cp-line cp-values">
      <strong class="cp-a"><i>A</i>Processing lab</strong>
      <span>High-pass<b id="cmp-a-highpass"></b></span><span>Low-pass<b id="cmp-a-lowpass"></b></span>
      <span>Notch<b id="cmp-a-notch"></b></span><span>Limit (µV)<b id="cmp-a-threshold"></b></span>
      <span>Pad (ms)<b id="cmp-a-pad"></b></span><span>Fit ICA<b id="cmp-a-ica"></b></span>
      <button id="cmp-copy" title="Use all the current lab settings in B">Copy A to B</button>
    </div>
    <div class="cp-line cp-fields">
      <strong class="cp-b"><i>B</i>Alternative</strong>
      <label>High-pass<select id="cmp-b-highpass" aria-label="B high-pass"></select></label>
      <label>Low-pass<select id="cmp-b-lowpass" aria-label="B low-pass"></select></label>
      <label>Notch<select id="cmp-b-notch" aria-label="B notch"></select></label>
      <label>Limit (µV)<input id="cmp-b-threshold" type="number" min="0" max="${MAX_THRESHOLD}" step="1"
        aria-label="B rejection limit in microvolts" title="Reject all leads for each crossing on any lead. Zero disables rejection."></label>
      <label>Pad (ms)<input id="cmp-b-pad" type="number" min="0" max="${MAX_PADDING}" step="1"
        aria-label="B padding in milliseconds" title="Padding on each side of a threshold crossing"></label>
      <label class="cp-check">Fit ICA<input id="cmp-b-ica" type="checkbox" aria-label="Fit ICA in B"></label>
      <button id="cmp-reset-b" title="Turn off all processing in B">Reset B</button>
    </div>
    <div id="cmp-ica-box" hidden>
      <span>Exclude components in B · Check neural distortion after each exclusion.</span>
      <div id="cmp-components" class="cp-row"></div>
      <p>Ranks use absolute excess kurtosis. Filter changes clear exclusions. Use the lab to inspect component maps.</p>
    </div>
    <p id="cmp-ica-status" hidden></p>
  </div>
  <div id="cmp-result" hidden>
    <div class="cp-content">
      <section class="cp-traces">
        <div class="cp-row">
          <div class="cp-row cp-options">
            <label>Traces <select id="cmp-view">
              <option value="signal">Processed</option><option value="error">Error</option>
            </select></label>
            <label>Window <select id="cmp-window"></select></label>
            <label>Scale <select id="cmp-scale"></select></label>
            <select id="cmp-marker" aria-label="Jump to annotation" hidden></select>
          </div>
          <output id="cmp-time"></output>
        </div>
        <div class="cp-plot">
          <div class="cp-labels">
            <div><b id="cmp-target-name">Target</b><span id="cmp-v-target"></span></div>
            <div class="cp-a"><b id="cmp-a-name">A</b><span id="cmp-v-a"></span></div>
            <div class="cp-b"><b id="cmp-b-name">B</b><span id="cmp-v-b"></span></div>
          </div>
          <canvas id="cmp-wave" role="slider" tabindex="0" aria-label="Sample cursor" title="Move the pointer or use the arrow keys to inspect a sample"></canvas>
        </div>
        <div class="cp-row"><span id="cmp-interval"></span><span>Negative up · <span class="cp-gap">Rejected</span></span></div>
        <input type="range" id="cmp-scrub" min="0" step="1" value="0" aria-label="Trace window start">
        <p id="cmp-hint"></p>
      </section>
      <section class="cp-scores">
        <h3>Recovery across all leads</h3>
        <p id="cmp-common"></p>
        <table><thead><tr><th>Shared time · RMS</th><th class="cp-a">A</th><th class="cp-b">B</th></tr></thead>
          <tbody id="cmp-errors"></tbody>
          <tbody id="cmp-coverage"></tbody>
        </table>
        <p id="cmp-note"></p>
      </section>
    </div>
    <div class="cp-feature">
      <div><h3 id="cmp-focus">Feature recovery</h3><p id="cmp-events"></p></div>
      <div class="cp-scroll"><table>
        <thead><tr><th>Shared time</th><th>Target</th><th class="cp-a">A</th><th class="cp-b">B</th></tr></thead>
        <tbody id="cmp-features"></tbody>
      </table></div>
    </div>
    <details class="cp-methods">
      <summary>How are these scores calculated?</summary>
      <p>Both pipelines process the same input. Each trace shows its own gaps. Scores use only times retained by both pipelines. RMS pools all leads. Coverage and energy loss describe each pipeline separately. Zero overlap leaves matched scores undefined.</p>
      <p>Residual measures remaining interference. Neural distortion measures the change when the same filters and fitted exclusions act on the neural signal alone. Source change applies those operations to the selected active source alone. Relative changes use the corresponding RMS over shared samples. A dash means the score is undefined.</p>
      <p id="cmp-method"></p>
    </details>
  </div>
  <section class="cp-benchmark">
    <div class="cp-row">
      <div><h2>Benchmark</h2><p>Repeat paired trials or sweep one setting in B. A stays fixed within each seed pair.</p></div>
      <button id="cmp-csv" disabled>Download CSV ↓</button>
    </div>
    <div class="cp-row cp-runline">
      <label>Seed pairs <input id="cmp-trials" type="number" min="1" max="20" value="5" step="1"></label>
      <label>Vary in B <select id="cmp-sweep">
        <option value="">Keep settings</option>
        <option value="threshold">Rejection limit (µV)</option>
        <option value="highpass">High-pass (Hz)</option>
        <option value="lowpass">Low-pass (Hz)</option>
        <option value="notch">Notch (Hz)</option>
      </select></label>
      <label id="cmp-range" hidden>Values separated by commas
        <input id="cmp-values" type="text" autocomplete="off" maxlength="100">
      </label>
      <button id="cmp-run" class="cp-primary" disabled>Run benchmark</button>
    </div>
    <p id="cmp-plan"></p>
    <label id="cmp-consent" hidden><input id="cmp-rank" type="checkbox"> Reapply the same kurtosis ranks after refitting ICA. A rank may identify a different component in each fit.</label>
    <div id="cmp-results" class="cp-row">
      <span id="cmp-message" role="status"></span>
      <button id="cmp-stop" hidden>Cancel benchmark</button>
    </div>
    <div id="cmp-batch" hidden>
      <div class="cp-summary">
        <div>
          <h3>Neural distortion vs residual</h3>
          <p>Choose a point to inspect the pair. Lower values indicate less error. <b class="cp-a">○ A</b> and <b class="cp-b">◆ B</b>.</p>
          <canvas id="cmp-trade" role="img" aria-label="Residual contamination and neural distortion on shared times"></canvas>
          <label>Inspect <select id="cmp-pair"></select></label>
          <p id="cmp-readout" aria-live="polite"></p>
        </div>
        <div>
          <h3 id="cmp-summary-title">Paired results</h3><p id="cmp-breakdown"></p>
          <div class="cp-scroll"><table>
            <thead><tr><th id="cmp-variable">B setting</th><th>Valid</th><th>Shared</th>
              <th>A error</th><th>B error</th><th>B residual</th><th>B distortion</th><th>A kept</th><th>B kept</th></tr></thead>
            <tbody id="cmp-summary"></tbody>
          </table></div>
          <p>Each value uses its own A/B overlap. Different settings can retain different samples. Check coverage before comparing errors across rows.</p>
        </div>
      </div>
    </div>
  </section>`;
