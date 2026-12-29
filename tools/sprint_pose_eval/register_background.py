"""Research only. Background registration for a clip whose camera pans or shakes (no person detection).

Usage: python3 -I register_background.py <frames_dir> <from> <to> <x0,y0,x1,y1> <step|ref> > shifts.json
The rectangle must hold background only. "step" chains frame-to-frame shifts (panning camera),
"ref" compares every frame with the first one (tripod with small shake).
Output: {frame: [dx, dy]}; subtract it from image coordinates to get ground-fixed coordinates.
Frames come from: ffmpeg -i clip -fps_mode passthrough -start_number 0 <frames_dir>/%04d.png
"""
import json, sys
import numpy as np
from PIL import Image

d, a, b, rect, mode = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), [int(v) for v in sys.argv[4].split(',')], sys.argv[5]
x0, y0, x1, y1 = rect
win = np.outer(np.hanning(y1 - y0), np.hanning(x1 - x0))


def spec(f):
    g = np.asarray(Image.open(f'{d}/{f:04d}.png').convert('L'), float)[y0:y1, x0:x1]
    return np.fft.fft2((g - g.mean()) * win)


def shift(A, B):
    R = np.conj(A) * B
    R /= np.abs(R) + 1e-3 * np.abs(R).max()
    c = np.fft.ifft2(R).real
    h, w = c.shape
    iy, ix = np.unravel_index(c.argmax(), c.shape)
    sub = lambda m, z, p: 0 if m - 2 * z + p == 0 else .5 * (m - p) / (m - 2 * z + p)
    dy = iy + sub(c[iy - 1, ix], c[iy, ix], c[(iy + 1) % h, ix])
    dx = ix + sub(c[iy, ix - 1], c[iy, ix], c[iy, (ix + 1) % w])
    return dx - w * (dx > w / 2), dy - h * (dy > h / 2)


out, prev, cum = {a: [0.0, 0.0]}, spec(a), np.zeros(2)
for f in range(a + 1, b + 1):
    cur = spec(f)
    s = np.array(shift(prev, cur))
    if mode == 'step':
        cum, prev = cum + s, cur
    else:
        cum = s
    out[f] = [round(float(v), 3) for v in cum]
json.dump(out, sys.stdout)
