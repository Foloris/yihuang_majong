"""P6-deploy 路线 A：V3Net 全输出 ONNX(FP32) + 动态 INT8 导出与 CPU 基准。

输出文件固定写入 --out-dir（默认 training/.runs/p6-deploy/task2a/onnx）。
ONNX 输出：policy_logits(B,38), value(B,), opp_tenpai(B,3), danger_ron(B,3,34)。
"""
import argparse
import ctypes
import json
import os
import statistics
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def rss_mb():
    if os.name == "nt":
        from ctypes import wintypes
        class PMC(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
            ]
        pmc = PMC(); pmc.cb = ctypes.sizeof(pmc)
        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        h = k32.GetCurrentProcess()
        ps = ctypes.windll.psapi
        ps.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
        ps.GetProcessMemoryInfo.restype = wintypes.BOOL
        if ps.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
            return pmc.WorkingSetSize / 1048576.0, pmc.PeakWorkingSetSize / 1048576.0
    return None, None


def qstats(times):
    s = sorted(times)
    def q(p):
        pos = (len(s) - 1) * p
        lo, hi = int(pos), min(len(s) - 1, int(pos) + 1)
        return s[lo] + (s[hi] - s[lo]) * (pos - lo)
    return {
        "mean": round(statistics.mean(s), 3),
        "p50": round(q(0.50), 3),
        "p95": round(q(0.95), 3),
        "p99": round(q(0.99), 3),
    }


def cmd_export(args):
    sys.path.insert(0, str(ROOT / "training" / "v3"))
    import numpy as np
    import torch
    import model as M
    from pretrain import SplitStore
    out_dir = Path(args.out_dir); out_dir.mkdir(parents=True, exist_ok=True)
    net = M.V3Net(in_channels=257)
    ck = torch.load(str(Path(args.ckpt)), map_location="cpu", weights_only=False)
    net.load_state_dict(ck["model_state"]); net.eval()

    class FullWrap(torch.nn.Module):
        def __init__(self, m):
            super().__init__(); self.m = m
        def forward(self, x):
            o = self.m(x)
            return (o["policy_logits"], o["value"], o["opp_tenpai_logits"], o["danger_ron_logits"])

    wrapper = FullWrap(net).eval()
    store = SplitStore(ROOT / "training/.runs/p2-full-100k/packed",
                       ROOT / "training/.runs/p2-full-100k/routes", "val")
    d = store.load(0, 128)
    rf = np.ascontiguousarray(d["feat"], dtype=np.uint8)
    rm = np.ascontiguousarray(d["action_mask"], dtype=np.uint8)
    np.save(out_dir / "real_feats_val128.npy", rf)
    np.save(out_dir / "real_masks_val128.npy", rm)
    x = torch.from_numpy(rf)
    with torch.no_grad():
        ref = wrapper(x)
    ref_np = {k: v.numpy() for k, v in zip(["policy_logits", "value", "opp_tenpai", "danger_ron"], ref)}
    np.savez(out_dir / "pytorch_ref_val128.npz", **ref_np)
    fp32_path = out_dir / "v3_full_fp32.onnx"
    dummy = x[:2]
    torch.onnx.export(
        wrapper, dummy, str(fp32_path),
        input_names=["feat"], output_names=["policy_logits", "value", "opp_tenpai", "danger_ron"],
        dynamic_axes={"feat": {0: "B"}, "policy_logits": {0: "B"}, "value": {0: "B"},
                      "opp_tenpai": {0: "B"}, "danger_ron": {0: "B"}},
        opset_version=17, do_constant_folding=True, dynamo=False,
    )
    # verify onnx FP32 vs PyTorch for all 4 outputs over 128 real val states
    import onnxruntime as ort
    so = ort.SessionOptions(); so.intra_op_num_threads = 2; so.inter_op_num_threads = 1
    so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    sess = ort.InferenceSession(str(fp32_path), sess_options=so, providers=["CPUExecutionProvider"])
    outs = sess.run(None, {"feat": rf})
    fp32_err = {}
    for name, arr in zip(["policy_logits", "value", "opp_tenpai", "danger_ron"], outs):
        fp32_err[name] = float(np.max(np.abs(arr - ref_np[name])))
    # dynamic INT8
    int8_path = out_dir / "v3_full_int8.onnx"
    from onnxruntime.quantization import quantize_dynamic, QuantType
    quantize_dynamic(str(fp32_path), str(int8_path), weight_type=QuantType.QInt8,
                     op_types_to_quantize=["Conv", "MatMul", "Gemm"])
    info = {
        "ckpt": str(args.ckpt),
        "fp32_mb": round(fp32_path.stat().st_size / 1048576, 3),
        "int8_mb": round(int8_path.stat().st_size / 1048576, 3),
        "fp32_max_abs_diff_vs_pytorch_val128": fp32_err,
        "fp32_max_abs_diff_all_outputs": max(fp32_err.values()),
        "fp32_tolerance_1e-4_ok": max(fp32_err.values()) < 1e-4,
        "outputs": ["policy_logits", "value", "opp_tenpai", "danger_ron"],
        "real_states": int(len(rf)),
    }
    (out_dir / "export_info.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(info, ensure_ascii=False, indent=2), flush=True)


def cmd_bench(args):
    import numpy as np
    import onnxruntime as ort
    out_dir = Path(args.out_dir)
    rf = np.load(out_dir / "real_feats_val128.npy")
    rm = np.load(out_dir / "real_masks_val128.npy")
    ref = np.load(out_dir / "pytorch_ref_val128.npz")
    results = {}
    def make_session(path):
        so = ort.SessionOptions(); so.intra_op_num_threads = 2; so.inter_op_num_threads = 1
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        return ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
    for name, fname in [("fp32", "v3_full_fp32.onnx"), ("int8_dynamic", "v3_full_int8.onnx"),
                        ("int8_static", "v3_full_int8_static.onnx")]:
        path = out_dir / fname
        if not path.exists():
            continue
        rss_before, _ = rss_mb()
        sess = make_session(path)
        iname = sess.get_inputs()[0].name
        # warmup
        sess.run(None, {iname: rf[:1]})
        rss_after, rss_peak_load = rss_mb()
        outs = sess.run(None, {iname: rf})
        err = {}
        for oname, arr in zip(["policy_logits", "value", "opp_tenpai", "danger_ron"], outs):
            err[oname] = float(np.max(np.abs(arr - ref[oname])))
        # valid-action top1 agreement on 128 real states vs PyTorch reference
        pref = ref["policy_logits"].copy()
        pref = np.where(rm > 0, pref, -1e30)
        pout = outs[0].copy()
        pout = np.where(rm > 0, pout, -1e30)
        top1_all = float(np.mean(pout.argmax(1) == pref.argmax(1)))
        # single-step latency B=1
        times = []
        x1 = np.ascontiguousarray(rf[:1])
        for _ in range(args.reps):
            t0 = time.perf_counter(); sess.run(None, {iname: x1})
            times.append((time.perf_counter() - t0) * 1000.0)
        rss_after_bench, rss_peak = rss_mb()
        concurrency = {}
        for conc in [1, 2, 3, 4]:
            def one(_i):
                t0 = time.perf_counter(); sess.run(None, {iname: x1})
                return (time.perf_counter() - t0) * 1000.0
            n_req = 80
            wall0 = time.perf_counter()
            with ThreadPoolExecutor(max_workers=conc) as ex:
                ts = list(ex.map(one, range(n_req)))
            wall = time.perf_counter() - wall0
            concurrency[str(conc)] = {
                **qstats(ts),
                "requests": n_req,
                "throughput_rps": round(n_req / wall, 2),
            }
        results[name] = {
            "file_mb": round(path.stat().st_size / 1048576, 3),
            "thread_limit": "intra_op=2, inter_op=1, sequential",
            "latency_ms_single": qstats(times),
            "latency_ms_concurrency": concurrency,
            "rss_mb_before": round(rss_before, 1) if rss_before else None,
            "rss_mb_after_load": round(rss_after, 1) if rss_after else None,
            "rss_mb_after_bench": round(rss_after_bench, 1) if rss_after_bench else None,
            "rss_peak_mb": round(rss_peak, 1) if rss_peak else None,
            "max_abs_diff_vs_pytorch": err,
            "valid_action_top1_agreement_val128": round(top1_all, 4),
        }
        print(f"[bench] {name} {results[name]['latency_ms_single']} peak={results[name]['rss_peak_mb']}MB", flush=True)
    out_json = Path(args.out_json)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(results, ensure_ascii=False, indent=2), flush=True)


def main():
    ap = argparse.ArgumentParser(); sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("export")
    e.add_argument("--ckpt", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    e.add_argument("--out-dir", default="training/.runs/p6-deploy/task2a/onnx")
    e.set_defaults(func=cmd_export)
    b = sub.add_parser("bench")
    b.add_argument("--out-dir", default="training/.runs/p6-deploy/task2a/onnx")
    b.add_argument("--reps", type=int, default=200)
    b.add_argument("--out-json", default="training/.runs/p6-deploy/task2a/onnx/full_onnx_bench.json")
    b.set_defaults(func=cmd_bench)
    a = ap.parse_args(); a.func(a)


if __name__ == "__main__":
    main()
