"""P6-deploy 路线 A 静态 INT8（QDQ）校准量化脚本。

在 FP32 全输出 ONNX 基础上，用 128 个真实 val 公开特征校准（只提供公开特征），
生成 v3_full_int8_static.onnx；不做任何隐藏信息输入。
"""
import argparse
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
from onnxruntime.quantization import (CalibrationDataReader, QuantFormat, QuantType,
                                      quantize_static)

ROOT = Path(__file__).resolve().parents[2]


class Reader(CalibrationDataReader):
    def __init__(self, feats, input_name):
        self.feats = feats
        self.input_name = input_name
        self.i = 0

    def get_next(self):
        if self.i >= len(self.feats):
            return None
        x = self.feats[self.i:self.i + 1].astype(np.uint8)
        self.i += 1
        return {self.input_name: x}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default="training/.runs/p6-deploy/task2a/onnx")
    args = ap.parse_args()
    d = (ROOT / args.dir).resolve()
    fp32 = d / "v3_full_fp32.onnx"
    out = d / "v3_full_int8_static.onnx"
    feats = np.load(d / "real_feats_val128.npy")
    masks = np.load(d / "real_masks_val128.npy")
    ref = np.load(d / "pytorch_ref_val128.npz")
    so = ort.SessionOptions(); so.intra_op_num_threads = 2; so.inter_op_num_threads = 1
    sess_fp = ort.InferenceSession(str(fp32), sess_options=so, providers=["CPUExecutionProvider"])
    iname = sess_fp.get_inputs()[0].name
    quantize_static(str(fp32), str(out), Reader(feats, iname),
                    quant_format=QuantFormat.QDQ, activation_type=QuantType.QUInt8,
                    weight_type=QuantType.QInt8, per_channel=True)
    sess = ort.InferenceSession(str(out), sess_options=so, providers=["CPUExecutionProvider"])
    o = sess.run(None, {iname: feats})[0]
    p = np.where(masks > 0, o, -1e30)
    r = np.where(masks > 0, ref["policy_logits"], -1e30)
    res = {
        "file_mb": round(out.stat().st_size / 1048576, 3),
        "val128_valid_action_top1_agreement": float((p.argmax(1) == r.argmax(1)).mean()),
        "policy_max_abs_diff_vs_pytorch": float(np.max(np.abs(o - ref["policy_logits"]))),
        "calibration_states": int(len(feats)),
    }
    (d / "static_int8_extra.json").write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
