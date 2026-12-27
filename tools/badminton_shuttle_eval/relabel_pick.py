"""Pick 50 held-out frames for the labeller's blind self-consistency re-label (seeded).
Tiles are centred on the first label (or nearest labelled neighbour) plus a random offset, without any ring.
Usage: python -I relabel_pick.py <samples.json> <labdir> <out_dir>"""
import json, random, sys, os
S, ld, od = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3]
rng = random.Random(5150); os.makedirs(od, exist_ok=True)
pool = []
for wi, w in enumerate(S['windows']):
    if w['split'] not in ('B-ho', 'W-ho') or not os.path.exists(f'{ld}/labels_{wi}.json'): continue
    L = {int(k): v for k, v in json.load(open(f'{ld}/labels_{wi}.json')).items()}
    vis = sorted(f for f, v in L.items() if v)
    if not vis: continue
    for f, v in L.items():
        near = v or L[min(vis, key=lambda g: abs(g - f))]
        pool.append((wi, f, near))
pick = rng.sample(pool, 50)
by = {}
for wi, f, c in pick:
    by.setdefault(wi, []).append([f, {'z': [c[0] + rng.randint(-25, 25), c[1] + rng.randint(-25, 25)]}])
json.dump(by, open(f'{od}/pick.json', 'w'))
for wi, L in by.items():
    json.dump(sorted(L), open(f'{od}/p_{wi}.json', 'w'))
print({k: len(v) for k, v in by.items()})
