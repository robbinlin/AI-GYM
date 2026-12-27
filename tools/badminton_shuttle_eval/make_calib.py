"""Build int8 calibration inputs (no labels involved): random 8-frame windows inside main-camera intervals."""
import json, sys, random
import numpy as np
sys.path.insert(0, __import__('os').path.dirname(__file__))
from tn_common import read_frames, frame_count, median_bg, make_input

S = sys.argv[1]; out = sys.argv[2]
rng = random.Random(7)
ral = json.load(open(f'{S}/bdauto/gt/rallies.json'))
wd = json.load(open(f'{S}/wd/gt/rallies.json'))
srcs = [(f'{S}/bdauto/raw/{k}.mp4', [r['main'] for r in ral[k]['rallies']]) for k in ('tk_1500', 'tk_2100')]
srcs.append((f'{S}/wd/raw/wd.mp4', [r['main'] for r in wd['rallies'] if r['game'] == 1]))
xs = []
for path, iv in srcs:
    n, fps = frame_count(path)
    med = median_bg(path, iv, fps)
    for _ in range(8):
        a, b = rng.choice(iv)
        s = int(rng.uniform(a, max(a, b - 0.4)) * fps)
        xs.append(make_input(read_frames(path, s, 8), med)[0])
np.savez_compressed(out, x=np.stack(xs))
print(len(xs))
