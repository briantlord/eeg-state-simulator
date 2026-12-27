"""Render a self-contained comparison of paired sigma measurements."""
import json


def render(report: dict, rows: list) -> str:
    """Retain the paired observations and precomputed intervals, without raw EEG."""
    summary = report["summary"]
    profiles, seen = {}, set()
    for row in sorted(rows, key=lambda r: (r["participantSeed"], r["seed"])):
        person, seed = row["participantSeed"], row["seed"]
        if type(person) is not int or type(seed) is not int or seed in seen:
            raise ValueError("Expected unique recording seeds and integer profiles")
        seen.add(seed)
        profiles.setdefault(person, []).append({k: row.get(k) for k in
                                               ("seed", "conditions", "components", "counts")})
    if len(profiles) != summary["profiles"] or any(len(pair) != 2 for pair in profiles.values()):
        raise ValueError("Expected two matched nights per profile")
    data = dict(profiles=profiles, draws=summary["draws"], stats=summary["conditions"],
                shares=summary.get("shares"), mean=report.get("meanSensitivity", {}).get("shares"))
    encoded = json.dumps(data, separators=(",", ":"), allow_nan=False).replace("<", r"\u003c")
    return _PAGE.replace("@@DATA@@", encoded)


_PAGE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sigma power across two nights | EEG State Simulator</title>
<style>
:root{--ink:#103342;--sea:#00685f;--muted:#506676;--line:#d2dfdf;--blue:#e6f4f1;--rust:#a14619}
*{box-sizing:border-box}
body{margin:0;background:#f6f7f4;color:var(--ink);font:15px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums}
header{background:var(--ink);color:white;padding:22px 0 26px}
header>div,main{width:min(94%,1170px);margin:auto}
.brand,.label{font:600 12px/1.5 ui-monospace,monospace;text-transform:uppercase;letter-spacing:.09em;color:var(--sea)}
.brand{display:flex;align-items:center;gap:12px;color:#a1e7d7}
h1,h2,p,figure{margin:0}
h1,h2{font:400 clamp(32px,4vw,48px)/1.12 Georgia,serif;letter-spacing:-.025em}
h1{margin:8px 0}
h2{font-size:clamp(24px,2.4vw,30px)}
header p{color:#d8ecef}
label,.toolbar,.tabs,.head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.toolbar,.head{justify-content:space-between}
.toolbar{margin:18px 0 9px}
label,.hint,footer{color:var(--muted);font-size:14px}
button,select{border:1px solid #a5b9bc;border-radius:7px;color:var(--ink);background:white;cursor:pointer;font:600 14px system-ui;padding:10px}
select{max-width:100%}
button:hover{background:var(--blue)}
.tabs{background:white;gap:3px;padding:3px;border:1px solid var(--line);border-radius:9px}
.tabs button{border:none;padding:9px 16px}
.tabs [aria-pressed=true]{background:var(--sea);color:white}
:focus-visible{outline:3px solid #d78136;outline-offset:2px}
.grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.13fr);gap:16px}
figure,section{background:white;border:1px solid var(--line);border-radius:12px;padding:20px;margin:14px 0 0}
.head{margin-bottom:8px}
.stat{color:var(--sea);font:27px Georgia,serif;white-space:nowrap}
.hint{margin:6px 0}
#nights{width:100%;display:block;fill:var(--muted);font:14px system-ui}
#nights line{stroke:#dce6e6}
#nights .diag{stroke:#6e8089;stroke-dasharray:5 4;stroke-width:1.4}
circle{cursor:pointer;fill:var(--sea);stroke:white;stroke-width:1.3;opacity:.82}
circle:hover,circle.picked{fill:#f4a049;stroke:var(--ink);stroke-width:2;opacity:1}
#effects button,.axis{display:grid;grid-template-columns:145px minmax(0,1fr) 68px;align-items:center;gap:9px}
#effects button{border:none;width:100%;text-align:left;padding:8px;font-size:13px;font-weight:500}
#effects [aria-pressed=true]{background:var(--blue);color:var(--sea);box-shadow:inset 3px 0 var(--sea);font-weight:700}
#effects b{text-align:right}
.axis{padding:1px 8px;color:var(--muted);font-size:12px}
.axis span{grid-column:2;display:flex;justify-content:space-between}
.track{position:relative;height:16px;background:linear-gradient(90deg,transparent calc(50% - .5px),#a1b2b6 0 calc(50% + .5px),transparent 0)}
.track i{position:absolute;top:7px;height:2px;background:var(--sea)}
.track em{position:absolute;top:3px;transform:translateX(-50%);width:10px;height:10px;border-radius:50%;background:var(--sea)}
#readout{margin:12px 0;font-weight:600}
table{width:100%;border-collapse:collapse;font-size:14px;white-space:nowrap}
th,td{text-align:right;border-bottom:1px solid #e2ebea;padding:8px}
th:first-child{text-align:left}
tbody th{font-weight:550}
thead{color:var(--muted)}
tr.active,tfoot{background:var(--blue);color:var(--sea);font-weight:650}
.negative{color:var(--rust)}
.scroll{overflow:auto}
#parts td{width:19%}
#parts .track{display:inline-block;width:46%;margin-right:7px;vertical-align:middle}
#parts i{height:8px;top:4px}
.negative i{background:var(--rust)}
footer{margin:18px 0 36px}
@media(max-width:1000px){
  .grid{grid-template-columns:minmax(0,1fr)}
  #nights{max-width:530px;margin:auto}
  #parts .track{display:none}
}
@media(max-width:600px){
  header>div,main{width:93%}
  .brand{font-size:10px}
  .toolbar .tabs,.toolbar label,.toolbar select{width:100%}
  .tabs button{flex:1;padding:9px}
  figure,section{padding:13px}
  #nights{font-size:17px}
  #effects button,.axis{grid-template-columns:110px minmax(0,1fr) 49px;gap:5px;font-size:12px}
  #effects button{min-height:44px}
  table{font-size:12px}
  th,td{padding:8px 5px}
  #parts th,#shares th{white-space:normal}
  #summary,#summary tbody{display:block}
  #summary thead{position:absolute;clip-path:inset(100%);width:1px;height:1px;overflow:hidden}
  #summary tr{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-bottom:1px solid var(--line)}
  #summary th{grid-column:1/-1}
  #summary td{padding:5px 0;text-align:center;border:0}
  #summary td:nth-last-child(-n+2){grid-column:span 2;font-size:11px;white-space:normal}
  #summary td:before{display:block;content:attr(data-label);font-size:11px;color:var(--muted)}
}
</style>
</head>
<body>
<header><div>
  <div class="brand"><svg width="50" height="18" aria-hidden="true"><path d="M0 9H6L9 7L12 12L16 3L20 17L24 1L28 15L32 5L36 12L40 9H50" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>
    EEG State Simulator &nbsp; / &nbsp; Phase 13</div>
  <h1>Sigma power across two nights</h1>
  <p><strong id="count"></strong> simulated Pooled v9 profiles · Two 300 s N3 recordings each · Matched component comparisons</p>
</div></header>
<main>
  <div class="toolbar">
    <div id="leads" class="tabs" role="group" aria-label="Bipolar lead"><button>Frontal</button><button>Posterior</button></div>
    <label>Signal <select id="condition"></select></label>
  </div>
  <p id="description" class="hint" role="status"></p>
  <div class="grid">
    <figure>
      <div class="label">Spearman rank correlation</div>
      <div class="head"><h2>Night to night</h2><span class="stat" id="rho"></span></div>
      <p class="hint">Each dot is a profile. The dashed line marks equal power. Pick a dot or use the profile list below.</p>
      <svg id="nights" viewBox="0 0 500 320" role="img"></svg>
      <p class="hint" id="change"></p>
    </figure>
    <figure>
      <div class="label">Difference from the full signal</div>
      <div class="head"><h2>Component effects</h2><div id="measure" class="tabs" role="group" aria-label="Comparison measure"><button>Rank ρ</button><button>Change</button></div></div>
      <p class="hint" id="meaning"></p>
      <div class="axis"><span id="ticks"></span></div>
      <div id="effects" role="group" aria-label="Select a signal to plot"></div>
      <p class="hint">Dots show estimates. Lines show 95% paired bootstrap intervals. See the numerical comparison below.</p>
    </figure>
  </div>
  <section id="allocation" hidden>
    <div class="head"><h2>Where night differences arise</h2><span class="label" id="shareLead"></span></div>
    <p class="hint">How much does each component contribute to the total squared change in power across profiles? Negative shares offset changes in the other components. These shares sum to 100% before rounding and do not describe changes in rank.</p>
    <div class="scroll" tabindex="0" role="region" aria-label="Signed allocation of squared differences">
      <table id="shares"><thead><tr><th>Component</th><th>Median [95% interval]</th><th>Mean check</th></tr></thead><tbody></tbody></table>
    </div>
    <p class="hint">Each share sums the component’s night difference times the full night difference across profiles, divided by the sum of squared full differences. The mean check replaces the median of ten epochs with their mean.</p>
  </section>
  <section>
    <div class="head"><h2>Follow one profile</h2><label>Profile <select id="participant"></select></label></div>
    <p id="readout" role="status"></p>
    <p class="hint" id="counts"></p>
    <div id="breakdown">
      <h3>Contributions to full signal power</h3>
      <div class="scroll" tabindex="0" role="region" aria-label="Signed contributions in square microvolts">
        <table id="parts"><thead><tr><th scope="col">Component (µV²)</th><th>Night 1</th><th>Night 2</th><th>2 − 1</th></tr></thead>
          <tbody></tbody><tfoot></tfoot></table>
      </div>
      <p class="hint">These signed contributions sum to the full signal median before rounding. Each uses the same two middle epochs ranked by full power on that night and lead. Background includes the continuous field and the remaining background. Other events exclude spindles. Cross terms can add or cancel power.</p>
      <p class="hint">Excluding a component can change which epochs determine the median. The selected signal above uses its own ranking.</p>
    </div>
  </section>
  <section>
    <h2 id="heading"></h2>
    <p class="hint">Level and spread are the median and interquartile range of two-night means. Change is the median absolute difference between nights. Powers are in µV².</p>
    <div class="scroll" tabindex="0" role="region" aria-label="Condition statistics and 95% intervals">
      <table id="summary"><thead><tr><th scope="col">Signal</th><th>Level</th><th>Spread</th><th>Change</th><th>Night ρ</th><th>Δρ [95% interval]</th><th>Δchange [95% interval]</th></tr></thead><tbody></tbody></table>
    </div>
    <p id="uncertainty" class="hint"></p>
  </section>
  <footer>Simulation only. Frontal voltage is the mean of Fp1 and Fp2 minus Cz. Posterior voltage is Pz minus the mean of O1 and O2. Each night uses the median of ten 30 s epochs, integrating 11 Hz up to 16 Hz (exclusive). These comparisons describe the generator and do not establish effects in humans.</footer>
</main>
<script id="data" type="application/json">@@DATA@@</script>
<script>
const $ = id => document.getElementById(id);
const {profiles,draws,stats,shares,mean} = JSON.parse($("data").textContent);
const names={background:"Background",spindles:"Spindles",other:"Other events",spindleCross:"Spindles × rest",otherCross:"Other events × background"};
const labels = {
  full: ["Full signal","Includes the complete simulated EEG."],
  noSpindles: ["No spindles","Excludes fast and slow spindle events. Other events and continuous activity remain."],
  noFast: ["No fast spindles","Excludes fast spindle events and keeps slow spindles."],
  noSlow: ["No slow spindles","Excludes slow spindle events and keeps fast spindles."],
  noOther: ["No other events","Keeps both spindle types and excludes all other discrete events."],
  noEvents: ["No events","Removes every discrete event. The continuous field and remaining background stay in place."],
  noGain: ["No gain field","Removes the continuous field affected by the participant’s sigma gains. All events and residual background remain."],
  noSpindleCross: ["No spindle cross terms","Drops only the power cross terms between spindle activity and the remaining signal. This is a power calculation."],
  gainOnly: ["Gain field only","Keeps only the continuous field affected by the participant’s sigma gains."]
};
const keys = Object.keys(labels);
const selected = () => $("condition").value;
const fmt = n => Number.isFinite(n) ? n.toFixed(3).replace("-","−") : "—";
const signed = n => (n>=.0005?"+":"")+fmt(n);
const ids = Object.keys(profiles);
let lead=0, measure="deltaRho";
$("count").textContent = ids.length;
for (const id of ids) $("participant").add(new Option(id,id));
for (const k of keys) $("condition").add(new Option(labels[k][0],k));
$("condition").value="noSpindles";
$("uncertainty").textContent = "Δ means selected condition minus full signal. The intervals use "+draws.toLocaleString("en-US")+" paired resamples of whole profiles, keeping both nights and all conditions together.";
const dots = (id,k) => profiles[id].map(r=>r.conditions[k][lead]);
const delta = (k,m) => stats[k][m]?.[lead];
const interval = d => d?.interval ? `${fmt(d.estimate)} [${d.interval.map(fmt).join(", ")}]` : "—";

function scatter(){
  const k=selected(), root=$("nights");
  const max=Math.max(...ids.flatMap(id=>keys.flatMap(a=>dots(id,a))));
  const base=10**Math.floor(Math.log10(max/4));
  const step=[1,2,2.5,5,10].find(n=>n*base*4>=max)*base;
  const scale=x=>x/(step*4), X=x=>62+414*scale(x), Y=y=>260-238*scale(y);
  const body=['<line class="diag" x1="62" y1="260" x2="476" y2="22"/>'];
  for (let i=0;i<=4;i++){
    const v=Number((i*step).toPrecision(4));
    body.push(`<line x1="${X(v)}" y1="22" x2="${X(v)}" y2="260"/><text x="${X(v)}" y="283">${v}</text>
      <line x1="62" y1="${Y(v)}" x2="476" y2="${Y(v)}"/><text x="52" y="${Y(v)+5}" text-anchor="end">${v}</text>`);
  }
  body.push('<text x="269" y="310">Night 1 · µV²</text><text transform="translate(16 142) rotate(-90)">Night 2 · µV²</text>');
  for(const id of ids){
    const [x,y]=dots(id,k);
    body.push(`<circle data-id="${id}" r="5.7" cx="${X(x)}" cy="${Y(y)}"><title>Profile ${id} · ${fmt(x)} and ${fmt(y)} µV²</title></circle>`);
  }
  root.setAttribute("aria-label",labels[k][0]+" paired power. Use the profile list for the numeric values.");
  root.innerHTML = '<g text-anchor="middle">'+body.join("")+'</g>';
}

function effects(){
  const rank=measure==="deltaRho", unit=rank?"":" µV²";
  $("meaning").textContent=rank?"Positive values indicate more stable rankings across nights.":"Negative values indicate smaller absolute changes in power (µV²).";
  const bound=Math.max(.01,...keys.flatMap(k=>(delta(k,measure)?.interval||[]).map(Math.abs)),
                      ...keys.map(k=>Math.abs(delta(k,measure)?.estimate||0)));
  const limit=Math.ceil(bound*10)/10, pos=x=>50+50*x/limit;
  $("ticks").innerHTML=`<span>−${limit}</span><span>0</span><span>+${limit}</span>`;
  for(const k of keys){
    let b=$(k);
    if (!b){
      b=document.createElement("button");
      b.id=k;
      b.onclick=()=>{$("condition").value=k; display()};
      $("effects").appendChild(b);
    }
    const d=delta(k,measure);
    const [a,c]=d?.interval||[0,0], value=k==="full"?0:d?.estimate;
    b.setAttribute("aria-pressed",k===selected());
    b.title=labels[k][0]+" · "+interval(d)+unit;
    const mark=Number.isFinite(value)?`<i style="left:${pos(a)}%;width:${pos(c)-pos(a)}%"></i><em style="left:${pos(value)}%"></em>`:"";
    b.innerHTML=`<span>${labels[k][0]}</span><span class="track">${mark}</span><b>${k==="full"?"Base":signed(value)}</b>`;
  }
}

function allocation(){
  if(!shares || !mean) return;
  $("allocation").hidden=false;
  $("shareLead").textContent=(lead?"Posterior":"Frontal")+" · all profiles";
  const pct=x=>Number.isFinite(x)?(x*100).toFixed(1).replace("-","−")+"%":"—";
  $("shares").tBodies[0].innerHTML=Object.keys(names).map(k=>{
    const point=shares[k][lead];
    const band=point.interval ? " ["+point.interval.map(pct).join(", ")+"]" : "";
    return '<tr><th scope="row">'+names[k]+'</th><td>'+pct(point.estimate)+band+'</td><td>'+pct(mean[k][lead].estimate)+'</td></tr>';
  }).join("");
}
function profile(){
  const id=$("participant").value, p=profiles[id], k=selected();
  const [x,y]=dots(id,k);
  for (const node of document.querySelectorAll("#nights circle")) node.classList.toggle("picked",node.dataset.id===id);
  const picked=document.querySelector(".picked");
  picked.parentNode.appendChild(picked);
  $("readout").textContent=`${labels[k][0]} · Night 1  ${fmt(x)} µV²  →  Night 2  ${fmt(y)} µV²  ·  Difference  ${signed(y-x)} µV²`;
  $("counts").textContent=p.map((r,i)=>`Seed ${r.seed} (night ${i+1}) · ${r.counts.fast} fast and ${r.counts.slow} slow spindles`).join("   /   ");
  $("breakdown").hidden=!p.every(r=>r.components);
  if($("breakdown").hidden) return;
  const values=Object.keys(names).map(t=>p.map(r=>r.components[t][lead]));
  const extent=Math.max(.001,...values.flat().map(Math.abs));
  function row(name,[a,b],bars){
    const cells=[a,b,b-a].map((v,i)=>{
      const bar=bars&&i<2?`<span class="track"><i style="left:${50+50*Math.min(0,v)/extent}%;width:${50*Math.abs(v)/extent}%"></i></span>`:"";
      return `<td class="${v<0?"negative":""}">${bar}${signed(v)}</td>`;
    });
    return `<tr><th scope="row">${name}</th>${cells.join("")}</tr>`;
  }
  $("parts").tBodies[0].innerHTML=values.map((v,i)=>row(Object.values(names)[i],v,true)).join("");
  $("parts").tFoot.innerHTML=row("Full signal",dots(id,"full"),false);
}

function display(){
  const k=selected(), s=stats[k];
  $("description").textContent=labels[k][1];
  $("rho").textContent="ρ = "+fmt(s.rho[lead]);
  $("change").textContent="Median absolute change · "+fmt(s.change[lead])+" µV²";
  $("heading").textContent=(lead?"Posterior":"Frontal")+" sigma power";
  $("summary").tBodies[0].innerHTML=keys.map(c=>`<tr class="${k===c?"active":""}"><th scope="row">${labels[c][0]}</th>
    ${["level","spread","change","rho"].map(m=>"<td>"+fmt(stats[c][m][lead])+"</td>").join("")}
    <td>${interval(delta(c,"deltaRho"))}</td><td>${interval(delta(c,"deltaChange"))}</td></tr>`).join("");
  const headings=[...$("summary").tHead.rows[0].cells].slice(1);
  for(const row of $("summary").tBodies[0].rows){
    headings.forEach((h,i)=>row.cells[i+1].dataset.label=h.textContent.replace(" [95% interval]",""));
  }
  scatter(); effects(); allocation(); profile();
}
function tabs(id,onSelect){
  const buttons=[...$(id).children];
  buttons.forEach((b,i)=>{
    b.setAttribute("aria-pressed",i===0);
    b.onclick=()=>{
      buttons.forEach(t=>t.setAttribute("aria-pressed",t===b));
      onSelect(i);
    };
  });
}
tabs("leads",i=>{lead=i; display()});
tabs("measure",i=>{measure=i?"deltaChange":"deltaRho";effects()});
$("condition").onchange=display;
$("participant").onchange=profile;
$("nights").onclick=e=>{
  const circle=e.target.closest("circle");
  if(circle){$("participant").value=circle.dataset.id;profile()}
};
display();
</script>
</body></html>
"""
