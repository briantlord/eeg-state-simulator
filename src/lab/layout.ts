/** Static controls and labels. Values from imported files never enter this markup. */
export const layout = `
  <div class="pl-line pl-bar">
    <div class="pl-line">
      <label>Input<select id="lab-input"></select></label>
      <label>Target<select id="lab-target">
        <option value="underlying">Before added artifacts</option>
        <option value="neural">Neural signals only</option>
      </select></label>
      <label>Lead<select id="lab-lead"></select></label>
    </div>
    <div class="pl-line">
      <button id="lab-open">Open file</button>
      <input type="file" accept=".json,application/json" id="lab-file" hidden>
      <button id="lab-save" disabled>Save report</button>
      <button id="lab-csv" class="pl-primary" disabled>Trace CSV ↓</button>
    </div>
  </div>
  <div class="pl-line pl-info">
    <span id="lab-record"></span>
    <span class="pl-line"><span id="lab-status" role="status"></span>
      <button id="lab-cancel" hidden>Cancel</button>
    </span>
  </div>
  <div class="pl-grid">
    <div class="pl-controls">
      <div class="pl-line pl-title"><h2>Processing</h2><button id="lab-reset">Reset</button></div>
      <div class="pl-block">
        <h3>Filters</h3>
        <label>High-pass<select id="lab-highpass"></select></label>
        <label>Low-pass<select id="lab-lowpass"></select></label>
        <label>Notch<select id="lab-notch"></select></label>
        <p>Zero phase · forward and reverse</p>
      </div>
      <div class="pl-block">
        <h3>Independent components</h3>
        <div class="pl-line">
          <button id="lab-ica" aria-pressed="false">Fit ICA</button>
          <button id="lab-inspect" hidden>Inspect ↓</button>
        </div>
        <p id="lab-fit">Fit the filtered mixture, then choose components to exclude.</p>
      </div>
      <div class="pl-block">
        <h3>Amplitude rejection</h3>
        <label for="lab-threshold">Absolute limit <output id="lab-limit"></output></label>
        <input id="lab-threshold" type="range" value="0" min="0" step="1">
        <label for="lab-padding">Pad each side <output id="lab-pad"></output></label>
        <input id="lab-padding" type="range" min="0" step="1">
        <p>Crossing the limit on any channel excludes that time on every lead.</p>
      </div>
    </div>
    <div class="pl-results">
      <div class="pl-line pl-title">
        <h2 id="lab-trace-title">Matched traces</h2><span id="lab-count"></span>
      </div>
      <div id="lab-chart"></div>
    </div>
  </div>
  <section id="lab-accuracy">
    <div class="pl-line">
      <h2>Recovery on retained samples</h2>
      <div class="pl-line pl-seg" role="group" aria-label="Scoring scope">
        <button id="lab-all" aria-pressed="true">All leads</button>
        <button id="lab-one" aria-pressed="false">Selected lead</button>
      </div>
    </div>
    <div id="lab-metrics">
      <div><span>Input error</span><b id="lab-before"></b><small>Before processing</small></div>
      <div><span>Output error</span><b id="lab-after"></b><small id="lab-delta"></small></div>
      <div><span>Residual contamination</span><b id="lab-residual"></b><small>Remaining interference</small></div>
      <div><span>Neural distortion</span><b id="lab-change"></b><small id="lab-relative"></small></div>
      <div><span>Time retained</span><b id="lab-retained"></b><small id="lab-energy"></small></div>
    </div>
    <p id="lab-reading"></p>
  </section>
  <section id="lab-inspector" hidden>
    <div class="pl-line"><h2 tabindex="-1" id="lab-ic-title">Inspect independent components</h2>
      <button id="lab-return">Back to traces ↑</button></div>
    <p>Inspect the mixing pattern, activation and spectrum. Compare error and neural distortion after each exclusion.
    In the simulator’s release tests, removing IC 1 alone made every clean control worse and helped none of the ECG or mains examples.
    A filter change clears exclusions and fits ICA again.</p>
    <div id="lab-components"></div>
  </section>
  <details id="lab-scores"><summary>Scores for all 19 electrodes</summary>
    <div class="pl-table">
      <table>
        <thead><tr><th>Lead</th><th>Input error</th><th>Output error</th><th>Residual</th><th>Target change</th><th>Neural change</th><th>Relative change</th><th>Neural energy rejected</th></tr></thead>
        <tbody id="lab-rows"></tbody>
      </table>
    </div>
    <p>Voltage columns report RMS in µV. Percentages use the retained neural RMS and the full epoch’s neural energy, respectively.</p>
  </details>
  <details class="pl-notes">
    <summary>How to interpret the comparison</summary>
    <p>Use a built-in example or choose <button id="lab-mixer">Compose</button>, edit the sources and choose <b>Process mix</b>. Open file accepts a mixer preset or saved lab report. Examples load their own settings. Source edits preserve filter settings and clear ICA exclusions when the fitted recording changes.</p>
    <p><b>Before added artifacts</b> keeps the enabled neural tracks and the mixer’s original Recording layer. <b>Neural signals only</b> also excludes that layer’s sensor noise and breathing movement from the target. The input respects mute, solo and bypass. The target only affects scoring.</p>
    <p>Filters run on the full recording using reflected edges. ICA fits the filtered input without access to the target. The same fixed filters and component exclusions apply to the known target and neural tracks. ICA preserves each channel’s mean. Short recordings and unconverged components can give unstable separations.</p>
    <p><b>Error</b> is processed minus target. It equals residual contamination plus the change in the target, sample by sample. Their RMS values need not add. Neural distortion measures the change in the isolated neural signal. Its percentage is RMS change divided by retained neural RMS.</p>
    <p>Amplitude rejection runs last. Gaps stay in the timeline. Input and output errors use identical retained times. Rejecting a difficult segment can lower both scores without recovering the rejected EEG. Energy rejected shows the fraction of the original neural sum of squares in those gaps.</p>
    <p>Save report includes settings and scores for all leads. Trace CSV exports the full selected lead, including the rejection mask. Rejected output fields are blank. Reopen reports in the same version and browser to reproduce ICA exclusions.</p>
  </details>`;
