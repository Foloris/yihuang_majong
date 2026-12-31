"""将蒸馏小模型 JS 导出权重按张量做 INT8 量化，输出纯 JS 可加载的 model.json + weights.i8。

仅量化 numel>=256 的 *.weight 矩阵；bias / BN 统计 / input_scale 等保留 FP32。
JSModel 加载时反量化为 Float32Array（前向计算仍 FP32），文件体积显著缩小。
"""
import json
import shutil
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]


def main():
    src = ROOT / "training/.runs/p6-deploy/task2b/js_only"
    dst = ROOT / "training/.runs/p6-deploy/task2b/js_int8"
    dst.mkdir(parents=True, exist_ok=True)
    meta = json.loads((src / "model.json").read_text(encoding="utf-8"))
    w = np.fromfile(src / "weights.f32", dtype="<f4")
    out = bytearray()
    out_tensors = []
    max_diff = 0.0
    for t in meta["tensors"]:
        name = t["name"]; off = t["offset_floats"]; n = t["numel"]
        arr = w[off:off + n].astype(np.float32)
        quant = n >= 256 and name.endswith(".weight")
        nt = dict(t)
        if quant:
            maxabs = float(np.max(np.abs(arr))) if n else 0.0
            scale = max(maxabs / 127.0, 1e-8)
            q = np.clip(np.round(arr / scale), -127, 127).astype(np.int8)
            deq = q.astype(np.float32) * scale
            max_diff = max(max_diff, float(np.max(np.abs(arr - deq))))
            nt["quantized"] = True
            nt["scale"] = scale
            nt["byte_offset"] = len(out)
            out.extend(q.tobytes())
        else:
            nt["quantized"] = False
            nt["byte_offset"] = len(out)
            out.extend(arr.astype("<f4").tobytes())
        out_tensors.append(nt)
    meta2 = dict(meta)
    meta2["tensors"] = out_tensors
    meta2["weight_quantization"] = "int8_per_tensor"
    (dst / "model.json").write_text(json.dumps(meta2, ensure_ascii=False), encoding="utf-8")
    (dst / "weights.i8").write_bytes(bytes(out))
    info = {
        "src": str(src), "dst": str(dst),
        "model_json_bytes": (dst / "model.json").stat().st_size,
        "weights_i8_bytes": (dst / "weights.i8").stat().st_size,
        "total_mb": round(((dst / "model.json").stat().st_size + (dst / "weights.i8").stat().st_size) / 1048576, 4),
        "max_weight_abs_error": max_diff,
        "quantized_tensors": sum(1 for t in out_tensors if t["quantized"]),
        "tensors": len(out_tensors),
    }
    (dst / "quant_info.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(info, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
