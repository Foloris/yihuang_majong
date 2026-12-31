"""P7 泄漏回归：对 ONNX(FP32/INT8 动态/静态/蒸馏小模型) 验证隐藏手牌/牌山交换后输出严格一致。"""
import argparse
import json
from pathlib import Path
import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parents[2]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir3", default="training/.runs/p6-deploy/task3")
    ap.add_argument("--out", default="training/.runs/p6-deploy/task3/p7_leak_models.json")
    args = ap.parse_args()
    d = (ROOT / args.dir3).resolve()
    before = np.fromfile(d / "leak_feats_before.u8", dtype=np.uint8)
    after = np.fromfile(d / "leak_feats_after.u8", dtype=np.uint8)
    meta = json.loads((d / "leak_features_meta.json").read_text(encoding="utf-8"))
    n = meta["samples"]; L = meta["feat_len"]
    b = before.reshape(n, 257, 34); a = after.reshape(n, 257, 34)
    feat_bytes_equal = bool(np.array_equal(before, after))
    models = {
        "full_fp32": ROOT / "training/.runs/p6-deploy/task2a/onnx/v3_full_fp32.onnx",
        "full_int8_dynamic": ROOT / "training/.runs/p6-deploy/task2a/onnx/v3_full_int8.onnx",
        "full_int8_static": ROOT / "training/.runs/p6-deploy/task2a/onnx/v3_full_int8_static.onnx",
        "small_fp32_onnx": ROOT / "training/.runs/p6-deploy/task2b/small_distill/small_fp32.onnx",
        "small_int8_onnx": ROOT / "training/.runs/p6-deploy/task2b/small_distill/small_int8.onnx",
    }
    out = {"feat_bytes_equal": feat_bytes_equal, "samples": n, "models": {}}
    so = ort.SessionOptions(); so.intra_op_num_threads = 2; so.inter_op_num_threads = 1
    so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    all_ok = feat_bytes_equal
    for name, path in models.items():
        if not path.exists():
            continue
        sess = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
        iname = sess.get_inputs()[0].name
        diffs = [0.0] * len(sess.get_outputs())
        for i in range(n):
            ob = sess.run(None, {iname: b[i:i + 1].copy()})
            oa = sess.run(None, {iname: a[i:i + 1].copy()})
            for j, (x, y) in enumerate(zip(ob, oa)):
                diffs[j] = max(diffs[j], float(np.max(np.abs(x - y))))
        maxd = max(diffs) if diffs else 0.0
        ok = maxd == 0.0
        all_ok = all_ok and ok
        out["models"][name] = {
            "outputs": [o.name for o in sess.get_outputs()],
            "max_abs_logits_diff_public_equal": maxd,
            "per_output_max_abs_diff": diffs,
            "ok": ok,
        }
    out["ok"] = all_ok
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=2))
    if not all_ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
