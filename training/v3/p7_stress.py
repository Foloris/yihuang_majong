#!/usr/bin/env python3
"""P7 上线前压测：跑 eval_p3 的 100 牌山=400 局（含四家轮换），轮询 Node 进程峰值内存。"""
import argparse
import ctypes
import json
import subprocess
import time
from ctypes import wintypes
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class PMC(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def proc_mem_mb(pid):
    try:
        k32 = ctypes.windll.kernel32
        k32.OpenProcess.restype = wintypes.HANDLE
        h = k32.OpenProcess(0x0400 | 0x0010, False, pid)
        if not h:
            return None
        psapi = ctypes.windll.psapi
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        pmc = PMC(); pmc.cb = ctypes.sizeof(pmc)
        ok = psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb)
        k32.CloseHandle(h)
        if ok:
            return pmc.WorkingSetSize / 1048576.0
    except Exception:
        pass
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="training/.runs/p4-ppo-v1/export/g300000")
    ap.add_argument("--walls", type=int, default=100)
    ap.add_argument("--workers", type=int, default=20)
    ap.add_argument("--seed", type=int, default=20261501)
    ap.add_argument("--out", default="training/.runs/p7/stress_400games.json")
    ap.add_argument("--raw-out", default="training/.runs/p7/stress_400games_raw.jsonl.gz")
    args = ap.parse_args()
    out_dir = Path(args.out).parent
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        "node", "training/v3/eval_p3.js",
        f"--model={args.model}", f"--walls={args.walls}", f"--workers={args.workers}",
        f"--seed={args.seed}", f"--out={args.out}", f"--raw-out={args.raw_out}",
    ]
    t0 = time.time()
    p = subprocess.Popen(cmd, cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    peak = 0.0
    samples = []
    while p.poll() is None:
        m = proc_mem_mb(p.pid)
        if m is not None:
            samples.append(m)
            peak = max(peak, m)
        time.sleep(0.2)
    err = p.stderr.read().decode("utf-8", "replace") if p.stderr else ""
    if p.returncode != 0:
        raise SystemExit(f"eval failed rc={p.returncode}: {err}")
    js = json.loads(Path(args.out).read_text(encoding="utf-8"))
    st = js["styles"]["model"]
    summary = {
        "model": args.model,
        "walls": args.walls,
        "total_games": args.walls * 4,
        "seed": args.seed,
        "elapsed_s": round(time.time() - t0, 2),
        "node_rss_peak_mb": round(peak, 1),
        "node_rss_samples": len(samples),
        "model_games": st.get("games"),
        "latency_ms": st.get("decision_latency_ms"),
        "net_per_game": st.get("net_per_game"),
        "win_rate": st.get("win_rate"),
        "deal_in_rate": st.get("deal_in_rate"),
        "checks": js.get("checks"),
        "eval_json": args.out,
    }
    Path(args.out.replace(".json", "_stress.json")).write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
