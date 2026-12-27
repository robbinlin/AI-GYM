"""Labelling aid: contact sheet of zoomed crops (x2) for a list of frames, each centred on a proposed point.
Ring = proposal; letters = other motion candidates in the crop; ticks every 16 px (labels = offset from centre).
Usage: python -I lab_sheet.py <labdir> <window index> <proposals.json> <out.jpg> [crop=128] [first] [last]
proposals.json: {"frame": [x, y] | {"s": [x, y]} | null}; [x,y] = verify (crop 96, x2), {"s":..} = search
(crop 192, x1, no ring), null = search around the last centre.
"""
import json, sys, string
import numpy as np, cv2
sys.path.insert(0, __import__('os').path.dirname(__file__))
from tn_common import read_frames

od, wi, pj, out = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
T = int(__import__("os").environ.get("TILE", 192)); cols = int(__import__("os").environ.get("COLS", 6))
D = json.load(open(f'{od}/cands_{wi}.json')); w = D['window']
J = json.load(open(pj))
items = [(int(f), v) for f, v in J] if isinstance(J, list) else sorted((int(k), v) for k, v in J.items())
fl = [f for f, _ in items]
if len(sys.argv) > 7:
    items = [(f, v) for f, v in items if int(sys.argv[6]) <= f <= int(sys.argv[7])]
fl = [f for f, _ in items]
F0 = min(fl); fr = read_frames(w['video'], F0, max(fl) - F0 + 1)
rows = (len(fl) + cols - 1) // cols
sheet = np.zeros((rows * (T + 16), cols * T, 3), np.uint8)
last = None; meta = {}
for n, (f, p) in enumerate(items):
    zoom_only = isinstance(p, dict) and 'z' in p  # x2 crop without a ring (used for blind re-labelling)
    srch = p is None or (isinstance(p, dict) and not zoom_only)
    c = (p.get('s') or p.get('z') if isinstance(p, dict) else p) if p is not None else last
    if isinstance(p, dict):
        p = None
    cs, Z = (T, 1) if srch else (T // 2, 2)
    if c is None:
        c = [640, 360]
    last = c
    cx, cy = int(round(c[0])), int(round(c[1]))
    img = fr[f - F0][:, :, ::-1]
    pad = cv2.copyMakeBorder(img, cs, cs, cs, cs, cv2.BORDER_CONSTANT, value=(0, 0, 0))
    crop = pad[cy + cs - cs // 2: cy + cs + cs // 2, cx + cs - cs // 2: cx + cs + cs // 2]
    tile = cv2.resize(crop, (T, T), interpolation=cv2.INTER_CUBIC)
    for k in range(-cs // 2, cs // 2 + 1, 16):
        q = (k + cs // 2) * Z
        cv2.line(tile, (q, 0), (q, 5), (255, 255, 0), 1); cv2.line(tile, (0, q), (5, q), (255, 255, 0), 1)
        if k % 32 == 0:
            cv2.putText(tile, str(k), (q + 1, 14), cv2.FONT_HERSHEY_SIMPLEX, 0.3, (255, 255, 0), 1)
            cv2.putText(tile, str(k), (6, q + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.3, (255, 255, 0), 1)
    others = []
    for x, y, a, s in D['cands'].get(str(f), []):
        if abs(x - cx) < cs / 2 and abs(y - cy) < cs / 2 and (p is None or np.hypot(x - p[0], y - p[1]) > 2):
            others.append((np.hypot(x - cx, y - cy), x, y))
    others.sort()
    lab = {}
    for (d, x, y), ch in zip(others[:6], string.ascii_lowercase):
        u, v = int((x - cx + cs / 2) * Z), int((y - cy + cs / 2) * Z)
        cv2.circle(tile, (u, v), 2, (0, 255, 255), -1)
        cv2.putText(tile, ch, (u + 5, v + 12), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 255, 255), 1)
        lab[ch] = [x, y]
    if p is not None:
        u, v = int((p[0] - cx + cs / 2) * Z), int((p[1] - cy + cs / 2) * Z)
        cv2.circle(tile, (u, v), 9, (255, 0, 255), 1)
    r, k = divmod(n, cols)
    sheet[r * (T + 16) + 16: r * (T + 16) + 16 + T, k * T: (k + 1) * T] = tile
    cv2.putText(sheet, f'{f} ({f - w["f0"]}) c={cx},{cy}', (k * T + 4, r * (T + 16) + 12), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 255, 255), 1)
    cv2.rectangle(sheet, (k * T, r * (T + 16) + 16), ((k + 1) * T - 1, r * (T + 16) + 15 + T), (60, 60, 60), 1)
    meta[f'{n}:{f}'] = {'center': [cx, cy], 'prop': p, 'letters': lab}
cv2.imwrite(out, sheet, [cv2.IMWRITE_JPEG_QUALITY, 90])
json.dump(meta, open(out + '.json', 'w'))
print(out, len(fl))
