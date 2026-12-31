#!/usr/bin/env python3
"""P6 路线 A：V3Net 导出 ONNX / INT8，并在 2 线程 CPU 限制下测单步延迟与内存。

用法：
  python training/v3/p6_onnx_bench.py export --ckpt=training/.runs/p4-ppo-v1/ckpt/final.pt --out-dir=training/.runs/p6
  python training/v3/p6_onnx_bench.py bench  --out-dir=training/.runs/p6 --out-json=training/.runs/p6/onnx_bench.json
"""
import argparse
import ctypes
import json
import os
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def rss_mb():
    try:
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes
            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
                ]
            pmc = PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(pmc)
            kernel32 = ctypes.windll.kernel32
            kernel32.GetCurrentProcess.restype = wintypes.HANDLE
            h = kernel32.GetCurrentProcess()
            psapi = ctypes.windll.psapi
            psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
            psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
            if psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
                return pmc.WorkingSetSize / 1048576.0, pmc.PeakWorkingSetSize / 1048576.0
            return None, None
        else:
            with open("/proc/self/statm") as f:
                pages = int(f.read().split()[1])
            return pages * os.sysconf("SC_PAGE_SIZE") / 1048576.0, None
    except Exception:
        return None, None


def cmd_export(args):
    sys.path.insert(0, str(ROOT / "training" / "v3"))
    import numpy as np
    import torch
    import model as M
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    device = torch.device("cpu")
    net = M.V3Net(in_channels=257).to(device)
    ck = torch.load(str(Path(args.ckpt)), map_location="cpu", weights_only=False)
    net.load_state_dict(ck["model_state"])
    net.eval()

    class PolicyOnly(torch.nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m
        def forward(self, x):
            return self.m(x)["policy_logits"]

    wrapper = PolicyOnly(net).eval()
    dummy = torch.randint(0, 256, (1, 257, 34), dtype=torch.uint8)
    fp32_path = out_dir / "v3_policy_fp32.onnx"
    torch.onnx.export(
        wrapper, dummy, str(fp32_path),
        input_names=["feat"], output_names=["policy_logits"],
        opset_version=17, do_constant_folding=True, dynamo=False,
    )
    with torch.no_grad():
        ref = wrapper(dummy).numpy()
    np.save(out_dir / "onnx_ref_logits.npy", ref)
    np.save(out_dir / "onnx_ref_feat.npy", dummy.numpy())
    # 取 64 个真实 val 特征用于量化后动作 top1 / logits 偏差检查
    try:
        from pretrain import SplitStore
        store = SplitStore(ROOT / "training/.runs/p2-full-100k/packed",
                           ROOT / "training/.runs/p2-full-100k/routes", "val")
        d = store.load(0, 64)
        np.save(out_dir / "onnx_real_feats.npy", d["feat"])
        np.save(out_dir / "onnx_real_masks.npy", d["action_mask"])
    except Exception as e:
        print("real features export skipped:", repr(e))

    # 动态 INT8 量化：优先量化 Conv/MatMul/Gemm
    int8_path = out_dir / "v3_policy_int8.onnx"
    quant_ok = False
    quant_err = None
    try:
        from onnxruntime.quantization import quantize_dynamic, QuantType
        quantize_dynamic(
            str(fp32_path), str(int8_path),
            weight_type=QuantType.QInt8,
            op_types_to_quantize=["Conv", "MatMul", "Gemm"],
        )
        quant_ok = True
    except Exception as e:
        quant_err = repr(e)

    print(json.dumps({
        "ckpt": str(args.ckpt),
        "fp32_mb": round(fp32_path.stat().st_size / 1048576, 3),
        "int8_ok": quant_ok, "int8_err": quant_err,
        "int8_mb": round(int8_path.stat().st_size / 1048576, 3) if int8_path.exists() else None,
    }, ensure_ascii=False, indent=2))


def cmd_bench(args):
    import numpy as np
    import onnxruntime as ort
    out_dir = Path(args.out_dir)
    feat = np.load(out_dir / "onnx_ref_feat.npy")
    ref = np.load(out_dir / "onnx_ref_logits.npy")
    results = {}
    sessions = {}
    for name, path in [("fp32", out_dir / "v3_policy_fp32.onnx"), ("int8", out_dir / "v3_policy_int8.onnx")]:
        if not path.exists():
            continue
        so = ort.SessionOptions()
        so.intra_op_num_threads = 2
        so.inter_op_num_threads = 1
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        sess = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
        sessions[name] = sess
    for name, path in [("fp32", out_dir / "v3_policy_fp32.onnx"), ("int8", out_dir / "v3_policy_int8.onnx")]:
        if name not in sessions:
            continue
        sess = sessions[name]
        rss0, _ = rss_mb()
        input_name = sess.get_inputs()[0].name
        # warmup
        for _ in range(5):
            out = sess.run(None, {input_name: feat})[0]
        rss1, rss_peak = rss_mb()
        max_diff = float(np.max(np.abs(out - ref))) if name == "fp32" else None
        top1 = None
        max_diff_int8 = None
        if name == "int8" and "fp32" in sessions:
            fsess = sessions["fp32"]
            fin = fsess.get_inputs()[0].name
            real_feats = out_dir / "onnx_real_feats.npy"
            real_masks = out_dir / "onnx_real_masks.npy"
            if real_feats.exists() and real_masks.exists():
                rf = np.load(real_feats)
                rm = np.load(real_masks)
                agree = 0
                agree_valid = 0
                n_valid = 0
                diffs = []
                for i in range(len(rf)):
                    x = rf[i:i + 1]
                    o = sess.run(None, {input_name: x})[0][0]
                    r = fsess.run(None, {fin: x})[0][0]
                    if int(np.argmax(o)) == int(np.argmax(r)):
                        agree += 1
                    valid = rm[i] > 0
                    if valid.any():
                        n_valid += 1
                        om = np.where(valid, o, -1e30)
                        rmk = np.where(valid, r, -1e30)
                        if int(np.argmax(om)) == int(np.argmax(rmk)):
                            agree_valid += 1
                    diffs.append(float(np.max(np.abs(o - r))))
                top1 = agree / len(rf)
                results_extra = {
                    "real_states": int(len(rf)),
                    "real_top1_agree_vs_fp32": round(agree / len(rf), 4),
                    "real_valid_action_top1_agree_vs_fp32": round(agree_valid / max(1, n_valid), 4),
                }
                max_diff_int8 = max(diffs)
            else:
                results_extra = {}
        times = []
        for _ in range(args.reps):
            t0 = time.perf_counter()
            sess.run(None, {input_name: feat})
            times.append((time.perf_counter() - t0) * 1000.0)
        times.sort()
        results[name] = {
            "file_mb": round(path.stat().st_size / 1048576, 3),
            "latency_ms_mean": round(statistics.mean(times), 3),
            "latency_ms_p50": round(times[len(times) // 2], 3),
            "latency_ms_p95": round(times[int(len(times) * 0.95) - 1], 3),
            "rss_mb_before": round(rss0, 1) if rss0 else None,
            "rss_mb_after_load": round(rss1, 1) if rss1 else None,
            "rss_peak_mb": round(rss_peak, 1) if rss_peak else None,
            "thread_limit": "intra_op=2, inter_op=1",
            "fp32_max_abs_diff": max_diff,
            "int8_max_abs_diff": max_diff_int8,
        }
        if name == "int8":
            results[name].update(results_extra if 'results_extra' in locals() else {})
    if args.out_json:
        Path(args.out_json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out_json).write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(results, ensure_ascii=False, indent=2))


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("export")
    e.add_argument("--ckpt", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    e.add_argument("--out-dir", default="training/.runs/p6")
    e.set_defaults(func=cmd_export)
    b = sub.add_parser("bench")
    b.add_argument("--out-dir", default="training/.runs/p6")
    b.add_argument("--reps", type=int, default=100)
    b.add_argument("--out-json", default="training/.runs/p6/onnx_bench.json")
    b.set_defaults(func=cmd_bench)
    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
