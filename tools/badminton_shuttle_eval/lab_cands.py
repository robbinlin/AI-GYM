"""Labelling aid (classical, no learned model): motion-blob candidates per frame for a labelling window,
plus an overview image. Candidates only help the human labeller find and point at the shuttle; every
label is decided by eye on zoomed crops.
Usage: python -I lab_cands.py <samples.json> <window index> <outdir>
"""
import json, sys, os
import numpy as np, cv2
sys.path.insert(0, os.path.dirname(__file__))
from tn_common import read_frames

smp, wi, od = json.load(open(sys.argv[1])), int(sys.argv[2]), sys.argv[3]
w = smp['windows'][wi]
f0, f1 = w['f0'], w['f1']
fr = read_frames(w['video'], f0 - 1, f1 - f0 + 2)
g = [cv2.GaussianBlur(cv2.cvtColor(f, cv2.COLOR_RGB2GRAY).astype(np.float32), (3, 3), 0) for f in fr]
mn = [f.min(2) for f in fr]  # per-pixel min of RGB: high only for whitish pixels
def align(src, dst):
    # global translation (broadcast camera pans slightly) by phase correlation
    (dx, dy), _ = cv2.phaseCorrelate(dst, src)
    M = np.float32([[1, 0, -dx], [0, 1, -dy]])
    return cv2.warpAffine(src, M, (src.shape[1], src.shape[0]), borderMode=cv2.BORDER_REPLICATE)
cands = {}
for i in range(1, len(fr) - 1):
    a, b = align(g[i - 1], g[i]), align(g[i + 1], g[i])
    d = np.clip(np.minimum(np.abs(g[i] - a), np.abs(g[i] - b)), 0, 255).astype(np.uint8)  # differs from both neighbours
    m = (d > 12).astype(np.uint8)
    dens = cv2.boxFilter(m.astype(np.float32), -1, (41, 41), normalize=False)  # motion pixels around
    n, lab, st, cen = cv2.connectedComponentsWithStats(m, 8)
    cs = []
    for k in range(1, n):
        area = st[k, cv2.CC_STAT_AREA]; bw, bh = st[k, cv2.CC_STAT_WIDTH], st[k, cv2.CC_STAT_HEIGHT]
        if 2 <= area <= 220 and bw <= 48 and bh <= 48:
            sc = int(d[lab == k].max())
            iso = float(dens[int(cen[k][1]), int(cen[k][0])]) - area  # other motion pixels within 20 px
            if iso > 3 * area + 40:
                continue
            cs.append([round(float(cen[k][0]), 1), round(float(cen[k][1]), 1), int(area), sc])
    cs.sort(key=lambda c: -c[3])
    cands[f0 + i - 1] = cs[:15]
os.makedirs(od, exist_ok=True)
json.dump({'window': w, 'cands': cands}, open(f'{od}/cands_{wi}.json', 'w'))
# overview: middle frame, candidates coloured by time (blue -> red)
img = fr[len(fr) // 2][:, :, ::-1].copy()
img = (img * 0.55).astype(np.uint8)
T = f1 - f0
for f, cs in cands.items():
    a = (f - f0) / max(1, T - 1)
    col = (int(255 * (1 - a)), 80, int(255 * a))
    for x, y, ar, sc in cs[:12]:
        cv2.circle(img, (int(x), int(y)), 2, col, -1)
for x in range(0, 1280, 100):
    cv2.putText(img, str(x), (x + 2, 12), cv2.FONT_HERSHEY_SIMPLEX, 0.35, (255, 255, 255), 1)
    cv2.line(img, (x, 0), (x, 719), (90, 90, 90), 1)
for y in range(0, 720, 100):
    cv2.putText(img, str(y), (2, y + 12), cv2.FONT_HERSHEY_SIMPLEX, 0.35, (255, 255, 255), 1)
    cv2.line(img, (0, y), (1279, y), (90, 90, 90), 1)
cv2.imwrite(f'{od}/ov_{wi}.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 88])
print(wi, w['split'], f0, f1, 'cands/frame', np.mean([len(c) for c in cands.values()]).round(1))
