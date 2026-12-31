#!/usr/bin/env python3
"""P4 阶段报告生成：训练曲线 + 独立对弈对比表 + 错误牌谱复盘摘要。

用法：
  python training/v3/p4_report.py --unit p4a \
    --run-dir training/.runs/p4-ppo-v1 \
    --cand-json training/.runs/p4-eval/p4a_core_2500.json \
    --cand-raw training/.runs/p4-eval/p4a_core_2500_raw.jsonl.gz \
    --baselines "3b_best=training/.runs/p4-eval/base3b_core_310.json,training/.runs/p4-eval/base3b_core_310_raw.jsonl.gz" \
    --multi-json training/.runs/p4-eval/p4a_multi_2500.json \
    --errors training/.runs/p4-eval/p4a_errors.json \
    --out-md training/.runs/p4-eval/p4a_report.md
"""
import argparse
import gzip
import json
import math
from pathlib import Path

ROUTE_WIN_KEYS = ["lan", "stars", "pairs", "toitoi", "pure", "pinghu"]


def load_json(path):
    if not path:
        return None
    p = Path(path)
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def wall_model_avg_from_raw(path):
    """读取 eval_p3 raw jsonl(.gz)，返回 wall -> model 风格每墙平均 net 与局数。"""
    if not path:
        return {}
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(p)
    opener = gzip.open if str(p).endswith(".gz") else open
    agg = {}
    with opener(p, "rt", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            r = json.loads(line)
            if r.get("style") != "model":
                continue
            w = int(r["wall"])
            a = agg.setdefault(w, [0.0, 0])
            a[0] += float(r["net"])
            a[1] += 1
    return {w: (s / n if n else 0.0) for w, (s, n) in agg.items() if n}


def paired_diff_from_raw(cand_raw, base_raw):
    a = wall_model_avg_from_raw(cand_raw)
    b = wall_model_avg_from_raw(base_raw)
    common = sorted(set(a) & set(b))
    diffs = [a[w] - b[w] for w in common]
    if len(diffs) < 2:
        return {"walls": len(diffs), "mean_diff": diffs[0] if diffs else 0.0, "ci95": 0.0,
                "ci95_low": 0.0, "ci95_high": 0.0}
    mean = sum(diffs) / len(diffs)
    var = sum((x - mean) ** 2 for x in diffs) / (len(diffs) - 1)
    ci = 1.959963984540054 * math.sqrt(var / len(diffs))
    return {"walls": len(diffs), "mean_diff": mean, "ci95": ci,
            "ci95_low": mean - ci, "ci95_high": mean + ci}


def style_row(name, st, paired=None):
    wt = st.get("win_types", {})
    def share(k):
        return 100.0 * float(wt.get(k, {}).get("share_of_wins", 0.0))
    row = {
        "name": name,
        "games": st.get("games", 0),
        "net_per_game": st.get("net_per_game", 0.0),
        "net_per_100_games": st.get("net_per_100_games", 0.0),
        "ci95": st.get("ci95_wall_cluster", 0.0),
        "paired_diff": paired.get("mean_diff") if paired else None,
        "paired_ci_low": paired.get("ci95_low") if paired else None,
        "paired_ci_high": paired.get("ci95_high") if paired else None,
        "paired_walls": paired.get("walls") if paired else None,
        "win_rate": st.get("win_rate", 0.0),
        "tsumo_rate": st.get("tsumo_rate", 0.0),
        "deal_in_rate": st.get("deal_in_rate", 0.0),
        "avg_win_gain": st.get("avg_win_gain", 0.0),
        "lan_share": share("lan"),
        "pairs_share": share("pairs"),
        "pinghu_share": share("pinghu"),
        "meld_rate": st.get("meld_rate", 0.0),
    }
    return row


def fmt_paired(row):
    if row["paired_diff"] is None:
        return "-"
    return (f"{row['paired_diff']:+.4f} [{row['paired_ci_low']:+.4f}, {row['paired_ci_high']:+.4f}]"
            f" (walls={row['paired_walls']})")


def markdown_eval_table(rows):
    lines = [
        "| 模型 | 局数 | 净分/局 | 每百局净分 | 净分95%CI | 相对候选配对差[95%CI] | 胡牌率% | 自摸率% | 放铳率% | 平均胡牌收益 | 十三烂% | 七对% | 平胡% | 副露率% |",
        "|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in rows:
        lines.append(
            f"| {r['name']} | {r['games']} | {r['net_per_game']:+.4f} | {r['net_per_100_games']:+.2f} | "
            f"±{r['ci95']:.4f} | {fmt_paired(r)} | {r['win_rate']*100:.2f} | {r['tsumo_rate']*100:.2f} | "
            f"{r['deal_in_rate']*100:.2f} | {r['avg_win_gain']:+.3f} | {r['lan_share']:.1f} | "
            f"{r['pairs_share']:.1f} | {r['pinghu_share']:.1f} | {r['meld_rate']*100:.1f} |"
        )
    return "\n".join(lines)


def summarize_training(records):
    if not records:
        return {"n_iters": 0}
    first, last = records[0], records[-1]
    last10 = records[-10:] if len(records) >= 10 else records
    def mean10(key):
        vals = [float(r.get(key, 0.0)) for r in last10]
        return sum(vals) / len(vals)
    out = {
        "n_iters": len(records),
        "iter_start": first.get("iter"),
        "iter_end": last.get("iter"),
        "games_start": first.get("total_games", 0) - first.get("games", 0),
        "games_end": last.get("total_games", 0),
        "start": {k: first.get(k) for k in ["avg_net", "win_rate", "deal_in_rate", "entropy", "approx_kl", "clip_frac", "lr", "ent_coef", "temp"]},
        "end": {k: last.get(k) for k in ["avg_net", "win_rate", "deal_in_rate", "entropy", "approx_kl", "clip_frac", "lr", "ent_coef", "temp"]},
        "last10_mean": {
            "avg_net": mean10("avg_net"),
            "win_rate": mean10("win_rate"),
            "deal_in_rate": mean10("deal_in_rate"),
            "entropy": mean10("entropy"),
            "approx_kl": mean10("approx_kl"),
            "clip_frac": mean10("clip_frac"),
        },
        "avg_net_min": min(float(r.get("avg_net", 0)) for r in records),
        "avg_net_max": max(float(r.get("avg_net", 0)) for r in records),
        "approx_kl_max": max(float(r.get("approx_kl", 0)) for r in records),
        "entropy_min": min(float(r.get("entropy", 0)) for r in records),
        "peak_mem_mb": max(float(r.get("peak_mem_mb", 0)) for r in records),
        "rollout_s_sum": sum(float(r.get("rollout_s", 0)) for r in records),
        "train_s_sum": sum(float(r.get("train_s", 0)) for r in records),
        "elapsed_s": last.get("elapsed_s"),
        "iters_with_auto_adjust": [r.get("iter") for r in records if r.get("auto_adjust")],
        "lineup_counts_first": first.get("lineup_counts"),
        "samples_mean": sum(int(r.get("samples", 0)) for r in records) / len(records),
    }
    return out


def load_baselines(spec, cand_json):
    out = []
    if not spec:
        return out
    for item in spec.split(";"):
        item = item.strip()
        if not item:
            continue
        name, rest = item.split("=", 1)
        jpath, rpath = rest.split(",", 1)
        js = load_json(jpath)
        if not js:
            continue
        st = js.get("styles", {}).get("model")
        if not st:
            continue
        pd = paired_diff_from_raw(cand_raw_global, rpath) if rpath and Path(rpath).exists() else None
        out.append(style_row(name.strip(), st, pd))
    return out


def error_summary(err):
    if not err:
        return None
    cases = err.get("cases", [])
    rows = []
    all_dec = 0
    dec_danger_cand = []
    dec_danger_base = []
    base_better_safer = 0
    base_compared = 0
    for c in cases:
        ds = c.get("decisions") or []
        last = ds[-1] if ds else None
        result = c.get("result") or {}
        row = {
            "wall": c.get("wall"), "rotation": c.get("rotation"), "seat": c.get("modelSeat"),
            "raw_net": c.get("rawNet"), "replay_match": c.get("replay_match"),
            "dealIn": result.get("dealIn"), "win": result.get("win"), "turn": result.get("turn"),
            "n_decisions": len(ds),
        }
        if last:
            cd = (last.get("chosen_danger") or {}).get("max_ron_prob")
            b = last.get("baseline") or {}
            bd = (b.get("chosen_danger") or {}).get("max_ron_prob") if b else None
            row.update({
                "last_turn": last.get("turn"), "chosen": last.get("chosen"),
                "chosen_prob": last.get("chosen_prob"), "chosen_danger": cd,
                "baseline_chosen": b.get("chosen") if b else None,
                "baseline_danger": bd,
            })
        rows.append(row)
        for d in ds:
            all_dec += 1
            cd = (d.get("chosen_danger") or {}).get("max_ron_prob")
            if cd is not None:
                dec_danger_cand.append(cd)
            b = d.get("baseline") or {}
            bd = (b.get("chosen_danger") or {}).get("max_ron_prob") if b else None
            if bd is not None and cd is not None:
                base_compared += 1
                dec_danger_base.append(bd)
                if bd + 1e-12 < cd:
                    base_better_safer += 1
    return {
        "n_cases": len(cases), "n_all_decisions": all_dec,
        "mean_chosen_danger_last": (sum((r.get("chosen_danger") or 0.0) for r in rows if r.get("chosen_danger") is not None) /
                                     max(1, sum(1 for r in rows if r.get("chosen_danger") is not None))),
        "mean_baseline_danger_last": (sum((r.get("baseline_danger") or 0.0) for r in rows if r.get("baseline_danger") is not None) /
                                      max(1, sum(1 for r in rows if r.get("baseline_danger") is not None))),
        "decision_pairs_with_baseline": base_compared,
        "baseline_safer_count": base_better_safer,
        "mean_danger_cand_all": (sum(dec_danger_cand) / len(dec_danger_cand)) if dec_danger_cand else None,
        "mean_danger_base_all": (sum(dec_danger_base) / len(dec_danger_base)) if dec_danger_base else None,
        "rows": rows,
    }


def main():
    global cand_raw_global
    ap = argparse.ArgumentParser()
    ap.add_argument("--unit", default="p4")
    ap.add_argument("--run-dir", default="training/.runs/p4-ppo-v1")
    ap.add_argument("--cand-json", default=None)
    ap.add_argument("--cand-raw", default=None)
    ap.add_argument("--baselines", default="")
    ap.add_argument("--multi-json", default=None)
    ap.add_argument("--errors", default=None)
    ap.add_argument("--iter-start", type=int, default=None)
    ap.add_argument("--iter-end", type=int, default=None)
    ap.add_argument("--out-md", default=None)
    ap.add_argument("--out-json", default=None)
    args = ap.parse_args()
    cand_raw_global = args.cand_raw

    sr = Path(args.run_dir) / "summary.json"
    hist = load_json(sr) or []
    if args.iter_start is not None:
        hist = [r for r in hist if int(r.get("iter", 0)) >= args.iter_start]
    if args.iter_end is not None:
        hist = [r for r in hist if int(r.get("iter", 0)) <= args.iter_end]
    tr = summarize_training(hist)

    cand = load_json(args.cand_json)
    eval_rows = []
    if cand:
        st_model = cand["styles"]["model"]
        eval_rows.append(style_row(f"{args.unit} model（候选）", st_model, None))
        if "v2" in cand["styles"]:
            eval_rows.append(style_row("v2（同桌）", cand["styles"]["v2"], cand["paired"]["model"].get("v2")))
        for name in ["rules", "v1"]:
            if name in cand["styles"]:
                eval_rows.append(style_row(name, cand["styles"][name], cand["paired"]["model"].get(name)))
        eval_rows.extend(load_baselines(args.baselines, cand))

    multi_rows = []
    multi = load_json(args.multi_json)
    if multi:
        for nm in multi["styles"].keys():
            pd = multi["paired"]["model"].get(nm) if nm != "model" else None
            multi_rows.append(style_row(nm, multi["styles"][nm], pd))

    err = load_json(args.errors)
    esum = error_summary(err)

    md = [f"# P4 阶段汇报：{args.unit}", ""]
    md += ["## 1. 训练曲线摘要", ""]
    if tr.get("n_iters", 0) > 0:
        md += [
            f"- 轮次 {tr['iter_start']} → {tr['iter_end']}（共 {tr['n_iters']} 轮），累计对局 {tr['games_start']} → {tr['games_end']} 局；每轮样本均值 {tr['samples_mean']:.1f}",
            f"- 起始：avg_net={tr['start']['avg_net']}, win_rate={tr['start']['win_rate']}, deal_in_rate={tr['start']['deal_in_rate']}, entropy={tr['start']['entropy']}, approx_kl={tr['start']['approx_kl']}, clip_frac={tr['start']['clip_frac']}, lr={tr['start']['lr']}, ent_coef={tr['start']['ent_coef']}, temp={tr['start']['temp']}",
            f"- 结束：avg_net={tr['end']['avg_net']}, win_rate={tr['end']['win_rate']}, deal_in_rate={tr['end']['deal_in_rate']}, entropy={tr['end']['entropy']}, approx_kl={tr['end']['approx_kl']}, clip_frac={tr['end']['clip_frac']}, lr={tr['end']['lr']}, ent_coef={tr['end']['ent_coef']}, temp={tr['end']['temp']}",
            f"- 末 10 轮均值：avg_net={tr['last10_mean']['avg_net']:.4f}, win_rate={tr['last10_mean']['win_rate']:.4f}, deal_in_rate={tr['last10_mean']['deal_in_rate']:.4f}, entropy={tr['last10_mean']['entropy']:.4f}, approx_kl={tr['last10_mean']['approx_kl']:.5f}, clip_frac={tr['last10_mean']['clip_frac']:.4f}",
            f"- 范围：avg_net min/max={tr['avg_net_min']:+.4f}/{tr['avg_net_max']:+.4f}, approx_kl max={tr['approx_kl_max']:.5f}, entropy min={tr['entropy_min']:.4f}",
            f"- 耗时：rollout 合计 {tr['rollout_s_sum']:.1f}s，train 合计 {tr['train_s_sum']:.1f}s，本轮运行 elapsed={tr['elapsed_s']}s；峰值显存={tr['peak_mem_mb']}MB",
            f"- 自动调整轮次：{tr['iters_with_auto_adjust'] or '无'}；lineup_counts[首轮]={tr['lineup_counts_first']}",
        ]
    else:
        md.append("- 无训练记录")
    md.append("")

    md += ["## 2. 独立对弈对比表（核心桌）", ""]
    if eval_rows:
        md.append(markdown_eval_table(eval_rows))
    else:
        md.append("- 暂无评测")
    md.append("")
    if multi_rows:
        md += ["### 多风格桌（9 风格循环差集）", "", markdown_eval_table(multi_rows), ""]

    md += ["## 3. 典型大负分局错误牌谱摘要", ""]
    if esum:
        md += [
            f"- 案例数={esum['n_cases']}，总决策数={esum['n_all_decisions']}；最后一手候选平均 chosen_danger={esum['mean_chosen_danger_last']:.4f}，baseline 平均 chosen_danger={esum['mean_baseline_danger_last']:.4f}",
            f"- 同状态对比：可配对决策数={esum['decision_pairs_with_baseline']}，baseline 选择更安全牌（危险度更低）次数={esum['baseline_safer_count']}；全决策平均危险度 candidate={esum['mean_danger_cand_all']}, baseline={esum['mean_danger_base_all']}",
            "",
            "| wall | rot | seat | rawNet | dealIn | 决策数 | 最后一手 | chosen_danger | baseline 选择 | baseline_danger |",
            "|---:|---:|---:|---:|---|---:|---|---:|---|---:|",
        ]
        for r in esum["rows"]:
            md.append(
                f"| {r['wall']} | {r['rotation']} | {r['seat']} | {r['raw_net']} | {r.get('dealIn')} | {r['n_decisions']} | "
                f"{r.get('chosen')} (p={r.get('chosen_prob')}) | {r.get('chosen_danger')} | "
                f"{r.get('baseline_chosen')} | {r.get('baseline_danger')} |"
            )
    else:
        md.append("- 暂无错误牌谱抽检")
    md.append("")

    out_json = {"unit": args.unit, "training": tr, "eval_rows": eval_rows, "multi_rows": multi_rows, "errors": esum}
    if args.out_json:
        Path(args.out_json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out_json).write_text(json.dumps(out_json, ensure_ascii=False, indent=2), encoding="utf-8")
    text = "\n".join(md)
    if args.out_md:
        Path(args.out_md).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out_md).write_text(text, encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
