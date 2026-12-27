"""Labelling aid: wide native-resolution crops (384x288) of consecutive frames, 3 per row, with a 32 px grid
labelled in absolute frame coordinates. Usage: python -I lab_wide.py <video> <first> <last> <cx> <cy> <out.jpg> [step]"""
import sys
import numpy as np, cv2
sys.path.insert(0, __import__('os').path.dirname(__file__))
from tn_common import read_frames
v, a, b, cx, cy, out = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), sys.argv[6]
step = int(sys.argv[7]) if len(sys.argv) > 7 else 1
fr = read_frames(v, a, b - a + 1)
CW, CH = 384, 288
x0 = min(max(cx - CW // 2, 0), 1280 - CW); y0 = min(max(cy - CH // 2, 0), 720 - CH)
fl = list(range(a, b + 1, step)); cols = 3; rows = (len(fl) + 2) // 3
sh = np.zeros((rows * (CH + 14), cols * CW, 3), np.uint8)
for n, f in enumerate(fl):
    t = fr[f - a][y0:y0 + CH, x0:x0 + CW, ::-1].copy()
    for x in range((x0 // 32 + 1) * 32, x0 + CW, 32):
        cv2.line(t, (x - x0, 0), (x - x0, 4), (255, 255, 0), 1)
        if x % 64 == 0: cv2.putText(t, str(x), (x - x0 + 1, 12), cv2.FONT_HERSHEY_SIMPLEX, 0.3, (255, 255, 0), 1)
    for y in range((y0 // 32 + 1) * 32, y0 + CH, 32):
        cv2.line(t, (0, y - y0), (4, y - y0), (255, 255, 0), 1)
        if y % 64 == 0: cv2.putText(t, str(y), (5, y - y0 + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.3, (255, 255, 0), 1)
    r, k = divmod(n, cols)
    sh[r * (CH + 14) + 14: r * (CH + 14) + 14 + CH, k * CW:(k + 1) * CW] = t
    cv2.putText(sh, f'{f}', (k * CW + 4, r * (CH + 14) + 11), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 255, 255), 1)
cv2.imwrite(out, sh, [cv2.IMWRITE_JPEG_QUALITY, 90]); print(out, len(fl), 'origin', x0, y0)
