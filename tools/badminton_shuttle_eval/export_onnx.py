"""Export TrackNetV3's TrackNet (heatmap stage only) to ONNX, then make an int8 QDQ copy.

Research tool for docs/badminton/SHUTTLE_FEASIBILITY.md. Nothing here ships to the app.
Usage (inside a venv with torch, onnx, onnxruntime, opencv-python-headless):
  python -I export_onnx.py --src <TrackNetV3 checkout> --ckpt <TrackNet_best.pt> --out <dir> [--calib <npz>]
The InpaintNet stage is deliberately not exported: it fills occluded gaps, and the spec (A.7)
says unmeasured parts of an arc stay blank.
"""
import argparse, importlib.util, os, sys
import numpy as np
import torch

ap = argparse.ArgumentParser()
ap.add_argument('--src', required=True)
ap.add_argument('--ckpt', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--calib', default='', help='npz with array x of shape (N,27,288,512) float32 for static int8 calibration')
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)

spec = importlib.util.spec_from_file_location('tn_model', os.path.join(a.src, 'model.py'))
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
ck = torch.load(a.ckpt, map_location='cpu', weights_only=False)
pd = ck['param_dict']; L = pd['seq_len']; assert pd['bg_mode'] == 'concat'
net = mod.TrackNet(in_dim=(L + 1) * 3, out_dim=L)
net.load_state_dict(ck['model']); net.eval()

x = torch.zeros(1, (L + 1) * 3, 288, 512)
fp32 = os.path.join(a.out, 'tracknetv3_fp32.onnx')
torch.onnx.export(net, x, fp32, input_names=['x'], output_names=['heat'], opset_version=17,
                  do_constant_folding=True, dynamo=False)
print('wrote', fp32, os.path.getsize(fp32))

if a.calib:
    from onnxruntime.quantization import quantize_static, CalibrationDataReader, QuantType, QuantFormat
    from onnxruntime.quantization.shape_inference import quant_pre_process
    pre = os.path.join(a.out, 'tracknetv3_pre.onnx')
    quant_pre_process(fp32, pre)
    data = np.load(a.calib)['x'].astype(np.float32)
    class R(CalibrationDataReader):
        def __init__(s): s.i = 0
        def get_next(s):
            if s.i >= len(data): return None
            s.i += 1; return {'x': data[s.i - 1:s.i]}
    q = os.path.join(a.out, 'tracknetv3_int8.onnx')
    quantize_static(pre, q, R(), quant_format=QuantFormat.QDQ, per_channel=True,
                    activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8)
    print('wrote', q, os.path.getsize(q))
