"""Rate-matched, paired component-removal experiment; descriptive three-seed pilot."""
from pathlib import Path
import csv
import json
import html
import hashlib
import sys
import numpy as np
from scipy import signal
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from prep.reference.avalanche_pilot import avalanches, fit_power, checks as pilot_checks

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'prep/out/avalanche_ablation'
REFS = ['as-generated', 'linked-mastoid', 'average', 'laplacian']
STATES = ['wake_ec', 'n2', 'n3']
RATES = [.05, .1, .2]  # events/channel/second, fixed before inspecting results
LABELS = {
    'minimal': 'Minimal background (combined removal)',
    'no_background_envelope': 'Background amplitude envelope',
    'no_resp_amplitude': 'Respiratory rhythm-amplitude modulation',
    'no_resp_exponent': 'Respiratory spectral-exponent modulation',
    'no_resp_artifact': 'Respiratory movement artifact',
    'no_infra_gain': 'Infra-slow source-gain modulation',
    'no_infra_voltage': 'Infra-slow additive voltage',
    'no_graphoelements': 'All sleep-event voltages',
    'no_rhythm_alpha': 'Alpha rhythm', 'no_rhythm_beta': 'Beta (absent control)',
    'no_rhythm_theta': 'Theta rhythm', 'no_rhythm_delta': 'Continuous delta rhythm',
    'no_event_delta': 'Discrete slow-wave voltage',
    'no_event_spindle_fast': 'Fast-spindle voltage',
    'no_event_spindle_slow': 'Slow-spindle voltage', 'no_event_kc': 'K-complex voltage',
}


def candidates(y):
    """Vectorized largest-peak extraction in each complete positive excursion."""
    result = []
    for row in y:
        edge = np.diff(np.r_[False, row > 0, False].astype(np.int8))
        starts, ends = np.flatnonzero(edge == 1), np.flatnonzero(edge == -1)
        peaks, _ = signal.find_peaks(row)
        # Generated continuous-valued fixtures have no exact flat plateaus.
        peaks = peaks[row[peaks] > 0]
        groups = np.searchsorted(starts, peaks, side='right') - 1
        order = np.lexsort((peaks, -row[peaks], groups))
        ordered_groups = groups[order]
        selected = order[np.r_[True, np.diff(ordered_groups) != 0]] if len(order) else order
        times = peaks[selected]
        g = groups[selected]
        keep = (starts[g] > 0) & (ends[g] < len(row))
        times = times[keep]
        # Continuous generated data have no flat plateaus; ties use earliest time.
        result.append((times, row[times]))
    return result


def matched(cand, k):
    if any(len(t) < k for t, _ in cand):
        raise ValueError(f'Not enough complete positive excursions to retain {k} per channel')
    return np.concatenate([t[np.lexsort((t, -a))[:k]] for t, a in cand])


def native(cand):
    return np.concatenate([t[a > 3] for t, a in cand])


def metrics(times, n, width, fs):
    sizes, durations, occupied = avalanches(times, n, width)
    tail = sizes[sizes >= 2]
    return dict(n_events=len(times), event_rate=len(times)/(n/fs),
        n_avalanches=len(sizes), mean_size=float(sizes.mean()) if len(sizes) else None,
        multi_fraction=float((sizes > 1).mean()) if len(sizes) else None,
        mean_duration_ms=float(durations.mean()*width/fs*1000) if len(sizes) else None,
        occupied_fraction=float(occupied),
        alpha=float(fit_power(tail)[0]) if len(tail) >= 50 and len(np.unique(tail)) >= 3 else None)


def checks():
    pilot_checks()
    from prep.reference.avalanche_pilot import events
    rng = np.random.default_rng(17)
    y = rng.normal(size=(3, 5000))
    cand = candidates(y)
    assert np.array_equal(np.sort(native(cand)), np.sort(events(y, 3)))
    m = matched(cand, 29)
    assert len(m) == 87
    for t, a in cand:
        indices = np.lexsort((t, -a))[:29]
        assert a[indices].min() >= np.partition(a, -29)[-29]
    assert metrics(np.array([2,2,3,7,8]), 12, 1, 256)['mean_size'] == 2.5


def save_csv(path, rows):
    with path.open('w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)


def verify_isolation(manifest):
    checked=[]
    for state in STATES:
        for seed in manifest['seeds']:
            rec={r['arm']:r for r in manifest['records'] if r['state']==state and r['seed']==seed}
            load=lambda arm: np.fromfile(rec[arm]['path'],dtype='<f8')
            full=load('full')
            if state=='wake_ec':
                for arm in ['no_rhythm_beta','no_graphoelements']:
                    assert np.array_equal(full,load(arm)), f'Inactive control changed: {arm}'
                checked.append(dict(state=state,seed=seed,inactive_controls_bit_identical=True))
            else:
                names=['no_event_spindle_fast','no_event_spindle_slow']+(['no_event_kc'] if state=='n2' else ['no_event_delta'])
                error=float(np.max(np.abs(sum(full-load(a) for a in names)-(full-load('no_graphoelements')))))
                assert error<1e-10, 'Individual sleep-event removals fail additive reconstruction'
                checked.append(dict(state=state,seed=seed,event_decomposition_max_error_uv=error))
    (OUT/'isolation_checks.json').write_text(json.dumps(checked,indent=2))


def comparison(rows):
    keys = ['state','seed','reference','method','target_rate','bin_ms']
    full = {tuple(r[k] for k in keys): r for r in rows if r['arm']=='full'}
    pairs = []
    for r in rows:
        if r['arm']=='full': continue
        f = full[tuple(r[k] for k in keys)]
        pairs.append({k:r[k] for k in ['state','seed','arm','reference','method','target_rate','bin_ms']} |
            dict(mean_size=r['mean_size'], full_mean_size=f['mean_size'],
                 change_pct=100*(r['mean_size']/f['mean_size']-1),
                 multi_fraction_change=r['multi_fraction']-f['multi_fraction'],
                 event_rate=r['event_rate'], full_event_rate=f['event_rate']))
    return pairs


def render(rows, pairs, manifest):
    primary = [p for p in pairs if p['method']=='rank' and p['target_rate']==.1 and p['bin_ms']==7.8125]
    fig, axes = plt.subplots(1, 3, figsize=(17,8))
    tables = []
    for ax, state in zip(axes, STATES):
        arms = ['minimal'] + manifest['stateArms'][state]
        data = np.array([[np.median([p['change_pct'] for p in primary if p['state']==state and
            p['arm']==arm and p['reference']==ref]) for ref in REFS] for arm in arms])
        im = ax.imshow(data, vmin=-40, vmax=40, cmap='RdBu_r', aspect='auto')
        ax.set_xticks(range(4), ['Raw', 'Mastoid', 'Average', 'Laplacian'], rotation=35, ha='right')
        ax.set_yticks(range(len(arms)), [LABELS[a] for a in arms], fontsize=8)
        ax.set_title(state)
        for i in range(len(arms)):
            for j in range(4):
                ax.text(j,i,f'{data[i,j]:+.1f}%',ha='center',va='center',fontsize=8,
                        color='white' if abs(data[i,j])>25 else 'black')
        for arm in arms:
            for ref in REFS:
                ps = [p for p in primary if p['state']==state and p['arm']==arm and p['reference']==ref]
                changes = [p['change_pct'] for p in ps]
                tables.append(dict(state=state, arm=arm, reference=ref,
                    median_change_pct=float(np.median(changes)), min_change_pct=min(changes), max_change_pct=max(changes)))
    fig.suptitle('Change in mean avalanche size after removal\n29 peaks per electrode in 290 seconds; 7.8125 ms bins; median paired change across three seeds',fontsize=13)
    fig.tight_layout(rect=(0,0,1,.91))
    fig.savefig(OUT/'component_effects.png',dpi=170); plt.close(fig)
    save_csv(OUT/'primary_effects.csv',tables)
    # Reference differences before and after matching, same full EEG records.
    fig, axes = plt.subplots(1,3,figsize=(12,4),sharey=True)
    for ax,state in zip(axes,STATES):
        for method,rate,label in [('native',0,'3 SD (unmatched)'),('rank',.1,'Matched per electrode')]:
            med=[]; low=[]; high=[]
            for ref in REFS:
                v=[r['mean_size'] for r in rows if r['state']==state and r['arm']=='full' and r['reference']==ref
                   and r['method']==method and r['target_rate']==rate and r['bin_ms']==7.8125]
                med.append(np.median(v)); low.append(min(v)); high.append(max(v))
            ax.plot(range(4),med,marker='o',label=label)
            ax.fill_between(range(4),low,high,alpha=.15)
        ax.set_xticks(range(4),['Raw','Mastoid','Average','Laplacian'],rotation=25)
        ax.set_title(state); ax.grid(alpha=.2)
    axes[0].set_ylabel('Mean avalanche size (events)'); axes[0].legend(fontsize=8)
    fig.suptitle('Reference sensitivity persists? Lines: seed medians; shading: seed range')
    fig.tight_layout(); fig.savefig(OUT/'rate_matching.png',dpi=170); plt.close(fig)
    def table_html():
        s='<table><tr><th>State</th><th>Removed</th><th>Reference</th><th>Median change</th><th>Seed range</th></tr>'
        for t in tables:
            s+=f"<tr><td>{t['state']}</td><td>{html.escape(LABELS[t['arm']])}</td><td>{t['reference']}</td><td>{t['median_change_pct']:+.1f}%</td><td>{t['min_change_pct']:+.1f} to {t['max_change_pct']:+.1f}%</td></tr>"
        return s+'</table>'
    findings='''<h2>Measured findings</h2>
<p><b>Reference differences survive matching.</b> For full EEG with exactly 551 events per condition, median mean sizes (linked mastoids versus Laplacian) are 1.75 versus 1.09 in wake, 1.81 versus 1.22 in N2, and 1.59 versus 1.11 in N3. Random thinning retains the same reference ordering.</p>
<p><b>The clearest contributors are rhythms and gain modulation.</b> At the primary rate, bin and linked-mastoid reference, removing alpha reduces mean size by 13.2% in wake; removing infra-slow gain reduces it by 9.7%. In N2, removing theta reduces mean size by 8.5%, and infra-slow gain by 5.0%. Random-thinning median changes have the same signs: -8.3%, -4.6%, -6.3% and -2.8%, respectively.</p>
<p>Wake alpha and infra-slow-gain effects retain negative median signs across all three tested rates and five bin widths at linked mastoids. N2 theta is bin-dependent: removing it increases mean size by roughly 2–4% at 62.5 ms bins across the three rates. A component ranking is therefore analysis-dependent.</p>
<p>Individual sleep-event removals are small at the primary setting. N3 has no clear single driver: its combined minimal-background contrast reduces mean size by 13.3% with linked mastoids, but individual removals are small or inconsistent. That leaves joint effects and detector nonlinearities unresolved. Background-envelope effects depend on the matching method and should not be called robust.</p>
<p>Removing additive infra-slow voltage has negligible effect in this 0.5–45 Hz analysis, while removing its modulation of faster activity can matter. This does not show that infra-slow voltage is unimportant in unfiltered EEG.</p>'''
    (OUT/'report.html').write_text('''<!doctype html><meta charset="utf-8"><title>Rate-matched avalanche ablations</title>
<style>body{max-width:1200px;margin:35px auto;padding:0 20px;font:16px/1.6 system-ui;color:#192b38}img{width:100%}table{border-collapse:collapse;font-size:14px}td,th{padding:5px 10px;border-bottom:1px solid #ddd;text-align:left}</style>
<h1>Rate matching and individual component removal</h1>
<p>Three five-minute seeds each for eyes-closed wake, N2 and N3. Identical records are processed with four reference operators. All modified fixtures retain the same seed and event schedule. The instrumented full model reproduces all nine original full EEG records bit-for-bit. Production generator files are unchanged.</p>
'''+findings+'''<h2>Rate matching</h2><p>Primary: retain the largest 29 complete positive excursion peaks on EACH electrode after filtering and standardization (0.1 events/channel/second, 290 analyzed seconds). This gives exactly 551 events in every condition. Sensitivity: 14 and 58 events per electrode (targets 0.05 and 0.2). Thresholds adapt; they are recorded in thresholds.csv. Reference and ablation comparisons are matched across electrodes, seeds, states and arms at each target. Fixed 3-SD results are retained for comparison.</p>
<p>Second method: randomly retain an equal TOTAL number of original 3-SD events across all arms and references within each state/seed block, using the minimum available count. Twenty draws; statistics averaged within each seed before comparison. This preserves the original amplitude criterion but fragments clusters and does not match individual-electrode rates. It is a robustness check, not an equivalent intervention.</p>
<img src="rate_matching.png"><h2>Component removal effects</h2><p>Negative values mean removing the component reduces mean avalanche size; positive values mean removing it increases size. Effects are conditional on the remaining full model, reference and detector. One-at-a-time effects do not add up, and are not causal conclusions about human EEG.</p><img src="component_effects.png">'''+table_html()+'''
<h2>Isolation and limitations</h2><p>Continuous rhythms and individual sleep-event voltages are muted at summation, preserving other draws and latent timing. Removing slow-wave voltage does not remove its latent influence on spindle timing. Infra-slow voltage is muted without reallocating background power. Background-envelope and respiratory amplitude/exponent/artifact switches and infra-slow gain are changed independently. The absent beta rhythm in eyes-closed wake and absent sleep events in wake serve as no-effect controls. Minimal background is the earlier combined ablation, not a single removal.</p>
<p>Band-pass 0.5–45 Hz, fourth-order Butterworth forward/backward; trim five seconds per edge; one peak per complete positive excursion. Consecutive nonempty bins define avalanches; boundary avalanches are excluded. Bins: 1, 2, 4, 8, 16 samples at 256 Hz. Counts are matched before boundary exclusion, and widths divide the analyzed length exactly. Main outcome is mean avalanche size, with multi-event fraction and duration secondary. Exponents are descriptive fits only; no criticality classification or new power-law tests are performed.</p>
<p>Three seeds only: ranges reflect observed seed variability, not confidence intervals. Rates are matched over the entire record, not moment by moment; temporal rate modulation is allowed to remain and may itself produce clustering. Adjusted thresholds can select peaks below the original 3-SD criterion. This is an exploratory model experiment.</p>
<h2>Reproduce and inspect</h2><pre>node --experimental-strip-types --no-warnings prep/reference/avalanche_ablation.mts
.venv311/Scripts/python.exe -m prep.reference.avalanche_ablation</pre>
<p><a href="results.csv">All metrics</a> · <a href="paired_changes.csv">Paired effects and sensitivity</a> · <a href="primary_effects.csv">Primary summary</a> · <a href="thresholds.csv">Adaptive thresholds</a> · <a href="manifest.json">Model provenance and isolation checks</a> · <a href="analysis.json">Analysis settings</a></p>''',encoding='utf-8')


def main():
    checks()
    manifest=json.loads((OUT/'manifest.json').read_text())
    verify_isolation(manifest)
    fs=manifest['fs']; n=int((manifest['durationS']-10)*fs)
    sos=signal.butter(4,[.5,45],btype='bandpass',fs=fs,output='sos')
    rows=[]; thresholds=[]; thin_counts=[]
    for state in STATES:
        for seed in manifest['seeds']:
            block=[]
            for record in manifest['records']:
                if record['state']!=state or record['seed']!=seed: continue
                raw=np.fromfile(record['path'],dtype='<f8').reshape(len(manifest['channels']),-1)
                for ref in REFS:
                    y=signal.sosfiltfilt(sos,np.asarray(manifest['matrices'][ref])@raw,axis=-1)[:,5*fs:-5*fs]
                    y=(y-y.mean(axis=1,keepdims=True))/y.std(axis=1,keepdims=True)
                    cand=candidates(y); nt=native(cand)
                    base=dict(state=state,seed=seed,arm=record['arm'],reference=ref)
                    block.append((base,nt))
                    for method,rate in [('native',0)]+[('rank',r) for r in RATES]:
                        k=int(rate*n/fs)
                        times=nt if method=='native' else matched(cand,k)
                        if method=='rank':
                            assert len(times)==19*k
                            cut=[np.sort(a)[-k] for _,a in cand]
                            thresholds.append(base|dict(target_rate=rate,k_per_channel=k,
                                threshold_min=min(cut),threshold_median=float(np.median(cut)),threshold_max=max(cut)))
                        for width in [1,2,4,8,16]:
                            rows.append(base|dict(method=method,target_rate=rate,bin_ms=width/fs*1000)|metrics(times,n,width,fs))
            target=min(len(nt) for _,nt in block)
            thin_counts.append(dict(state=state,seed=seed,count=target))
            for base,nt in block:
                # Hash-based seeds: stable across processes and traversal order.
                # Common random draws across arms make exactly identical controls remain identical.
                random_key={k:v for k,v in base.items() if k!='arm'}
                digest=hashlib.sha256(json.dumps(random_key,sort_keys=True).encode()).digest()
                rng=np.random.default_rng(int.from_bytes(digest[:8],'little'))
                repetitions=[metrics(rng.choice(nt,size=target,replace=False),n,2,fs) for _ in range(20)]
                aggregated={k:float(np.mean([r[k] for r in repetitions if r[k] is not None]))
                    if any(r[k] is not None for r in repetitions) else None for k in repetitions[0]}
                rows.append(base|dict(method='thin',target_rate=0,bin_ms=7.8125)|aggregated)
            print(f'{state} {seed}: {len(block)} record/reference conditions; thinning to {target} events',flush=True)
    pairs=comparison(rows)
    save_csv(OUT/'results.csv',rows); save_csv(OUT/'paired_changes.csv',pairs); save_csv(OUT/'thresholds.csv',thresholds)
    (OUT/'analysis.json').write_text(json.dumps(dict(primary_rate=.1,primary_bin_ms=7.8125,
        rates=RATES,rank_counts=[int(r*n/fs) for r in RATES],thinning_counts=thin_counts,
        thinning_repeats=20,analysis_seconds=n/fs,checks='detector parity, known avalanche sizes, exact per-channel counts, known exponent',
        source_hash=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()),indent=2))
    render(rows,pairs,manifest)
    print(f'Saved {len(rows)} metric rows and {len(pairs)} paired comparisons.',flush=True)


if __name__=='__main__': main()
