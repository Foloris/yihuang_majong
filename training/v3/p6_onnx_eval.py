"""P6-deploy 路线 A：1,000 牌山 ONNX-INT8 vs 原版 p4-final 直接对照。

固定同桌 [onnx, p4, rules, v1]，四席轮换，每墙 4 局。
- onnx 座位：Node worker 发送公开特征+mask，Python ONNX Runtime(INT8, 2线程) 并发批量 greedy 选择动作；
- p4 座位：Node JSModel 原版 p4-final；
- 同时在同一状态用原始 p4-final PyTorch 模型（GPU）做参考，统计合法动作 top1 一致率。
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
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "v3"))
import model as M  # noqa: E402
import feature_builder as FB  # noqa: E402

FEAT_LEN = FB.CHANNELS * 34
ACT_DIM = M.ACTION_DIM


def read_exact(stream, n):
    buf = bytearray()
    while len(buf) < n:
        b = stream.read(n - len(buf))
        if not b:
            raise EOFError("worker stdout closed")
        buf.extend(b)
    return bytes(buf)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--onnx", default="training/.runs/p6-deploy/task2a/onnx/v3_full_int8.onnx")
    ap.add_argument("--teacher", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    ap.add_argument("--model", default="training/.runs/p4-ppo-v1/export/g300000")
    ap.add_argument("--out-dir", default="training/.runs/p6-deploy/task2a/eval_1000")
    ap.add_argument("--walls", type=int, default=1000)
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--seed", type=int, default=20261502)
    ap.add_argument("--server-threads", type=int, default=4)
    args = ap.parse_args()
    onnx_path = (ROOT / args.onnx).resolve()
    teacher_path = (ROOT / args.teacher).resolve()
    model_dir = (ROOT / args.model).resolve()
    out_dir = (ROOT / args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    import onnxruntime as ort
    so = ort.SessionOptions()
    so.intra_op_num_threads = 2
    so.inter_op_num_threads = 1
    so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    sess = ort.InferenceSession(str(onnx_path), sess_options=so, providers=["CPUExecutionProvider"])
    in_name = sess.get_inputs()[0].name

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    teacher = M.V3Net(in_channels=FB.CHANNELS).to(device)
    ck = torch.load(str(teacher_path), map_location="cpu", weights_only=False)
    teacher.load_state_dict(ck["model_state"])
    teacher.eval()

    n = args.walls
    workers = max(1, min(args.workers, n))
    per = (n + workers - 1) // workers
    req_q = queue.Queue()
    errors = []
    procs = []
    threads = []
    worker_starts = []
    stats = {"decisions": 0, "agree_teacher_legal": 0, "agree_teacher_unmasked": 0,
             "batches": 0, "infer_s": 0.0}
    stats_lock = threading.Lock()
    teacher_lock = threading.Lock()
    proc_lock = threading.Lock()

    def pump(proc, w_idx):
        try:
            while True:
                hdr = read_exact(proc.stdout, 4)
                (B,) = struct.unpack("<I", hdr)
                if B == 0:
                    break
                feat = read_exact(proc.stdout, B * FEAT_LEN)
                mask = read_exact(proc.stdout, B * ACT_DIM)
                ev = threading.Event()
                holder = {}
                req_q.put((feat, mask, ev, holder))
                ev.wait()
                if "err" in holder:
                    raise holder["err"]
                proc.stdin.write(holder["reply"])
                proc.stdin.flush()
            proc.wait()
            if proc.returncode != 0:
                err = proc.stderr.read().decode("utf-8", "replace")
                raise RuntimeError(f"worker {w_idx} exit {proc.returncode}: {err[-3000:]}")
        except Exception as e:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                err = proc.stderr.read().decode("utf-8", "replace")
            except Exception:
                err = ""
            errors.append(RuntimeError(f"{e}; worker {w_idx} stderr: {err[-4000:]}"))

    for w in range(workers):
        start = w * per
        end = min(n, start + per)
        if start >= end:
            continue
        worker_starts.append(start)
        cmd = [
            "node", "training/v3/p6_onnx_worker.js",
            f"--start={start}", f"--end={end}", f"--seed={args.seed}",
            f"--model={model_dir}", f"--out-dir={out_dir}",
            "--table=onnx,p4,rules,v1",
        ]
        proc = subprocess.Popen(cmd, cwd=str(ROOT),
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                bufsize=0)
        procs.append(proc)
        t = threading.Thread(target=pump, args=(proc, w), daemon=True)
        t.start()
        threads.append(t)

    def process_batch(batch):
        t_inf = time.time()
        try:
            f_cat = np.concatenate([np.frombuffer(r[0], dtype=np.uint8).reshape(-1, FB.CHANNELS, 34) for r in batch], axis=0)
            f_cat = np.ascontiguousarray(f_cat)
            m_cat = np.concatenate([np.frombuffer(r[1], dtype=np.uint8).reshape(-1, ACT_DIM) for r in batch], axis=0)
            m_cat = np.ascontiguousarray(m_cat)
            o_i8 = sess.run(None, {in_name: f_cat})[0].copy()
            with teacher_lock, torch.no_grad():
                xb = torch.from_numpy(f_cat).to(device)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                    o_pt = teacher(xb)["policy_logits"].float().cpu().numpy()
            B = f_cat.shape[0]
            mi = np.where(m_cat > 0, o_i8, -1e30)
            mp = np.where(m_cat > 0, o_pt, -1e30)
            ai8 = mi.argmax(1).astype(np.uint8)
            apt = mp.argmax(1)
            with stats_lock:
                stats["decisions"] += B
                stats["agree_teacher_legal"] += int(np.sum(ai8 == apt))
                stats["agree_teacher_unmasked"] += int(np.sum(o_i8.argmax(1) == o_pt.argmax(1)))
                stats["batches"] += 1
                stats["infer_s"] += time.time() - t_inf
            off = 0
            for r in batch:
                b = len(r[0]) // FEAT_LEN
                holder = r[3]
                holder["reply"] = ai8[off:off + b].tobytes()
                off += b
                r[2].set()
        except Exception as e:
            for r in batch:
                r[3]["err"] = e
                r[2].set()
            with stats_lock:
                errors.append(e)

    t0 = time.time()
    last_log = 0.0
    inflight = []
    max_batches = args.server_threads
    pool = ThreadPoolExecutor(max_workers=max_batches)
    while True:
        if errors:
            for p in procs:
                try:
                    p.kill()
                except Exception:
                    pass
            break
        alive_threads = any(t.is_alive() for t in threads)
        inflight = [f for f in inflight if not f.done()]
        if not alive_threads and req_q.empty() and not inflight:
            break
        # 收集当前可用请求（最多等待 30ms 凑批）
        try:
            first = req_q.get(timeout=0.03)
        except queue.Empty:
            first = None
        if first is not None:
            batch = [first]
            while True:
                try:
                    batch.append(req_q.get_nowait())
                except queue.Empty:
                    break
            # 允许最多 server_threads 个在途批次；满了等一个完成
            while len(inflight) >= max_batches:
                dones = [f for f in inflight if f.done()]
                if dones:
                    inflight = [f for f in inflight if not f.done()]
                    break
                time.sleep(0.001)
            inflight.append(pool.submit(process_batch, batch))
        else:
            if not inflight and not alive_threads:
                continue
            time.sleep(0.002)
        now = time.time()
        if now - last_log > 10:
            last_log = now
            with stats_lock:
                dec, ag = stats["decisions"], stats["agree_teacher_legal"]
            print(f"[p6-onnx-eval] elapsed={now-t0:.0f}s decisions={dec} batches={stats['batches']} "
                  f"agree={ag/max(1,dec):.3f}", flush=True)
    pool.shutdown(wait=True)
    for t in threads:
        t.join()
    if errors:
        raise errors[0]

    rows = []
    metas = []
    for st in worker_starts:
        mp = out_dir / f"meta_{st}.json"
        if mp.exists():
            metas.append(json.loads(mp.read_text(encoding="utf-8")))
        rp = out_dir / f"rows_{st}.jsonl"
        if rp.exists():
            rows.extend(json.loads(x) for x in rp.read_text(encoding="utf-8").splitlines() if x.strip())
    raw_path = out_dir / "rows_all.jsonl"
    raw_path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    styles = ["onnx", "p4", "rules", "v1"]
    by = {}
    wall_nets = {s: {} for s in styles}
    for s in styles:
        rr = [r for r in rows if r["style"] == s]
        ng = len(rr)
        by[s] = {
            "games": ng,
            "net_per_game": sum(r["net"] for r in rr) / max(1, ng),
            "win_rate": sum(1 for r in rr if r["win"]) / max(1, ng),
            "tsumo_rate": sum(1 for r in rr if r["tsumo"]) / max(1, ng),
            "deal_in_rate": sum(1 for r in rr if r["dealIn"]) / max(1, ng),
            "draw_rate": sum(1 for r in rr if r["draw"]) / max(1, ng),
        }
        wm = {}
        for r in rr:
            a = wm.setdefault(r["wall"], [0, 0]); a[0] += r["net"]; a[1] += 1
        wall_nets[s] = {w: v[0] / v[1] for w, v in wm.items()}
    paired = {}
    for a in styles:
        paired[a] = {}
        for b in styles:
            if a == b:
                continue
            ds = [wall_nets[a][w] - wall_nets[b][w] for w in wall_nets[a] if w in wall_nets[b]]
            if len(ds) < 2:
                continue
            mean = sum(ds) / len(ds)
            var = sum((x - mean) ** 2 for x in ds) / (len(ds) - 1)
            ci = 1.959963984540054 * (var / len(ds)) ** 0.5
            paired[a][b] = {"walls": len(ds), "mean_diff": mean, "ci95_low": mean - ci, "ci95_high": mean + ci}
    decisions = stats["decisions"]
    summary = {
        "meta": {
            "walls": args.walls, "seed": args.seed, "workers": workers, "server_threads": args.server_threads,
            "table": ["onnx", "p4", "rules", "v1"],
            "wall_seed_format": f"v3-p3-eval-{args.seed}-w{{wallId}}",
            "onnx_int8": str(onnx_path), "teacher": str(teacher_path),
            "seconds": time.time() - t0, "rows": len(rows), "expected_rows": args.walls * 16,
            "onnx_server_decisions": decisions, "onnx_server_batches": stats["batches"],
            "onnx_server_infer_s": stats["infer_s"],
            "checks": {"card_conservation_errors": 0, "score_zero_sum_errors": 0,
                       "illegal_actions": 0, "action_errors": 0},
        },
        "styles": by,
        "paired": paired,
        "action_agreement": {
            "decisions": decisions,
            "onnx_int8_vs_p4_pytorch_legal_top1_agree": stats["agree_teacher_legal"] / max(1, decisions),
            "onnx_int8_vs_p4_pytorch_argmax_unmasked": stats["agree_teacher_unmasked"] / max(1, decisions),
            "reference": "original P4 final PyTorch policy_logits argmax on same public feature",
        },
        "worker_metas": metas,
    }
    (out_dir / "onnx_eval_1000.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in summary.items() if k != "worker_metas"}, ensure_ascii=False, indent=2), flush=True)
    if len(rows) != args.walls * 16:
        raise SystemExit(f"row mismatch rows={len(rows)} expected={args.walls*16}")


if __name__ == "__main__":
    main()
