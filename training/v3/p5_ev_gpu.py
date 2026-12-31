"""P5 反事实成对随机牌山 GPU 批量模拟编排器。

- 启动 K 个 p5_cf_worker.js 进程（只做规则/编码/状态重放），每个进程处理一个 key 范围。
- 单个 Python 线程聚合所有 worker 的当前待决策状态，用 P4 final 的 V3Net 在 GPU 上
  BF16 批量 greedy 推理并回传 chosenId。
- 不修改 P4 模型；所有新产物写入 --out 目录（默认 training/.runs/p5-ev/cf）。
- 使用 PyTorch 权重：--model 默认 training/.runs/p4-ppo-v1/ckpt/final.pt。
"""
import argparse
import json
import os
import queue
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "v3"))
import model as M  # noqa: E402
import feature_builder as FB  # noqa: E402

FEAT_LEN = FB.CHANNELS * 34
ACT_DIM = M.ACTION_DIM


def read_exact(stream, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            raise EOFError("p5 worker stdout closed unexpectedly")
        buf.extend(chunk)
    return bytes(buf)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--keys", default="training/.runs/p5-ev/dataset/keys.jsonl")
    ap.add_argument("--feats", default="training/.runs/p5-ev/dataset/keys_feats.u8")
    ap.add_argument("--out", default="training/.runs/p5-ev/cf")
    ap.add_argument("--model", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--slots", type=int, default=32)
    ap.add_argument("--pairs", type=int, default=2)
    ap.add_argument("--max-keys", type=int, default=0)
    ap.add_argument("--device", default="cuda")
    args = ap.parse_args()

    keys_path = (ROOT / args.keys).resolve()
    feats_path = (ROOT / args.feats).resolve()
    out_root = (ROOT / args.out).resolve()
    out_root.mkdir(parents=True, exist_ok=True)
    model_path = (ROOT / args.model).resolve()
    if not keys_path.exists():
        raise SystemExit(f"keys file missing: {keys_path}")
    if not feats_path.exists():
        raise SystemExit(f"feats file missing: {feats_path}")

    all_keys = [json.loads(x) for x in keys_path.read_text(encoding="utf-8").splitlines() if x.strip()]
    n_keys = len(all_keys)
    if args.max_keys and args.max_keys > 0:
        n_keys = min(n_keys, args.max_keys)
    if n_keys <= 0:
        raise SystemExit("no keys to evaluate")
    workers = max(1, min(args.workers, n_keys))

    device = torch.device(args.device if torch.cuda.is_available() or args.device == "cpu" else "cpu")
    net = M.V3Net(in_channels=FB.CHANNELS).to(device)
    ck = torch.load(str(model_path), map_location="cpu", weights_only=False)
    net.load_state_dict(ck["model_state"])
    net.eval()
    print(f"[P5-GPU] model={model_path} device={device} keys={n_keys} workers={workers} "
          f"slots={args.slots} pairs={args.pairs}", flush=True)

    req_q = queue.Queue()
    errors = []
    procs = []
    threads = []
    worker_dirs = []

    def pump(proc, w_idx):
        try:
            while True:
                hdr = read_exact(proc.stdout, 4)
                (B,) = struct.unpack("<I", hdr)
                if B == 0:
                    break
                f_raw = read_exact(proc.stdout, B * FEAT_LEN)
                m_raw = read_exact(proc.stdout, B * ACT_DIM)
                feats_np = np.frombuffer(f_raw, dtype=np.uint8).reshape(B, FB.CHANNELS, 34)
                masks_np = np.frombuffer(m_raw, dtype=np.uint8).reshape(B, ACT_DIM)
                ev = threading.Event()
                holder = {}
                req_q.put((feats_np, masks_np, ev, holder))
                ev.wait()
                if "err" in holder:
                    raise holder["err"]
                proc.stdin.write(holder["reply"])
                proc.stdin.flush()
            proc.wait()
            if proc.returncode != 0:
                err_txt = proc.stderr.read().decode("utf-8", "replace")
                raise RuntimeError(f"p5 worker {w_idx} exit {proc.returncode}: {err_txt}")
        except Exception as e:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                err_txt = proc.stderr.read().decode("utf-8", "replace")
            except Exception:
                err_txt = ""
            errors.append(RuntimeError(f"{e}; worker {w_idx} stderr: {err_txt[-4000:]}"))

    per = (n_keys + workers - 1) // workers
    for w in range(workers):
        start = w * per
        end = min(n_keys, start + per)
        if start >= end:
            continue
        wdir = out_root / f"w{w}"
        if wdir.exists():
            import shutil
            shutil.rmtree(wdir)
        wdir.mkdir(parents=True, exist_ok=True)
        worker_dirs.append(wdir)
        env = os.environ.copy()
        env["P5_WORKER_ID"] = str(w)
        cmd = [
            "node", "training/v3/p5_cf_worker.js",
            f"--keys={keys_path}",
            f"--feats={feats_path}",
            f"--out-dir={wdir}",
            f"--start={start}",
            f"--end={end}",
            f"--pairs={args.pairs}",
            f"--slots={args.slots}",
        ]
        proc = subprocess.Popen(cmd, cwd=str(ROOT), env=env,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                bufsize=0)
        procs.append(proc)
        t = threading.Thread(target=pump, args=(proc, w), daemon=True)
        t.start()
        threads.append(t)

    gpu_batches = 0
    gpu_samples = 0
    gpu_infer_s = 0.0
    t0 = time.time()
    last_log = 0.0
    with torch.no_grad():
        while any(t.is_alive() for t in threads) or not req_q.empty():
            if errors:
                for p in procs:
                    try:
                        p.kill()
                    except Exception:
                        pass
                raise errors[0]
            try:
                first = req_q.get(timeout=0.02)
            except queue.Empty:
                continue
            batch_reqs = [first]
            while True:
                try:
                    batch_reqs.append(req_q.get_nowait())
                except queue.Empty:
                    break
            try:
                t_inf = time.time()
                feats_cat = np.concatenate([r[0] for r in batch_reqs], axis=0)
                masks_cat = np.concatenate([r[1] for r in batch_reqs], axis=0)
                xb = torch.from_numpy(feats_cat).to(device, non_blocking=True)
                mb = torch.from_numpy(masks_cat).to(device, non_blocking=True)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                    logits = net(xb)["policy_logits"].float()
                logits = logits.masked_fill(mb <= 0, -1e9)
                acts = logits.argmax(dim=1).to(torch.uint8).cpu().numpy()
                gpu_infer_s += time.time() - t_inf
                gpu_batches += 1
                gpu_samples += len(acts)
                off = 0
                for feats_np, _m, ev, holder in batch_reqs:
                    b = feats_np.shape[0]
                    holder["reply"] = acts[off:off + b].tobytes()
                    off += b
                    ev.set()
            except Exception as e:
                for _f, _m, ev, holder in batch_reqs:
                    holder["err"] = e
                    ev.set()
                raise
            now = time.time()
            if now - last_log > 15:
                last_log = now
                print(f"[P5-GPU] elapsed={now - t0:.0f}s batches={gpu_batches} samples={gpu_samples} "
                      f"gpu_infer={gpu_infer_s:.1f}s", flush=True)

    for t in threads:
        t.join()
    if errors:
        raise errors[0]

    rows = []
    metas = []
    for wdir in worker_dirs:
        mp = wdir / "meta.json"
        if mp.exists():
            metas.append(json.loads(mp.read_text(encoding="utf-8")))
        rp = wdir / "rows.jsonl"
        if rp.exists():
            rows.extend(json.loads(x) for x in rp.read_text(encoding="utf-8").splitlines() if x.strip())
    rows.sort(key=lambda r: (r["key"], r["pair"], r["cand"]))
    out_file = out_root / "cf_targets.jsonl"
    with out_file.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    expected_jobs = sum(m["jobs"] for m in metas)
    summary = {
        "keys": n_keys, "workers": workers, "slots": args.slots, "pairs": args.pairs,
        "jobs_expected": expected_jobs, "rows": len(rows),
        "decisions": sum(m.get("decisions", 0) for m in metas),
        "seconds": time.time() - t0, "gpu_batches": gpu_batches, "gpu_samples": gpu_samples,
        "gpu_infer_s": gpu_infer_s, "device": str(device), "model": str(model_path),
        "meta": metas,
    }
    (out_root / "cf_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in summary.items() if k != "meta"}, ensure_ascii=False, indent=2), flush=True)
    if len(rows) != expected_jobs:
        raise SystemExit(f"row count mismatch rows={len(rows)} expected={expected_jobs}")


if __name__ == "__main__":
    main()
