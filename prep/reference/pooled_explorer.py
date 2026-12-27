"""Render the matched Phase 12 experiment as one self-contained HTML file."""
import json
from math import isfinite

from .pooled_fit import PLAN

_ARMS = ("adaptive-v7", "individual-v8", "pooled-v9", "common-only")
_KEYS = ("frontal_sigma_uv2", "posterior_sigma_uv2", "sigma_ap_db")


def _compact(rows):
    """Use ascending seed order within profiles to match the paired analysis."""
    profiles = {}
    seen = set()
    for row in sorted(rows, key=lambda r: (r["participantSeed"], r["seed"])):
        participant, seed = row["participantSeed"], row["seed"]
        if type(participant) is not int or type(seed) is not int or seed in seen:
            raise ValueError("Invalid profile or duplicate recording seed")
        seen.add(seed)
        profile = profiles.setdefault(participant, {"id": participant, "seeds": [], "values": {}})
        profile["seeds"].append(seed)
        for name in _ARMS:
            metrics = row["arms"][name]["metrics"]
            values = [metrics[k] for k in _KEYS]
            if not all(map(isfinite, values)) or min(values[:2]) <= 0:
                raise ValueError("Expected finite measurements and positive power")
            profile["values"].setdefault(name, []).append(values)
    if len(profiles) < 2 or any(len(p["seeds"]) != 2 for p in profiles.values()):
        raise ValueError("Expected two matched nights per participant")
    return list(profiles.values())


def render(report: dict, rows: list) -> str:
    """Use the verified report for summaries and the paired records for plots."""
    summary = report["summary"]
    data = {"profiles": _compact(rows), "arms": {
        name: {key: summary["arms"][name][key] for key in
               ("location", "between", "within", "ranks", "correlation")} for name in _ARMS}}
    if "differences" in summary:
        data.update(draws=summary["draws"], differences=summary["differences"])
    rules = PLAN["evaluation"]
    labels = {
        "frontalRank": f"Frontal night ρ ≥ {rules['minimumFrontalRank']:.2f}",
        "posteriorRank": f"Posterior night ρ ≥ {rules['minimumPosteriorRank']:.2f}",
        "regionalCorrelation": f"Regional r ≥ {rules['minimumRegionalCorrelation']:.2f}",
        "frontalRankIncreasedVsV8": "Frontal night ρ increased over v8",
        "regionalCorrelationIncreasedVsV8": "Regional r increased over v8",
        "bothLevelsBelowV7": "Both sigma power levels below v7",
        "ratioIqrAboveCommonOnly": "Ratio spread above common only",
        "deltaPreservedVsV8": f"Both delta levels within {rules['maximumDeltaRelativeShift']:.0%} of v8",
    }
    if "checks" in report:
        data["checks"] = [[labels[k], passed] for k, passed in report["checks"].items()]
    encoded = json.dumps(data, allow_nan=False, separators=(",", ":")).replace("<", r"\u003c")
    return _PAGE.replace("@@DATA@@", encoded)


_PAGE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Two nights of deep sleep | EEG State Simulator</title>
<style>
:root{--ink:#123443;--muted:#4b6470;--line:#d4dfdc;--sea:#00665c;--pale:#e6f4ef;--amber:#a54b17}
*{box-sizing:border-box}
body{margin:0;background:#f7f7f2;color:var(--ink);font:16px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums}
header{background:#103545;color:white;padding:24px 0 28px}
header>div,main{width:min(94%,1140px);margin:auto}
.brand,.label{font:600 12px/1.5 ui-monospace,monospace;letter-spacing:.09em;text-transform:uppercase;color:var(--sea)}
.brand{display:flex;align-items:center;gap:10px;color:#a5e3d5}
h1,h2,p,figure{margin:0}
h1,h2{font:400 clamp(32px,4vw,48px)/1.12 Georgia,serif;letter-spacing:-.024em}
h1{margin:9px 0}
h2{font-size:clamp(23px,2.4vw,29px)}
header p{color:#d6e8eb}
header b{color:#fff}
.controls,#models,.bar,.head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.controls,.bar,.head{justify-content:space-between}
.controls{margin:22px 0 15px}
#models{gap:4px;border:1px solid var(--line);padding:4px;border-radius:9px;background:#fff}
button,select{font:600 14px/1.4 system-ui;color:var(--ink);background:white;border-radius:6px;cursor:pointer}
button{border:0;padding:10px 15px}
button:hover{background:var(--pale)}
button[aria-pressed=true]{background:var(--sea);color:white}
select{padding:8px 10px;border:1px solid #9bb0b5}
label{display:flex;align-items:center;gap:8px;font-size:14px;color:var(--muted)}
:focus-visible{outline:3px solid var(--amber);outline-offset:3px}
.plots{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
figure,.panel{background:#fff;border:1px solid var(--line);border-radius:12px;padding:20px}
.stat{color:var(--sea);font:400 29px Georgia,serif;white-space:nowrap}
.head{gap:6px}
figure p,.note,footer,#readout{font-size:14px;color:var(--muted)}
figure p{margin-top:5px;min-height:2.9em}
.plot{display:block;width:100%;font:13px system-ui;fill:var(--muted);margin-top:6px}
.grid{stroke:#dde6e3;stroke-width:1}
.diag{stroke:#708794;stroke-width:1.5;stroke-dasharray:5 4}
circle{fill:var(--sea);stroke:white;stroke-width:1.1;opacity:.82;cursor:pointer}
circle:hover,circle.picked{fill:#ed953f;stroke:var(--ink);stroke-width:2;opacity:1}
.bar{margin:12px 0 24px}
#readout{flex:1 1 320px}
.panel{margin:16px 0}
.scroll{overflow:auto}
table{width:100%;border-collapse:collapse;white-space:nowrap;font-size:14px;margin:10px 0}
th,td{padding:10px;text-align:right;border-bottom:1px solid #e1eae7}
thead{color:var(--muted)}
th:first-child{text-align:left}
tbody th{font-weight:550}
tr.active{background:var(--pale);color:#00574e}
tr.active th{box-shadow:inset 3px 0 0 var(--sea)}
tr.active td{font-weight:650}
summary{color:var(--sea);cursor:pointer;font-weight:650}
details p{margin-top:8px}
#screens ul{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(390px,100%),1fr));gap:8px;list-style:none;padding:0;font-size:14px}
#screens li{display:flex;align-items:baseline;gap:10px}
#screens b{color:var(--sea)}
#screens b.miss{color:var(--amber)}
footer{margin:20px 0 34px}
footer p+p{margin-top:8px}
@media(max-width:700px){
  #summary thead{position:absolute;clip-path:inset(100%);width:1px;height:1px;overflow:hidden}
  #summary,#summary tbody{display:block}
  #summary tbody tr{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));border-bottom:1px solid var(--line)}
  #summary tbody th{grid-column:1/-1;padding:7px 9px;border:0}
  #summary tbody td{text-align:center;padding:2px 0 7px;border:0;font-size:13px}
  #summary tbody td::before{display:block;content:attr(data-label);color:var(--muted);font-size:11px;font-weight:500}
}
@media(max-width:850px){.plots{grid-template-columns:minmax(0,1fr)}.plot{max-width:550px;margin:6px auto auto}}
@media(max-width:620px){
  header>div,main{width:92%}
  .brand{font-size:10px}
  header p{font-size:14px}
  #models{width:100%;display:grid;grid-template-columns:1fr 1fr}
  button{padding:10px 5px}
  .controls{margin:15px 0}
  figure,.panel{padding:14px}
  .stat{font-size:24px}
  .plot{font-size:16px}
  th,td{padding:8px}
  .bar{margin-bottom:14px}
}
@media print{header{background:white;color:var(--ink)}header p,.brand,header b{color:var(--ink)}figure,.panel{break-inside:avoid}}
</style>
</head>
<body>
<header><div>
  <div class="brand"><svg width="54" height="19" viewBox="0 0 54 19" aria-hidden="true">
    <path d="M0 10H7L10 8L14 13L18 3L22 17L26 1L30 16L34 5L38 13L42 9L45 10H54" fill="none" stroke="currentColor" stroke-width="1.6"/>
  </svg> EEG State Simulator &nbsp; / &nbsp; Phase 12</div>
  <h1>Two nights of deep sleep</h1>
  <p><b id="count"></b> · Two 300 s N3 recordings each · Same seeds across four models</p>
</div></header>
<main>
  <details class="panel" id="screens" hidden>
    <summary id="score"></summary>
    <ul></ul>
    <p class="note">An increase over v8 requires the full 95% paired bootstrap interval to exceed zero.
    These checks cover new simulated profiles only. There was no independent human confirmation.</p>
  </details>
  <div class="controls">
    <div id="models" role="group" aria-label="Participant model">
      <button data-arm="adaptive-v7">Adaptive v7</button>
      <button data-arm="individual-v8">Individual v8</button>
      <button data-arm="pooled-v9" aria-pressed="true">Pooled v9</button>
      <button data-arm="common-only">Common only</button>
    </div>
    <label>Night comparison <select id="metric">
      <option value="0">Frontal sigma</option><option value="1">Posterior sigma</option>
      <option value="2">Frontal / posterior</option>
    </select></label>
  </div>
  <div class="plots">
    <figure>
      <div class="label">Spearman rank correlation</div>
      <div class="head"><h2>Night to night</h2><span class="stat" id="rho"></span></div>
      <p>Do profiles keep their rank from the first night to the second? The dashed line marks equal values.</p>
      <svg class="plot" id="nights" viewBox="0 0 500 316" role="img"></svg>
    </figure>
    <figure>
      <div class="label">Pearson correlation</div>
      <div class="head"><h2>Across regions</h2><span class="stat" id="corr"></span></div>
      <p>Do both regions show high sigma power in the same profiles? Each axis averages two log powers.</p>
      <svg class="plot" id="regions" viewBox="0 0 500 316" role="img"></svg>
    </figure>
  </div>
  <div class="bar">
    <label>Profile <select id="participant"><option value="">All profiles</option></select></label>
    <div id="readout" role="status"></div>
  </div>
  <section class="panel">
    <h2 id="heading"></h2>
    <div class="scroll" role="region" aria-label="Model comparison" tabindex="0">
      <table id="summary" aria-labelledby="heading">
        <thead><tr><th scope="col">Model</th><th scope="col">Level</th><th scope="col">Spread</th>
          <th scope="col">Night change</th><th scope="col">Night ρ</th><th scope="col">Regional r</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <p class="note">Level and spread are the median and interquartile range of each profile’s two-night mean.
      Night change is the median absolute difference. Regional <i>r</i> always compares frontal and posterior log power.</p>
  </section>
  <details class="panel" id="uncertainty">
    <summary>How uncertain are the differences in correlation?</summary>
    <p class="note" id="intervalNote"></p>
    <div class="scroll" role="region" tabindex="0" aria-label="Paired correlation intervals">
      <table id="intervals" aria-describedby="intervalNote">
        <thead><tr><th>Comparison model</th><th>Change in night ρ</th><th>Change in regional r</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
  </details>
  <details class="panel" id="records">
    <summary>Individual measurements and recording seeds</summary>
    <p id="recordTitle" class="note"></p>
    <div class="scroll" role="region" tabindex="0" aria-label="Simulated profile records">
      <table aria-labelledby="recordTitle">
        <thead><tr><th>Profile</th><th>Night</th><th>Seed</th><th>Frontal (µV²)</th>
          <th>Posterior (µV²)</th><th>Ratio (dB)</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
  </details>
  <footer>
    <p><strong>Research simulation only.</strong> Pooled v9 combines a shared sigma gain with a smaller regional contrast.
    Common only removes that contrast while keeping v9’s offsets and shared gain.
    No independent human validation is implied.</p>
    <p>Each night uses ten 30 s epochs. Frontal voltage is the mean of Fp1 and Fp2 minus Cz.
    Posterior voltage is Pz minus the mean of O1 and O2. The measurements are medians of epoch powers
    from 11 Hz up to 16 Hz (exclusive) and of the epoch ratios in dB. Axis ranges stay fixed across models.</p>
  </footer>
</main>
<script type="application/json" id="data">@@DATA@@</script>
<script>
const $ = id => document.getElementById(id);
const {profiles, arms, draws, differences, checks} = JSON.parse($("data").textContent);
if (checks) {
  $("screens").hidden = false;
  $("score").textContent = `Pooled v9 · ${checks.filter(c=>c[1]).length} of ${checks.length} simulation checks passed · No human confirmation`;
  $("screens").querySelector("ul").innerHTML = checks.map(([name, passed]) =>
    `<li><b class="${passed?"":"miss"}">${passed?"Pass":"Miss"}</b>${name}</li>`).join("");
}
const models = [...$("models").querySelectorAll("button")];
const fmt = (n, d=2) => n === null ? "—" : n.toFixed(d).replace("-", "−");
const label = () => $("metric").selectedOptions[0].text;
let arm = "pooled-v9", metric = 0;
const unit = () => metric === 2 ? "dB" : "µV²";
$("count").textContent = profiles.length + " simulated profiles";
profiles.forEach(p => $("participant").add(new Option(String(p.id), p.id)));

function point(pair, regional) {
  const [a, b] = pair;
  if (!regional) return [a[metric], b[metric]];
  return [0, 1].map(i => (Math.log(a[i]) + Math.log(b[i])) / 2);
}

// Hold the scales fixed across models. Use the same range on both nights.
function scale(numbers) {
  const lo = Math.min(...numbers), hi = Math.max(...numbers);
  const span = (hi-lo) || 1, base = 10 ** Math.floor(Math.log10(span / 4));
  const step = [1, 2, 2.5, 5, 10].find(x => 4*x*base >= span) * base;
  const first = Math.floor(lo / step), last = Math.ceil(hi / step);
  const ticks = Array.from({length: last-first+1}, (_, i) => (first+i)*step);
  const left = ticks[0]-.05*span, right = ticks.at(-1)+.05*span;
  return {ticks, pos: x => (x-left)/(right-left)};
}

function plot(regional, stat) {
  const node = $(regional ? "regions" : "nights");
  const all = profiles.flatMap(p => Object.values(p.values).map(v => point(v, regional)));
  const sx = scale(regional ? all.map(p => p[0]) : all.flat());
  const sy = regional ? scale(all.map(p => p[1])) : sx;
  const X = x => 64 + sx.pos(x)*416, Y = y => 260 - sy.pos(y)*242;
  const axis = regional ? ["Frontal", "Posterior"] : ["Night 1", "Night 2"];
  const units = regional ? "mean ln(power / µV²)" : unit();
  const desc = regional ? "Mean log power by region" : label()+" across nights";
  node.setAttribute("aria-label", desc + ", " + stat + ". Values in individual measurements below.");
  const tick = x => Number(x.toPrecision(4));
  const body = [
    ...sx.ticks.map(x => `<path class="grid" d="M${X(x)} 18v242"/><text x="${X(x)}" y="282">${tick(x)}</text>`),
    ...sy.ticks.map(y => `<path class="grid" d="M64 ${Y(y)}h416"/><text text-anchor="end" x="56" y="${Y(y)+5}">${tick(y)}</text>`),
    `<text x="272" y="308">${axis[0]} · ${units}</text><text transform="translate(17 139) rotate(-90)">${axis[1]} · ${units}</text>`,
    regional ? "" : '<path class="diag" d="M64 260L480 18"/>',
    ...profiles.map(p => {
      const [x,y] = point(p.values[arm], regional);
      return `<circle cx="${X(x)}" cy="${Y(y)}" r="5.4" data-id="${p.id}"><title>Profile ${p.id} · ${axis[0]} ${fmt(x,3)} · ${axis[1]} ${fmt(y,3)}</title></circle>`;
    })
  ];
  node.innerHTML = '<g text-anchor="middle">'+body.join("")+'</g>';
}

function highlight() {
  const id = $("participant").value;
  for (const node of document.querySelectorAll("[data-id]")) {
    const active = node.dataset.id === id;
    node.classList.toggle(node.tagName === "circle" ? "picked" : "active", active);
  }
  for (const dot of document.querySelectorAll("circle.picked")) dot.parentNode.appendChild(dot);
  const p = profiles.find(p => String(p.id) === id);
  if (!p) {
    $("readout").textContent = "Each dot is one profile. Pick a dot or profile to track it across both plots and models.";
    return;
  }
  const [x,y] = point(p.values[arm], false), [f,b] = point(p.values[arm], true);
  $("readout").textContent = `Nights 1 and 2 · ${fmt(x)} and ${fmt(y)} ${unit()}   |   Mean log power · ${fmt(f)} frontal and ${fmt(b)} posterior`;
}

function interval(entry) {
  if (!entry.interval) return "—";
  const [l, h] = entry.interval;
  return `${fmt(entry.estimate,3)} [${fmt(l,3)}, ${fmt(h,3)}]`;
}

function display() {
  const s = arms[arm];
  const rho = "ρ = " + fmt(s.ranks[metric],3), corr = "r = " + fmt(s.correlation,3);
  $("rho").textContent = rho;
  $("corr").textContent = corr;
  plot(false, rho);
  plot(true, corr);
  for (const b of models) b.setAttribute("aria-pressed", String(b.dataset.arm === arm));
  $("heading").textContent = label()+" · "+unit();
  $("summary").tBodies[0].innerHTML = models.map(button => {
    const m = button.dataset.arm, a = arms[m];
    return `<tr class="${m===arm?"active":""}"><th scope="row">${button.textContent}</th>
      <td data-label="Level">${fmt(a.location[metric])}</td><td data-label="Spread">${fmt(a.between[metric])}</td>
      <td data-label="Change">${fmt(a.within[metric])}</td><td data-label="Night ρ">${fmt(a.ranks[metric],3)}</td>
      <td data-label="Region r">${fmt(a.correlation,3)}</td></tr>`;
  }).join("");
  if (differences) {
    $("intervalNote").textContent = `Pooled v9 minus each model for ${label().toLowerCase()}. Brackets show 95% percentile intervals from ${draws} paired bootstrap draws. Both nights and all models stay together for each sampled profile.`;
    $("intervals").tBodies[0].innerHTML = models.filter(b => b.dataset.arm !== "pooled-v9").map(button => {
      const d = differences[button.dataset.arm];
      return `<tr><th scope="row">${button.textContent}</th><td>${interval(d.ranks[metric])}</td><td>${interval(d.correlation)}</td></tr>`;
    }).join("");
  } else $("uncertainty").hidden = true;
  $("recordTitle").textContent = $("models").querySelector('[aria-pressed="true"]').textContent + " · Sorted by profile and recording seed";
  $("records").querySelector("tbody").innerHTML = profiles.map(p => p.values[arm].map((row,i) =>
    `<tr data-id="${p.id}"><th scope="row">${p.id}</th><td>${i+1}</td><td>${p.seeds[i]}</td>${row.map(n=>"<td>"+fmt(n,3)+"</td>").join("")}</tr>`
  ).join("")).join("");
  highlight();
}
for (const b of models) b.onclick = () => {arm = b.dataset.arm; display()};
$("metric").onchange = e => {metric = Number(e.target.value); display()};
$("participant").onchange = highlight;
for (const svg of document.querySelectorAll("svg.plot")) svg.onclick = e => {
  const point = e.target.closest("circle");
  $("participant").value = point?.dataset.id || "";
  highlight();
};
display();
</script>
</body></html>
"""
