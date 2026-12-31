"""用 P5 GPU 成对随机牌山反事实标签训练独立逐动作 EV 头。

目标单位为 P4 reward 尺度 delta/6（1.0 = 6 分）；报告中同时换算为分（×6）。
主干严格冻结且 net.eval()，只训练独立 ActionEVHead；不读取隐藏信息。
"""
import argparse
import json
import math
import sys
import time
import zlib
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "v3"))
import model as M  # noqa: E402
import feature_builder as FB  # noqa: E402
from ev_head import ActionEVHead  # noqa: E402

FEAT_LEN = FB.CHANNELS * 34
ACT_DIM = M.ACTION_DIM


def extract_trunk(net, x):
    """复制 V3Net.forward 的主干到 tile_fc / global_fc 输出（SiLU 后）。"""
    x = x.float() * net.input_scale.view(1, -1, 1) + net.input_bias.view(1, -1, 1)
    h = F.silu(net.stem_bn(net.stem_conv(x)))
    for blk in net.blocks:
        h = blk(h)
    tile = F.silu(net.tile_fc(h))
    mean = h.mean(dim=-1)
    mx = h.amax(dim=-1)
    g = F.silu(net.global_fc(torch.cat([mean, mx], dim=1)))
    return tile, g


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset", default="training/.runs/p5-ev/dataset")
    ap.add_argument("--targets", default="training/.runs/p5-ev/cf/cf_targets.jsonl")
    ap.add_argument("--teacher", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    ap.add_argument("--out", default="training/.runs/p5-ev/ev_head")
    ap.add_argument("--epochs", type=int, default=160)
    ap.add_argument("--batch-size", type=int, default=256)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--seed", type=int, default=20261510)
    ap.add_argument("--val-mod", type=int, default=10)
    ap.add_argument("--center-targets", action="store_true",
                    help="按状态对候选动作目标去均值，训练相对动作优势；EV 差值/top 选择不受影响")
    args = ap.parse_args()

    ds_dir = (ROOT / args.dataset).resolve()
    targets_path = (ROOT / args.targets).resolve()
    teacher_path = (ROOT / args.teacher).resolve()
    out_dir = (ROOT / args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    keys = [json.loads(x) for x in (ds_dir / "keys.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
    N = len(keys)
    feats = np.memmap(ds_dir / "keys_feats.u8", dtype=np.uint8, mode="r", shape=(N, 257, 34))
    masks = np.memmap(ds_dir / "keys_masks.u8", dtype=np.uint8, mode="r", shape=(N, ACT_DIM))

    # 汇总同一 key 在每个候选动作上的成对牌山平均 delta
    by_key_cand = defaultdict(lambda: defaultdict(list))
    rows = 0
    for line in targets_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        by_key_cand[r["key"]][r["cand"]].append(float(r["delta"]))
        rows += 1
    if rows == 0:
        raise SystemExit("no targets")

    target_norm = np.zeros((N, ACT_DIM), dtype=np.float32)  # delta/6
    cand_mask = np.zeros((N, ACT_DIM), dtype=np.uint8)
    target_pairs = {}
    valid_keys = []
    for i, k in enumerate(keys):
        cm = by_key_cand.get(i, {})
        good_cands = [c for c in k["candidates"] if len(cm.get(c, [])) > 0]
        if len(good_cands) < 2:
            continue
        for c in good_cands:
            vals = cm[c]
            target_norm[i, c] = (sum(vals) / len(vals)) / 6.0
            cand_mask[i, c] = 1
        if args.center_targets:
            mean_i = np.mean([target_norm[i, c] for c in good_cands])
            for c in good_cands:
                target_norm[i, c] -= mean_i
        target_pairs[i] = {c: cm[c] for c in good_cands}
        valid_keys.append(i)
    valid_keys = np.array(valid_keys, dtype=np.int64)
    print(f"[P5-EV] keys={N} valid={len(valid_keys)} rows={rows} "
          f"avg_cands={cand_mask[valid_keys].sum() / max(1, len(valid_keys)):.2f}", flush=True)

    # 按基础对局分 split，避免同局状态泄漏；使用稳定 crc32
    val_mask = np.array([(zlib.crc32(keys[i]["gameSeed"].encode()) % args.val_mod == 0) for i in range(N)], dtype=bool)
    train_idx = valid_keys[~val_mask[valid_keys]]
    val_idx = valid_keys[val_mask[valid_keys]]
    if len(val_idx) < 50 or len(train_idx) < 100:
        rng_np = np.random.default_rng(args.seed)
        perm = rng_np.permutation(valid_keys)
        n_val = max(50, int(0.1 * len(valid_keys)))
        val_idx = np.sort(perm[:n_val])
        train_idx = np.sort(perm[n_val:])
    print(f"[P5-EV] train_keys={len(train_idx)} val_keys={len(val_idx)}", flush=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    net = M.V3Net(in_channels=FB.CHANNELS).to(device)
    ck = torch.load(str(teacher_path), map_location="cpu", weights_only=False)
    net.load_state_dict(ck["model_state"])
    net.eval()
    tile_dim = int(net.tile_hidden)
    global_dim = int(net.global_hidden)

    # 冻结主干缓存特征 + teacher policy chosen（只用于评估，不参与 EV 训练）
    tile_cache = torch.empty((N, tile_dim, 34), dtype=torch.float16, device=device)
    g_cache = torch.empty((N, global_dim), dtype=torch.float16, device=device)
    teacher_chosen = np.full(N, -1, dtype=np.int64)
    with torch.no_grad():
        for a in range(0, N, 256):
            b = min(N, a + 256)
            xb = torch.from_numpy(np.ascontiguousarray(feats[a:b])).to(device)
            tile, g = extract_trunk(net, xb)
            tile_cache[a:b] = tile.to(torch.float16)
            g_cache[a:b] = g.to(torch.float16)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                logits = net(xb)["policy_logits"].float()
            mb = torch.from_numpy(np.ascontiguousarray(masks[a:b])).to(device)
            logits = logits.masked_fill(mb <= 0, -1e9)
            teacher_chosen[a:b] = logits.argmax(dim=1).cpu().numpy()
    print("[P5-EV] frozen trunk features cached", flush=True)

    target_t = torch.from_numpy(target_norm).to(device)
    mask_t = torch.from_numpy(cand_mask).to(device).bool()
    train_t = torch.from_numpy(train_idx).to(device)
    val_t = torch.from_numpy(val_idx).to(device)

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    head = ActionEVHead(tile_dim, global_dim).to(device)
    opt = torch.optim.AdamW(head.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)

    def eval_subset(idx_t):
        head.eval()
        out = head(tile_cache[idx_t].float(), g_cache[idx_t].float())
        m = mask_t[idx_t]
        t = target_t[idx_t]
        pred = out[m]
        targ = t[m]
        loss = F.smooth_l1_loss(pred, targ, beta=0.25).item()
        mae = (pred - targ).abs().mean().item()
        zero_mae = targ.abs().mean().item()
        rmse = torch.sqrt(((pred - targ) ** 2).mean()).item()
        # 逐状态 pairwise ranking / best action
        pair_correct = 0
        pair_total = 0
        best_correct = 0
        best_total = 0
        pred_np = out.detach().cpu().numpy()
        for j, i in enumerate(idx_t.cpu().numpy()):
            cs = np.where(cand_mask[i] > 0)[0]
            pv = pred_np[j, cs]
            tv = target_norm[i, cs]
            best_total += 1
            if abs(tv.max() - tv[pv.argmax()]) <= 0.05 / 6.0:
                best_correct += 1
            for a in range(len(cs)):
                for b in range(a + 1, len(cs)):
                    gap = tv[a] - tv[b]
                    if abs(gap) < 0.5 / 6.0:
                        continue
                    pair_total += 1
                    if (pv[a] - pv[b]) * gap > 0:
                        pair_correct += 1
        # 校准斜率
        p_flat = pred.detach().cpu().numpy().reshape(-1)
        t_flat = targ.detach().cpu().numpy().reshape(-1)
        if len(p_flat) > 2:
            p_std = float(np.std(p_flat))
            t_std = float(np.std(t_flat))
            corr = float(np.corrcoef(p_flat, t_flat)[0, 1]) if p_std > 1e-9 and t_std > 1e-9 else 0.0
            slope = float(np.cov(p_flat, t_flat, ddof=0)[0, 1] / (p_std ** 2 + 1e-12))
            intercept = float(np.mean(t_flat) - slope * np.mean(p_flat))
        else:
            corr = slope = intercept = 0.0
        return {
            "loss_smooth_l1": loss,
            "mae_norm": mae, "zero_mae_points": zero_mae * 6.0, "rmse_norm": rmse,
            "mae_points": mae * 6.0, "rmse_points": rmse * 6.0,
            "corr": corr, "calib_slope": slope, "calib_intercept_points": intercept * 6.0,
            "pairwise_acc": pair_correct / max(1, pair_total),
            "pairwise_n": pair_total,
            "best_action_acc": best_correct / max(1, best_total),
            "best_action_n": best_total,
        }

    best = None
    best_state = None
    hist = []
    t0 = time.time()
    for ep in range(1, args.epochs + 1):
        head.train()
        perm = train_t[torch.randperm(len(train_t), device=device)]
        loss_sum = 0.0
        nb = 0
        for a in range(0, len(perm), args.batch_size):
            idx = perm[a:a + args.batch_size]
            if len(idx) < 16:
                continue
            out = head(tile_cache[idx].float(), g_cache[idx].float())
            m = mask_t[idx]
            loss = F.smooth_l1_loss(out[m], target_t[idx][m], beta=0.25)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(head.parameters(), 2.0)
            opt.step()
            loss_sum += loss.item()
            nb += 1
        sched.step()
        if ep % 5 == 0 or ep == 1:
            tr_metrics = eval_subset(train_t[: min(len(train_t), 2000)])
            va = eval_subset(val_t)
            rec = {"epoch": ep, "train_loss": loss_sum / max(1, nb), "val": va}
            hist.append(rec)
            print(f"[P5-EV] ep={ep:3d} train_loss={loss_sum/max(1,nb):.4f} "
                  f"val_mae={va['mae_points']:.3f}分 pair_acc={va['pairwise_acc']:.3f} "
                  f"best_acc={va['best_action_acc']:.3f}", flush=True)
            score = va["mae_norm"]
            if best is None or score < best["mae_norm"]:
                best = va
                best_state = {k: v.detach().cpu().clone() for k, v in head.state_dict().items()}

    head.load_state_dict({k: v.to(device) for k, v in best_state.items()})
    val_final = eval_subset(val_t)
    train_final = eval_subset(train_t)
    print(f"[P5-EV] BEST val={json.dumps(val_final, ensure_ascii=False)}", flush=True)

    # teacher chosen EV gap（仅评估：在候选动作集合内，best_ev - chosen_ev）
    head.eval()
    pred_all = []
    with torch.no_grad():
        for a in range(0, N, 512):
            b = min(N, a + 512)
            out = head(tile_cache[a:b].float(), g_cache[a:b].float())
            pred_all.append(out.cpu().numpy())
    pred_np = np.concatenate(pred_all, axis=0)
    oracle_gap = []
    head_gap = []
    chosen_in_cand = 0
    for i in valid_keys:
        cs = np.where(cand_mask[i] > 0)[0]
        ch = int(teacher_chosen[i])
        if ch not in cs:
            continue
        chosen_in_cand += 1
        tv = target_norm[i, cs] * 6.0
        pv = pred_np[i, cs] * 6.0
        ch_pos = int(np.where(cs == ch)[0][0])
        oracle_gap.append(float(tv.max() - tv[ch_pos]))
        head_gap.append(float(pv.max() - pv[ch_pos]))
    gap_metrics = {
        "keys_with_teacher_chosen_in_candidates": chosen_in_cand,
        "mean_oracle_ev_gap_points": float(np.mean(oracle_gap)) if oracle_gap else 0.0,
        "mean_head_est_ev_gap_points": float(np.mean(head_gap)) if head_gap else 0.0,
        "oracle_gap_positive_share": float(np.mean(np.array(oracle_gap) > 0.25)) if oracle_gap else 0.0,
        "head_gap_positive_share": float(np.mean(np.array(head_gap) > 0.25)) if head_gap else 0.0,
    }

    ckpt = {
        "head_state": best_state,
        "config": head.config(),
        "teacher": str(teacher_path),
        "dataset": str(ds_dir),
        "targets": str(targets_path),
        "target_unit": "delta/6; report points=norm*6",
        "target_mode": "state_centered_action_advantage" if args.center_targets else "absolute_ev",
        "seed": args.seed,
        "best_val": best,
        "train_metrics": train_final,
        "gap_metrics": gap_metrics,
        "trained_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    torch.save(ckpt, out_dir / "ev_head.pt")
    metrics = {
        "keys_total": N,
        "keys_valid": int(len(valid_keys)),
        "rows_targets": rows,
        "train_keys": int(len(train_idx)),
        "val_keys": int(len(val_idx)),
        "split": "by_gameSeed_crc32_mod10 (or fallback random)",
        "center_targets": bool(args.center_targets),
        "epochs": args.epochs,
        "seconds": time.time() - t0,
        "best_val": best,
        "train_metrics": train_final,
        "gap_metrics": gap_metrics,
        "history": hist,
        "notes": [
            "EV target = paired-random-wall counterfactual mean raw delta / 6 (P4 reward scale)",
            "reported points = normalized * 6",
            "EV head is independent from policy head and only uses public features",
            "hidden opponent hands kept from base game; remaining liveWall shuffled per pair, shared by candidates",
        ],
    }
    (out_dir / "ev_metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: metrics[k] for k in ["keys_valid", "rows_targets", "train_keys", "val_keys", "seconds", "best_val", "gap_metrics"]},
                     ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
