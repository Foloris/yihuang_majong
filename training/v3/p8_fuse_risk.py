"""P8 防守精修：把训练后的 danger_ron 头线性融入 policy_discard 头。

因为 policy_discard 与 danger_ron 都是同一 tile 隐特征上的 1x1 卷积，可精确写成：
    policy_logit' = policy_logit - beta * mean_k(danger_logit_k)
再把融合后的权重存成普通 V3 模型，线上/评测无需额外推理开销或新接口。
"""
import argparse
import json
from pathlib import Path

import torch

import model as M

ROOT = Path(__file__).resolve().parents[2]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="training/.runs/p4-ppo-v1/ckpt/final.pt")
    ap.add_argument("--risk", default="training/.runs/p6-deploy/defense/risk_head/risk_head.pt")
    ap.add_argument("--beta", type=float, required=True)
    ap.add_argument("--out-dir", required=True)
    args = ap.parse_args()
    root = ROOT
    out_dir = root / args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    base_ck = torch.load(root / args.base, map_location="cpu", weights_only=False)
    risk_ck = torch.load(root / args.risk, map_location="cpu", weights_only=False)
    state = {k: v.clone() for k, v in base_ck["model_state"].items()}
    # 使用训练后的 danger 头
    state["danger_ron.weight"] = risk_ck["model_state"]["danger_ron.weight"].clone()
    state["danger_ron.bias"] = risk_ck["model_state"]["danger_ron.bias"].clone()
    # 融合：policy_discard 权重 (1,64,1) 减去 beta * mean_k(danger_ron (3,64,1))
    dw = state["danger_ron.weight"].float().mean(dim=0, keepdim=True)
    db = state["danger_ron.bias"].float().mean()
    state["policy_discard.weight"] = (state["policy_discard.weight"].float() - args.beta * dw).to(state["policy_discard.weight"].dtype)
    state["policy_discard.bias"] = (state["policy_discard.bias"].float() - args.beta * db).to(state["policy_discard.bias"].dtype)
    net = M.V3Net(in_channels=257)
    net.load_state_dict(state)
    net.eval()
    ck_dir = out_dir / "ckpt"
    ck_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "model_state": state,
        "stage": "p8-defense-fused",
        "base": args.base,
        "risk_head": args.risk,
        "beta": args.beta,
        "danger_val_auc": risk_ck.get("danger_val_auc"),
    }
    torch.save(payload, ck_dir / "final.pt")
    export_dir = out_dir / "export" / "final"
    if export_dir.exists():
        import shutil
        shutil.rmtree(export_dir)
    M.export_weights_for_js(net, str(export_dir), extra={
        "stage": "p8-defense-fused",
        "beta": args.beta,
        "base": args.base,
        "danger_val_auc": risk_ck.get("danger_val_auc"),
    })
    (out_dir / "summary.json").write_text(json.dumps({
        "beta": args.beta,
        "base": args.base,
        "risk": args.risk,
        "danger_val_auc": risk_ck.get("danger_val_auc"),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[FUSE] beta={args.beta} saved {out_dir}", flush=True)


if __name__ == "__main__":
    main()
