"""Score predictions against hand labels (definitions fixed before scoring the held-out split).

Frame level (rally windows; 1280-px frames):
  hit       = prediction within 10 px of the label on a frame labelled visible.
  recall    = hits / frames labelled visible.
  precision = hits / frames with a prediction (a prediction on a frame labelled "not identifiable" counts
              as false; adjudication of those is reported separately, never folded in).
Non-rally: false positives per frame = predictions / non-rally frames (the model gives <= 1 point per frame).
Shot level (flight = frames strictly between two labelled hit frames; scored if >= 5 frames labelled visible):
  fit       = per-axis polynomial in time through the detections (degree 2, or 3 when the flight has >= 15 frames).
  drawn     = (system side, no labels) detections on >= 60 % of the flight's frames and max fit residual <= 30 px.
  drawable  = drawn AND hits on >= 60 % of the visible-labelled flight frames AND every visible label within 30 px
              of the fitted arc.
  wrong     = drawn AND median |fit - label| over visible labels > 30 px.
  Shares are over scored shots; wrong is also reported over drawn shots.
Jitter: the same, on predictions from inputs translated by +-1 px per frame (labels shifted accordingly).
Usage: python -I eval.py <samples.json> <labdir> <pred.json> [--split B-ho,W-ho] [--pred-jit pred_jit.json]
"""
import argparse, json, math, random
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('samples'); ap.add_argument('labdir'); ap.add_argument('pred')
ap.add_argument('--split', default=''); ap.add_argument('--pred-jit', default='')
ap.add_argument('--json', default='')
a = ap.parse_args()
S = json.load(open(a.samples)); P = json.load(open(a.pred)); PJ = json.load(open(a.pred_jit)) if a.pred_jit else None
splits = a.split.split(',') if a.split else None

def wilson(k, n, z=1.96):
    if n == 0: return (float('nan'),) * 2
    p = k / n; d = 1 + z * z / n; c = p + z * z / (2 * n); r = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - r) / d, (c + r) / d)

def load_lab(wi):
    try:
        L = json.load(open(f'{a.labdir}/labels_{wi}.json')); M = json.load(open(f'{a.labdir}/meta_{wi}.json'))
    except FileNotFoundError:
        return None, None
    return {int(k): v for k, v in L.items()}, M

def frame_stats(L, pred, jit=None):
    vis = hit = npred = 0; recs = []
    for f, lab in L.items():
        p = pred.get(str(f))
        if jit and lab is not None and str(f) in jit:
            lab = [lab[0] + jit[str(f)][0], lab[1] + jit[str(f)][1]]
        h = lab is not None and p is not None and math.hypot(p[0] - lab[0], p[1] - lab[1]) <= 10
        vis += lab is not None; npred += p is not None; hit += h
        recs.append((lab is not None, p is not None, h))
    return vis, hit, npred, recs

def polyfit(ts, vs, deg):
    deg = min(deg, len(ts) - 1)
    return np.polyfit(ts, vs, deg)

def shots(L, M, pred, jit=None):
    out = []
    hs = sorted(M['hits'])
    for h0, h1 in zip(hs, hs[1:]):
        fl = list(range(h0 + 1, h1))
        labs = {f: L.get(f) for f in fl}
        if jit:
            labs = {f: (None if v is None else [v[0] + jit.get(str(f), [0, 0])[0], v[1] + jit.get(str(f), [0, 0])[1]]) for f, v in labs.items()}
        nv = sum(v is not None for v in labs.values())
        if nv < 5:
            out.append({'h': [h0, h1], 'scored': False, 'nvis': nv}); continue
        det = {f: pred.get(str(f)) for f in fl if pred.get(str(f)) is not None}
        deg = 3 if len(fl) >= 15 else 2
        drawn = False; resid = None; fx = fy = None
        if len(det) >= 0.6 * len(fl) and len(det) >= 3:
            ts = np.array(sorted(det), float); xs = np.array([det[int(t)][0] for t in ts]); ys = np.array([det[int(t)][1] for t in ts])
            fx, fy = polyfit(ts, xs, deg), polyfit(ts, ys, deg)
            resid = float(np.max(np.hypot(np.polyval(fx, ts) - xs, np.polyval(fy, ts) - ys)))
            drawn = resid <= 30
        hits = sum(1 for f, v in labs.items() if v is not None and det.get(f) is not None and math.hypot(det[f][0] - v[0], det[f][1] - v[1]) <= 10)
        dev = None
        if fx is not None:
            dev = [math.hypot(np.polyval(fx, f) - v[0], np.polyval(fy, f) - v[1]) for f, v in labs.items() if v is not None]
        drawable = drawn and hits >= 0.6 * nv and max(dev) <= 30
        wrong = drawn and float(np.median(dev)) > 30
        out.append({'h': [h0, h1], 'scored': True, 'nvis': nv, 'nflight': len(fl), 'ndet': len(det), 'hits': hits,
                    'resid': resid, 'drawn': drawn, 'drawable': bool(drawable), 'wrong': bool(wrong),
                    'medDev': None if dev is None else round(float(np.median(dev)), 1), 'maxDev': None if dev is None else round(float(max(dev)), 1)})
    return out

R = {}
for wi, w in enumerate(S['windows']):
    if splits and w['split'] not in splits: continue
    L, M = load_lab(wi)
    if L is None or str(wi) not in P['windows']: continue
    pr = P['windows'][str(wi)]['pred']
    src = w['split'][0]
    R.setdefault(src, {'vis': 0, 'hit': 0, 'npred': 0, 'shots': [], 'shotsJ': [], 'win': []})
    vis, hit, npred, _ = frame_stats(L, pr)
    r = R[src]; r['vis'] += vis; r['hit'] += hit; r['npred'] += npred; r['win'].append((wi, vis, hit, npred))
    r['shots'] += shots(L, M, pr)
    if PJ and str(wi) in PJ['windows']:
        r['shotsJ'] += shots(L, M, PJ['windows'][str(wi)]['pred'], PJ['windows'][str(wi)]['jit'])
rep = {}
for src, r in sorted(R.items()):
    rec = r['hit'] / max(1, r['vis']); prec = r['hit'] / max(1, r['npred'])
    sc = [s for s in r['shots'] if s['scored']]; nd = sum(s['drawable'] for s in sc); nw = sum(s['wrong'] for s in sc); ndr = sum(s['drawn'] for s in sc)
    # cluster bootstrap over windows for recall / precision
    rs = random.Random(1); bt_r, bt_p = [], []
    for _ in range(2000):
        smp = [rs.choice(r['win']) for _ in r['win']]
        v = sum(x[1] for x in smp); h = sum(x[2] for x in smp); n = sum(x[3] for x in smp)
        bt_r.append(h / max(1, v)); bt_p.append(h / max(1, n))
    e = {'frames_visible': r['vis'], 'hits': r['hit'], 'frames_with_pred': r['npred'],
         'recall': round(rec, 3), 'recall_ci_boot': [round(np.percentile(bt_r, 2.5), 3), round(np.percentile(bt_r, 97.5), 3)],
         'precision': round(prec, 3), 'precision_ci_boot': [round(np.percentile(bt_p, 2.5), 3), round(np.percentile(bt_p, 97.5), 3)],
         'shots_total': len(r['shots']), 'shots_scored': len(sc), 'drawn': ndr, 'drawable': nd, 'wrong': nw,
         'drawable_share': round(nd / max(1, len(sc)), 3), 'drawable_ci': [round(x, 3) for x in wilson(nd, len(sc))],
         'wrong_share': round(nw / max(1, len(sc)), 3), 'wrong_over_drawn': round(nw / max(1, ndr), 3)}
    if r['shotsJ']:
        scj = [s for s in r['shotsJ'] if s['scored']]
        e['drawable_share_jitter'] = round(sum(s['drawable'] for s in scj) / max(1, len(scj)), 3)
        e['jitter_change_pp'] = round(100 * (e['drawable_share_jitter'] - e['drawable_share']), 1)
    rep[src] = e
nr = [(j, x) for j, x in enumerate(S['nonrally']) if (not splits or x['split'] in splits) and str(j) in P.get('nonrally', {})]
if nr:
    fp = sum(P['nonrally'][str(j)] is not None for j, _ in nr)
    rep['nonrally'] = {'frames': len(nr), 'frames_with_pred': fp, 'fp_per_frame': round(fp / len(nr), 4), 'ci': [round(x, 4) for x in wilson(fp, len(nr))]}
print(json.dumps(rep, indent=1))
if a.json:
    json.dump({'report': rep, 'shots': {k: v['shots'] for k, v in R.items()}}, open(a.json, 'w'), indent=1)
