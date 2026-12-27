"""Labelling aid (classical): link motion-blob candidates into smooth tracklets and draw them with ids,
so the labeller can say which tracklets are the shuttle. Labels are still checked frame by frame on crops.
Usage: python -I lab_track.py <labdir> <window index>
"""
import json, sys
import numpy as np, cv2
sys.path.insert(0, __import__('os').path.dirname(__file__))
from tn_common import read_frames

od, wi = sys.argv[1], int(sys.argv[2])
D = json.load(open(f'{od}/cands_{wi}.json'))
w = D['window']; C = {int(k): [np.array(c[:2]) for c in v] for k, v in D['cands'].items()}
fs = sorted(C)
seeds = []
for t in fs[1:-1]:
    for a in C.get(t - 1, []):
        for b in C[t]:
            v = b - a; sp = np.hypot(*v)
            if sp < 2 or sp > 130:
                continue
            for c in C.get(t + 1, []):
                if np.hypot(*(c - (2 * b - a))) <= 6 + 0.08 * sp:
                    seeds.append({t - 1: a, t: b, t + 1: c})
def extend(tr, step):
    while True:
        ks = sorted(tr); e = ks[-1] if step > 0 else ks[0]
        p1, p0 = tr[e], tr[e - step] if (e - step) in tr else None
        if p0 is None:
            return tr
        v = p1 - p0; best = None
        for gap in (1, 2):
            t = e + step * gap; pred = p1 + v * gap
            for c in C.get(t, []):
                d = np.hypot(*(c - pred))
                if d <= 7 + 0.15 * np.hypot(*v) * gap and (best is None or d < best[0]):
                    best = (d, t, c)
            if best:
                break
        if not best:
            return tr
        tr[best[1]] = best[2]
tracks = []
for s in seeds:
    tr = extend(extend(dict(s), 1), -1)
    key = set((t, tuple(np.round(p, 1))) for t, p in tr.items())
    if any(len(key & k) >= 3 for _, k in tracks):
        continue
    tracks.append((tr, key))
tracks = [tr for tr, _ in tracks if len(tr) >= 5]
tracks.sort(key=lambda tr: min(tr))
out = [{'id': i, 'pts': {int(t): [round(float(p[0]), 1), round(float(p[1]), 1)] for t, p in sorted(tr.items())}} for i, tr in enumerate(tracks)]
json.dump(out, open(f'{od}/tracks_{wi}.json', 'w'))
fr = read_frames(w['video'], (w['f0'] + w['f1']) // 2, 1)[0][:, :, ::-1]
img = (fr * 0.5).astype(np.uint8)
rng = np.random.RandomState(1)
def disp(tr):
    v = list(tr['pts'].values()); return np.hypot(v[-1][0] - v[0][0], v[-1][1] - v[0][1])
for tr in out:
    if disp(tr) < 30:
        continue
    col = tuple(int(c) for c in rng.randint(80, 255, 3))
    pts = [(int(x), int(y)) for x, y in tr['pts'].values()]
    for p, q in zip(pts, pts[1:]):
        cv2.line(img, p, q, col, 1)
    for p in pts:
        cv2.circle(img, p, 2, col, -1)
    t0 = min(tr['pts']); x, y = tr['pts'][t0]
    cv2.putText(img, f"{tr['id']}:{t0 - w['f0']}-{max(tr['pts']) - w['f0']}", (int(x) + 4, int(y) - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.4, col, 1)
cv2.imwrite(f'{od}/tr_{wi}.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 88])
print(wi, 'tracklets', len(out), [(t['id'], len(t['pts'])) for t in out])
