"""Shared helpers for the shuttle-detector feasibility study (research only, not shipped).

Pre-registered inference configuration (fixed before any model output on labelled frames was seen):
  * TrackNetV3 TrackNet stage only (no InpaintNet: the spec keeps unmeasured gaps blank).
  * Input: median background + 8 consecutive frames, RGB, resized to 512x288 (PIL bicubic), /255.
  * Non-overlapping windows aligned to frame 0 of each clip (step 8): the only mode whose cost
    fits a browser; upstream's default 'weight' ensemble costs 8x more.
  * Heatmap > 0.5, largest connected region's bounding-box centre (upstream predict_location).
  * Background: per-clip median of <= 300 frames sampled uniformly from the main-camera intervals.
"""
import cv2
import numpy as np
from PIL import Image

H, W = 288, 512
SEQ = 8


def read_frames(path, start, n):
    """RGB uint8 frames [start, start+n) at native resolution."""
    cap = cv2.VideoCapture(path)
    cap.set(cv2.CAP_PROP_POS_FRAMES, start)
    out = []
    for _ in range(n):
        ok, f = cap.read()
        if not ok:
            break
        out.append(f[:, :, ::-1].copy())
    cap.release()
    return out


def frame_count(path):
    cap = cv2.VideoCapture(path)
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); fps = cap.get(cv2.CAP_PROP_FPS)
    cap.release()
    return n, fps


def median_bg(path, intervals_s, fps, max_n=300):
    idx = []
    for a, b in intervals_s:
        idx += list(range(int(round(a * fps)), int(round(b * fps))))
    if len(idx) > max_n:
        idx = [idx[int(i * len(idx) / max_n)] for i in range(max_n)]
    cap = cv2.VideoCapture(path)
    fr = []
    for i in idx:
        cap.set(cv2.CAP_PROP_POS_FRAMES, i)
        ok, f = cap.read()
        if ok:
            fr.append(f[:, :, ::-1])
    cap.release()
    med = np.median(np.stack(fr), 0).astype(np.uint8)
    return med


def resize_chw(img):
    a = np.asarray(Image.fromarray(img).resize((W, H)))  # PIL default resample (bicubic)
    return np.moveaxis(a, -1, 0)


def make_input(frames8, med):
    """frames8: list of 8 RGB uint8 HxWx3 (native res). Returns float32 (1,27,288,512)."""
    assert len(frames8) == SEQ
    chans = [resize_chw(med)] + [resize_chw(f) for f in frames8]
    x = np.concatenate(chans, 0).astype(np.float32) / 255.0
    return x[None]


def shift(img, dx, dy):
    """Translate an image by integer pixels (edge-replicate)."""
    if dx == 0 and dy == 0:
        return img
    M = np.float32([[1, 0, dx], [0, 1, dy]])
    return cv2.warpAffine(img, M, (img.shape[1], img.shape[0]), borderMode=cv2.BORDER_REPLICATE)


def heat_to_xy(hm, frame_w, frame_h, thr=0.5):
    """Upstream predict_location: largest bbox of the thresholded heatmap; returns (x,y) in frame px or None."""
    m = (hm > thr).astype(np.uint8)
    if m.max() == 0:
        return None
    cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    rects = [cv2.boundingRect(c) for c in cnts]
    x, y, w, h = max(rects, key=lambda r: r[2] * r[3])
    cx, cy = int(x + w / 2), int(y + h / 2)
    return (int(cx * frame_w / W), int(cy * frame_h / H))
