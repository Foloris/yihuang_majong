"""根据训练日志、验证/测试指标、独立对局评测、专项场景与错误案例生成最终中文报告。"""
import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUN = ROOT / "training/.runs/p3-resume-v3"
EVAL = ROOT / "training/.runs/p3-eval"
SPECIAL = ROOT / "training/.runs/p3-special"
DOCS = ROOT / "docs"
ROUTE_LABELS = ["平胡", "十三烂", "七对", "对对胡", "清一色"]
STYLE_LABELS = {
    "model": "model(V3)", "rules": "rules(规则基线)", "v1": "v1(V1模型)", "v2": "v2(V2模型)",
    "balanced": "balanced(均衡陪练)", "lan": "lan(十三烂偏好)", "pairs": "pairs(七对偏好)",
    "speed": "speed(快攻)", "careful": "careful(保守)", "pure": "pure(清一色偏好)", "triplets": "triplets(对对偏好)",
    "attack": "attack(激进)",
}
TILE_NAMES = []
for s in ["万", "筒", "条"]:
    for n in range(1, 10):
        TILE_NAMES.append(f"{n}{s}")
TILE_NAMES += ["东", "南", "西", "北", "中", "发", "白"]


def f(x, nd=4):
    if x is None:
        return "-"
    if isinstance(x, float):
        if x != x:
            return "NaN"
        return f"{x:.{nd}f}"
    return str(x)


def load_json(path, default=None):
    p = Path(path)
    if not p.exists():
        return default
    return json.loads(p.read_text(encoding="utf-8"))


def load_logs():
    rows = []
    p = RUN / "train_log.jsonl"
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rows.append(json.loads(line))
    return rows


def style_table(eval_obj, styles=None):
    if not eval_obj:
        return "_（缺少评测结果文件）_"
    styles = styles or list(eval_obj["styles"].keys())
    lines = [
        "| 风格 | 局数 | 平均净分/局 | 每100局净分 | 95%CI(牌山聚类) | 胡牌率 | 自摸率 | 放铳率 | 被自摸率 | 流局率 | 平均胡牌收益 | 平均放铳损失 | 平均胡牌巡目 | 平均听牌巡目 | 听牌率 | 听牌平均有效枚 | 副露率 |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for st in styles:
        r = eval_obj["styles"].get(st)
        if not r:
            continue
        lines.append(
            f"| {STYLE_LABELS.get(st, st)} | {r['games']} | {r['net_per_game']:+.4f} | {r['net_per_100_games']:+.2f} | "
            f"±{r['ci95_wall_cluster']:.4f} | {r['win_rate']*100:.2f}% | {r['tsumo_rate']*100:.2f}% | "
            f"{r['deal_in_rate']*100:.2f}% | {r['dealt_tsumo_rate']*100:.2f}% | {r['draw_rate']*100:.2f}% | "
            f"{r['avg_win_gain']:.3f} | {r['avg_deal_in_loss']:.3f} | {r['avg_win_turn']:.2f} | "
            f"{r['avg_tenpai_turn']:.2f} | {r['tenpai_rate']*100:.1f}% | {r['avg_tenpai_outs']:.2f} | "
            f"{r['meld_rate']*100:.2f}% |"
        )
    return "\n".join(lines)


def paired_table(eval_obj, base="model", styles=None):
    if not eval_obj:
        return "_（缺少评测结果文件）_"
    styles = styles or [s for s in eval_obj["styles"].keys() if s != base]
    lines = [
        f"| 对比 | 配对牌山数 | 净分差/局（{base}-对手） | 95%CI下界 | 95%CI上界 | 是否下界>0 |",
        "|---|---:|---:|---:|---:|---|",
    ]
    for st in styles:
        p = eval_obj["paired"].get(base, {}).get(st)
        if not p:
            continue
        ok = "是" if p["ci95_low"] > 0 else "否"
        lines.append(f"| {base} - {st} | {p['walls']} | {p['mean_diff']:+.4f} | {p['ci95_low']:+.4f} | {p['ci95_high']:+.4f} | {ok} |")
    return "\n".join(lines)


def win_type_table(eval_obj, styles=None):
    if not eval_obj:
        return "_（缺少评测结果文件）_"
    styles = styles or list(eval_obj["styles"].keys())
    keys = [("pinghu", "平胡"), ("lan", "十三烂"), ("pairs", "七对"), ("toitoi", "对对胡"), ("pure", "清一色"), ("stars", "七星")]
    lines = ["| 风格 | 指标 | " + " | ".join(x[1] for x in keys) + " |",
             "|---|---|" + "---:|" * len(keys)]
    for st in styles:
        r = eval_obj["styles"].get(st)
        if not r:
            continue
        wt = r["win_types"]
        lines.append(f"| {st} | 和牌占比(占和牌) | " + " | ".join(
            f"{wt[k]['share_of_wins']*100:.1f}%" if k in wt else "-" for k, _ in keys) + " |")
        lines.append(f"| {st} | 成功率(和牌/局) | " + " | ".join(
            f"{wt[k]['win_rate']*100:.2f}%" if k in wt else "-" for k, _ in keys) + " |")
        lines.append(f"| {st} | 该型和牌时净分/局 | " + " | ".join(
            f"{wt[k]['net_per_game_on_type_wins']:+.2f}" if k in wt else "-" for k, _ in keys) + " |")
        lines.append(f"| {st} | 含该型和牌的净分/总局 | " + " | ".join(
            f"{wt[k]['net_per_game_all']:+.3f}" if k in wt else "-" for k, _ in keys) + " |")
    return "\n".join(lines)


def route_tendency_table(eval_obj, styles=None):
    if not eval_obj:
        return "_（缺少评测结果文件）_"
    styles = styles or list(eval_obj["styles"].keys())
    routes = ["standard", "lan", "stars", "pairs", "pure", "triplets", "honors"]
    lines = ["| 风格 | 出牌决策点 | " + " | ".join(routes) + " |",
             "|---|---:|" + "---:|" * len(routes)]
    for st in styles:
        r = eval_obj["styles"].get(st)
        if not r:
            continue
        rt = r["route_tendency_midgame"]
        lines.append(f"| {st} | {rt['decisions']} | " + " | ".join(
            f"{rt['by_route'][q]*100:.1f}%" for q in routes) + " |")
    return "\n".join(lines)


def threat_table(eval_obj, styles=None):
    if not eval_obj:
        return "_（缺少评测结果文件）_"
    styles = styles or list(eval_obj["styles"].keys())
    lines = [
        "| 风格 | 无2+副露威胁净分/局 | 对手2+副露威胁局数(占比) | 威胁下净分/局 | 对手同花色2+副露威胁局数 | 同花色威胁净分/局 |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for st in styles:
        r = eval_obj["styles"].get(st)
        if not r:
            continue
        t = r["big_hand_threat"]
        lines.append(f"| {st} | {t['no_threat_melds2_net_per_game']:+.4f} | "
                     f"{t['threat_melds2_games']} ({t['threat_melds2_games_share']*100:.1f}%) | "
                     f"{t['threat_melds2_net_per_game']:+.4f} | {t['threat_same_suit_games']} | "
                     f"{t['threat_same_suit_net_per_game']:+.4f} |")
    return "\n".join(lines)


def candidate_table(cand):
    if not cand or not cand.get("rows"):
        return "_（缺少候选开发集汇总）_"
    lines = [
        "| 候选 | 验证总loss | 策略Top1 | 开发集1 250牌山 净分/局(±CI) | 开发集1 vs V2差[95%CI] | 开发集2 500牌山 净分/局(±CI) | 开发集2 vs V2差[95%CI] | 说明 |",
        "|---|---:|---:|---:|---|---:|---|---|",
    ]
    for r in cand["rows"]:
        def cell(key, diff=True):
            d = r.get(key)
            if not d:
                return "-"
            if not diff:
                return f"{d['net_per_game']:+.4f} (±{d['ci95']:.4f})"
            return f"{d['v2_diff']:+.4f} [{d['v2_ci_low']:+.4f},{d['v2_ci_high']:+.4f}]"
        lines.append(
            f"| {r['candidate']} ({r['label']}) | {f(r.get('val_total'),4)} | {f(r.get('val_policy_acc'),4)} | "
            f"{cell('dev1', False)} | {cell('dev1')} | {cell('dev2', False)} | {cell('dev2')} | {r.get('note','')} |"
        )
    return "\n".join(lines)


def training_table(logs):
    lines = [
        "| 阶段 | Epoch | 有效权重高质量占比 | 训练总loss | policy | value | tenpai | route | danger_ron | danger_pts | belief | 验证总loss | policy_acc | top3_acc | 策略熵 | hi_acc | val_MAE | val_corr | tenpai_AUC | route_AUC_mean | danger_AUC | danger_PR_AUC | danger_ECE15 | belief子集MSE | 均匀基线MSE | 容量先验MSE | samples/s | 训练秒 | GPU均值 | 显存峰值MB |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for rec in logs:
        tr = rec.get("train") or {}
        v = rec.get("val") or {}
        tl = tr.get("losses") or {}
        bl = (v.get("belief_lan_honor_subset") or {})
        gpu = tr.get("gpu") or {}
        lines.append(
            f"| {rec.get('stage')} | {int(rec.get('epoch', 0))+1} | "
            f"{f(tr.get('policy_hi_weight_share'), 4)}{'*' if rec.get('stage')=='3a' else ''} | "
            f"{f(tl.get('total'), 4)} | {f(tl.get('policy'), 4)} | {f(tl.get('value'), 4)} | "
            f"{f(tl.get('opp_tenpai'), 4)} | {f(tl.get('opp_route'), 4)} | {f(tl.get('danger_ron'), 4)} | "
            f"{f(tl.get('danger_pts'), 4)} | {f(tl.get('belief'), 4)} | {f(v.get('total_loss'), 4)} | "
            f"{f(v.get('policy_acc'), 4)} | {f(v.get('policy_top3_acc'), 4)} | {f(v.get('policy_entropy'), 4)} | "
            f"{f(v.get('policy_acc_hi_styles'), 4)} | {f(v.get('value_mae'), 4)} | {f(v.get('value_corr'), 4)} | "
            f"{f(v.get('opp_tenpai_auc_mean'), 4)} | {f(v.get('opp_route_auc_mean'), 4)} | "
            f"{f(v.get('danger_auc'), 4)} | {f(v.get('danger_pr_auc'), 4)} | {f(v.get('danger_ece15'), 6)} | "
            f"{f(bl.get('mse_pred'), 4)} | {f(bl.get('mse_uniform'), 4)} | {f(bl.get('mse_capacity_prior'), 4)} | "
            f"{f(tr.get('samples_per_sec'), 0)} | {f(tr.get('seconds'), 1)} | "
            f"{f(gpu.get('gpu_util_avg'), 1)}% | {f(gpu.get('torch_mem_allocated_max_mb'), 1)} |"
        )
    return "\n".join(lines)


def val_metrics_block(metrics):
    if not metrics:
        return "_（缺少验证/测试指标）_"
    bl = metrics.get("belief_lan_honor_subset") or {}
    diag = metrics.get("belief_diag") or {}
    lines = [
        f"- 综合: policy_acc={f(metrics.get('policy_acc'),4)}, top3={f(metrics.get('policy_top3_acc'),4)}, "
        f"policy_entropy={f(metrics.get('policy_entropy'),4)}, hi_acc={f(metrics.get('policy_acc_hi_styles'),4)}, "
        f"value_MAE={f(metrics.get('value_mae'),4)}, value_MSE={f(metrics.get('value_mse'),4)}, "
        f"value_corr={f(metrics.get('value_corr'),4)}",
        f"- 对手听牌: AUC={f(metrics.get('opp_tenpai_auc_mean'),4)}, PR-AUC={f(metrics.get('opp_tenpai_pr_auc_mean'),4)}, "
        f"pos_rate={metrics.get('opp_tenpai_pos_rate')}",
        f"- 对手路线: 平均AUC={f(metrics.get('opp_route_auc_mean'),4)}, 平均PR-AUC={f(metrics.get('opp_route_pr_auc_mean'),4)}",
        "  - 各路线(平胡/十三烂/七对/对对胡/清一色) AUC=" +
        ", ".join(f"{ROUTE_LABELS[i]} {f(x,4)}" for i, x in enumerate(metrics.get("opp_route_auc_per_route", []))),
        "  - 各路线 PR-AUC=" +
        ", ".join(f"{ROUTE_LABELS[i]} {f(x,4)}" for i, x in enumerate(metrics.get("opp_route_pr_auc_per_route", []))),
        "  - 各路线正样本率=" +
        ", ".join(f"{ROUTE_LABELS[i]} {f(x,4)}" for i, x in enumerate(metrics.get("opp_route_pos_rate_per_route", []))),
        f"- 放铳危险度: ROC-AUC={f(metrics.get('danger_auc'),4)}, PR-AUC={f(metrics.get('danger_pr_auc'),4)}, "
        f"pos_rate={f(metrics.get('danger_pos_rate'),5)}, mean_pred={f(metrics.get('danger_mean_pred'),5)}, "
        f"Brier={f(metrics.get('danger_brier'),6)}, ECE15={f(metrics.get('danger_ece15'),6)}, "
        f"subset_entries={metrics.get('danger_subset_entries')}",
        f"- 放铳损失: MAE_all={f(metrics.get('danger_pts_mae_all'),4)}, MAE_nonzero={f(metrics.get('danger_pts_mae_nonzero'),4)}",
        f"- 隐藏牌: belief_KL={f(metrics.get('belief_kl'),4)}, belief_MSE={f(metrics.get('belief_mse'),4)}; "
        f"diag={json.dumps(diag, ensure_ascii=False)}（diag.invalid_tiles 是 unseen=0、已被 mask 的位置计数，不参与损失/MSE）",
        f"- 十三烂且字牌未见3~4张子集: pairs={bl.get('pairs')}, model_MSE={f(bl.get('mse_pred'),4)}, "
        f"uniform_MSE={f(bl.get('mse_uniform'),4)}, capacity_prior_MSE(真实牌山总量W)={f(bl.get('mse_capacity_prior'),4)}, "
        f"capacity_prior_MSE(可见牌山通道反量化)={f(bl.get('mse_capacity_prior_visible'),4)}",
        f"  - 相对均匀改善={f((bl.get('improvement_vs_uniform') or 0)*100,2)}%, "
        f"相对容量先验改善={f((bl.get('improvement_vs_capacity_prior') or 0)*100,2)}%, "
        f"target_mean_wall={f(bl.get('target_mean_wall'),4)}, pred_mean_wall={f(bl.get('pred_mean_wall'),4)}, "
        f"uniform_mean={f(bl.get('uniform_mean_wall'),4)}",
    ]
    return "\n".join(lines)


def scenario_summary_table(scenarios, group_filter=None):
    lines = ["| 场景 | 巡目 | 手牌 | 十三烂(向听/进张/改良数) | 平胡(向听/进张/改良数) | 七对(向听/进张) | V1 | V2 | V3 | V3概率 | 状态价值 |",
             "|---|---:|---|---|---|---|---|---|---|---:|---:|"]
    for s in scenarios:
        if group_filter and s["group"] != group_filter:
            continue
        rc = s["routes_current"]
        def rs(route, mode="lan_std"):
            r = rc.get(route)
            if not r or not r.get("available"):
                return "-"
            if mode == "pairs":
                return f"{r['shanten']}/{r['outs']}"
            return f"{r['shanten']}/{r['outs']}/{r['improveCount']}"
        def act(a):
            return f"{a['type']}:{a['tile']}" if a.get("tile") else a["type"]
        lines.append(
            f"| {s['id']} {s['title']} | {s['turn']} | {''.join(s['hand']['tiles'])} | "
            f"{rs('lan')} | {rs('standard')} | {rs('pairs','pairs')} | "
            f"{act(s['v1_action'])} | {act(s['v2_action'])} | {act(s['v3_action'])} | "
            f"{f(s['v3_action_prob'],3)} | {f(s['state_value_v3'],3)} |"
        )
    return "\n".join(lines)


def scenario_detail(s, compact=True):
    rc = s["routes_current"]
    lines = [f"### {s['id']} {s['title']}", "", f"- 说明：{s['description']}",
             f"- 巡目：{s['turn']}；剩余牌山：{s['wallRemaining']}；手牌：`{' '.join(s['hand']['tiles'])}`；"
             f"副露：{s['hand']['melds'] or '无'}",
             "- 已知可见牌(张数,未见)：",
             "  " + "；".join(f"{x['tile']}x{x['visible']}(余{x['unseen']})" for x in s["visibleSummary"]) if s["visibleSummary"] else "  无",
             "",
             "| 路线 | 向听 | 有效进张枚数 | 改良种数 | 改良收益 | 该路线最佳切牌 | 直接进张 | 改良进张(摸→打，改良后枚数) |",
             "|---|---:|---:|---:|---:|---|---|---|"]
    for route in ["standard", "lan", "stars", "pairs", "pure", "triplets", "honors"]:
        r = rc.get(route)
        if not r or not r.get("available"):
            lines.append(f"| {route} | - | - | - | - | - | - | {r.get('reason') if r else 'N/A'} |")
            continue
        direct = ",".join(x["tile"] for x in r.get("directTiles", [])) or "-"
        imp = "; ".join(f"{x['draw']}→{x['cut']}({x['outsAfter']})" for x in r.get("improveTiles", [])[:8]) or "-"
        lines.append(f"| {route} | {r['shanten']} | {r['outs']} | {r['improveCount']} | {f(r['improveGain'],2)} | "
                     f"{r['bestCut']['tile']} | {direct} | {imp} |")
    lines += ["", f"- V1 选择：`{s['v1_action']}`，V1 Policy概率={f(s.get('v1_action_prob'),3)}；"
                    f"V2 选择：`{s['v2_action']}`，V2 Policy概率={f(s.get('v2_action_prob'),3)}；"
                    f"V3 选择：`{s['v3_action']}`，V3 Policy概率={f(s['v3_action_prob'],3)}；"
                    f"V3 状态价值={f(s['state_value_v3'],3)}（状态最终净得分回归，不是动作 EV）。",
              "- V3 候选表（候选按 V3 Policy 概率排序）：",
              "",
              "| 切牌 | V3概率 | V1分数 | V2分数 | 切后各路线向听(std/lan/stars/pairs/pure/triplets/honors) |",
              "|---|---:|---:|---:|---|"]
    for c in s["candidate_table"][:8]:
        sh = c["shanten_after_cut"]
        shs = "/".join(str(sh.get(r, "-")) for r in ["standard", "lan", "stars", "pairs", "pure", "triplets", "honors"])
        lines.append(f"| {c['tile']} | {f(c['v3_prob'],4)} | {f(c['v1_score'],3)} | {f(c['v2_score'],3)} | {shs} |")
    danger = s.get("danger_ron_by_candidate") or {}
    chosen_tile = s["v3_action"].get("tile")
    chosen_danger = danger.get(chosen_tile) if chosen_tile else None
    lines += ["", "- V3 对手预测（相对下/对/上家）与危险度："]
    for op in s["opp_tenpai"]:
        rp = s["opp_route_probs"][op["rel"]]
        top_r = sorted(rp.items(), key=lambda kv: -kv[1])[:3]
        lines.append(f"  - {op['rel']}: P(听牌)={f(op['p_tenpai'],3)}; 路线概率 " +
                     ", ".join(f"{k}={f(v,3)}" for k, v in top_r))
    if chosen_tile:
        lines.append(f"  - V3 选择打 {chosen_tile}：危险度预测 max_ron_prob={f((chosen_danger or {}).get('max_ron_prob'),4)}, "
                     f"prev_expected_pts_if_ron={f((chosen_danger or {}).get('prev_expected_pts_if_ron'),3)}；"
                     f"所有候选危险度: " + ", ".join(f"{k}:{f(v['max_ron_prob'],3)}" for k, v in danger.items()))
    lines.append(f"  - 隐蔽牌预测：字牌牌山期望 {json.dumps(s.get('belief_wall_honors'), ensure_ascii=False)}；"
                 f"逐牌守恒最大误差={f(s.get('belief_conservation_max_err'),8)}")
    lines.append("")
    return "\n".join(lines)


def build_lan_report(scenarios):
    lines = ["# 十三烂与平胡动态转换专项分析报告", "",
             "## 口径说明", "",
             "- 本报告使用 14 个构造的中局场景，逐项输出路线向听、直接有效进张、改良进张、剩余有效枚数、V1/V2/V3 选择、Policy 概率、状态价值与对手预测。",
             "- **V3 没有逐动作 EV 输出**：`v3_prob` 是 Policy Head 的合法动作 softmax 概率（不是 EV），`state_value` 是 Value Head 对当前状态最终净得分的回归值（不是动作收益）。本报告不把 Policy 概率伪装成 EV。",
             "- 路线统计定义：对当前 14 张手牌枚举所有合法切牌，分别用规则路线分析器 `routes.analyze` 计算切后状态；取该路线“向听最小、同向听有效枚数最大”的切牌作为该路线最佳切牌。",
             "- 直接进张：摸入后使向听下降-1 的牌；有效枚数：直接进张在未见牌中的剩余总枚数；改良进张：不降低向听但摸后打一可提高有效枚数的牌（`improveCount` 为种数，`improveGain` 为加权改良收益）。",
             "- 路线选择率的统计区分见总结报告：最终和牌牌型占比（和牌标签）与中途路线倾向（出牌决策点向听最小路线占比）不是同一指标。", "",
             "## 场景总览", "", scenario_summary_table(scenarios, "lan_standard"), "",
             "## 重点：L06 的 1 万/6 万改良进张", "",
             "- **摸牌前（13 张，手牌含 1 万(0)、6 万(5) 及 1/4/7 筒、1/4/7 条、5 张不同字牌）**：规则分析器 `routes.analyze('lan')` 给出 shanten=0、直接进张=9 万/北/发共 12 枚；`improvements` 明确列出 **摸 4 万(3) → 打 6 万(5)，切后有效进张 12→18 枚**（同为十三烂向听 0，但每巡和牌概率提高），这是“保留 1、6 摸 4 打 6 形成 1、4”的改良进张依据。",
             "- **摸入 4 万后的 14 张决策状态（L06 场景）**：手牌为 1/4/6 万、1/4/7 筒、1/4/7 条、东/南/西/中/白；V3 以 Policy 概率 0.982 选择打 6 万，切后十三烂向听 0，直接进张为 **7 万、8 万、9 万、北、发共 18 枚**——即形成 1、4 万后保留向 7/8/9 万延伸的后续选择。", "",
             "下表列出该场景各路线当前的分析与 V1/V2/V3 选择：", ""]
    l06 = next((s for s in scenarios if s["id"] == "L06"), None)
    if l06:
        for route in ["lan", "standard"]:
            r = l06["routes_current"].get(route, {})
            if r.get("available"):
                lines.append(f"- {route}: bestCut={r['bestCut']['tile']}, shanten={r['shanten']}, outs={r['outs']}, "
                             f"improveCount={r['improveCount']}, improveGain={f(r['improveGain'],2)}；"
                             f"direct={','.join(x['tile'] for x in r['directTiles']) or '-'}；"
                             f"improve={'; '.join(x['draw'] + '→' + x['cut'] + '(' + str(x['outsAfter']) + ')' for x in r['improveTiles'][:12]) or '-'}")
        lines.append(f"- L06 V1/V2/V3：`{l06['v1_action']}` / `{l06['v2_action']}` / `{l06['v3_action']}`；V3状态价值={f(l06['state_value_v3'],3)}。")
        lines.append("- 说明：切后已听十三烂时 `improveCount=0` 属正常（向听不降）；本次核对的关键是切后 `directTiles` 含 7/8/9 万且总有效枚数为 18，以及摸牌前分析器确实把 4 万计为“打 6 万提高有效枚数”的改良进张。V3 仅输出 Policy 概率（0.982）与状态价值（0.552），不输出动作 EV。")
    else:
        lines.append("_未找到 L06 场景数据_")
    lines += ["", "## 各场景详细输出", ""]
    for s in scenarios:
        if s["group"] == "lan_standard":
            lines.append(scenario_detail(s))
    lines += ["## 专项结论与限制", "",
              "- 纯监督行为克隆的 Policy 目标是陪练动作分布（v2/balanced 加权），不是直接优化“长期净得分”；V1/V2/V3 的选择差异仅反映各自策略先验，不能单独证明某一手更优。",
              "- 本专项场景为确定性构造样本，未做统计置信区间；完整强度对照请见 10000 牌山独立对弈报告。",
              "- 模型已具备 7 路线手牌向听/进张/改良特征（D_ROUTE），且对手分立副露、舍牌手切/摸切、事件序 prior 与 CALL_WAIT 均在输入中；是否真正学会动态切换需结合对弈结果与错误案例判断。",
              "- 对测试集/验证集的独立指标显示路线识别稀有类（七对/清一色）仍偏弱，建议在 P4 前补充稀有路线样本权重/平衡采样与反事实评估。", ""]
    return "\n".join(lines)


def build_opp_report(summary, scenarios):
    lines = ["# 对手预测与危险度分析报告", "",
             "## 1. 验证/测试集指标（联合训练后最佳 checkpoint）", ""]
    stages = summary.get("stages", {}) if summary else {}
    for stage in ["3a", "3b"]:
        st = stages.get(stage, {})
        mv = (st.get("best_val") or {}).get("metrics")
        if mv:
            lines += [f"### {stage} 最佳验证集（epoch={st.get('best_val', {}).get('epoch')}）", val_metrics_block(mv), ""]
        mt = st.get("test")
        if mt:
            lines += [f"### {stage} 测试集（test split，独立 10000 局）", val_metrics_block(mt), ""]
    lines += ["## 2. 关于指标异常的排查与修复", "",
              "- **容量先验 MSE=1463.28 的根因**：旧评估代码 `U = counts.sum(dim=(1,2), keepdim=True)` 形状为 `(B,1,1)`，与 `u`/`wall` 的 `(B,34)` 相乘时广播成 `(B,B,34)`，再与 `(B,34)` 广播相减，MSE 被平方放大到 1463；已改为 `W = wall.sum(dim=1)`、`U = counts.sum(dim=(1,2), keepdim=False)` 后 `cap = u * (W/U).unsqueeze(1)`，形状 `(B,34)`。修复后容量先验 MSE 恢复到约 0.82（与字牌在牌山/暗手的分布量级一致）。",
              "- 隐藏牌归一化：`belief = softmax(logits, dim=1) * unseen`，逐牌四位置求和严格等于 unseen，故天然牌张守恒；数据校验测试集信念守恒错误=0。",
              "- 标签范围：`belief_counts` 单牌单位置 ≤4、unseen=0..4，三位对手+牌山+暗杠合计等于未见张数；`wall` 之和等于公开牌山剩余长度（`obs_scalars.wall`）。",
              "- 已排查：已知牌/牌河/副露未重复扣除（新数据 validate.js 卡牌守恒 0 错误）；train/val/test 按 wallId 连续切分且牌山无重叠（train 0-21249 / val 21250-22499 / test 22500-24999）；encode 只读公开状态，辅助监督标签才使用对手暗手与真实牌山。",
              "- `policy_hi_weight_share=74.68%` 的核对：P3a 阶段未启用策略加权，74.68% 是训练集中 v2+balanced 原始样本占比；P3b 使用 `style_w * clip(1+0.25*final_return,0.5,2.5)` 后实际占比在训练日志中核对（设计目标 ≥85%）。",
              "", "## 3. 七对与清一色对手路线预测偏弱的诊断", "",
              "- 标签正样本率（三对手平均，逐决策当前手牌路线）：" +
              (", ".join(f"{ROUTE_LABELS[i]} {f(x,4)}" for i, x in enumerate(
                  (stages.get("3b", {}).get("best_val") or {}).get("metrics", {}).get("opp_route_pos_rate_per_route", []))) or "见验证指标"),
              "- 稀有路线（七对/清一色）正样本稀少，且行为克隆阶段策略梯度与共享骨干发生表示漂移：3a 阶段辅助 AUC 较高，但 3b 仅用 0.3 辅助权重时辅助任务指标发生下降，说明存在灾难性遗忘风险；不能只看 policy 一致率。",
              "- 现有特征已包含：分立副露（谁碰/杠/暗杠及数量）、舍牌 20 张手切/摸切、turn 牌种计数、连续摸切、事件序 prior、CALL_WAIT；七对/清一色在早中期公开信息弱、标签噪声大（按当前手牌判定），需要采样平衡/更高辅助权重或 P4 强化学习信号改善。",
              "- 指标质量上，放铳危险度是低正样本率任务（正样本约 0.65%），因此同时报告 ROC-AUC、PR-AUC、Brier 与 ECE，不依赖总体准确率；当前 PR-AUC 很低（约 0.03~0.06），说明高危险度动作的排序能力有限，需要结合状态价值与期望失点做决策，不能直接按危险度排序弃牌。",
              "", "## 4. 攻防场景专项（8 个）", "", scenario_summary_table(scenarios, "defense"), ""]
    for s in scenarios:
        if s["group"] == "defense":
            lines.append(scenario_detail(s))
    lines += ["## 5. 结论与边界", "",
              "- 模型输入具备手切/摸切、舍牌先后、字牌/中张弃牌、碰杠与副露花色、相同牌种出现历史、连续摸切、分立副露等公开时序特征；但“注意”是网络并非显式规则，不能仅凭场景输出宣称完全学会对手行为识别，需要以验证集 AUC/PR 与独立对弈净分作为依据。",
              "- 危险度预测目前只能作为特征/辅助信号，不能当成精确放铳概率；宜黄麻将偏进攻且自摸收益高、放铳与同等牌型自摸失点相同，防守必须与自身继续进攻的收益、听牌/和牌概率、对手相互点炮概率一起衡量，不能照搬日麻危险度阈值。",
              "- P4 建议增加逐动作预期收益（反事实/蒙特卡洛或 Q 头）与对手模型，避免把 Policy 概率误当 EV。", ""]
    return "\n".join(lines)


def build_summary(logs, summary, eval_smoke, eval_dev, eval_core, eval_styles, selection, scenarios, error_cases, cand_summary=None):
    lines = ["# V3 P3训练与实力评估总结", ""]
    verdict = ""
    if eval_core:
        pv2 = eval_core.get("paired", {}).get("model", {}).get("v2", {})
        if pv2:
            if pv2.get("ci95_low", -1) > 0:
                verdict = f"V3 对 V2 配对平均净分 {pv2['mean_diff']:+.4f}/局，95%CI [{pv2['ci95_low']:+.4f}, {pv2['ci95_high']:+.4f}]，下界>0，**已证明超过 V2**。"
            else:
                verdict = (f"V3 对 V2 配对平均净分 {pv2['mean_diff']:+.4f}/局，95%CI [{pv2['ci95_low']:+.4f}, {pv2['ci95_high']:+.4f}]，"
                           f"下界≤0，**尚未证明超过 V2**（不因一致率/AUC高而宣称更强）。")
    lines += ["## 1. 结论摘要", "",
              "- P3 前整改（257 通道 encode、balanced 暗杠/补杠 Bug、route-only 5.49GB 路线特征 + 实时非路线构建、分通道缩放、P1 2 万局报告落盘）均已核验完成。",
              "- P3a 续训第 2/2 轮完成；P3b 联合行为克隆完成 5 轮；使用独立目录 `training/.runs/p3-resume-v3`，旧目录与旧模型未被覆盖或删除。",
              f"- 独立对弈最终使用 held-out 种子（见评测 meta）10000 个牌山×4 席轮换。选模依据开发集独立对弈（不是训练一致率）与验证辅助指标综合判断。",
              f"- 选模结果：{selection}",
              f"- 正式实力判据：{verdict or '待评测'}",
              "- 解读边界：核心 4 风格桌对 V2 下界 +0.0009>0，满足预设统计判据，但优势幅度仅 +0.0469 分/局（约 +4.7 分/100局）且非常接近 0；多风格桌（5000 牌山，seed=20261231）中 V2 总净分（+0.5152）高于 V3（+0.4041），V3-V2 配对差 -0.1331（95%CI 跨 0）。因此准确表述是：**在正式核心桌按预设判据统计上略优于 V2，但实战优势很小且随牌桌构成不稳健，不能宣称全面或大幅超过 V2**。",
              "- 重要口径：V3 当前网络只有 Policy 概率与 Value 状态价值，**没有逐动作 EV**；所有报告均未把 Policy 概率当作 EV。", ""]
    lines += ["## 2. 上次停止原因与续训方式", "",
              "- 上次停止是用户手动中断（无 Python traceback/CUDA OOM/磁盘错误日志）；不是训练脚本异常。",
              "- 原 `p3-pretrain-v2` 的 checkpoint 仅保存了 `model_state/model_config/stage/epoch/metrics/args`，**没有 optimizer/scheduler/AMP/RNG/global_step**；因此无法完整恢复优化器动量与调度器状态。",
              "- 处理：在独立目录 `p3-resume-v3` 用 `--init-from p3-pretrain-v2/ckpt/best_val_3a.pt` 做权重初始化，明确重新初始化 AdamW 优化器；3a 续训 1 轮（共 2 轮），之后 3b 新初始化 AdamW+余弦退火 5 轮。旧目录 `p3-pretrain-v2` 完整保留。",
              "- 已补全断点续训机制（`training/v3/pretrain.py`）：完整保存模型/optimizer/scheduler/scaler/RNG/global_step/epoch/阶段最佳；临时文件 + `os.replace` 原子写入；每 500 步保存 `ckpt/resume.pt`；每轮保存 `last_{stage}.pt` 与 `best_val_{stage}.pt`；`.train.lock` 字节锁防止重复进程（实测第二个进程被拒绝退出码 2）；后台运行并写入独立日志。",
              "- 每轮候选 checkpoint 另存于 `training/.runs/p3-resume-v3/ckpt/epochs/`（3b 各轮由监视器在验证完成时快照）。", ""]
    lines += ["## 3. 训练配置与环境", "",
              "- GPU: NVIDIA GeForce RTX 4060 Laptop 8GB；torch 2.14.0+cu126；AMP BF16；batch=512，chunk=4096，workers=4，AdamW lr=1e-3 wd=1e-4，3b aux_weight=0.3 + CosineAnnealingLR(lr_min=1e-5)。",
              "- 模型：257 通道×34 牌，1D-ResNet b12c128（SE hidden=64，global/tile/scalar hidden），参数量见配置（约 161 万）。",
              "- 动作空间 38：切牌 0..33；碰=34；杠合并=35（推理侧多杠按标准向听最优、同向听暗杠>补杠>明杠）；自摸/荣和=36；过/跳过=37。",
              "- 权重共享：v2/balanced=1.0，其风格=0.5，再乘 final_return 加权 `clip(1+0.25*fr,0.5,2.5)`。3a 不做策略加权（日志 74.68% 为原始样本占比）；3b 实测加权占比见训练表。", ""]
    lines += ["## 4. 训练与验证日志", "", training_table(logs), "",
              "- 注：3a 行的 policy_hi_weight_share 带 * 为未加权原始样本占比；3b 为实际策略权重有效占比。3a 第 1 行为旧目录携带日志（旧评估代码容量先验 1463.2813 为广播 Bug 值，已废弃；后续行使用修复后评估代码，约 0.81）。",
              "- GPU 利用率与显存来自 nvidia-smi 周期采样 + torch 统计；3b 各轮训练耗时/吞吐/GPU 均值/显存峰值逐轮见上表（受 CPU 管线与并行任务干扰存在波动，explicit 记录未平滑）。", ""]
    lines += ["## 5. 验证/测试关键指标（3a 与 3b）", ""]
    for stage in ["3a", "3b"]:
        st = (summary or {}).get("stages", {}).get(stage, {})
        mv = (st.get("best_val") or {}).get("metrics")
        if mv:
            lines += [f"### {stage} 最佳验证集", val_metrics_block(mv), ""]
        mt = st.get("test")
        if mt:
            lines += [f"### {stage} 测试集", val_metrics_block(mt), ""]
    lines += ["## 6. 指标异常修复与数据防泄漏核验", "",
              "- 容量先验广播 Bug 已修复：旧公式 U keepdim 导致 (B,B,34) 广播，旧容量先验 MSE=1463.28 无效；修复后约 0.82。模型子集 MSE 相对均匀分配约降低 73%（2.94→0.78 量级），相对容量先验改善有限甚至接近持平，**不能宣称显著优于容量先验**。",
              "- 训练/验证/测试按牌山 wallId 连续切分且两两墙 ID 交集为 0：train 85000 局 3,923,187 样本（wall 0-21249）、val 5000 局 231,324（21250-22499）、test 10000 局 460,216（22500-24999）。",
              "- 全部 257 通道与 JS/Python 特征构建逐字节核对：8 局 342 行 0 差异；D_ROUTE 35 通道对齐 route.u8 0 差异；belief 标签校验 sum=unseen、wall=公开牌山剩余；validate.js 非法动作/守恒/事件错误均为 0。",
              "- encode 只使用决策时公开可见信息；对手暗手与真实牌山仅作为辅助标签，不进入决策输入；专项脚本中对手暗手留空仍可运行并暴露任何非法读取。", ""]
    lines += ["## 7. 独立实力对照评测", "",
              "### 7.1 口径与统计定义", "",
              "- 每张牌山 4 席轮换（每个风格四座位各一局），同牌山同种子配对；pair 差按牌山聚类计算 95% 置信区间。",
              "- 路线选择率明确分两类：最终胡牌牌型（和牌 result.name/tags，非互斥，另报平胡互斥类）与中途路线倾向（出牌决策点七路线当前向听最小者占比，并列均分）。",
              "- 大牌威胁：任一对手副露+杠>=2（threat_melds2）或同一花色副露>=2（threat_same_suit）；详细统计在 JSON 中。",
              "- 模型使用全部 38 个合法动作（切牌/碰/杠/自摸荣和/跳过）argmax，杠合并 id 用向听择优；不是只做弃牌。所有模型共用同一规则引擎与合法动作约束；非法动作/守恒错误/推理回退会抛错中止，正常完赛即为 0。", ""]
    if eval_smoke:
        lines += ["### 7.2 开发冒烟测试（250 牌山，每风格 1000 局；总模拟 4000 局）", style_table(eval_smoke), "", paired_table(eval_smoke), ""]
    if eval_dev or cand_summary:
        lines += ["### 7.3 开发集候选选模（开发种子 20261228/20261229，未触碰最终 held-out 种子）", "",
                  candidate_table(cand_summary), "",
                  "- 选模结论：3a 仅完成辅助预训练，Policy 几乎未训练（对局净分极低），不作为 V3 候选；3b 第 3/4/5 轮在开发集1（250 牌山）净分差最大 0.032/局、开发集2（500 牌山）净分差最大 0.007/局，均远小于 95%CI（约 ±0.13~0.18），统计上无法区分。按预先约定规则：开发集持平（CI 重叠）时结合更大样本开发集2、验证总loss、Policy Top1/Top3 与辅助保持；`epoch_3b_4` 在验证总loss（0.5642）、Top1（0.814）、hi_acc（0.850）最佳，且在开发集2配对差 vs V2 最高（+0.1425，CI[-0.0617,+0.3467]），故选择 `epoch_3b_4` = `3b_best` / `ckpt/best_val_3b.pt` / `ckpt/best_val.pt`。",
                  "- 选中开发集（500 牌山，每风格 2000 局）结果如下（供核对，不替代正式 held-out）：", paired_table(eval_dev), ""]
    if eval_core:
        lines += ["### 7.4 正式核心对照（held-out 10000 牌山 = 40000 局）", "",
                  f"- 种子/牌山格式：seed={eval_core['meta']['seed']}，`{eval_core['meta']['wall_seed_format']}`；耗时 {eval_core['meta']['seconds']:.1f}s；worker_seconds_sum={eval_core['meta']['worker_seconds_sum']:.1f}s。",
                  "", style_table(eval_core), "", "#### 配对差异（V3 vs 旧模型）", paired_table(eval_core), "",
                  f"- 判据结论：{verdict}", "",
                  "#### 最终和牌牌型", win_type_table(eval_core), "",
                  "#### 中途路线倾向", route_tendency_table(eval_core), "",
                  "#### 大牌威胁下表现", threat_table(eval_core), "",
                  "- 决策耗时（ms，模型与规则/旧模型各自统计）：" + json.dumps({
                      st: eval_core["styles"][st]["decision_latency_ms"] for st in eval_core["styles"]
                  }, ensure_ascii=False), "",
                  "- 检查：actionErrors/illegalActions/fallbacks/cardErrors/scoreErrors 见 meta.checks=" + json.dumps(eval_core["meta"]["checks"], ensure_ascii=False), ""]
    else:
        lines += ["### 7.4 正式核心对照", "_（待评测结果）_", ""]
    if eval_styles:
        sw = eval_styles.get("meta", {}).get("walls", "?")
        sstyles = len(eval_styles.get("meta", {}).get("styles", [])) or "?"
        lines += [f"### 7.5 多风格陪练对照（{sstyles} 风格循环差集桌，held-out {sw} 牌山，每墙 4 局）", "",
                  "- 风格：model(V3), rules, v1, v2, balanced, lan, pairs, speed, careful；9 风格循环差集保证两两配对可比较。", "",
                  style_table(eval_styles), "", paired_table(eval_styles), "",
                  "- 解读：多风格桌中 v2 总净分（+0.5152）高于 model（+0.4041），model-v2 配对差 -0.1331（556 对牌山，95%CI [-0.3358,+0.0696] 跨 0），本桌不能证明 V3 优于 V2；相对 rules/v1/lan/pairs/speed/careful 显著为正，相对 balanced +0.1328 CI[-0.0033,+0.2689] 未达下界>0。与核心桌合并看，V3 对 V2 的优势处于统计边际，需 P4 强化学习巩固。", "",
                  "#### 多风格桌最终和牌牌型", win_type_table(eval_styles), "",
                  "#### 多风格桌中途路线倾向", route_tendency_table(eval_styles), ""]
    cases = (error_cases or {}).get("cases", [])
    deal_n = sum(1 for c in cases if (c.get("result") or {}).get("dealIn"))
    dealt_n = sum(1 for c in cases if (c.get("result") or {}).get("isTsumo") and not (c.get("result") or {}).get("win"))
    match_n = sum(1 for c in cases if c.get("replay_match"))
    lines += ["## 8. 典型错误牌谱", "",
              f"- 抽取口径：从 held-out 核心桌 raw 数据中按 V3 单局净分从低到高选取 {len(cases)} 个不同牌山最差局，使用同一 JS 推理与事件流完整重放；{match_n}/{len(cases)} 例重放净分与 raw 一致（replay_match=true），其中 {deal_n} 例为放铳、{dealt_n} 例为被自摸。",
              "- 注意：Policy p 是模型对陪练动作分布的模仿概率，不是该动作的获胜概率或 EV；模型状态价值是该局最终净分的状态回归值，也不是动作收益。", ""]
    if cases:
        for i, c in enumerate(cases, 1):
            lines.append(f"### 案例 {i}: wall={c['wall']} rotation={c['rotation']} modelSeat={c['modelSeat']} 净分={c['rawNet']}（重放={c['replayNet']}）")
            lines.append(f"- 最终结果: {json.dumps(c.get('result'), ensure_ascii=False)}")
            ds = c.get("decisions") or []
            if ds:
                last = ds[-1]
                lines.append(f"- 决策数={len(ds)}；最后一手: turn={last['turn']} chosen={last['chosen']} p={f(last['chosen_prob'],4)} value={f(last['state_value'],4)} top候选={json.dumps(last['top_discards'][:3], ensure_ascii=False)} danger={json.dumps(last['danger_by_top_discard'], ensure_ascii=False)}")
                dmap = last.get("danger_by_top_discard") or {}
                if dmap:
                    chosen_tile = last["chosen"].split(":", 1)[1] if ":" in last["chosen"] else None
                    low = min(dmap.items(), key=lambda kv: kv[1]["max_ron_prob"])
                    high = max(dmap.items(), key=lambda kv: kv[1]["max_ron_prob"])
                    lines.append(f"- 复盘要点：最后一手 V3 Policy 概率 {f(last['chosen_prob'],3)} 选择 {chosen_tile or last['chosen']}；候选危险度中最高为 {high[0]}（max_ron_prob={f(high[1]['max_ron_prob'],4)}），最低为 {low[0]}（{f(low[1]['max_ron_prob'],4)}）；若模型更多给危险度权重，此类高概率低危险候选的偏离可能减少，但需以真实期望收益验证。")
                compact_opp = "; ".join(
                    f"{op['rel']} P(听)={f(op['p_tenpai'],3)} 最高路线={max(op['route'].items(), key=lambda kv: kv[1])[0]}"
                    for op in last.get("opp_predictions", []))
                lines.append(f"- 对手预测(最后一手): {compact_opp}")
            lines.append("")
    else:
        lines += ["_（缺少错误案例文件）_", ""]
    lines += ["## 9. 交付物与恢复/评测命令", "",
              "- 模型权重：`training/.runs/p3-resume-v3/ckpt/best_val.pt`（最终全局最佳）、`best_val_3b.pt`、`last_3b.pt`、`best_val_3a.pt`、`last_3a.pt`、`ckpt/epochs/` 各轮候选；JS 导出：`training/.runs/p3-resume-v3/export/{3b_best,3b_last}/` 与 `export/candidates/`。",
              "- 训练日志：`training/.runs/p3-resume-v3/train_log.jsonl`、`train_console.log`、`pretrain_summary.json`、`config.json`。",
              "- 旧目录 `training/.runs/p3-pretrain-v2/` 与 V1/V2 模型、P1/P2 数据集均未覆盖或删除。", "",
              "### 继续/恢复训练命令（PowerShell）", "",
              "```powershell",
              "$env:PYTHONPATH='C:\\Users\\13879\\.cache\\torch_cu126'",
              "# 从本目录最新 resume.pt 完整恢复（模型+优化器+调度器+AMP+RNG+进度）",
              "python training/v3/pretrain.py --packed=training/.runs/p2-full-100k/packed --routes=training/.runs/p2-full-100k/routes --run-dir=training/.runs/p3-resume-v3 --resume --stage=both --epochs-a=2 --epochs-b=5 --batch-size=512 --chunk-size=4096 --workers=4 --amp=bf16 --aux-weight=0.3 --lr=1e-3 --lr-min=1e-5 --log-every=500 --save-every-steps=500 --eval-test",
              "# 仅从权重初始化（旧 model-only checkpoint，优化器/调度器重新初始化）",
              "python training/v3/pretrain.py --packed=training/.runs/p2-full-100k/packed --routes=training/.runs/p2-full-100k/routes --run-dir=training/.runs/p3-new --init-from=training/.runs/p3-resume-v3/ckpt/best_val.pt --stage=3b --epochs-b=5 --batch-size=512 --workers=4 --amp=bf16",
              "```", "",
              "### 独立对弈评测命令", "",
              "```powershell",
              "node training/v3/eval_p3.js --model=training/.runs/p3-resume-v3/export/3b_best --walls=1000 --workers=20 --seed=20261228 --out=training/.runs/p3-eval/dev.json",
              "node training/v3/eval_p3.js --model=training/.runs/p3-resume-v3/export/3b_best --walls=10000 --workers=24 --seed=20261230 --out=training/.runs/p3-eval/core_10000.json --raw-out=training/.runs/p3-eval/core_10000_walls.jsonl.gz",
              "```", ""]
    return "\n".join(lines)


def build_p4_report(summary, eval_core, scenarios, error_cases):
    m = (((summary or {}).get("stages", {}).get("3b", {}) or {}).get("best_val") or {}).get("metrics") or {}
    core_net = ""
    if eval_core:
        mod = eval_core["styles"].get("model", {})
        core_net = (f"V3 held-out 净分 {mod.get('net_per_game', 0):+.4f}/局（95%CI ±{mod.get('ci95_wall_cluster', 0):.4f}）；"
                    f"对 V2 配对差 {eval_core['paired'].get('model', {}).get('v2', {}).get('mean_diff', 0):+.4f}"
                    f" CI[{eval_core['paired'].get('model', {}).get('v2', {}).get('ci95_low', 0):+.4f},"
                    f"{eval_core['paired'].get('model', {}).get('v2', {}).get('ci95_high', 0):+.4f}]")
    lines = ["# 下一阶段 P4 强化学习建议", "",
             "## 1. 当前基线判断", "",
             f"- P3 结果：{core_net or '见总结报告'}。行为克隆的 policy Top1/Top3 与状态价值只是模仿/回归信号，不能替代净得分；是否超过 V2 以独立配对 CI 下界是否>0 为准（见总结 7.4）。",
             "- 谨慎解读：核心桌对 V2 优势仅约 +0.047 分/局、CI 下界 +0.0009 紧贴 0；多风格桌（5000 牌山）中 V2 总净分 +0.5152 高于 V3 +0.4041，V3-V2 配对差 -0.1331（95%CI 跨 0）。因此 P3 仅为“按预设判据统计边际略优”，P4 的首要目标是稳定扩大对 V2 的实战优势，而非宣称已大幅领先。",
             f"- 辅助认知：3b 最佳验证 tenpai AUC={f(m.get('opp_tenpai_auc_mean'),4)}、danger AUC={f(m.get('danger_auc'),4)}、danger PR-AUC={f(m.get('danger_pr_auc'),4)}、belief 子集 MSE={f((m.get('belief_lan_honor_subset') or {}).get('mse_pred'),4)}。",
             "- 已知问题：3b 行为克隆会稀释辅助头（与 3a 相比 AUC 与 belief MSE 有回退），且稀有路线（七对/清一色）对手识别仍弱；不能把 Policy 概率当 EV，也不能用简单危险度排序替代攻防收益权衡。", "",
             "## 2. P4 优先方向（按收益排序）", "",
             "1. **以长期净得分为目标的自我对弈/联赛强化学习**：从 P3 best 初始化，以规则引擎真实 deltas 为奖励，使用 PPO/IMPALA 或带价值基线的策略梯度；对手池包含 v2、rules 与历史 checkpoint（避免过拟合当前陪练）。宜黄麻将自摸收益高且放铳失点与同等牌型自摸相同，奖励必须直接使用规则结算，不得人为加十三烂/弃字牌奖励。",
             "2. **逐动作价值/优势头（解决没有动作 EV 的问题）**：在现有 policy/value 外增加每个合法动作的 Q/优势估计（或使用 P4 的 GAE 回报训练）、自摸/放铳分解价值；用反事实对弈（P5）校准动作收益，专项场景报告才能给出真实动作 EV 而非概率。",
             "3. **防灾难性遗忘与稀有路线**：提高辅助头权重/梯度平衡（例如 policy 与 aux 分阶段退火、辅助头单独 BN/更低学习率、或保存 3a 表示约束）；对七对/清一色/对对胡提高采样或损失权重；监控 AUC/PR 与 belief 校准，防止 RL 阶段继续遗忘。",
             "4. **攻防决策结构**：将放铳概率、放铳期望失点、对手自摸概率、自己听牌所需巡目/有效枚数、他家互点概率纳入价值与特征；不要照搬日麻安全度阈值。结合 8 个攻防场景中 V3 是否过度/不足防守进行针对性奖励塑形（仅奖励最终净得分，避免手工阈值策略）。",
             "5. **特征与信息工程**：现有 257 通道已含分立副露、CALL_WAIT、event 序 prior、手切/摸切 20 张最近舍牌与连续摸切；P4 可进一步把公开事件流（完整顺序/时间戳、对手摸切节奏、牌河位置、多巡改良潜力、对手副露花色组合）做成可学习序列或 attention 输入；编码变更需同步重算 route 特征与校验。",
             "6. **评测与选模**：使用独立 train/val/test/开发/保留牌山；正式报告固定 10000 牌山×4 席轮换、牌山聚类 CI；增加选集评估、不同对手组合与多风格池；保留多个 epoch/seed checkpoint，按独立对弈净分选模而非训练一致率。",
             "7. **奖励与稳定性**：自摸/放铳/流局奖励严格来自规则结算；实现奖励归一化/优势裁剪/熵正则；继续使用 BF16、梯度累积（OOM 时）与周期性完整 checkpoint，保持原子写入与进程锁。", "",
             "## 3. 明确的工程顺序建议", "",
             "- P4a：在 P3 best 基础上加入动作价值/优势头与 GAE 策略梯度小步试跑，先固定开发集验证不退化，再扩大自我对弈。",
             "- P4b：建立反事实/蒙特卡洛动作评估（P5 前置），重点评价十三烂 vs 平胡切换、七对/对对/清一色稀有路线、攻防机会成本。",
             "- 每个阶段都保持 V1/V2/现有线上模型不变，不自动替换线上/游戏内模型；新模型先通过独立 10000 牌山评测再考虑上线。", ""]
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--selection", default="待填入选模说明")
    args = ap.parse_args()
    DOCS.mkdir(parents=True, exist_ok=True)
    logs = load_logs()
    summary = load_json(RUN / "pretrain_summary.json", {})
    eval_smoke = load_json(EVAL / "dev_smoke_1000games.json")
    eval_dev = load_json(EVAL / "dev_candidates.json")
    cand_summary = load_json(EVAL / "dev_candidate_summary.json")
    eval_core = load_json(EVAL / "core_10000.json")
    eval_styles = load_json(EVAL / "styles_5000.json") or load_json(EVAL / "styles_10000.json")
    sc_obj = load_json(SPECIAL / "scenarios.json", {"scenarios": []})
    scenarios = sc_obj.get("scenarios", [])
    err_obj = load_json(SPECIAL / "error_cases.json", {"cases": []})
    docs = {
        "十三烂和平胡专项分析报告.md": build_lan_report(scenarios),
        "对手预测及危险度分析报告.md": build_opp_report(summary, scenarios),
        "V3 P3训练与实力评估总结.md": build_summary(logs, summary, eval_smoke, eval_dev, eval_core, eval_styles, args.selection, scenarios, err_obj, cand_summary),
        "下一阶段P4强化学习建议.md": build_p4_report(summary, eval_core, scenarios, err_obj),
    }
    for name, text in docs.items():
        p = DOCS / name
        p.write_text(text, encoding="utf-8")
        print(f"wrote {p} ({len(text)} chars)")


if __name__ == "__main__":
    main()
