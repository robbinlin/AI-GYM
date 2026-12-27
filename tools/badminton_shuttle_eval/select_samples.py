"""Pre-registered, seeded sample selection (written before labelling or looking at model output).

Splits: B-dev = Olympic men's doubles clips tk_300/900/1500/2100; B-ho = tk_600/1200/1800 (held out);
W-dev = women's doubles highlights game 1; W-ho = game 2 (held out).
Rally windows: one contiguous window per chosen rally (3.0 s, inside the main-camera interval with 0.3 s
margins; shorter rallies use the whole margin-trimmed interval). Every frame of a window is labelled;
complete shots (hit to next hit) inside windows are the shot-level sample, all window frames are the
frame-level sample (stratified by rally). Non-rally frames: random frames outside every main interval.
"""
import json, random, sys
S, out = sys.argv[1], sys.argv[2]
rng = random.Random(20261227)
ral = {**json.load(open(f'{S}/bdauto/gt/rallies.json')), **json.load(open(f'{S}/bdauto/gt/rallies_holdout.json'))}
wd = json.load(open(f'{S}/wd/gt/rallies.json'))['rallies']
B = lambda k: f'{S}/bdauto/raw/{k}.mp4'
splits = {
  'B-dev': [(B(k), 25.0, r['main']) for k in ('tk_300', 'tk_900', 'tk_1500', 'tk_2100') for r in ral[k]['rallies']],
  'B-ho':  [(B(k), 25.0, r['main']) for k in ('tk_600', 'tk_1200', 'tk_1800') for r in ral[k]['rallies']],
  'W-dev': [(f'{S}/wd/raw/wd.mp4', 30000 / 1001, r['main']) for r in wd if r['game'] == 1],
  'W-ho':  [(f'{S}/wd/raw/wd.mp4', 30000 / 1001, r['main']) for r in wd if r['game'] == 2],
}
nr = {'B-dev': 6, 'B-ho': 6, 'W-dev': 5, 'W-ho': 5}
res = {'windows': [], 'nonrally': [], 'main': {}}
for sp, rs in splits.items():
    for v, fps, m in rs:
        res['main'].setdefault(v, []).append(m)
    pick = rng.sample(range(len(rs)), min(nr[sp], len(rs)))
    for i in sorted(pick):
        v, fps, (a, b) = rs[i]
        a2, b2 = a + 0.3, b - 0.3
        if b2 - a2 > 3.0:
            s = rng.uniform(a2, b2 - 3.0); e = s + 3.0
        else:
            s, e = a2, b2
        res['windows'].append({'split': sp, 'video': v, 'fps': fps, 'rally': [a, b],
                               'f0': int(round(s * fps)), 'f1': int(round(e * fps))})
# non-rally: 50 per split, frames outside all main intervals of that video (and >= 0.5 s away from them)
vids = {'B-dev': [B(k) for k in ('tk_300', 'tk_900', 'tk_1500', 'tk_2100')], 'B-ho': [B(k) for k in ('tk_600', 'tk_1200', 'tk_1800')],
        'W-dev': [f'{S}/wd/raw/wd.mp4'], 'W-ho': [f'{S}/wd/raw/wd.mp4']}
for sp, vs in vids.items():
    got = 0
    while got < 50:
        v = rng.choice(vs); fps = 25.0 if 'bdauto' in v else 30000 / 1001
        dur = 90.0 if 'bdauto' in v else 370.0
        lo, hi = (0, dur) if 'bdauto' in v else ((0, 200.0) if sp == 'W-dev' else (200.0, 370.0))
        t = rng.uniform(lo, hi)
        if any(a - 0.5 <= t <= b + 0.5 for a, b in res['main'][v]):
            continue
        res['nonrally'].append({'split': sp, 'video': v, 'fps': fps, 'f': int(t * fps)}); got += 1
json.dump(res, open(out, 'w'), indent=1)
for w in res['windows']:
    print(w['split'], w['video'].split('/')[-1], w['f0'], w['f1'], w['f1'] - w['f0'])
print('nonrally', len(res['nonrally']))
