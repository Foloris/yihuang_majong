"""P8 高危防守精修（策略头微调）。

在固定 P4 主干特征上，微调 tile_fc + policy_discard 分支：
  loss = soft-CE(学生 || p4-final 教师) + lam * E_学生[隐藏立即放铳失分]
隐藏放铳标签只作监督，模型输入仍是公开特征；value/call/tenpai 等头保持不变。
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


def list_shards(run_dir):
    dirs = sorted(glob.glob(str(ROOT / run_dir / "rollout" / "w*")))
    metas = []
    total = 0
    for d in dirs:
        meta = json.loads((Path(d) / "meta.json").read_text(encoding="utf-8"))
        n = int(meta["samples"])
        metas.append((Path(d), n))
        total += n
    return metas, total


@torch.no_grad()
def build_cache(net, metas, total, out_dir, device, chunk=512):
    out_dir.mkdir(parents=True, exist_ok=True)
    h_arr = np.memmap(out_dir / "h.f16", dtype=np.float16, mode="w+", shape=(total, 128, 34))
    logp_arr = np.memmap(out_dir / "teacher_logits.f16", dtype=np.float16, mode="w+", shape=(total, 38))
    mask_arr = np.lib.format.open_memmap(str(out_dir / "masks.npy"), dtype=np.uint8, mode="w+", shape=(total, 38))
    cost_arr = np.lib.format.open_memmap(str(out_dir / "risk_cost.f32"), dtype=np.float32, mode="w+", shape=(total, 34))
    off = 0
    for d, n in metas:
        feats = np.memmap(d / "feats.u8", dtype=np.uint8, mode="r", shape=(n, FB.CHANNELS, 34))
        m = np.fromfile(d / "masks.u8", dtype=np.uint8).reshape(n, 38)
        cnt = np.fromfile(d / "danger_cnt.f32", dtype=np.float32).reshape(n, 34)
        pts = np.fromfile(d / "danger_pts.f32", dtype=np.float32).reshape(n, 34)
        mask_arr[off:off+n] = m
        cost = np.clip(pts / 6.0 + 0.5 * cnt, 0.0, 3.0).astype(np.float32)
        cost_arr[off:off+n] = cost
        for i in range(0, n, chunk):
            j = min(n, i + chunk)
            x = torch.from_numpy(np.ascontiguousarray(feats[i:j])).to(device)
            x = x.float() * net.input_scale.view(1, -1, 1) + net.input_bias.view(1, -1, 1)
            h = F.silu(net.stem_bn(net.stem_conv(x)))
            for blk in net.blocks:
                h = blk(h)
            tile = F.silu(net.tile_fc(h))
            disc = net.policy_discard(tile).squeeze(1)
            mean = h.mean(dim=-1); mx = h.amax(dim=-1)
            g = F.silu(net.global_fc(torch.cat([mean, mx], dim=1)))
            call = net.policy_call(g)
            logits = torch.cat([disc, call], dim=1)
            h_arr[off+i:off+j] = h.to(torch.float16).cpu().numpy()
            logp_arr[off+i:off+j] = logits.to(torch.float16).cpu().numpy()
        off += n
    h_arr.flush(); logp_arr.flush(); mask_arr.flush(); cost_arr.flush()
    return h_arr, logp_arr, mask_arr, cost_arr


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--init", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    ap.add_argument("--collect-dir", default="training/.runs/p6-deploy/defense/collect1")
    ap.add_argument("--cache-dir", default="training/.runs/p6-deploy/defense/policy_cache")
    ap.add_argument("--out-root", default="training/.runs/p6-deploy/defense/policy_tune")
    ap.add_argument("--lams", default="0.5,1,2,4,8")
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--batch-size", type=int, default=2048)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--val-frac", type=float, default=0.1)
    ap.add_argument("--seed", type=int, default=20261620)
    ap.add_argument("--gate-v0", type=float, default=None)
    ap.add_argument("--gate-tau", type=float, default=0.12)
    ap.add_argument("--tag-suffix", default="")
    ap.add_argument("--cost-file", default="risk_cost.f32")
    ap.add_argument("--hv-file", default="")
    args = ap.parse_args()
    root = ROOT
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    torch.manual_seed(args.seed); np.random.seed(args.seed)

    base = M.V3Net(in_channels=FB.CHANNELS).to(device)
    ck = torch.load(root / args.init, map_location="cpu", weights_only=False)
    base.load_state_dict(ck["model_state"]); base.eval()
    base_state = {k: v.detach().cpu().clone() for k, v in base.state_dict().items()}

    metas, total = list_shards(args.collect_dir)
    cache_dir = root / args.cache_dir
    cache_meta = cache_dir / "meta.json"
    if cache_meta.exists() and (cache_dir / "h.f16").exists():
        info = json.loads(cache_meta.read_text(encoding="utf-8"))
        if info.get("total") == total:
            h_arr = np.memmap(cache_dir / "h.f16", dtype=np.float16, mode="r", shape=(total, 128, 34))
            logp_arr = np.memmap(cache_dir / "teacher_logits.f16", dtype=np.float16, mode="r", shape=(total, 38))
            mask_arr = np.load(cache_dir / "masks.npy", mmap_mode="r")
            if args.cost_file.endswith(".npy"):
                cost_arr = np.load(cache_dir / args.cost_file, mmap_mode="r")
            else:
                cost_arr = np.memmap(cache_dir / args.cost_file, dtype=np.float32, mode="r", shape=(total, 34))
            if args.hv_file:
                if args.hv_file.endswith(".npy"):
                    hv_arr = np.load(cache_dir / args.hv_file, mmap_mode="r")
                else:
                    hv_arr = np.memmap(cache_dir / args.hv_file, dtype=np.float32, mode="r", shape=(total, 34))
            else:
                hv_arr = None
            gate_arr = None
            if args.gate_v0 is not None:
                vals = np.memmap(cache_dir / "value.f32", dtype=np.float32, mode="r", shape=(total,))
                gate_arr = (1.0 / (1.0 + np.exp((vals.astype(np.float32) - args.gate_v0) / args.gate_tau))).astype(np.float32)
        else:
            raise RuntimeError("cache mismatch")
    else:
        h_arr, logp_arr, mask_arr, cost_arr = build_cache(base, metas, total, cache_dir, device)
        cache_meta.write_text(json.dumps({"total": total}), encoding="utf-8")

    rng = np.random.default_rng(args.seed)
    order = rng.permutation(total)
    n_val = int(total * args.val_frac)
    val_idx = np.sort(order[:n_val]); tr_idx = order[n_val:]

    def metrics(state, idx=None):
        if idx is None: idx = np.arange(total)
        bs = 4096
        risk_sum = 0.0; hv_risk_sum = 0.0; riskw_sum = 0.0; agree = 0; ent_sum = 0.0; n_state = 0
        # evaluate against teacher + cost on given indices
        for i in range(0, len(idx), bs):
            ii = idx[i:i+bs]
            h = torch.from_numpy(np.ascontiguousarray(h_arr[ii])).float().to(device)
            tlog = torch.from_numpy(np.ascontiguousarray(logp_arr[ii])).float().to(device)
            m = torch.from_numpy(np.ascontiguousarray(mask_arr[ii])).to(device)
            c = torch.from_numpy(np.ascontiguousarray(cost_arr[ii])).to(device)
            st = state
            tl = st["tile_fc.weight"].float().to(device)
            tb = st["tile_fc.bias"].float().to(device)
            pw = st["policy_discard.weight"].float().to(device)
            pb = st["policy_discard.bias"].float().to(device)
            tile = F.silu(F.conv1d(h, tl, tb))
            disc = F.conv1d(tile, pw, pb).squeeze(1)
            stud = torch.cat([disc, tlog[:, 34:]], dim=1)
            neg = stud.masked_fill(m <= 0, -1e9)
            p = torch.softmax(neg, -1)
            base_p = torch.softmax(tlog.masked_fill(m <= 0, -1e9), -1)
            agree += int((p.argmax(1) == base_p.argmax(1)).sum())
            # 评估 immediate danger：仅在合法打牌动作上
            disc_mask = (m[:, :34] > 0)
            danger = (p[:, :34] * c).sum(dim=1)
            rc = p[:, :34] * c
            risk_sum += float(rc.sum().item())
            if hv_arr is not None:
                hv = torch.from_numpy(np.ascontiguousarray(hv_arr[ii])).float().to(device)
                hv_risk_sum += float((rc * hv).sum().item())
            riskw_sum += float(c.sum().item())
            ent_sum += float(-(p * torch.log(p.clamp_min(1e-9))).sum(-1).mean().item())
            n_state += len(ii)
        return dict(agreement=agree / max(1, len(idx)), risk_mean=risk_sum / max(1, len(idx)),
                    hv_risk_mean=hv_risk_sum / max(1, len(idx)),
                    entropy=ent_sum / max(1, n_state), n=len(idx))

    m0 = metrics(base_state, val_idx)
    print(f"[POL] base val {m0}", flush=True)

    out_root = root / args.out_root
    out_root.mkdir(parents=True, exist_ok=True)
    results = []
    lams = [float(x) for x in args.lams.split(",")]
    for lam in lams:
        state = {k: v.clone() for k, v in base_state.items()}
        tile_fc = nn.Conv1d(128, 64, 1).to(device)
        pol_disc = nn.Conv1d(64, 1, 1).to(device)
        tile_fc.load_state_dict({"weight": state["tile_fc.weight"], "bias": state["tile_fc.bias"]})
        pol_disc.load_state_dict({"weight": state["policy_discard.weight"], "bias": state["policy_discard.bias"]})
        for p in list(tile_fc.parameters()) + list(pol_disc.parameters()): p.requires_grad_(True)
        opt = torch.optim.AdamW(list(tile_fc.parameters()) + list(pol_disc.parameters()), lr=args.lr, weight_decay=1e-4)
        # 允许每个 lam 从同一初始化独立训练
        for ep in range(args.epochs):
            perm = rng.permutation(tr_idx)
            ce_sum = risk_sum_l = nb = 0.0
            for i in range(0, len(perm), args.batch_size):
                ii = perm[i:i+args.batch_size]
                h = torch.from_numpy(np.ascontiguousarray(h_arr[ii])).float().to(device)
                tlog = torch.from_numpy(np.ascontiguousarray(logp_arr[ii])).float().to(device)
                m = torch.from_numpy(np.ascontiguousarray(mask_arr[ii])).to(device)
                c = torch.from_numpy(np.ascontiguousarray(cost_arr[ii])).to(device)
                if gate_arr is not None:
                    gg = torch.from_numpy(np.ascontiguousarray(gate_arr[ii])).to(device)
                else:
                    gg = None
                tile = F.silu(tile_fc(h))
                disc = pol_disc(tile).squeeze(1)
                stud = torch.cat([disc, tlog[:, 34:]], dim=1)
                neg_t = tlog.masked_fill(m <= 0, -1e9)
                neg_s = stud.masked_fill(m <= 0, -1e9)
                pt = torch.softmax(neg_t, -1)
                logps = torch.log_softmax(neg_s, -1)
                ce = -(pt * logps).sum(dim=1)
                # 仅对打牌决策行计算防守风险（call 行的 legal discard mask 为空，风险为 0）
                has_disc = (m[:, :34].sum(dim=1) > 0).float()
                sample_risk = (torch.softmax(neg_s, -1)[:, :34] * c).sum(dim=1)
                if gg is not None:
                    risk = (sample_risk * gg * has_disc).sum() / has_disc.sum().clamp_min(1.0)
                else:
                    risk = (sample_risk * has_disc).sum() / has_disc.sum().clamp_min(1.0)
                ce = (ce * has_disc).sum() / has_disc.sum().clamp_min(1.0)
                loss = ce + lam * risk
                opt.zero_grad(set_to_none=True); loss.backward(); opt.step()
                ce_sum += float(ce.item()); risk_sum_l += float(risk.item()); nb += 1
            print(f"[POL] lam={lam} ep={ep+1} ce={ce_sum/max(1,nb):.4f} risk={risk_sum_l/max(1,nb):.5f}", flush=True)
        # write into state
        state["tile_fc.weight"] = tile_fc.weight.detach().cpu()
        state["tile_fc.bias"] = tile_fc.bias.detach().cpu()
        state["policy_discard.weight"] = pol_disc.weight.detach().cpu()
        state["policy_discard.bias"] = pol_disc.bias.detach().cpu()
        mval = metrics(state, val_idx)
        print(f"[POL] lam={lam} val {mval}", flush=True)
        tag = f"lam{str(lam).replace('.', 'p')}{args.tag_suffix}"
        out_dir = out_root / tag
        (out_dir / "ckpt").mkdir(parents=True, exist_ok=True)
        torch.save({
            "model_state": state,
            "stage": "p8-defense-policy",
            "lam": lam,
            "base": args.init,
            "val_metrics": mval,
        }, out_dir / "ckpt" / "final.pt")
        net = M.V3Net(in_channels=FB.CHANNELS); net.load_state_dict(state); net.eval()
        M.export_weights_for_js(net, str(out_dir / "export" / "final"), extra={
            "stage": "p8-defense-policy", "lam": lam, "base": args.init,
        })
        results.append({"lam": lam, "val": mval})
    (out_root / "summary.json").write_text(json.dumps({"base_val": m0, "results": results}, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
