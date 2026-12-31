#!/usr/bin/env python3
"""P6 路线 B：把 P4 最佳模型蒸馏到 10~30 万参数小 V3Net（适配纯 JS / INT8）。

用法：
  python training/v3/p6_distill.py --teacher=training/.runs/p4-ppo-v1/ckpt/final.pt \
    --data=training/.runs/p2-full-100k --samples=500000 --out-dir=training/.runs/p6/small_distill
"""
import argparse
import json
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
from pretrain import SplitStore, ChunkedIterable  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--teacher", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    ap.add_argument("--data", default="training/.runs/p2-full-100k")
    ap.add_argument("--samples", type=int, default=500000)
    ap.add_argument("--batch-size", type=int, default=512)
    ap.add_argument("--epochs", type=int, default=1)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--width", type=int, default=64)
    ap.add_argument("--blocks", type=int, default=4)
    ap.add_argument("--se-hidden", type=int, default=16)
    ap.add_argument("--global-hidden", type=int, default=96)
    ap.add_argument("--tile-hidden", type=int, default=32)
    ap.add_argument("--scalar-hidden", type=int, default=32)
    ap.add_argument("--out-dir", default="training/.runs/p6/small_distill")
    args = ap.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    teacher = M.V3Net(in_channels=FB.CHANNELS).to(device)
    ck = torch.load(str(ROOT / args.teacher), map_location="cpu", weights_only=False)
    teacher.load_state_dict(ck["model_state"])
    teacher.eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    student = M.V3Net(
        in_channels=FB.CHANNELS, width=args.width, blocks=args.blocks,
        se_hidden=args.se_hidden, global_hidden=args.global_hidden,
        tile_hidden=args.tile_hidden, scalar_hidden=args.scalar_hidden,
    ).to(device)
    n_params = M.count_parameters(student)
    opt = torch.optim.AdamW(student.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, args.epochs))

    store = SplitStore(ROOT / args.data / "packed", ROOT / args.data / "routes", "train")
    it = ChunkedIterable(store, batch_size=args.batch_size, chunk_size=8192, shuffle=False,
                         policy_weights=False, max_samples=args.samples)
    t0 = time.time()
    total_loss = 0.0
    steps = 0
    for ep in range(args.epochs):
        for batch in it:
            feat = batch["feat"].to(device, non_blocking=True)
            mask = batch["action_mask"].to(device, non_blocking=True)
            with torch.no_grad():
                with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                    t_logits = teacher(feat)["policy_logits"]
                t_masked = t_logits.float().masked_fill(mask <= 0, -1e9)
                t_prob = F.softmax(t_masked, dim=-1) * mask.float()
                t_prob = t_prob / t_prob.sum(dim=-1, keepdim=True).clamp_min(1e-12)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                s_logits = student(feat)["policy_logits"]
            s_logp = F.log_softmax(s_logits.float().masked_fill(mask <= 0, -1e9), dim=-1)
            kl = -(t_prob * s_logp).sum(dim=-1).mean()
            opt.zero_grad(set_to_none=True)
            kl.backward()
            torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
            opt.step()
            total_loss += float(kl.item())
            steps += 1
            if steps % 100 == 0:
                print(f"[distill] steps={steps} loss={total_loss/steps:.4f} seen={steps*args.batch_size} "
                      f"elapsed={time.time()-t0:.1f}s", flush=True)
        scheduler.step()

    student.eval()
    torch.save({
        "format_version": 1,
        "stage": "p6-distill",
        "model_state": student.state_dict(),
        "teacher": args.teacher,
        "samples_seen": steps * args.batch_size,
        "distill_loss": total_loss / max(1, steps),
        "args": vars(args),
    }, out_dir / "small_distill.pt")
    meta = M.export_weights_for_js(student, str(out_dir), extra={
        "stage": "p6-distill",
        "params": n_params,
        "teacher": args.teacher,
        "samples_seen": steps * args.batch_size,
        "distill_loss": total_loss / max(1, steps),
    })
    info = {
        "params": n_params,
        "samples_seen": steps * args.batch_size,
        "steps": steps,
        "distill_loss": total_loss / max(1, steps),
        "elapsed_s": round(time.time() - t0, 1),
        "out_dir": str(out_dir),
        "config": meta["config"],
    }
    (out_dir / "distill_info.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(info, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
