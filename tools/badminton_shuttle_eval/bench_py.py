"""CPU onnxruntime speed + fp32/int8 heatmap parity on the user's reel (speed only; that reel has
another app's arcs burned in, so it is never used for accuracy)."""
import sys, time, os
import numpy as np, onnxruntime as ort
sys.path.insert(0, os.path.dirname(__file__))
from tn_common import read_frames, frame_count, median_bg, make_input, heat_to_xy

video, d = sys.argv[1], sys.argv[2]
n, fps = frame_count(video)
med = median_bg(video, [(0, n / fps)], fps, 120)
xs = [make_input(read_frames(video, s, 8), med) for s in (200, 800, 1600, 2400)]
res = {}
for name in ('fp32', 'int8'):
    for th in (1, 4):
        so = ort.SessionOptions(); so.intra_op_num_threads = th; so.inter_op_num_threads = 1
        s = ort.InferenceSession(f'{d}/tracknetv3_{name}.onnx', so, providers=['CPUExecutionProvider'])
        s.run(None, {'x': xs[0]})
        t = time.perf_counter(); outs = [s.run(None, {'x': x})[0] for x in xs]; dt = (time.perf_counter() - t) / len(xs)
        res[name] = outs
        print(f'{name} threads={th}: {dt*1000:.0f} ms / 8 frames -> {dt/8*25:.2f} s per 1 s @25fps, {dt/8*30:.2f} s @30fps')
a, b = np.concatenate(res['fp32']), np.concatenate(res['int8'])
print('max|fp32-int8|', float(np.abs(a - b).max()), 'mean', float(np.abs(a - b).mean()))
agree = tot = 0
for i in range(a.shape[0]):
    for k in range(8):
        p, q = heat_to_xy(a[i, k], 1280, 720), heat_to_xy(b[i, k], 1280, 720)
        tot += 1
        agree += (p is None and q is None) or (p is not None and q is not None and np.hypot(p[0]-q[0], p[1]-q[1]) <= 10)
print(f'fp32 vs int8 point agreement within 10 px: {agree}/{tot}')
