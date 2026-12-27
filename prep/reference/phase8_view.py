"""Build the offline Phase 8 paired comparison from archived numerical measurements."""
from pathlib import Path
import argparse
import hashlib
import json

ROOT = Path(__file__).resolve().parents[2]
ARCHIVE = ROOT / 'docs/validation/0.18.1'
TEMPLATE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>Slow waves and infra-slow power · EEG State Simulator</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f5f2;color:#192d38;font:16px/1.5 system-ui,sans-serif}
main{max-width:1060px;margin:auto;padding:38px 28px}h1,h2,p{margin:0 0 14px}h1{font:normal clamp(32px,5vw,53px)/1.1 Georgia,serif;letter-spacing:-.035em}
h2{font-size:20px}header p{max-width:78ch}small,summary{font-size:14px}summary{cursor:pointer;font-weight:650}
.kicker{color:#236963;font-size:12px;letter-spacing:.13em;font-weight:750;text-transform:uppercase}
section,fieldset{border:1px solid #ced6d5;background:white;border-radius:12px;padding:20px;margin:16px 0;min-width:0}
fieldset{display:flex;flex-wrap:wrap;gap:16px;align-items:center}label{font-size:14px;font-weight:600}
select{width:100%;font:inherit;font-weight:450;color:inherit;padding:8px;background:#fff;border:1px solid #97a9b2;border-radius:6px;display:block;margin-top:4px}
label:has(select){flex:1 1 145px}input{accent-color:#146b61;width:16px;height:16px;vertical-align:-2px;margin:0 4px 0 0}
.controls{border:none;padding:0;margin:14px 0 0}button{border:none;border-radius:6px;font:inherit;background:#e4edeb;padding:5px 10px;cursor:pointer;color:inherit}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin:20px 0}
.stats div{border-top:2px solid;padding-top:10px}.old{color:#984115}.new{color:#096a66}
b{font-size:clamp(22px,3vw,32px);display:block;letter-spacing:-.02em}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:5px 4px;text-align:right;border-bottom:1px solid #e3e9e8}
th:first-child,td:first-child{text-align:left}td,.stats{font-variant-numeric:tabular-nums}
.chart{display:block;width:100%;height:auto}details{margin-top:16px}footer{font-size:13px;color:#455c67;padding-bottom:16px}
@media(max-width:650px){main{padding:20px 12px}section,fieldset{padding:14px}.stats{grid-template-columns:1fr;gap:10px}.stats div{display:flex;justify-content:space-between;align-items:center;gap:8px}table{font-size:12px}#chart{overflow-x:auto}.chart{min-width:620px}}
</style></head><body><main>
<header><p class="kicker">EEG State Simulator · Phase 8 · Synthetic N3</p>
<h1>How much infra-slow power comes from slow waves?</h1>
<p>Compare the released waveform with a trial shape that has zero signed area over a complete event. Both use the same 24 recording seeds. Each pair keeps the event schedule, nominal peak-to-peak amplitude, projection and background fixed.</p></header>
<fieldset aria-label="Recording and estimator">
<label>Model<select id="model"><option value="reference">Reference</option><option value="individual-v8">Individual v8</option></select></label>
<label>Electrode<select id="electrode"><option>Fz</option><option>Cz</option><option>Pz</option></select></label>
<label>Reference<select id="ref"><option value="average">Scalp average</option><option value="linked-mastoid">Linked mastoids</option></select></label>
<label>Frequency band<select id="band"><option value="2">0.05–0.10 Hz</option><option value="1">0.008–0.05 Hz</option></select></label>
</fieldset>
<section><h2>Isolated slow-wave power relative to the additive source</h2>
<p id="ratio" aria-live="polite"></p><small>Each ratio divides slow-wave power alone by additive infra-slow power alone within a recording. The median ratio is independent of the switches below.</small></section>
<section><h2>Power in the combined signal</h2>
<p>Switch individual contributions on or off. The remaining EEG always includes background, other events and sensor noise.</p>
<fieldset class="controls" aria-label="Retained contributions">
<label><input type="checkbox" id="s" checked>Slow waves</label>
<label><input type="checkbox" id="a" checked>Additive infra-slow voltage</label>
<label><input type="checkbox" id="g" checked>Infra-slow gain modulation</label>
<button id="reset">Restore all</button></fieldset>
<div id="stats" class="stats" aria-live="polite"></div>
<div id="chart"></div><small>One vertical line joins each pair. A ring marks the released waveform and a solid dot the balanced trial. Values are band power in µV². The axis starts at zero.</small>
<details><summary>Show all paired measurements</summary>
<table><thead><tr><th>Seed</th><th>Released</th><th>Balanced</th><th>Change</th></tr></thead><tbody id="rows"></tbody></table></details></section>
<footer><p><strong>Reading the result.</strong> Power includes cross terms. Removing a source can therefore raise or lower total power. The median difference uses paired recording values and can differ from the difference between the two medians.</p>
<p>Each record spans 512 s at 256 Hz. One mean-removed Hann periodogram per record includes the lower band edge and excludes the upper. Individual v8 uses participant seed 78501. This experiment replaces the waveform on its original schedule. The separate research generator also adjusts event timing. Neither test establishes human validity.</p>
EEG State Simulator 0.18.1 · 13 December 2026 · Offline data</footer>
</main><script>
const data=__DATA__;
const el=id=>document.getElementById(id);
const med=a=>{const b=[...a].sort((x,y)=>x-y);return (b[11]+b[12])/2};
const num=x=>x.toFixed(3);
function draw(){
 const subset=data.filter(r=>r.model===el('model').value);
 const cells=subset.map(r=>r.cells.find(c=>c.electrode===el('electrode').value&&c.ref===el('ref').value&&c.band===Number(el('band').value)));
 const ratio=k=>med(cells.map(c=>c.isolated[k]/c.isolated[1])).toFixed(2);
 el('ratio').innerHTML='<strong class="old">Released '+ratio(3)+'×</strong> &nbsp; → &nbsp; <strong class="new">Balanced '+ratio(4)+'×</strong>';
 const mask=Number(el('s').checked)+2*el('a').checked+4*el('g').checked;
 const old=cells.map(c=>c.released[mask]), trial=cells.map(c=>c.balanced[mask]), diff=trial.map((x,i)=>x-old[i]);
 const stat=(label,values,cl)=>'<div class="'+cl+'">'+label+'<b>'+num(med(values))+' µV²</b></div>';
 el('stats').innerHTML=stat('Released median',old,'old')+stat('Balanced median',trial,'new')+stat('Median change',diff,'');
 const max=Math.ceil(Math.max(...old,...trial)), y=p=>238-211*p/max;
 let svg='<svg class="chart" viewBox="0 0 920 282" role="img" aria-label="Paired band powers by recording seed, in square microvolts">';
 for(let i=0;i<=4;i++){const p=i*max/4;svg+='<path stroke="#d9e3e5" d="M52 '+y(p)+'H910"/><text text-anchor="end" x="44" y="'+(y(p)+5)+'">'+p+'</text>'}
 el('rows').innerHTML=subset.map(({seed},i)=>{
   const x=68+36*i,u=y(old[i]),v=y(trial[i]);
   svg+='<g><title>Seed '+seed+' · '+num(old[i])+' to '+num(trial[i])+' µV²</title><path stroke="#90a2a8" stroke-width="2" d="M'+x+' '+u+'V'+v+'"/><circle cx="'+x+'" cy="'+u+'" fill="white" stroke="#984115" stroke-width="2" r="6"/><circle cx="'+x+'" cy="'+v+'" fill="#096a66" r="4"/><text text-anchor="middle" x="'+x+'" y="261">'+seed+'</text></g>';
   return '<tr><td>'+seed+'</td><td>'+num(old[i])+'</td><td>'+num(trial[i])+'</td><td>'+num(diff[i])+'</td></tr>';
 }).join('');
 el('chart').innerHTML=svg+'<text text-anchor="middle" x="480" y="280">Recording seed</text></svg>';
}
document.querySelectorAll('select,input').forEach(e=>e.addEventListener('change',draw));
el('reset').onclick=()=>{for(const id of ['s','a','g'])el(id).checked=true;draw()};
draw();
</script></body></html>
"""


def render():
    data = json.loads((ARCHIVE / 'ablation.json').read_bytes())
    source = Path(__file__).with_name('phase8_ablation.mts').read_text(encoding="utf8")
    if data['analysisSha256'] != hashlib.sha256(source.encode()).hexdigest():
        raise ValueError('Analysis changed. Recompute and review the paired measurements first.')
    if data['version'] != '0.18.1' or data['seedCount'] != 24 or len(data['rows']) != 48:
        raise ValueError('Unexpected experiment')
    values = json.dumps(data['rows'], separators=(',', ':'), allow_nan=False).replace('<', r'\u003c')
    return TEMPLATE.replace('__DATA__', values)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    out = ARCHIVE / 'Slow-Wave-Comparison.html'
    html = render()
    if args.check:
        if out.read_text(encoding='utf8') != html:
            raise ValueError('Archived comparison does not match its inputs')
        print('Phase 8 comparison verified')
    else:
        out.write_bytes(html.encode())
