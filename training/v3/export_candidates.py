"""将 P3 各候选 checkpoint 导出为 JS 推理权重，供独立对弈开发评测选模。"""
import argparse
import json
import sys
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "v3"))
import model as M  # noqa: E402
import feature_builder as FB  # noqa: E402


def export_one(ckpt_path, out_dir):
    m = M.V3Net(in_channels=FB.CHANNELS).to("cpu")
    ck = torch.load(str(ckpt_path), map_location="cpu", weights_only=False)
    m.load_state_dict(ck["model_state"])
    M.export_weights_for_js(m, str(out_dir), extra={
        "source_checkpoint": str(ckpt_path),
        "stage": ck.get("stage"),
        "epoch": ck.get("epoch"),
        "global_step": ck.get("global_step"),
        "metrics": ck.get("metrics"),
    })
    return {
        "checkpoint": str(ckpt_path),
        "export_dir": str(out_dir),
        "stage": ck.get("stage"),
        "epoch": ck.get("epoch"),
        "global_step": ck.get("global_step"),
        "has_optimizer": ck.get("optimizer_state") is not None,
        "val_total": (ck.get("metrics") or {}).get("total_loss"),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run-dir", default="training/.runs/p3-resume-v3")
    ap.add_argument("--old-3a0", default="training/.runs/p3-pretrain-v2/ckpt/best_val_3a.pt")
    ap.add_argument("--out-root", default=None)
    args = ap.parse_args()
    run = (ROOT / args.run_dir).resolve()
    out_root = Path(args.out_root).resolve() if args.out_root else run / "export" / "candidates"
    out_root.mkdir(parents=True, exist_ok=True)
    sources = []
    if Path(args.old_3a0).exists():
        sources.append(("3a_epoch0_from_p2", Path(args.old_3a0)))
    for p, name in [
        (run / "ckpt" / "epochs" / "epoch_3a_1.pt", "3a_epoch1"),
        (run / "ckpt" / "best_val_3a.pt", "3a_best"),
        (run / "ckpt" / "last_3b.pt", "3b_last"),
        (run / "ckpt" / "best_val_3b.pt", "3b_best"),
        (run / "ckpt" / "best_val.pt", "global_best"),
    ]:
        if p.exists():
            sources.append((name, p))
    ep_dir = run / "ckpt" / "epochs"
    if ep_dir.exists():
        for p in sorted(ep_dir.glob("epoch_3b_*.pt")):
            sources.append((p.stem, p))
    manifest = []
    seen = set()
    for name, path in sources:
        key = str(path.resolve())
        if key in seen:
            continue
        seen.add(key)
        info = export_one(path, out_root / name)
        info["name"] = name
        manifest.append(info)
        print(f"exported {name} <- {path} (stage={info['stage']} epoch={info['epoch']} val={info['val_total']})")
    (out_root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"total candidates: {len(manifest)} -> {out_root}")


if __name__ == "__main__":
    main()
