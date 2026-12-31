#!/usr/bin/env python3
"""P8 高危防守精修：在 P4 final 基础上加入立即放铳风险辅助损失（奖励仍为 delta/6）。

安全标签由 Node 训练环境用真实对手暗手计算（只作监督目标，不进模型输入）：
  danger_pts[t] = 若当前打出牌种 t，会被对手荣和的合计支付分（unitPoints）。
  danger_cnt[t] = 会被荣和的对手家数。
策略损失 = PPO(delta/6) + danger_weight * E_policy[危险成本]；模型输入仍严格为公开特征。
"""

import argparse
import gc
import json
import os
import queue
import random
import shutil
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "v3"))
import model as M  # noqa: E402
import feature_builder as FB  # noqa: E402

FEAT_LEN = FB.CHANNELS * 34
ACT_DIM = M.ACTION_DIM
HARD_GAME_CAP = 300000
RAM_REDUCE_THRESHOLD_GB = 12.5


def read_exact(stream, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            raise EOFError("worker stdout closed unexpectedly")
        buf.extend(chunk)
    return bytes(buf)


def masked_logp_entropy(logits, masks, actions):
    masked = logits.float().masked_fill(masks <= 0, -1e9)
    logp_all = F.log_softmax(masked, dim=-1)
    p_all = logp_all.exp() * masks.float()
    logp = logp_all.gather(1, actions.unsqueeze(1)).squeeze(1)
    entropy = -(p_all * logp_all.masked_fill(masks <= 0, 0.0)).sum(dim=-1)
    return logp, entropy


def current_ram_used_gb() -> float:
    """当前系统已用物理内存（GB）；优先 psutil，Windows 回退 ctypes，Linux 回退 /proc。"""
    try:
        import psutil
        vm = psutil.virtual_memory()
        return (vm.total - vm.available) / (1024 ** 3)
    except Exception:
        pass
    try:
        if os.name == "nt":
            import ctypes
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            st = MEMORYSTATUSEX()
            st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
                return (st.ullTotalPhys - st.ullAvailPhys) / (1024 ** 3)
        else:
            total = avail = 0
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("MemTotal:"):
                        total = int(line.split()[1])
                    elif line.startswith("MemAvailable:"):
                        avail = int(line.split()[1])
            if total:
                return (total - avail) / (1024 ** 2)
    except Exception:
        pass
    return 0.0


def atomic_torch_save(obj, path: Path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    torch.save(obj, tmp)
    os.replace(tmp, path)


def atomic_write_text(path: Path, text: str):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def atomic_export(net, run_dir: Path, name: str, extra: dict):
    export_root = run_dir / "export"
    export_root.mkdir(parents=True, exist_ok=True)
    tmp = export_root / (name + ".tmp")
    final = export_root / name
    if tmp.exists():
        shutil.rmtree(tmp)
    M.export_weights_for_js(net, str(tmp), extra=extra)
    if final.exists():
        shutil.rmtree(final)
    os.replace(str(tmp), str(final))


def capture_rng_state() -> dict:
    st = {
        "python": random.getstate(),
        "numpy": np.random.get_state(),
        "torch": torch.get_rng_state(),
    }
    if torch.cuda.is_available():
        st["cuda"] = [x.cpu() for x in torch.cuda.get_rng_state_all()]
    return st


def restore_rng_state(st: dict):
    if not st:
        return
    try:
        if st.get("python") is not None:
            random.setstate(st["python"])
        if st.get("numpy") is not None:
            ns = st["numpy"]
            np.random.set_state((ns[0], np.asarray(ns[1], dtype=np.uint32), int(ns[2]), int(ns[3]), float(ns[4])))
        if st.get("torch") is not None:
            t = st["torch"]
            torch.set_rng_state(t.cpu() if torch.is_tensor(t) else t)
        if torch.cuda.is_available() and st.get("cuda"):
            torch.cuda.set_rng_state_all([x.cpu() if torch.is_tensor(x) else x for x in st["cuda"]])
    except Exception as e:
        print(f"[P4-GPU][WARN] restore_rng_state partial failure: {e}", flush=True)


def gpu_rollout_round(net, device, out_root: Path, games: int, node_workers: int, slots: int, seed: str, temp: float):
    out_root.mkdir(parents=True, exist_ok=True)
    per = (games + node_workers - 1) // node_workers
    procs = []
    req_q = queue.Queue()
    errors = []

    def worker_pump(proc, w_idx):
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
                stderr_txt = proc.stderr.read().decode("utf-8", "replace")
                raise RuntimeError(f"worker {w_idx} exit {proc.returncode}: {stderr_txt}")
        except Exception as e:
            errors.append(e)

    threads = []
    worker_dirs = []
    for w in range(node_workers):
        start = w * per
        cnt = min(per, games - start)
        if cnt <= 0:
            break
        wdir = out_root / f"w{w}"
        worker_dirs.append(wdir)
        cmd = [
            "node", "training/v3/p8_defense_rollout.js",
            f"--out-dir={wdir}",
            f"--games={cnt}",
            f"--slots={min(slots, cnt)}",
            f"--seed={seed}",
            f"--start={start}",
        ]
        proc = subprocess.Popen(
            cmd, cwd=str(ROOT),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            bufsize=0,
        )
        procs.append(proc)
        t = threading.Thread(target=worker_pump, args=(proc, w), daemon=True)
        t.start()
        threads.append(t)

    # Single GPU batch inference loop serving all Node workers
    gpu_batches = 0
    gpu_samples = 0
    gpu_infer_s = 0.0
    net.eval()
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
                t0 = time.time()
                feats_cat = np.concatenate([r[0] for r in batch_reqs], axis=0)
                masks_cat = np.concatenate([r[1] for r in batch_reqs], axis=0)
                xb = torch.from_numpy(feats_cat).to(device, non_blocking=True)
                mb = torch.from_numpy(masks_cat).to(device, non_blocking=True)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                    logits = net(xb)["policy_logits"]
                masked = (logits.float() / temp).masked_fill(mb <= 0, -1e9)
                logp_all = F.log_softmax(masked, dim=-1)
                probs = logp_all.exp() * mb.float()
                probs = probs / probs.sum(dim=-1, keepdim=True).clamp_min(1e-12)
                acts = torch.multinomial(probs, num_samples=1).squeeze(1)
                logps = logp_all.gather(1, acts.unsqueeze(1)).squeeze(1)
                acts_np = acts.to(torch.uint8).cpu().numpy()
                logps_np = logps.float().cpu().numpy()
                gpu_infer_s += time.time() - t0
                gpu_batches += 1
                gpu_samples += len(acts_np)

                off = 0
                for feats_np, _m, ev, holder in batch_reqs:
                    b = feats_np.shape[0]
                    holder["reply"] = acts_np[off:off + b].tobytes() + logps_np[off:off + b].tobytes()
                    off += b
                    ev.set()
            except Exception as e:
                for _f, _m, ev, holder in batch_reqs:
                    holder["err"] = e
                    ev.set()
                raise

    for t in threads:
        t.join()
    if errors:
        raise errors[0]

    # Merge worker shards
    feats_list, masks_list, acts_list, logp_list, ret_list = [], [], [], [], []
    danger_pts_list, danger_cnt_list = [], []
    total_games = model_seats = wins = deal_ins = draws = 0
    sum_net = 0.0
    lineup_counts = {"selfplay": 0, "v2": 0, "style": 0}
    for wdir in worker_dirs:
        meta = json.loads((wdir / "meta.json").read_text(encoding="utf-8"))
        n = meta["samples"]
        total_games += meta["games"]
        model_seats += meta["model_seats"]
        sum_net += meta["sum_net"]
        wins += meta["wins"]
        deal_ins += meta["deal_ins"]
        draws += meta["draws"]
        for k, v in (meta.get("lineup_counts") or {}).items():
            if k in lineup_counts:
                lineup_counts[k] += v
        if n > 0:
            feats_list.append(np.fromfile(wdir / "feats.u8", dtype=np.uint8).reshape(n, FB.CHANNELS, 34))
            masks_list.append(np.fromfile(wdir / "masks.u8", dtype=np.uint8).reshape(n, ACT_DIM))
            acts_list.append(np.fromfile(wdir / "actions.u8", dtype=np.uint8))
            logp_list.append(np.fromfile(wdir / "old_logp.f32", dtype=np.float32))
            ret_list.append(np.fromfile(wdir / "returns.f32", dtype=np.float32))
            danger_pts_list.append(np.fromfile(wdir / "danger_pts.f32", dtype=np.float32).reshape(n, 34))
            danger_cnt_list.append(np.fromfile(wdir / "danger_cnt.f32", dtype=np.float32).reshape(n, 34))

    return {
        "games": total_games,
        "samples": int(sum(x.shape[0] for x in acts_list)),
        "avg_net": sum_net / max(1, model_seats),
        "win_rate": wins / max(1, model_seats),
        "deal_in_rate": deal_ins / max(1, model_seats),
        "draw_rate": draws / max(1, model_seats),
        "model_seats": model_seats,
        "lineup_counts": lineup_counts,
        "gpu_batches": gpu_batches,
        "gpu_infer_s": gpu_infer_s,
        "feats": np.concatenate(feats_list, axis=0),
        "masks": np.concatenate(masks_list, axis=0),
        "actions": np.concatenate(acts_list, axis=0).astype(np.int64),
        "old_logp": np.concatenate(logp_list, axis=0),
        "returns": np.concatenate(ret_list, axis=0),
        "danger_pts": np.concatenate(danger_pts_list, axis=0),
        "danger_cnt": np.concatenate(danger_cnt_list, axis=0),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--init", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    ap.add_argument("--resume", nargs="?", const="auto", default=None)
    ap.add_argument("--run-dir", default="training/.runs/p6-deploy/defense/run1")
    ap.add_argument("--iters", type=int, default=24)
    ap.add_argument("--games", type=int, default=2000)
    ap.add_argument("--node-workers", type=int, default=12)
    ap.add_argument("--slots", type=int, default=64)
    ap.add_argument("--ppo-epochs", type=int, default=2)
    ap.add_argument("--batch-size", type=int, default=512)
    ap.add_argument("--lr", type=float, default=3e-6)
    ap.add_argument("--clip-eps", type=float, default=0.2)
    ap.add_argument("--vf-coef", type=float, default=0.5)
    ap.add_argument("--ent-coef", type=float, default=0.001)
    ap.add_argument("--temp", type=float, default=1.0)
    ap.add_argument("--seed", type=int, default=20261600)
    ap.add_argument("--danger-weight", type=float, default=0.08)
    ap.add_argument("--danger-points-coef", type=float, default=1.0)
    ap.add_argument("--danger-count-coef", type=float, default=0.5)
    ap.add_argument("--danger-cost-cap", type=float, default=3.0)
    ap.add_argument("--snapshot-every", type=int, default=4)
    args = ap.parse_args()

    if args.temp <= 0:
        raise SystemExit("--temp must be positive")
    if args.iters <= 0 or args.games <= 0:
        raise SystemExit("--iters and --games must be positive")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    run_dir = (ROOT / args.run_dir).resolve()
    run_dir.mkdir(parents=True, exist_ok=True)
    ckpt_dir = run_dir / "ckpt"
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    roll_dir = run_dir / "rollout"

    random.seed(args.seed)
    np.random.seed(args.seed % (2 ** 32))
    torch.manual_seed(args.seed)
    if device.type == "cuda":
        torch.cuda.manual_seed_all(args.seed)

    net = M.V3Net(in_channels=FB.CHANNELS).to(device)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-5)
    completed_iters = 0
    total_games = 0
    history = []
    resume_info = None

    if args.resume is not None:
        if args.resume in ("auto", ""):
            resume_path = ckpt_dir / "resume.pt"
        else:
            rp = Path(args.resume)
            resume_path = rp if rp.is_absolute() else (ROOT / rp).resolve()
        if not resume_path.exists():
            raise SystemExit(f"--resume snapshot not found: {resume_path}")
        ck = torch.load(str(resume_path), map_location="cpu", weights_only=False)
        net.load_state_dict(ck["model_state"])
        opt.load_state_dict(ck["optimizer_state"])
        for pg in opt.param_groups:
            pg["lr"] = args.lr
        completed_iters = int(ck.get("iter", 0))
        total_games = int(ck.get("total_games", 0))
        history = list(ck.get("history", []))
        restore_rng_state(ck.get("rng_state", {}))
        resume_info = {
            "resumed_from": str(resume_path),
            "start_iter": completed_iters,
            "start_total_games": total_games,
            "restored_optimizer": True,
            "restored_rng": bool(ck.get("rng_state")),
            "lr_override": args.lr,
            "ent_coef": args.ent_coef,
            "temp": args.temp,
        }
        print(f"[P4-GPU] RESUMED from {resume_path} iter={completed_iters} total_games={total_games} "
              f"history={len(history)} lr={args.lr} ent={args.ent_coef} temp={args.temp}", flush=True)
    else:
        ck = torch.load(str((ROOT / args.init).resolve()), map_location="cpu", weights_only=False)
        net.load_state_dict(ck["model_state"])
        print(f"[P4-GPU] INIT from {args.init}", flush=True)
    net.eval()

    config_rec = {
        "args": vars(args),
        "resume_info": resume_info,
        "started_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "device": str(device),
        "hard_game_cap": HARD_GAME_CAP,
    }
    atomic_write_text(run_dir / "config.json", json.dumps(config_rec, ensure_ascii=False, indent=2))

    ram_baseline_gb = current_ram_used_gb()
    # 机器本身有其他应用占用时，以“基线+1.2GB”与 13GB 的较大值作为下调触发线，避免单次波动误伤 12 workers
    ram_reduce_limit_gb = max(RAM_REDUCE_THRESHOLD_GB, ram_baseline_gb + 1.2)
    print(f"[P4-GPU] device={device}, run_dir={run_dir}, iters_to_run={args.iters}, games/iter={args.games}, "
          f"node_workers={args.node_workers}, slots={args.slots}, lr={args.lr}, ent={args.ent_coef}, temp={args.temp}",
          flush=True)
    print(f"[P4-GPU] ram_baseline={ram_baseline_gb:.2f}GB, reduce_if_used>{ram_reduce_limit_gb:.2f}GB", flush=True)

    kl_streak = 0
    ent_streak = 0
    max_peak_mem_mb = 0.0
    run_t0 = time.time()

    for local_i in range(args.iters):
        if total_games >= HARD_GAME_CAP:
            print(f"[P4-GPU] hard cap reached: total_games={total_games}; stopping", flush=True)
            break
        if total_games + args.games > HARD_GAME_CAP:
            raise SystemExit(
                f"refusing to exceed hard cap {HARD_GAME_CAP}: total_games={total_games}, games={args.games}")
        if completed_iters >= 300:
            raise SystemExit("refusing to run beyond 300 iterations (safety guard)")

        it = completed_iters + 1

        # 内存逼近 13GB（或高于启动基线 0.75GB）时自动下调 node_workers（每轮启动前检查）
        workers_use = args.node_workers
        ram_before = current_ram_used_gb()
        if ram_before > ram_reduce_limit_gb and workers_use > 2:
            excess = ram_before - ram_reduce_limit_gb
            drop = min(8, max(2, 2 + int(excess * 2)))
            workers_use = max(2, args.node_workers - drop)
        if workers_use != args.node_workers:
            print(f"[P4-GPU][MEM] ram_used={ram_before:.2f}GB > {ram_reduce_limit_gb:.2f}GB, "
                  f"node_workers {args.node_workers}->{workers_use}", flush=True)

        lr_iter = float(opt.param_groups[0]["lr"])
        ent_iter = float(args.ent_coef)
        if device.type == "cuda":
            torch.cuda.reset_peak_memory_stats()

        t_roll = time.time()
        data = gpu_rollout_round(
            net, device, roll_dir, args.games, workers_use, args.slots,
            seed=f"{args.seed}_it{it}", temp=args.temp,
        )
        roll_s = time.time() - t_roll

        N = data["samples"]
        feats = torch.from_numpy(data["feats"])
        masks = torch.from_numpy(data["masks"])
        actions = torch.from_numpy(data["actions"])
        old_logp = torch.from_numpy(data["old_logp"])
        returns = torch.from_numpy(data["returns"])
        danger_cost = (data["danger_pts"] / 6.0 * args.danger_points_coef +
                       data["danger_cnt"] * args.danger_count_coef).astype(np.float32)
        danger_cost = np.clip(danger_cost, 0.0, args.danger_cost_cap)
        danger_cost_t = torch.from_numpy(danger_cost)
        danger_state_frac = float((danger_cost.max(axis=1) > 0).mean())
        danger_tile_frac = float((danger_cost > 0).mean())
        danger_nonzero_mean = float(danger_cost[danger_cost > 0].mean()) if (danger_cost > 0).any() else 0.0

        t_tr = time.time()
        old_vals = torch.empty(N, dtype=torch.float32)
        with torch.no_grad():
            for i in range(0, N, args.batch_size * 2):
                xb = feats[i:i + args.batch_size * 2].to(device, non_blocking=True)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                    out = net(xb)
                old_vals[i:i + args.batch_size * 2] = out["value"].float().cpu()

        adv = returns - old_vals
        adv = (adv - adv.mean()) / adv.std().clamp_min(1e-6)

        pg_sum = vf_sum = ent_sum = kl_sum = clip_sum = safety_sum = 0.0
        steps = 0
        for _ep in range(args.ppo_epochs):
            perm = torch.randperm(N)
            for i in range(0, N, args.batch_size):
                idx = perm[i:i + args.batch_size]
                if len(idx) < 32:
                    continue
                xb = feats[idx].to(device, non_blocking=True)
                mb = masks[idx].to(device, non_blocking=True)
                ab = actions[idx].to(device, non_blocking=True)
                olp = old_logp[idx].to(device, non_blocking=True)
                rb = returns[idx].to(device, non_blocking=True)
                adb = adv[idx].to(device, non_blocking=True)
                dcb = danger_cost_t[idx].to(device, non_blocking=True)

                opt.zero_grad(set_to_none=True)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                    out = net(xb)
                # 采样与更新使用同一温度 temp（temp=1 时与原始 logits 完全一致）
                new_logp, ent = masked_logp_entropy(out["policy_logits"] / args.temp, mb, ab)
                log_ratio = (new_logp - olp).clamp(-10, 10)
                ratio = log_ratio.exp()
                surr1 = ratio * adb
                surr2 = ratio.clamp(1.0 - args.clip_eps, 1.0 + args.clip_eps) * adb
                pg_loss = -torch.min(surr1, surr2).mean()
                vf_loss = F.smooth_l1_loss(out["value"].float(), rb)
                ent_mean = ent.mean()
                # 防守辅助损失：当前策略下，被立即放铳牌种的概率 × 失分风险
                masked_logits = out["policy_logits"].float().masked_fill(mb <= 0, -1e9) / args.temp
                prob = F.softmax(masked_logits, dim=-1)
                safety_loss = (prob[:, :34] * dcb).sum(dim=-1).mean()
                loss = pg_loss + args.vf_coef * vf_loss - args.ent_coef * ent_mean + args.danger_weight * safety_loss

                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(), 0.5)
                opt.step()
                net.eval()  # 每次更新后保持 eval，BN running stats 不变

                with torch.no_grad():
                    # 非负 KL 估计：E[(r-1) - log r]
                    approx_kl = ((ratio - 1.0) - log_ratio).mean().item()
                    clip_frac = ((ratio - 1.0).abs() > args.clip_eps).float().mean().item()
                pg_sum += pg_loss.item()
                vf_sum += vf_loss.item()
                ent_sum += ent_mean.item()
                safety_sum += safety_loss.item()
                kl_sum += approx_kl
                clip_sum += clip_frac
                steps += 1

        train_s = time.time() - t_tr
        peak_mem = round(torch.cuda.max_memory_allocated() / 1048576, 1) if device.type == "cuda" else 0.0
        max_peak_mem_mb = max(max_peak_mem_mb, peak_mem)

        completed_iters = it
        total_games += args.games
        rec = {
            "iter": completed_iters,
            "total_games": total_games,
            "games": data["games"],
            "samples": N,
            "avg_net": round(data["avg_net"], 4),
            "win_rate": round(data["win_rate"], 4),
            "deal_in_rate": round(data["deal_in_rate"], 4),
            "draw_rate": round(data["draw_rate"], 4),
            "model_seats": data["model_seats"],
            "lineup_counts": data["lineup_counts"],
            "pg_loss": round(pg_sum / max(1, steps), 4),
            "vf_loss": round(vf_sum / max(1, steps), 4),
            "safety_loss": round(safety_sum / max(1, steps), 5),
            "danger_state_frac": round(danger_state_frac, 4),
            "danger_tile_frac": round(danger_tile_frac, 5),
            "danger_nonzero_mean": round(danger_nonzero_mean, 4),
            "entropy": round(ent_sum / max(1, steps), 4),
            "approx_kl": round(kl_sum / max(1, steps), 5),
            "clip_frac": round(clip_sum / max(1, steps), 4),
            "lr": lr_iter,
            "ent_coef": ent_iter,
            "temp": args.temp,
            "node_workers": workers_use,
            "ram_used_gb": round(ram_before, 2),
            "rollout_s": round(roll_s, 1),
            "gpu_infer_s": round(data["gpu_infer_s"], 1),
            "gpu_batches": data["gpu_batches"],
            "train_s": round(train_s, 1),
            "peak_mem_mb": peak_mem,
            "elapsed_s": round(time.time() - run_t0, 1),
        }

        # 自动超参保护（按任务要求）
        if rec["approx_kl"] > 0.015:
            kl_streak += 1
        else:
            kl_streak = 0
        if rec["entropy"] < 0.25:
            ent_streak += 1
        else:
            ent_streak = 0
        adjusted = []
        if kl_streak >= 3 and args.lr > 1.0000001e-5:
            args.lr = 1e-5
            for pg in opt.param_groups:
                pg["lr"] = args.lr
            kl_streak = 0
            adjusted.append("lr->1e-5")
        if ent_streak >= 3 and args.ent_coef < 0.01:
            args.ent_coef = 0.01
            ent_streak = 0
            adjusted.append("ent_coef->0.01")
        rec["auto_adjust"] = adjusted
        history.append(rec)
        print(json.dumps(rec, ensure_ascii=False), flush=True)

        payload = {
            "format_version": 2,
            "stage": "p4-ppo-v1",
            "model_state": net.state_dict(),
            "optimizer_state": opt.state_dict(),
            "iter": completed_iters,
            "total_games": total_games,
            "history": history,
            "rng_state": capture_rng_state(),
            "args": vars(args),
            "saved_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        }
        atomic_torch_save(payload, ckpt_dir / "resume.pt")
        atomic_write_text(run_dir / "summary.json", json.dumps(history, ensure_ascii=False, indent=2))

        if completed_iters % args.snapshot_every == 0:
            atomic_torch_save(payload, ckpt_dir / f"snapshot_g{total_games}.pt")
            atomic_export(net, run_dir, f"g{total_games}", extra={
                "stage": "p8-defense",
                "iter": completed_iters,
                "total_games": total_games,
                "lr": args.lr,
                "temp": args.temp,
            })
            print(f"[P4-GPU] snapshot saved: ckpt/snapshot_g{total_games}.pt + export/g{total_games}", flush=True)

        # 释放本轮大数组，避免下一轮内存检查与峰值叠加
        del data, feats, masks, actions, old_logp, returns, old_vals, adv, danger_cost_t
        gc.collect()
        if device.type == "cuda":
            torch.cuda.empty_cache()

    final_state = {
        "format_version": 2,
        "stage": "p4-ppo-v1",
        "model_state": net.state_dict(),
        "optimizer_state": opt.state_dict(),
        "iter": completed_iters,
        "total_games": total_games,
        "history": history,
        "rng_state": capture_rng_state(),
        "args": vars(args),
        "saved_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    atomic_torch_save(final_state, ckpt_dir / "final.pt")
    if completed_iters > 0:
        atomic_torch_save(final_state, ckpt_dir / "resume.pt")
    atomic_write_text(run_dir / "summary.json", json.dumps(history, ensure_ascii=False, indent=2))
    atomic_export(net, run_dir, "final", extra={
        "stage": "p8-defense",
        "iter": completed_iters,
        "total_games": total_games,
        "danger_weight": args.danger_weight,
    })
    print(f"[P4-GPU] DONE iter={completed_iters} total_games={total_games} max_peak_mem_mb={max_peak_mem_mb} "
          f"export={run_dir / 'export' / 'final'}", flush=True)


if __name__ == "__main__":
    main()
