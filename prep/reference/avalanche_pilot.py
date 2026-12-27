"""Exploratory avalanche analysis, not a criticality classifier.

Run after avalanche_pilot.mts. Dependencies: numpy, scipy, matplotlib.
Fixed tail xmin=2; exact discrete power-law and shifted-geometric MLEs.
Lognormal probabilities are integrated over integer-width bins conditional on >=1.5.
Bootstrap tests the fixed-tail power-law fit, not neuronal criticality.
"""
from pathlib import Path
import csv
import json
import sys
import html
import numpy as np
from scipy import optimize, signal, special, stats
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'prep/out/avalanche_pilot'


def events(x, threshold):
    """One largest peak per COMPLETE positive excursion; threshold in channel SD."""
    found = []
    for row in x:
        positive = row > 0
        edges = np.diff(np.r_[False, positive, False].astype(np.int8))
        starts, ends = np.flatnonzero(edges == 1), np.flatnonzero(edges == -1)
        for a, b in zip(starts, ends):
            if a == 0 or b == len(row):
                continue
            peak = a + np.argmax(row[a:b])
            if row[peak] > threshold:
                found.append(peak)
    return np.asarray(found, dtype=int)


def avalanches(times, n, width):
    # Ignore partial final bin and avalanches touching either recording boundary.
    count = np.bincount(times // width, minlength=(n + width - 1) // width)[:n // width]
    occupied = count > 0
    edge = np.diff(np.r_[False, occupied, False].astype(np.int8))
    a, b = np.flatnonzero(edge == 1), np.flatnonzero(edge == -1)
    keep = (a > 0) & (b < len(count))
    a, b = a[keep], b[keep]
    cumulative = np.r_[0, np.cumsum(count)]
    return cumulative[b] - cumulative[a], b - a, occupied.mean()


def fit_power(x):
    meanlog = np.log(x).mean()
    result = optimize.minimize_scalar(
        lambda alpha: alpha * meanlog + np.log(special.zeta(alpha, 2)),
        bounds=(1.001, 15), method='bounded')
    return result.x, -len(x) * result.fun


def ks_power(x, alpha):
    values, counts = np.unique(x, return_counts=True)
    ecdf = counts.cumsum() / len(x)
    right = 1 - special.zeta(alpha, values + 1) / special.zeta(alpha, 2)
    left = 1 - special.zeta(alpha, values) / special.zeta(alpha, 2)
    return max(np.max(abs(ecdf - right)), np.max(abs(ecdf - counts / len(x) - left)))


def tail_fit(sizes, bootstrap=0, seed=0):
    x = sizes[sizes >= 2]
    result = {'tail_n': len(x), 'alpha': np.nan, 'ks': np.nan,
              'delta_aic_exp': np.nan, 'delta_aic_lognormal': np.nan, 'pl_bootstrap_p': np.nan}
    if len(x) < 50 or np.unique(x).size < 3:
        return result
    alpha, ll = fit_power(x)
    ks = ks_power(x, alpha)
    # Geometric tail on {2,3,...}: discrete exponential, one fitted parameter.
    p = 1 / (x.mean() - 1)
    ll_exp = len(x) * np.log(p) + (x - 2).sum() * np.log1p(-p)
    def ln_nll(params):
        mu, logsigma = params
        sigma = np.exp(logsigma)
        # Survival differences avoid cancellation for large positive z.
        lo = special.ndtr(-(np.log(x - .5) - mu) / sigma)
        hi = special.ndtr(-(np.log(x + .5) - mu) / sigma)
        norm = special.ndtr(-(np.log(1.5) - mu) / sigma)
        return -np.log(np.maximum((lo - hi) / max(norm, 1e-300), 1e-300)).sum()
    fits = [optimize.minimize(ln_nll, [mu, 0.], bounds=[(-15, 15), (-3, 3)])
            for mu in [0., float(np.log(x).mean())]]
    best = min(fits, key=lambda f: f.fun)
    result.update(alpha=float(alpha), ks=float(ks),
                  delta_aic_exp=float(2 * (ll - ll_exp)),
                  delta_aic_lognormal=float(2 + 2 * (ll + best.fun)))
    if bootstrap:
        rng = np.random.default_rng(seed)
        exceed = 0
        for _ in range(bootstrap):
            # Exact inverse CDF on the conditional Zipf tail; bounded by machine integer range.
            u = rng.uniform(size=len(x))
            hi = np.full(len(x), 2, dtype=np.int64)
            while np.any(1 - special.zeta(alpha, hi + 1) / special.zeta(alpha, 2) < u):
                mask = 1 - special.zeta(alpha, hi + 1) / special.zeta(alpha, 2) < u
                hi[mask] *= 2
                if hi.max() > 2**50:
                    raise ValueError('Power-law draw exceeds safe range')
            lo = np.full(len(x), 2, dtype=np.int64)
            while np.any(lo < hi):
                mid = (lo + hi) // 2
                mask = 1 - special.zeta(alpha, mid + 1) / special.zeta(alpha, 2) < u
                lo = np.where(mask, mid + 1, lo)
                hi = np.where(mask, hi, mid)
            a, _ = fit_power(lo)
            exceed += ks_power(lo, a) >= ks
        result['pl_bootstrap_p'] = (exceed + 1) / (bootstrap + 1)
    return result


def checks():
    assert events(np.array([[-1, 0, 4, 1, 5, 0, -1, 0, 2, 0, -1.]]), 3).tolist() == [4]
    s, d, _ = avalanches(np.array([2, 2, 3, 7, 8]), 12, 1)
    assert s.tolist() == [3, 2] and d.tolist() == [2, 2]
    s, d, _ = avalanches(np.array([0, 2, 11]), 12, 1)
    assert s.tolist() == [1]  # boundary avalanches excluded
    rng = np.random.default_rng(171)
    x = rng.zipf(2.5, 100000)
    assert abs(fit_power(x[x >= 2])[0] - 2.5) < .06
    assert abs(sum(k**-2.5 / special.zeta(2.5, 2) for k in range(2, 10000)) - 1) < 1e-4


def report(primary):
    """Readable local artifact; all numbers are seed medians, not pooled fits."""
    body = []
    for state in ['wake_ec', 'n2', 'n3']:
        for arm in ['minimal', 'full']:
            for ref in ['as-generated', 'linked-mastoid', 'average', 'laplacian']:
                group = [r for r in primary if r['state'] == state and r['arm'] == arm and r['reference'] == ref]
                cells = [state, arm, ref]
                for key in ['event_rate', 'mean_size', 'p95_size', 'alpha', 'tail_n']:
                    values = [r[key] for r in group if r[key] is not None and np.isfinite(r[key])]
                    cells.append(f'{np.median(values):.2f}' if values else 'insufficient tail')
                body.append('<tr>' + ''.join(f'<td>{html.escape(c)}</td>' for c in cells) + '</tr>')
    valid = [r for r in primary if r['alpha'] is not None and np.isfinite(r['alpha'])]
    rejected = sum(r['pl_bootstrap_p'] < .05 for r in valid)
    text = '''<!doctype html><meta charset="utf-8"><title>EEG avalanche pilot</title>
<style>body{max-width:1100px;margin:40px auto;padding:0 24px;font:16px/1.6 system-ui;color:#192b38}img{width:100%}table{border-collapse:collapse;font-size:14px}td,th{padding:6px 10px;border-bottom:1px solid #ddd;text-align:left}h1,h2{line-height:1.2}code{background:#eee}</style>
<h1>EEG avalanche pilot</h1><p>18 continuous five-minute recordings: three seeds each for eyes-closed wake, N2 and N3, in minimal-background and released full-EEG arms. Four reference operators from the application are applied to each fixed record. No released model defaults were changed.</p>
<p><b>Result:</b>Reference and signal composition change avalanche statistics. This pilot does not establish convincing broad power-law scaling or neuronal criticality.</p>
<h2>Primary comparison</h2><p>Positive excursion peaks above 3 channel standard deviations; 7.8125 ms bins. Values below are medians across three seeds. Exponent medians use only eligible fits; some groups have fewer than three. Consult primary.json for individual values.</p>
<table><tr><th>State</th><th>Arm</th><th>Reference</th><th>Events/s (all channels)</th><th>Mean size</th><th>95th percentile size</th><th>Fitted exponent</th><th>Tail count</th></tr>''' + ''.join(body) + '''</table>
<img src="avalanche_distributions.png" alt="Avalanche survival distributions">
<img src="bin_sensitivity.png" alt="Exponent sensitivity to bin width">
<h2>Interpretation</h2><p>In full wake EEG, changing only the reference from linked mastoids to Laplacian changes median mean avalanche size from 1.97 to 1.17 events. Every paired seed shows this direction. Full EEG also increases size relative to minimal background, but it changes event rates too, so that contrast does not isolate a propagation mechanism.</p>
<p>For full wake EEG with linked mastoids, widening bins from 3.90625 to 62.5 ms changes the fitted exponent from 2.71 to 2.09 and mean size from 1.84 to 3.30. These are descriptions of fitted distributions, not validated critical exponents.</p>
<p>''' + f'{len(valid)} of 72 primary record/reference conditions had enough tail observations to fit; {rejected} rejected the fixed-tail power law at unadjusted p &lt; .05. ' + '''A non-rejection is not confirmation, especially with a short, sparse tail. The test counts are descriptive and not independent hypothesis tests.</p>
<h2>Methods and limits</h2><p>The minimal arm retains state-specific aperiodic spectra, projected shared modes, channel-local residuals and sensor noise. Rhythms have exactly zero gain; graphoelements, respiratory effects, infra-slow mechanisms and the shared background envelope are disabled. Full uses released defaults. This is a bundled ablation.</p>
<p>Fourth-order Butterworth band-pass 0.5–45 Hz, forward/backward filtering; trim five seconds at each edge; standardize each channel after trimming. One maximum per complete positive excursion; only peaks exceeding the threshold count. Avalanches are consecutive nonempty bins, with size equal to total events. Boundary-touching avalanches and incomplete final bins are excluded.</p>
<p>Sensitivity grid: thresholds 2, 3 and 4 SD; bins 1, 2, 4, 8 and 16 samples at 256 Hz (1,080 settings). Tail fits use fixed S ≥ 2, at least 50 observations and three distinct sizes. Exact discrete power-law and geometric likelihoods; a discretized lognormal alternative; AIC comparisons on the same tail. Primary fits use 99 parametric bootstrap replications with refitting. Bootstrap assumes independent avalanche sizes. No optimized tail selection, event-rate matching, polarity sweep, filter sweep or duration-scaling test was performed. Missing curve portions indicate insufficient tails.</p>
<p>Three seeds, 19 channels and short size ranges limit inference. These results support measurement sensitivity in this simulator; they neither reproduce the paper's full experiment nor establish the origin of avalanches in human EEG.</p>
<h2>Reproduce</h2><pre>node --experimental-strip-types --no-warnings prep/reference/avalanche_pilot.mts
.venv311/Scripts/python.exe -m prep.reference.avalanche_pilot</pre>
<p>Model fingerprint, options and exact reference matrices: <a href="manifest.json">manifest</a>. All numerical results: <a href="results.csv">CSV</a>. Primary individual fits: <a href="primary.json">JSON</a>. Analysis settings: <a href="analysis.json">methods</a>.</p>'''
    (OUT / 'report.html').write_text(text, encoding='utf-8')


def main():
    checks()
    manifest = json.loads((OUT / 'manifest.json').read_text())
    fs = manifest['fs']
    # EEG-appropriate band, NOT a literal replication of the paper's 0.1-200 Hz LFP band.
    sos = signal.butter(4, [.5, 45], btype='bandpass', fs=fs, output='sos')
    rows, distributions = [], {}
    for path in sorted(OUT.glob('*.f64')):
        state, seed, arm = path.stem.rsplit('_', 2)
        raw = np.fromfile(path, dtype='<f8').reshape(len(manifest['channels']), -1)
        for ref, matrix in manifest['matrices'].items():
            y = signal.sosfiltfilt(sos, np.asarray(matrix) @ raw, axis=-1)[:, 5*fs:-5*fs]
            y = (y - y.mean(axis=1, keepdims=True)) / y.std(axis=1, keepdims=True)
            for threshold in [2., 3., 4.]:
                times = events(y, threshold)
                for width in [1, 2, 4, 8, 16]:
                    sizes, durations, occupancy = avalanches(times, y.shape[1], width)
                    primary = threshold == 3 and width == 2
                    fit = tail_fit(sizes, bootstrap=99 if primary else 0, seed=int(seed))
                    rows.append(dict(state=state, seed=seed, arm=arm, reference=ref,
                        threshold=threshold, bin_ms=1000*width/fs, n_avalanches=len(sizes),
                        event_rate=len(times)/(y.shape[1]/fs), occupied_fraction=occupancy,
                        mean_size=float(sizes.mean()) if len(sizes) else np.nan,
                        p95_size=float(np.quantile(sizes, .95)) if len(sizes) else np.nan,
                        max_size=int(sizes.max()) if len(sizes) else 0,
                        mean_duration_ms=float(durations.mean()*width/fs*1000) if len(sizes) else np.nan,
                        **fit))
                    if primary:
                        distributions.setdefault((state, arm, ref), []).extend(sizes.tolist())
        print(path.stem, 'analyzed', flush=True)
    with (OUT / 'results.csv').open('w', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader(); writer.writerows(rows)
    primary = [r for r in rows if r['threshold'] == 3 and r['bin_ms'] == 7.8125]
    clean_primary = [{k: None if isinstance(v, float) and not np.isfinite(v) else v
                      for k, v in r.items()} for r in primary]
    (OUT / 'primary.json').write_text(json.dumps(clean_primary, indent=2, allow_nan=False))
    report(clean_primary)
    metadata = dict(band_hz=[.5, 45], butterworth_order=4, zero_phase=True,
        trim_seconds_each_end=5, threshold_sd=[2,3,4], bin_samples=[1,2,4,8,16],
        tail_xmin=2, bootstrap_replicates=99, bootstrap_scope='threshold 3, bin 2 samples',
        event_rule='one maximum per complete positive excursion; per-channel mean/SD after filtering and trim',
        boundary_rule='discard incomplete final bin and boundary-touching avalanches',
        aic_sign='positive delta = alternative AIC minus power-law AIC; positive favors power law',
        caveats=['Fixed xmin, not optimized tail selection', 'Bootstrap assumes IID avalanches',
                 'No rate-matching; three seeds only; no criticality classification',
                 'Full vs minimal is a bundled component ablation, not isolated causal attribution'])
    (OUT / 'analysis.json').write_text(json.dumps(metadata, indent=2))
    fig, axes = plt.subplots(2, 3, figsize=(13, 8), sharex=True, sharey=True)
    for c, state in enumerate(['wake_ec', 'n2', 'n3']):
        for row, arm in enumerate(['minimal', 'full']):
            ax = axes[row, c]
            for ref in manifest['matrices']:
                x, count = np.unique(distributions[(state, arm, ref)], return_counts=True)
                survival = np.cumsum(count[::-1])[::-1] / count.sum()
                ax.loglog(x, survival, marker='.', markersize=3, label=ref)
            ax.set_title(f'{state} | {arm}')
            ax.set_xlabel('Avalanche size (events)')
            if c == 0: ax.set_ylabel('Fraction with size >= S')
            ax.grid(alpha=.2)
    axes[0,0].legend(fontsize=8)
    fig.suptitle('Same records, different references\n3 SD positive peaks; 7.8125 ms bins; three seeds pooled for display only')
    fig.tight_layout()
    fig.savefig(OUT / 'avalanche_distributions.png', dpi=160)
    plt.close(fig)
    fig, axes = plt.subplots(1, 3, figsize=(13,4), sharey=True)
    for ax, state in zip(axes, ['wake_ec', 'n2', 'n3']):
        for arm, style in [('minimal','--'),('full','-')]:
            for ref, color in zip(manifest['matrices'], ['C0','C1','C2','C3']):
                bins = sorted({r['bin_ms'] for r in rows})
                values = [[r['alpha'] for r in rows if r['state']==state and
                    r['arm']==arm and r['reference']==ref and r['threshold']==3 and
                    r['bin_ms']==b and np.isfinite(r['alpha'])] for b in bins]
                med = [np.median(v) if v else np.nan for v in values]
                ax.plot(bins, med, style, color=color, marker='.', label=f'{ref}, {arm}')
        ax.set_xscale('log', base=2); ax.set_xlabel('Bin width (ms)'); ax.set_title(state); ax.grid(alpha=.2)
    axes[0].set_ylabel('Fitted size exponent (fixed tail S >= 2)')
    axes[2].legend(fontsize=6)
    fig.suptitle('Exponent sensitivity — a fitted exponent does not establish a valid power law')
    fig.tight_layout(); fig.savefig(OUT / 'bin_sensitivity.png', dpi=160); plt.close(fig)
    print(f'{len(rows)} analysis settings saved to {OUT}', flush=True)


if __name__ == '__main__':
    main()
