"""Run the pre-registered TrackNetV3 configuration (see tn_common.py) on labelled windows / non-rally frames.
Usage: python -I run_model.py <samples.json> <onnx> <out.json> [--jitter SEED] [--windows i,j,..] [--nonrally]
--jitter: every frame is translated by an independent random integer offset in {-1,0,1}^2 before resizing
(background image unshifted); offsets are stored so labels can be shifted the same way.
"""
import argparse, json, sys, os, random
import numpy as np, onnxruntime as ort
sys.path.insert(0, os.path.dirname(__file__))
from tn_common import read_frames, frame_count, median_bg, make_input, heat_to_xy, shift, SEQ

ap = argparse.ArgumentParser()
ap.add_argument('samples'); ap.add_argument('onnx'); ap.add_argument('out')
ap.add_argument('--jitter', type=int, default=None); ap.add_argument('--windows', default='')
ap.add_argument('--nonrally', action='store_true')
a = ap.parse_args()
S = json.load(open(a.samples))
so = ort.SessionOptions(); so.intra_op_num_threads = 4
sess = ort.InferenceSession(a.onnx, so, providers=['CPUExecutionProvider'])
rng = random.Random(a.jitter) if a.jitter is not None else None
meds = {}
def med(v, fps):
    if v not in meds:
        meds[v] = median_bg(v, S['main'][v], fps)
    return meds[v]
out = json.load(open(a.out)) if os.path.exists(a.out) else {'windows': {}, 'nonrally': {}}
def run_block(v, fps, b0):
    fr = read_frames(v, b0, SEQ)
    while len(fr) < SEQ:
        fr.append(fr[-1])
    offs = []
    if rng:
        offs = [(rng.choice((-1, 0, 1)), rng.choice((-1, 0, 1))) for _ in fr]
        fr = [shift(f, dx, dy) for f, (dx, dy) in zip(fr, offs)]
    y = sess.run(None, {'x': make_input(fr, med(v, fps))})[0][0]
    return [heat_to_xy(y[k], 1280, 720) for k in range(SEQ)], offs
wl = [int(i) for i in a.windows.split(',')] if a.windows else range(len(S['windows']))
for wi in wl:
    w = S['windows'][wi]
    if str(wi) in out['windows']:
        continue
    P, O = {}, {}
    for b0 in range((w['f0'] // SEQ) * SEQ, w['f1'], SEQ):
        pts, offs = run_block(w['video'], w['fps'], b0)
        for k in range(SEQ):
            f = b0 + k
            if w['f0'] <= f < w['f1']:
                P[f] = pts[k]
                if offs: O[f] = offs[k]
    out['windows'][str(wi)] = {'pred': P, 'jit': O}
    json.dump(out, open(a.out, 'w')); print('window', wi, 'done', flush=True)
if a.nonrally:
    for j, nr in enumerate(S['nonrally']):
        if str(j) in out['nonrally']:
            continue
        b0 = (nr['f'] // SEQ) * SEQ
        pts, offs = run_block(nr['video'], nr['fps'], b0)
        out['nonrally'][str(j)] = pts[nr['f'] - b0]
    json.dump(out, open(a.out, 'w')); print('nonrally done')
