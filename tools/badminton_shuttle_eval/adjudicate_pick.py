"""Post-hoc (after scoring): list predictions that counted as false because the frame was labelled
"not identifiable" or the prediction was > 10 px from the label, so the labeller can look at each one.
The outcome is reported separately and never changes the pre-registered numbers.
Usage: python -I adjudicate_pick.py <samples.json> <labdir> <pred.json> <out_dir>"""
import json, sys, os, math
S, ld, P, od = json.load(open(sys.argv[1])), sys.argv[2], json.load(open(sys.argv[3])), sys.argv[4]
os.makedirs(od, exist_ok=True)
for wi, w in enumerate(S['windows']):
    if str(wi) not in P['windows'] or not os.path.exists(f'{ld}/labels_{wi}.json'): continue
    L = json.load(open(f'{ld}/labels_{wi}.json')); pr = P['windows'][str(wi)]['pred']; out = []
    for f, p in pr.items():
        if p is None: continue
        lab = L.get(f)
        if lab is None or math.hypot(p[0] - lab[0], p[1] - lab[1]) > 10:
            out.append([int(f), p])
    json.dump(sorted(out), open(f'{od}/p_{wi}.json', 'w')); print(wi, len(out))
