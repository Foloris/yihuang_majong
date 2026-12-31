#!/usr/bin/env python3
"""P4 PPO 小规模冒烟训练脚本（RTX 4060 8GB）。

流程：
  1. 从 best_val_3b.pt 加载 V3Net (257通道, b12c128)
  2. 每轮导出当前权重 → 调用 node ppo_rollout.js 在线采样 → GPU PPO 更新
  3. 仅使用真实净得分 delta / 6.0 作为奖励，冻结 BatchNorm 统计量确保稳定
  4. 输出每轮指标与最终导出权重供 eval_p3.js 对照评测
"""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "v3"))
import model as M  # noqa: E402
import feature_builder as FB  # noqa: E402


def masked_logp_entropy(logits, masks, actions):
    neg = -1e9
    masked = logits.float().masked_fill(masks <= 0, neg)
    logp_all = F.log_softmax(masked, dim=-1)
    p_all = logp_all.exp() * masks.float()
    logp = logp_all.gather(1, actions.unsqueeze(1)).squeeze(1)
    entropy = -(p_all * logp_all.masked_fill(masks <= 0, 0.0)).sum(dim=-1)
    return logp, entropy


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--init", default="training/.runs/p3-resume-v3/ckpt/best_val_3b.pt")
    ap.add_argument("--run-dir", default="training/.runs/p4-ppo-smoke")
    ap.add_argument("--iters", type=int, default=3)
    ap.add_argument("--games", type=int, default=1200)
    ap.add_argument("--workers", type=int, default=20)
    ap.add_argument("--ppo-epochs", type=int, default=2)
    ap.add_argument("--batch-size", type=int, default=512)
    ap.add_argument("--lr", type=float, default=3e-5)
    ap.add_argument("--clip-eps", type=float, default=0.2)
    ap.add_argument("--vf-coef", type=float, default=0.5)
    ap.add_argument("--ent-coef", type=float, default=0.005)
    ap.add_argument("--temp", type=float, default=1.0)
    ap.add_argument("--seed", type=int, default=20261299)
    args = ap.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    run_dir = (ROOT / args.run_dir).resolve()
    run_dir.mkdir(parents=True, exist_ok=True)
    cur_export = run_dir / "export" / "cur"
    roll_dir = run_dir / "rollout"

    net = M.V3Net(in_channels=FB.CHANNELS).to(device)
    ck = torch.load(str((ROOT / args.init).resolve()), map_location=device, weights_only=False)
    net.load_state_dict(ck["model_state"])
    # PPO 中固定 BN running_mean/var，避免小批量分布抖动
    net.eval()

    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-5)
    history = []

    print(f"[P4-SMOKE] device={device}, init={args.init}, iters={args.iters}, games/iter={args.games}, lr={args.lr}")
    for it in range(1, args.iters + 1):
        # 1. Export current weights for Node rollout
        M.export_weights_for_js(net, str(cur_export), extra={"iter": it})

        # 2. Collect on-policy rollouts
        t_roll = time.time()
        cmd = [
            "node", "training/v3/ppo_rollout.js",
            f"--model={cur_export}",
            f"--out-dir={roll_dir}",
            f"--games={args.games}",
            f"--workers={args.workers}",
            f"--seed={args.seed}_it{it}",
            f"--temp={args.temp}",
        ]
        res = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True, check=True)
        meta = json.loads(res.stdout.strip().splitlines()[-1])
        roll_s = time.time() - t_roll

        # 3. Load rollout tensors
        N = meta["samples"]
        feats = torch.from_numpy(np.fromfile(roll_dir / "feats.u8", dtype=np.uint8).reshape(N, FB.CHANNELS, 34))
        masks = torch.from_numpy(np.fromfile(roll_dir / "masks.u8", dtype=np.uint8).reshape(N, M.ACTION_DIM))
        actions = torch.from_numpy(np.fromfile(roll_dir / "actions.u8", dtype=np.uint8).astype(np.int64))
        old_logp = torch.from_numpy(np.fromfile(roll_dir / "old_logp.f32", dtype=np.float32))
        returns = torch.from_numpy(np.fromfile(roll_dir / "returns.f32", dtype=np.float32))

        # 4. Compute baseline values (old) on GPU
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

        # 5. PPO epochs
        pg_sum = vf_sum = ent_sum = kl_sum = clip_sum = 0.0
        steps = 0
        for ep in range(args.ppo_epochs):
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

                opt.zero_grad(set_to_none=True)
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                    out = net(xb)
                new_logp, ent = masked_logp_entropy(out["policy_logits"], mb, ab)
                ratio = (new_logp - olp).clamp(-10, 10).exp()
                surr1 = ratio * adb
                surr2 = ratio.clamp(1.0 - args.clip_eps, 1.0 + args.clip_eps) * adb
                pg_loss = -torch.min(surr1, surr2).mean()
                vf_loss = F.smooth_l1_loss(out["value"].float(), rb)
                ent_mean = ent.mean()
                loss = pg_loss + args.vf_coef * vf_loss - args.ent_coef * ent_mean

                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(), 0.5)
                opt.step()

                with torch.no_grad():
                    approx_kl = (olp - new_logp).mean().item()
                    clip_frac = ((ratio - 1.0).abs() > args.clip_eps).float().mean().item()
                pg_sum += pg_loss.item()
                vf_sum += vf_loss.item()
                ent_sum += ent_mean.item()
                kl_sum += approx_kl
                clip_sum += clip_frac
                steps += 1

        train_s = time.time() - t_tr
        rec = {
            "iter": it,
            "games": meta["games"],
            "samples": N,
            "avg_net": round(meta["avg_net"], 4),
            "win_rate": round(meta["win_rate"], 4),
            "deal_in_rate": round(meta["deal_in_rate"], 4),
            "pg_loss": round(pg_sum / max(1, steps), 4),
            "vf_loss": round(vf_sum / max(1, steps), 4),
            "entropy": round(ent_sum / max(1, steps), 4),
            "approx_kl": round(kl_sum / max(1, steps), 5),
            "clip_frac": round(clip_sum / max(1, steps), 4),
            "rollout_s": round(roll_s, 1),
            "train_s": round(train_s, 1),
            "peak_mem_mb": round(torch.cuda.max_memory_allocated() / 1048576, 1) if device.type == "cuda" else 0.0,
        }
        history.append(rec)
        print(json.dumps(rec, ensure_ascii=False), flush=True)

    # Save final checkpoint & export
    ckpt_out = run_dir / "ckpt"
    ckpt_out.mkdir(parents=True, exist_ok=True)
    torch.save({"model_state": net.state_dict(), "args": vars(args), "history": history}, ckpt_out / "final.pt")
    final_export = run_dir / "export" / "final"
    M.export_weights_for_js(net, str(final_export), extra={"stage": "p4-ppo-smoke", "iters": args.iters})
    (run_dir / "summary.json").write_text(json.dumps(history, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[P4-SMOKE] DONE -> {final_export}")


if __name__ == "__main__":
    main()
