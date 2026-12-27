"""Record labels decided by eye on a contact sheet.
Usage: python -I lab_save.py <labels.json> <sheet.jpg.json> '<spec>'
spec: space-separated items  FRAME:r (ring) | FRAME:a..f (letter) | FRAME:n (not identifiable) |
      FRAME:x,y (absolute px) | FRAME:+dx,+dy (offset from tile centre, original px)
When a frame appears more than once on the sheet, write IDX@FRAME (IDX = tile number from 0).
"""
import json, sys, os
lp, mp, spec = sys.argv[1], sys.argv[2], sys.argv[3]
L = json.load(open(lp)) if os.path.exists(lp) else {}
M = json.load(open(mp))
byf = {}
for k, v in M.items():
    n, f = k.split(':') if ':' in k else ('0', k); byf.setdefault(f, []).append((int(n), v))
for it in spec.split():
    key, val = it.split(':')
    if '@' in key:
        n, f = key.split('@'); m = dict(byf[f])[int(n)]
    else:
        f = key; m = byf[f][0][1]
    if val == 'n':
        xy = None
    elif val == 'r':
        xy = m['prop']
    elif val in m['letters']:
        xy = m['letters'][val]
    elif val[0] in '+-' and ',' in val:
        dx, dy = map(float, val.split(',')); xy = [m['center'][0] + dx, m['center'][1] + dy]
    else:
        xy = list(map(float, val.split(',')))
    L[f] = None if xy is None else [round(xy[0], 1), round(xy[1], 1)]
json.dump(dict(sorted(L.items(), key=lambda kv: int(kv[0]))), open(lp, 'w'))
print(len(L), 'labels;', sum(v is not None for v in L.values()), 'visible')
