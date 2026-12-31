"""P8 防守精修：用真实对手暗手产生的立即放铳标签训练 danger_ron 头。

只使用公开特征作为输入；隐藏状态仅用于生成训练监督标签。
主干预训练权重冻结，仅更新 tile -> danger_ron 的 1x1 卷积头，避免破坏原策略/价值头。
"""
import argparse
import glob
import json
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import sklearn.metrics as skm

import model as M
import feature_builder as FB

ROOT = Path(__file__).resolve().parents[2]


def load_shards(run_dir):
    dirs = sorted(glob.glob(str(ROOT / run_dir / "rollout" / "w*")))
    if not dirs:
        raise FileNotFoundError(f"no rollout shards under {run_dir}")
    metas = []
    total = 0
    for d in dirs:
        meta = json.loads((Path(d) / "meta.json").read_text(encoding="utf-8"))
        n = int(meta["samples"])
        metas.append((Path(d), n))
        total += n
    return metas, total


@torch.no_grad()
def cache_tiles(net, metas, total, out_path, device, chunk=512):
    tile_arr = np.memmap(out_path, dtype=np.float16, mode="w+", shape=(total, 64, 34))
    masks = np.lib.format.open_memmap(str(out_path) + ".masks.npy", dtype=np.uint8, mode="w+", shape=(total, 38))
    y = np.lib.format.open_memmap(str(out_path) + ".y.npy", dtype=np.uint8, mode="w+", shape=(total, 34))
    off = 0
    for d, n in metas:
        feats = np.memmap(d / "feats.u8", dtype=np.uint8, mode="r", shape=(n, FB.CHANNELS, 34))
        m = np.fromfile(d / "masks.u8", dtype=np.uint8).reshape(n, 38)
        cnt = np.fromfile(d / "danger_cnt.f32", dtype=np.float32).reshape(n, 34)
        masks[off:off+n] = m
        y[off:off+n] = (cnt > 0).astype(np.uint8)
        for i in range(0, n, chunk):
            j = min(n, i + chunk)
            x = torch.from_numpy(np.ascontiguousarray(feats[i:j])).to(device)
            x = x.float() * net.input_scale.view(1, -1, 1) + net.input_bias.view(1, -1, 1)
            h = F.silu(net.stem_bn(net.stem_conv(x)))
            for blk in net.blocks:
                h = blk(h)
            tile = F.silu(net.tile_fc(h))
            tile_arr[off+i:off+j] = tile.to(torch.float16).cpu().numpy()
        off += n
    tile_arr.flush()
    masks.flush()
    y.flush()
    return tile_arr, masks, y


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--init", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    ap.add_argument("--collect-dir", default="training/.runs/p6-deploy/defense/collect1")
    ap.add_argument("--out-dir", default="training/.runs/p6-deploy/defense/risk_head")
    ap.add_argument("--epochs", type=int, default=8)
    ap.add_argument("--batch-size", type=int, default=1024)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--pos-weight", type=float, default=3.0)
    ap.add_argument("--val-frac", type=float, default=0.1)
    ap.add_argument("--seed", type=int, default=20261610)
    args = ap.parse_args()
    root = ROOT
    out_dir = root / args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    net = M.V3Net(in_channels=FB.CHANNELS).to(device)
    ck = torch.load(root / args.init, map_location="cpu", weights_only=False)
    net.load_state_dict(ck["model_state"])
    net.eval()

    metas, total = load_shards(args.collect_dir)
    print(f"[RISK] shards={len(metas)} samples={total}", flush=True)
    tile_path = out_dir / "tile_cache.f16"
    tiles, masks, y = cache_tiles(net, metas, total, tile_path, device)
    legal = (masks[:, :34] > 0)
    print(f"[RISK] danger_state_frac={(y.max(1)>0).mean():.4f} danger_tile_frac={(y>0).sum()/max(1,legal.sum()):.5f} legal_tiles={legal.sum()}", flush=True)

    rng = np.random.default_rng(args.seed)
    order = rng.permutation(total)
    n_val = int(total * args.val_frac)
    val_idx = order[:n_val]
    tr_idx = order[n_val:]

    head = nn.Conv1d(64, 3, kernel_size=1).to(device)
    head.weight.data.copy_(net.danger_ron.weight.data)
    head.bias.data.copy_(net.danger_ron.bias.data)
    opt = torch.optim.AdamW(head.parameters(), lr=args.lr, weight_decay=1e-4)

    def eval_auc(idx, h):
        p_list = []; y_list = []
        with torch.no_grad():
            for i in range(0, len(idx), 2048):
                ii = idx[i:i+2048]
                t = torch.from_numpy(np.ascontiguousarray(tiles[ii])).float().to(device)
                logits = h(t)  # B,3,34
                p = torch.sigmoid(logits)
                pu = (1 - torch.prod(1 - p, dim=1)).cpu().numpy()
                m = legal[ii]
                p_list.append(pu[m]); y_list.append(y[ii][m])
        ps = np.concatenate(p_list); ys = np.concatenate(y_list)
        return float(skm.roc_auc_score(ys, ps)), float(skm.average_precision_score(ys, ps)), float(ps.mean()), float(ps[ps >= 0].mean())

    auc0, ap0, _, _ = eval_auc(val_idx, net.danger_ron)
    print(f"[RISK] init val AUC={auc0:.4f} AP={ap0:.4f}", flush=True)
    for ep in range(args.epochs):
        head.train()
        perm = rng.permutation(tr_idx)
        tot_loss = 0.0; nb = 0
        for i in range(0, len(perm), args.batch_size):
            ii = perm[i:i+args.batch_size]
            t = torch.from_numpy(np.ascontiguousarray(tiles[ii])).float().to(device)
            m = torch.from_numpy(np.ascontiguousarray(legal[ii])).to(device)
            yy = torch.from_numpy(np.ascontiguousarray(y[ii])).float().to(device)
            logits = head(t)
            p = torch.sigmoid(logits)
            pu = (1 - torch.prod(1 - p, dim=1)).clamp(1e-6, 1 - 1e-6)
            pw = torch.where(yy > 0.5, args.pos_weight, 1.0)
            loss = (-pw * (yy * torch.log(pu) + (1 - yy) * torch.log(1 - pu)) * m).sum() / pw.mul(m).sum().clamp_min(1.0)
            opt.zero_grad(set_to_none=True); loss.backward(); opt.step()
            tot_loss += float(loss.item()); nb += 1
        auc, ap, meanp, meanpos = eval_auc(val_idx, head)
        print(f"[RISK] epoch={ep+1} loss={tot_loss/max(1,nb):.4f} val_AUC={auc:.4f} AP={ap:.4f} meanP={meanp:.5f}", flush=True)

    # Calibrate union logit on validation: logit(union) ≈ logsumexp(logits) -? fit linear a*z+b via logistic regression.
    z_list = []; y_list = []
    with torch.no_grad():
        for i in range(0, len(val_idx), 2048):
            ii = val_idx[i:i+2048]
            t = torch.from_numpy(np.ascontiguousarray(tiles[ii])).float().to(device)
            logits = head(t)
            z = torch.logsumexp(logits, dim=1).cpu().numpy()
            m = legal[ii]
            z_list.append(z[m]); y_list.append(y[ii][m])
    z = np.concatenate(z_list).reshape(-1, 1); yy = np.concatenate(y_list)
    from sklearn.linear_model import LogisticRegression
    lr_cal = LogisticRegression(C=1e6).fit(z, yy)
    a = float(lr_cal.coef_[0][0]); b = float(lr_cal.intercept_[0])
    print(f"[RISK] union logit calibration a={a:.4f} b={b:.4f}", flush=True)

    # Fold calibration into each of the 3 logits: logits' = a*logits + b
    with torch.no_grad():
        head.weight.mul_(a)
        head.bias.mul_(a).add_(b)
    auc1, ap1, meanp1, _ = eval_auc(val_idx, head)
    print(f"[RISK] calibrated val AUC={auc1:.4f} AP={ap1:.4f} meanP={meanp1:.5f}", flush=True)

    net.danger_ron.weight.data.copy_(head.weight.data)
    net.danger_ron.bias.data.copy_(head.bias.data)
    payload = {
        "model_state": net.state_dict(),
        "stage": "p8-risk-head",
        "base": args.init,
        "danger_val_auc_init": auc0,
        "danger_val_auc": auc1,
        "danger_val_ap": ap1,
        "calib": {"a": a, "b": b},
        "args": vars(args),
    }
    torch.save(payload, out_dir / "risk_head.pt")
    (out_dir / "summary.json").write_text(json.dumps({
        "samples": total,
        "danger_state_frac": float((y.max(1)>0).mean()),
        "danger_tile_frac": float((y>0).sum()/max(1, legal.sum())),
        "val_auc_init": auc0, "val_auc": auc1, "val_ap": ap1,
        "calib": {"a": a, "b": b},
        "args": vars(args),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[RISK] saved {out_dir/'risk_head.pt'}", flush=True)


if __name__ == "__main__":
    main()
