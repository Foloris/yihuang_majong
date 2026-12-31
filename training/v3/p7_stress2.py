"""P7 上线前 400 局连续压测（修复 checks 读取 meta.checks，并增加 RSS 泄漏趋势采样）。"""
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
        ps = ctypes.windll.psapi
        ps.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
        ps.GetProcessMemoryInfo.restype = wintypes.BOOL
        pmc = PMC(); pmc.cb = ctypes.sizeof(pmc)
        ok = ps.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb)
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
    ap.add_argument("--seed", type=int, default=20261503)
    ap.add_argument("--out-dir", default="training/.runs/p6-deploy/task3")
    ap.add_argument("--name", default="stress_p4")
    args = ap.parse_args()
    out_dir = Path(args.out_dir); out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{args.name}.json"
    raw = out_dir / f"{args.name}_raw.jsonl.gz"
    cmd = [
        "node", "training/v3/eval_p3.js",
        f"--model={args.model}", f"--walls={args.walls}", f"--workers={args.workers}",
        f"--seed={args.seed}", f"--out={out}", f"--raw-out={raw}",
    ]
    t0 = time.time()
    p = subprocess.Popen(cmd, cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    peak = 0.0
    samples = []
    while p.poll() is None:
        m = proc_mem_mb(p.pid)
        if m is not None:
            samples.append(m); peak = max(peak, m)
        time.sleep(0.1)
    err = p.stderr.read().decode("utf-8", "replace") if p.stderr else ""
    if p.returncode != 0:
        raise SystemExit(f"eval failed rc={p.returncode}: {err}")
    js = json.loads(out.read_text(encoding="utf-8"))
    st = js["styles"]["model"]
    half = len(samples) // 2
    def avg(a): return round(sum(a) / max(1, len(a)), 1)
    summary = {
        "model": args.model, "walls": args.walls, "total_games": args.walls * 4, "seed": args.seed,
        "elapsed_s": round(time.time() - t0, 2),
        "runtime_seconds": js.get("meta", {}).get("seconds"),
        "node_rss_samples": len(samples),
        "node_rss_min_mb": round(min(samples), 1) if samples else None,
        "node_rss_mean_mb": avg(samples),
        "node_rss_peak_mb": round(peak, 1) if samples else None,
        "node_rss_first10_avg_mb": avg(samples[:min(10, len(samples))]),
        "node_rss_first_half_avg_mb": avg(samples[:half]),
        "node_rss_second_half_avg_mb": avg(samples[half:]),
        "node_rss_last10_avg_mb": avg(samples[-min(10, len(samples)):]),
        "model_games": st.get("games"),
        "latency_ms": st.get("decision_latency_ms"),
        "net_per_game": st.get("net_per_game"),
        "win_rate": st.get("win_rate"),
        "deal_in_rate": st.get("deal_in_rate"),
        "checks": js.get("meta", {}).get("checks"),
        "eval_json": str(out), "raw": str(raw),
        "notes": "Node eval_p3 使用 worker_threads 同进程，RSS 覆盖全部 worker；连续 400 局无非法动作/守恒错误否则 eval 直接抛错。",
    }
    sp = out_dir / f"{args.name}_stress.json"
    sp.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
