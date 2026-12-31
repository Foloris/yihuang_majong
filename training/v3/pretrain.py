#!/usr/bin/env python3
"""P3 两阶段监督预训练（RTX 4060 8GB，BF16/FP16）。

Step 3a（辅助认知热身）：全量 8.5 万训练局，训练 opp_tenpai / opp_route /
  danger / belief / value（policy 不参与 loss），并验证 val/test 指标。
Step 3b（联合行为克隆）：policy 加权交叉熵（v2+balanced 有效样本权重 >=85%，
  高收益对局加权）+ 辅助头联合训练（辅助总权重 0.30），余弦退火，按
  val loss 保存最优 checkpoint，并支持 512 牌山快评选择。

数据：
  packed = training/.runs/p2-full-100k/packed      （P2/P3 紧凑标签）
  routes  = training/.runs/p2-full-100k/routes   （features.js 预计算 D_ROUTE 35 通道 ~5.5GB）
  其余 222 通道由 feature_builder.py 在 DataLoader worker 中从 packed 实时拼装，拼成
  encode.js 的 257×34 可见信息特征（含三家分立副露 / CALL_WAIT / 真实事件序 prior）。

用法（需 CUDA torch，可设 PYTHONPATH 指向隔离安装目录）：
  python training/v3/pretrain.py \
     --packed=training/.runs/p2-full-100k/packed \
     --routes=training/.runs/p2-full-100k/routes \
     --run-dir=training/.runs/p3-pretrain-v2
"""

import argparse
import json
import math
import os
import random
import shutil
import subprocess
import sys
import time
from collections import defaultdict
from pathlib import Path

try:
    import msvcrt
except ImportError:  # 非 Windows
    msvcrt = None

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import DataLoader, IterableDataset

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import model as M  # noqa: E402
import feature_builder as FB  # noqa: E402

STYLE_NAMES = ["rules", "v1", "v2", "balanced", "lan", "pairs", "speed", "pure", "triplets", "attack", "careful"]
# policy 加权：v2 + balanced 为核心（1.0），弱风格（rules/极端）降权到 0.5。
# 训练集实测：v2+balanced 原始样本占比 74.68%（P3a 不做策略加权，所以日志中
# policy_hi_weight_share = 74.68% 只是原始占比）；P3b 应用 style_w 后有效权重占比
# 约 85.76%（含 final_return 权重），达到 >=85% 的设计目标。实际值在 3b 日志中再核对。
POLICY_STYLE_WEIGHT = {
    "rules": 0.5, "v1": 0.5, "v2": 1.0, "balanced": 1.0,
    "lan": 0.5, "pairs": 0.5, "speed": 0.5, "pure": 0.5,
    "triplets": 0.5, "attack": 0.5, "careful": 0.5,
}
POLICY_HI_STYLES = {STYLE_NAMES.index("v2"), STYLE_NAMES.index("balanced")}

LABEL_FIELDS = [
    "action_id", "action_mask", "final_return", "opp_tenpai", "opp_route",
    "danger_ron", "danger_pts", "belief_counts", "style_id",
]


# ================================================================ 数据管线
class SplitStore:
    """按 split 连续区间读取 packed 紧凑字段 + 预计算 D_ROUTE，实时拼装 (257,34) 特征。"""

    def __init__(self, packed_dir, routes_dir, split):
        self.split = split
        self.packed = Path(packed_dir).resolve()
        self.routes = Path(routes_dir).resolve()
        pm = json.loads((self.packed / "manifest.json").read_text())
        if pm.get("pack_version") != "p3-pack-v3":
            raise ValueError(f"pack_version mismatch: {pm.get('pack_version')}")
        rm = json.loads((self.routes / "manifest.json").read_text())
        self.total_samples = int(rm["samples"])
        self.channels = FB.CHANNELS
        self.width = FB.WIDTH
        self.route_channels = int(rm["channels"])
        if self.route_channels != FB.D_ROUTE_COUNT:
            raise ValueError("route channels mismatch")
        idx = np.load(self.packed / "index" / f"{split}_idx.npy")
        idx = np.asarray(idx, dtype=np.int64)
        if idx.size == 0:
            raise ValueError(f"empty split {split}")
        if not np.all(np.diff(idx) == 1):
            raise ValueError(f"split {split} is not contiguous")
        self.start = int(idx[0])
        self.n = int(idx.size)
        self._route = np.memmap(self.routes / "route.u8", dtype=np.uint8, mode="r",
                                shape=(self.total_samples, FB.D_ROUTE_COUNT, FB.WIDTH))
        self._fields = {
            name: np.load(self.packed / "arrays" / f"{name}.npy", mmap_mode="r")
            for name in FB.REQUIRED_FIELDS + LABEL_FIELDS
        }
        if int(self._fields["action_id"].shape[0]) != self.total_samples:
            raise ValueError("packed/routes samples mismatch")
        self.style_w = np.array([POLICY_STYLE_WEIGHT[s] for s in STYLE_NAMES], dtype=np.float32)
        self.is_hi = np.array([1.0 if i in POLICY_HI_STYLES else 0.0 for i in range(len(STYLE_NAMES))],
                              dtype=np.float32)

    def __getstate__(self):
        # Windows DataLoader worker 通过 spawn 启动；np.memmap 直接 pickle 会传输整块数据，必须只传路径。
        return {"packed": str(self.packed), "routes": str(self.routes), "split": self.split}

    def __setstate__(self, state):
        self.__init__(state["packed"], state["routes"], state["split"])

    def load(self, local_start, local_end):
        g0 = self.start + local_start
        g1 = self.start + local_end
        m = g1 - g0
        raw = {f: np.array(self._fields[f][g0:g1]) for f in FB.REQUIRED_FIELDS}
        feat = np.empty((m, FB.CHANNELS, FB.WIDTH), dtype=np.uint8)
        feat[:, :FB.NONROUTE_CHANNELS, :] = FB.build_nonroute(raw)
        feat[:, FB.NONROUTE_CHANNELS:, :] = self._route[g0:g1]
        out = {"feat": feat}
        for name in LABEL_FIELDS:
            out[name] = np.array(self._fields[name][g0:g1])
        return out


class ChunkedIterable(IterableDataset):
    """连续大块顺序读盘 + 块内局部打乱 + 直接产出预拼接 batch，避免逐样本随机 IO。"""

    def __init__(self, store: SplitStore, batch_size=512, chunk_size=4096, shuffle=True,
                 seed=20261227, policy_weights=False, max_samples=0):
        self.store = store
        self.batch_size = batch_size
        self.chunk_size = max(chunk_size, batch_size)
        self.shuffle = shuffle
        self.seed = seed
        self.policy_weights = policy_weights
        self.n = min(store.n, max_samples) if max_samples and max_samples > 0 else store.n

    def __iter__(self):
        info = torch.utils.data.get_worker_info()
        nw = info.num_workers if info is not None else 1
        wid = info.id if info is not None else 0
        chunks = [(a, min(a + self.chunk_size, self.n)) for a in range(0, self.n, self.chunk_size)]
        mine = chunks[wid::nw]
        seed = self.seed + int(time.time_ns() % 1000000007) if self.shuffle else self.seed
        rng = np.random.default_rng(seed + wid * 104729)
        if self.shuffle and len(mine) > 1:
            mine = [mine[i] for i in rng.permutation(len(mine))]
        for (a, b) in mine:
            d = self.store.load(a, b)
            m = b - a
            feat = d["feat"]
            if self.shuffle:
                perm = rng.permutation(m)
                feat = feat[perm]
                for k in list(d.keys()):
                    if k != "feat":
                        d[k] = d[k][perm]
            for s in range(0, m, self.batch_size):
                e = min(s + self.batch_size, m)
                sl = slice(s, e)
                batch = {"feat": torch.from_numpy(np.ascontiguousarray(feat[sl]))}
                batch["action_id"] = torch.from_numpy(np.ascontiguousarray(d["action_id"][sl])).long()
                batch["action_mask"] = torch.from_numpy(np.ascontiguousarray(d["action_mask"][sl]))
                batch["final_return"] = torch.from_numpy(np.ascontiguousarray(d["final_return"][sl]))
                batch["opp_tenpai"] = torch.from_numpy(np.ascontiguousarray(d["opp_tenpai"][sl]))
                batch["opp_route"] = torch.from_numpy(np.ascontiguousarray(d["opp_route"][sl]))
                batch["danger_ron"] = torch.from_numpy(np.ascontiguousarray(d["danger_ron"][sl]))
                batch["danger_pts"] = torch.from_numpy(np.ascontiguousarray(d["danger_pts"][sl]))
                batch["belief_counts"] = torch.from_numpy(np.ascontiguousarray(d["belief_counts"][sl]))
                batch["style_id"] = torch.from_numpy(np.ascontiguousarray(d["style_id"][sl]))
                if self.policy_weights:
                    st = d["style_id"][sl].astype(np.int64)
                    fr = d["final_return"][sl].astype(np.float32)
                    w = self.store.style_w[st] * np.clip(1.0 + 0.25 * fr, 0.5, 2.5)
                    batch["policy_weight"] = torch.from_numpy(w.astype(np.float32))
                yield batch


def seq_batches(store: SplitStore, batch_size=1024, chunk_size=8192, max_samples=0):
    """验证/测试用顺序读取（无打乱，块大、顺序 IO）。"""
    n = min(store.n, max_samples) if max_samples and max_samples > 0 else store.n
    for a in range(0, n, chunk_size):
        b = min(a + chunk_size, n)
        d = store.load(a, b)
        m = b - a
        for s in range(0, m, batch_size):
            e = min(s + batch_size, m)
            sl = slice(s, e)
            batch = {
                "feat": torch.from_numpy(np.ascontiguousarray(d["feat"][sl])),
                "action_id": torch.from_numpy(np.ascontiguousarray(d["action_id"][sl])).long(),
                "action_mask": torch.from_numpy(np.ascontiguousarray(d["action_mask"][sl])),
                "final_return": torch.from_numpy(np.ascontiguousarray(d["final_return"][sl])),
                "opp_tenpai": torch.from_numpy(np.ascontiguousarray(d["opp_tenpai"][sl])),
                "opp_route": torch.from_numpy(np.ascontiguousarray(d["opp_route"][sl])),
                "danger_ron": torch.from_numpy(np.ascontiguousarray(d["danger_ron"][sl])),
                "danger_pts": torch.from_numpy(np.ascontiguousarray(d["danger_pts"][sl])),
                "belief_counts": torch.from_numpy(np.ascontiguousarray(d["belief_counts"][sl])),
                "style_id": torch.from_numpy(np.ascontiguousarray(d["style_id"][sl])),
                "local_index": torch.arange(a + s, a + e, dtype=torch.int64),
            }
            yield batch


# ================================================================== 指标工具
def pr_auc_score(scores, labels):
    """精确率-召回率曲线下面积（AP，阶梯法，含并列分数合并）。"""
    scores = np.asarray(scores, dtype=np.float64).ravel()
    labels = np.asarray(labels, dtype=np.float64).ravel()
    npos = float(labels.sum())
    if npos <= 0:
        return float("nan")
    order = np.argsort(-scores, kind="mergesort")
    s = scores[order]
    y = labels[order]
    # 按唯一分数分组，组尾阈值给出 precision/recall
    uniq_end = np.flatnonzero(np.r_[s[1:] != s[:-1], True])
    cum_tp = np.cumsum(y)
    tp_at = cum_tp[uniq_end]
    samples_at = (uniq_end + 1).astype(np.float64)
    precision = tp_at / samples_at
    recall = tp_at / npos
    recall_prev = np.r_[0.0, recall[:-1]]
    return float(np.sum((recall - recall_prev) * precision))


def auc_score(scores, labels):
    """秩和法 AUC（含并列平均秩），输入一维 numpy 数组。"""
    scores = np.asarray(scores, dtype=np.float64).ravel()
    labels = np.asarray(labels).ravel()
    npos = float(labels.sum())
    nneg = float(labels.size - npos)
    if npos <= 0 or nneg <= 0:
        return float("nan")
    order = np.argsort(scores, kind="mergesort")
    s = scores[order]
    y = labels[order].astype(np.float64)
    uniq_idx = np.flatnonzero(np.r_[True, s[1:] != s[:-1]])
    counts = np.diff(np.r_[uniq_idx, s.size]).astype(np.float64)
    pos_per_group = np.add.reduceat(y, uniq_idx)
    avg_rank = uniq_idx.astype(np.float64) + (counts + 1.0) / 2.0  # 1-based 平均秩
    return float((np.sum(pos_per_group * avg_rank) - npos * (npos + 1.0) / 2.0) / (npos * nneg))


def total_from_losses(losses_dict, stage, aux_weight=0.3):
    aux = sum(w * losses_dict[k] for k, w in M.AUX_HEAD_WEIGHTS.items())
    if stage == "3b":
        return losses_dict["policy"] + aux_weight * aux, aux
    return aux, aux


@torch.no_grad()
def evaluate(model, store: SplitStore, device, amp_dtype, use_amp, stage="3b", aux_weight=0.3,
             max_samples=0, danger_subset_target=50000, batch_size=1024, chunk_size=8192, verbose=True):
    model.eval()
    n = min(store.n, max_samples) if max_samples and max_samples > 0 else store.n
    loss_sum = defaultdict(float)
    seen = 0
    corr = 0
    top3_hit = 0
    pol_ent_sum = 0.0
    val_abs = val_sq = val_y = val_y2 = 0.0
    val_p = val_p2 = val_py = 0.0
    corr_hi = corr_lo = n_hi = n_lo = 0
    corr_turn = [0, 0, 0]
    n_turn = [0, 0, 0]
    corr_route = [0] * 8
    n_route = [0] * 8
    pred_max_count = 0.0
    target_max_count = 0.0
    conservation_err = 0.0
    u_max = 0.0
    invalid_tiles = 0.0
    place_mse = np.zeros(4, dtype=np.float64)
    place_cnt = np.zeros(4, dtype=np.float64)
    brier_sum = 0.0
    brier_cnt = 0
    bins = 15
    ece_p = np.zeros(bins, dtype=np.float64)
    ece_y = np.zeros(bins, dtype=np.float64)
    ece_n = np.zeros(bins, dtype=np.float64)
    d_stride = max(1, n // max(1, danger_subset_target))
    d_scores, d_labels = [], []
    tenpai_p, tenpai_y = [], []
    route_p, route_y = [], []
    danger_abs = 0.0
    danger_abs_cnt = 0
    danger_pts_nz_abs = 0.0
    danger_pts_nz_cnt = 0
    bsel = {
        "n": 0.0, "mse_pred": 0.0, "mse_unif": 0.0, "mse_cap": 0.0, "mse_cap_vis": 0.0,
        "target_sum": 0.0, "pred_sum": 0.0, "u_sum": 0.0,
    }
    wall_mse_all = 0.0
    wall_valid_all = 0.0
    place_mse_all = 0.0
    place_valid_all = 0.0
    honor_id = torch.arange(27, 34, device=device)

    t0 = time.time()
    for batch in seq_batches(store, batch_size=batch_size, chunk_size=chunk_size, max_samples=n):
        local_index = batch.pop("local_index")
        m = int(batch["action_id"].shape[0])
        batch = {k: v.to(device, non_blocking=True) for k, v in batch.items()}
        with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=use_amp):
            out = model(batch["feat"])
        losses = M.compute_losses(out, batch, None)
        for k, v in losses.items():
            loss_sum[k] += float(v.detach()) * m
        seen += m

        # policy
        logits = out["policy_logits"].float()
        maskb = batch["action_mask"] > 0
        masked = logits.masked_fill(~maskb, torch.finfo(logits.dtype).min / 2)
        pred = masked.argmax(dim=1)
        hit = pred == batch["action_id"]
        corr += int(hit.sum().item())
        top3_idx = masked.topk(3, dim=1).indices
        top3_hit += int((top3_idx == batch["action_id"].unsqueeze(1)).any(dim=1).sum().item())
        logp = F.log_softmax(logits.masked_fill(~maskb, -1e9), dim=1)
        prob = logp.exp()
        ent = -(prob * logp).sum(dim=1)
        pol_ent_sum += float(ent.sum().item())
        # 高质量陪练（v2/balanced）与其他风格分别统计 Top1
        stb = batch["style_id"]
        hi = (stb == 2) | (stb == 3)
        corr_hi += int((hit & hi).sum().item()); n_hi += int(hi.sum().item())
        corr_lo += int((hit & ~hi).sum().item()); n_lo += int((~hi).sum().item())
        # 按巡目（B_PUBLIC+21 通道）与当前最优路线（D_ROUTE 各路线向听最小）分组
        turn_v = batch["feat"][:, FB.B_PUBLIC + 21, 0].long()
        tb = torch.where(turn_v <= 6, 0, torch.where(turn_v <= 12, 1, 2))
        for b_i in range(3):
            sel_b = (tb == b_i)
            corr_turn[b_i] += int((hit & sel_b).sum().item())
            n_turn[b_i] += int(sel_b.sum().item())
        sh_vals = []
        for q in range(7):
            raw_sh = batch["feat"][:, FB.D_ROUTE + 5 * q, 0].long()
            sh_q = torch.where(raw_sh > 0, raw_sh - 2, torch.full_like(raw_sh, 99))
            sh_vals.append(sh_q)
        sh_stack = torch.stack(sh_vals, dim=1)  # (B,7)
        best_q = sh_stack.argmin(dim=1)
        for q in range(7):
            sel_r = (best_q == q)
            corr_route[q] += int((hit & sel_r).sum().item())
            n_route[q] += int(sel_r.sum().item())
        corr_route[7] += int((hit & (sh_stack.min(dim=1).values > 8)).sum().item())
        n_route[7] += int((sh_stack.min(dim=1).values > 8).sum().item())

        # value
        vp = out["value"].float()
        vy = batch["final_return"].float()
        val_abs += float((vp - vy).abs().sum().item())
        val_sq += float(((vp - vy) ** 2).sum().item())
        val_y += float(vy.sum().item())
        val_y2 += float((vy * vy).sum().item())
        val_p += float(vp.sum().item())
        val_p2 += float((vp * vp).sum().item())
        val_py += float((vp * vy).sum().item())

        # opp_tenpai / opp_route
        tenpai_p.append(torch.sigmoid(out["opp_tenpai_logits"].float()).cpu().numpy())
        tenpai_y.append(batch["opp_tenpai"].cpu().numpy().astype(np.uint8))
        route_p.append(torch.sigmoid(out["opp_route_logits"].float()).reshape(m, 15).cpu().numpy())
        route_y.append(batch["opp_route"].reshape(m, 15).cpu().numpy().astype(np.uint8))

        # danger
        dp = torch.sigmoid(out["danger_ron_logits"].float())
        dy = batch["danger_ron"].float()
        dpf = dp.reshape(-1)
        dyf = dy.reshape(-1)
        bidx = torch.clamp((dpf * bins).long(), 0, bins - 1)
        ece_p += torch.bincount(bidx, weights=dpf, minlength=bins).cpu().numpy()
        ece_y += torch.bincount(bidx, weights=dyf, minlength=bins).cpu().numpy()
        ece_n += torch.bincount(bidx, minlength=bins).cpu().numpy()
        brier_sum += float(((dpf - dyf) ** 2).sum().item())
        brier_cnt += int(dpf.numel())
        dpts = out["danger_pts"].float()
        dpts_t = batch["danger_pts"].float()
        diff = (dpts - dpts_t).abs()
        danger_abs += float(diff.sum().item())
        danger_abs_cnt += diff.numel()
        nzmask = dpts_t > 0
        if nzmask.any():
            danger_pts_nz_abs += float(diff[nzmask].sum().item())
            danger_pts_nz_cnt += int(nzmask.sum().item())
        sel = ((local_index.to(device) % d_stride) == 0)
        if sel.any():
            d_scores.append(dp[sel].reshape(-1).cpu().numpy().astype(np.float32))
            d_labels.append(dy[sel].reshape(-1).cpu().numpy().astype(np.uint8))

        # belief
        counts = batch["belief_counts"].float()
        u = counts.sum(dim=1)                     # (B,34)
        valid = u > 0
        prob = F.softmax(out["belief_logits"].float(), dim=1)
        pred_counts = prob * u.unsqueeze(1)
        wall = counts[:, 3, :]
        pred_wall = pred_counts[:, 3, :]
        wall_mse_all += float((((pred_wall - wall) ** 2) * valid.float()).sum().item())
        wall_valid_all += float(valid.float().sum().item())
        place_valid = valid.unsqueeze(1).expand_as(counts)
        place_mse_all += float((((pred_counts - counts) ** 2) * place_valid.float()).sum().item())
        place_valid_all += float(place_valid.float().sum().item())
        # 诊断：预测/标签范围、逐牌守恒、无效位计数、各位置分项 MSE
        pred_max_count = max(pred_max_count, float(pred_counts.max().item()))
        target_max_count = max(target_max_count, float(counts.max().item()))
        conservation_err = max(conservation_err,
                              float((pred_counts.sum(dim=1) - u).abs().max().item()))
        u_max = max(u_max, float(u.max().item()))
        invalid_tiles += float((~valid).sum().item())
        pm = (((pred_counts - counts) ** 2) * place_valid.float())
        place_mse += pm.sum(dim=(0, 2)).cpu().numpy()
        place_cnt += place_valid.sum(dim=(0, 2)).cpu().numpy()

        lan_any = (batch["opp_route"][:, :, 1].sum(dim=1) > 0)
        honor = torch.zeros(34, dtype=torch.bool, device=device)
        honor[honor_id] = True
        subset = lan_any.unsqueeze(1) & honor.unsqueeze(0) & (u >= 3) & (u <= 4) & valid
        sel_cnt = float(subset.float().sum().item())
        if sel_cnt > 0:
            sf = subset.float()
            bsel["n"] += sel_cnt
            bsel["mse_pred"] += float((((pred_wall - wall) ** 2) * sf).sum().item())
            bsel["mse_unif"] += float((((u * 0.25 - wall) ** 2) * sf).sum().item())
            # 可见牌山长度（B_PUBLIC+20 通道反量化）作为容量先验的另一版本
            w_vis = batch["feat"][:, FB.B_PUBLIC + 20, 0].float() * (84.0 / 255.0)
            # 容量先验：每个字牌在牌山中的期望 = unseen * (牌山总张数 / 全部未见解牌总张数)。
            # 注意 W/U 必须是 (B,1)：此前 U 用 keepdim=True 得到 (B,1,1)，cap 被错误广播成
            # (B,B,34)，导致容量先验 MSE 虚高到 1463。这里统一用一维 (B,) 再 unsqueeze(1)。
            W = wall.sum(dim=1)                       # (B,)
            U = counts.sum(dim=(1, 2)).clamp_min(1.0)  # (B,)
            cap = u * (W / U).unsqueeze(1)            # (B,34)
            bsel["mse_cap"] += float((((cap - wall) ** 2) * sf).sum().item())
            bsel["mse_cap_vis"] += float((((u * (w_vis / U).unsqueeze(1) - wall) ** 2) * sf).sum().item())
            bsel["target_sum"] += float((wall * sf).sum().item())
            bsel["pred_sum"] += float((pred_wall * sf).sum().item())
            bsel["u_sum"] += float((u * sf).sum().item())
        if verbose and seen % 50000 == 0:
            print(f"  [eval] {seen}/{n} ({time.time() - t0:.1f}s)", flush=True)

    losses_avg = {k: loss_sum[k] / max(1, seen) for k in loss_sum}
    ns = max(1, seen)
    val_mean = val_y / ns
    val_var = max(0.0, val_y2 / ns - val_mean * val_mean)
    vp_mean = val_p / ns
    vp_var = max(0.0, val_p2 / ns - vp_mean * vp_mean)
    cov = val_py / ns - vp_mean * val_mean
    corr_val = cov / math.sqrt(max(1e-12, vp_var * val_var)) if vp_var > 0 and val_var > 0 else float("nan")
    metrics = {
        "samples": seen,
        "losses": losses_avg,
        "policy_acc": corr / ns,
        "policy_top3_acc": top3_hit / ns,
        "policy_entropy": pol_ent_sum / ns,
        "policy_acc_hi_styles": corr_hi / max(1, n_hi),
        "policy_acc_lo_styles": corr_lo / max(1, n_lo),
        "policy_acc_by_turn": {
            "early_0_6": corr_turn[0] / max(1, n_turn[0]), "n_early": n_turn[0],
            "mid_7_12": corr_turn[1] / max(1, n_turn[1]), "n_mid": n_turn[1],
            "late_13p": corr_turn[2] / max(1, n_turn[2]), "n_late": n_turn[2],
        },
        "policy_acc_by_own_best_route": {
            "routes": list(M.__dict__.get("ROUTE_NAMES", ["standard", "lan", "stars", "pairs", "pure", "triplets", "honors"])),
            "other_or_far": corr_route[7] / max(1, n_route[7]),
            "n_other_or_far": n_route[7],
            **{k: v / max(1, n_route[i]) for i, (k, v) in enumerate(
                zip(["standard", "lan", "stars", "pairs", "pure", "triplets", "honors"], corr_route[:7]))},
            "n": {k: n_route[i] for i, k in enumerate(
                ["standard", "lan", "stars", "pairs", "pure", "triplets", "honors"])},
        },
        "value_mae": val_abs / ns,
        "value_mse": val_sq / ns,
        "value_corr": corr_val,
        "value_target_mean": val_mean,
        "value_target_std": math.sqrt(val_var),
        "danger_pts_mae_all": danger_abs / max(1, danger_abs_cnt),
        "danger_pts_mae_nonzero": danger_pts_nz_abs / max(1, danger_pts_nz_cnt),
        "belief_diag": {
            "pred_max_count": pred_max_count,
            "target_max_count": target_max_count,
            "conservation_max_abs_err": conservation_err,
            "u_max": u_max,
            "invalid_tiles": int(invalid_tiles),
            "place_mse": (place_mse / np.maximum(1.0, place_cnt)).tolist(),
        },
    }

    tp = np.concatenate(tenpai_p)
    ty = np.concatenate(tenpai_y)
    tp_auc = [auc_score(tp[:, j], ty[:, j]) for j in range(3)]
    metrics["opp_tenpai_auc"] = tp_auc
    metrics["opp_tenpai_auc_mean"] = float(np.mean(tp_auc))
    metrics["opp_tenpai_pr_auc"] = [pr_auc_score(tp[:, j], ty[:, j]) for j in range(3)]
    metrics["opp_tenpai_pr_auc_mean"] = float(np.mean(metrics["opp_tenpai_pr_auc"]))
    metrics["opp_tenpai_pos_rate"] = [float(ty[:, j].mean()) for j in range(3)]

    rp = np.concatenate(route_p)
    ry = np.concatenate(route_y)
    route_auc = [auc_score(rp[:, j], ry[:, j]) for j in range(15)]
    route_pr = [pr_auc_score(rp[:, j], ry[:, j]) for j in range(15)]
    route_pos = [float(ry[:, j].mean()) for j in range(15)]
    metrics["opp_route_auc_per_route"] = [
        float(np.nanmean(route_auc[j::5])) for j in range(5)  # 每个路线的 3 家平均
    ]
    metrics["opp_route_pr_auc_per_route"] = [
        float(np.nanmean(route_pr[j::5])) for j in range(5)
    ]
    metrics["opp_route_pos_rate_per_route"] = [
        float(np.mean(route_pos[j::5])) for j in range(5)
    ]
    metrics["opp_route_auc_mean"] = float(np.nanmean(route_auc))
    metrics["opp_route_pr_auc_mean"] = float(np.nanmean(route_pr))

    ds = np.concatenate(d_scores)
    dl = np.concatenate(d_labels)
    metrics["danger_auc"] = auc_score(ds, dl)
    metrics["danger_pr_auc"] = pr_auc_score(ds, dl)
    metrics["danger_brier"] = brier_sum / max(1, brier_cnt)
    metrics["danger_pos_rate"] = float(dl.mean())
    metrics["danger_mean_pred"] = float(ds.mean())
    metrics["danger_subset_entries"] = int(ds.size)
    ece = float(np.sum(np.abs(ece_y - ece_p)) / max(1.0, ece_n.sum()))
    metrics["danger_ece15"] = ece
    metrics["danger_ece15_bins"] = {
        "count": ece_n.tolist(),
        "sum_pred": ece_p.tolist(),
        "sum_true": ece_y.tolist(),
    }

    metrics["belief_kl"] = losses_avg.get("belief_kl")
    metrics["belief_mse_places"] = losses_avg.get("belief_mse")
    metrics["belief_mse_places_all_valid"] = place_mse_all / max(1.0, place_valid_all)
    metrics["belief_wall_mse_all_valid"] = wall_mse_all / max(1.0, wall_valid_all)
    sn = max(1.0, bsel["n"])
    metrics["belief_lan_honor_subset"] = {
        "pairs": int(bsel["n"]),
        "mse_pred": bsel["mse_pred"] / sn,
        "mse_uniform": bsel["mse_unif"] / sn,
        "mse_capacity_prior": bsel["mse_cap"] / sn,
        "mse_capacity_prior_visible": bsel["mse_cap_vis"] / sn,
        "target_mean_wall": bsel["target_sum"] / sn,
        "pred_mean_wall": bsel["pred_sum"] / sn,
        "uniform_mean_wall": (bsel["u_sum"] / sn) * 0.25,
        "improvement_vs_uniform": 1.0 - (bsel["mse_pred"] / max(1e-12, bsel["mse_unif"])),
        "improvement_vs_capacity_prior": 1.0 - (bsel["mse_pred"] / max(1e-12, bsel["mse_cap"])),
        "improvement_vs_capacity_prior_visible": 1.0 - (bsel["mse_pred"] / max(1e-12, bsel["mse_cap_vis"])),
        "note": "容量先验 = unseen * W / U；W=该样本真实牌山总张数(与公开牌山剩余长度 obs_scalars.wall 一致)，U=全部未见解牌总数(三家暗手+暗杠+牌山)。已修复旧版 U keepdim 导致的 (B,B,34) 广播错误。",
    }
    total, aux = total_from_losses(losses_avg, stage, aux_weight)
    metrics["aux_loss"] = aux
    metrics["total_loss"] = total
    return metrics


# ================================================================ 训练与保存
def model_config_dict(model):
    return {
        "in_channels": model.in_channels, "width": model.width, "blocks": model.blocks_n,
        "se_hidden": model.se_hidden, "global_hidden": model.global_hidden,
        "tile_hidden": model.tile_hidden, "scalar_hidden": model.scalar_hidden,
    }


def capture_rng_state():
    st = {
        "python": random.getstate(),
        "numpy": np.random.get_state(),
        "torch": torch.get_rng_state(),
    }
    if torch.cuda.is_available():
        st["cuda"] = torch.cuda.get_rng_state_all()
    return st


def restore_rng_state(st):
    if not st:
        return
    try:
        if "python" in st:
            random.setstate(st["python"])
        if "numpy" in st:
            np.random.set_state(st["numpy"])
        if "torch" in st:
            torch.set_rng_state(st["torch"])
        if "cuda" in st and torch.cuda.is_available():
            torch.cuda.set_rng_state_all(st["cuda"])
    except Exception as e:
        print(f"[warn] restore rng failed: {e}", flush=True)


def query_gpu_stats():
    """nvidia-smi 查询 GPU 利用率/显存；失败返回空，不影响训练。"""
    if not torch.cuda.is_available():
        return {}
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total",
             "--format=csv,noheader,nounits"],
            timeout=3, text=True, stderr=subprocess.DEVNULL,
        ).strip().splitlines()
        parts = [float(x.strip()) for x in out[0].split(",")[:3]]
        res = {"gpu_util_percent": parts[0], "gpu_mem_used_mb": parts[1],
               "gpu_mem_total_mb": parts[2]}
    except Exception:
        res = {}
    try:
        res["torch_mem_allocated_mb"] = torch.cuda.memory_allocated() / 1e6
        res["torch_mem_reserved_mb"] = torch.cuda.memory_reserved() / 1e6
        res["torch_mem_peak_mb"] = torch.cuda.max_memory_allocated() / 1e6
    except Exception:
        pass
    return res


def atomic_torch_save(payload, path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    torch.save(payload, tmp)
    os.replace(tmp, path)


def save_checkpoint(path, model, stage, epoch, metrics, args, *, optimizer=None, scheduler=None,
                    scaler=None, global_step=0, epoch_done=True, step_in_epoch=0,
                    seen_in_epoch=0, stage_best_map=None, global_best=None, extra=None):
    """保存完整可恢复 checkpoint（模型/优化器/调度器/AMP/RNG/进度/最佳指标），原子写入。"""
    payload = {
        "format_version": 2,
        "model_state": model.state_dict(),
        "model_config": model_config_dict(model),
        "stage": stage,
        "epoch": int(epoch),
        "metrics": metrics,
        "args": {k: v for k, v in vars(args).items()},
        "optimizer_state": optimizer.state_dict() if optimizer is not None else None,
        "scheduler_state": scheduler.state_dict() if scheduler is not None else None,
        "scaler_state": scaler.state_dict() if scaler is not None and scaler.is_enabled() else None,
        "global_step": int(global_step),
        "epoch_done": bool(epoch_done),
        "step_in_epoch": int(step_in_epoch),
        "seen_in_epoch": int(seen_in_epoch),
        "stage_best_map": stage_best_map,
        "global_best": ({k: v for k, v in global_best.items() if k != "metrics"}
                        if global_best else None),
        "rng_state": capture_rng_state(),
        "saved_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    if extra:
        payload.update(extra)
    atomic_torch_save(payload, path)


def load_checkpoint_into(model, path):
    ck = torch.load(path, map_location="cpu", weights_only=False)
    model.load_state_dict(ck["model_state"])
    return ck


class RunDirLock:
    """同一训练目录只允许一个进程写入（Windows msvcrt 字节锁）。"""

    def __init__(self, run_dir):
        self.path = Path(run_dir) / ".train.lock"
        self.f = None

    def acquire(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        f = open(self.path, "a+", encoding="utf-8")
        f.seek(0)
        f.write(f"{os.getpid()} {time.strftime('%Y-%m-%d %H:%M:%S')}\n")
        f.flush()
        f.seek(0)
        if msvcrt is not None:
            try:
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                f.seek(0)
                holder = f.read().strip().splitlines()[0] if f.tell() != 0 else "unknown"
                f.close()
                raise RuntimeError(f"run dir is locked by another training process: {holder} ({self.path})")
        self.f = f
        return self

    def release(self):
        if self.f is not None:
            try:
                if msvcrt is not None:
                    self.f.seek(0)
                    msvcrt.locking(self.f.fileno(), msvcrt.LK_UNLCK, 1)
            except Exception:
                pass
            try:
                self.f.close()
            except Exception:
                pass
            self.f = None


def make_train_loader(store, args, shuffle, policy_weights):
    ds = ChunkedIterable(
        store, batch_size=args.batch_size, chunk_size=args.chunk_size, shuffle=shuffle,
        seed=args.seed, policy_weights=policy_weights, max_samples=args.max_train_samples,
    )
    n = ds.n
    batches = 0
    for a in range(0, n, ds.chunk_size):
        m = min(a + ds.chunk_size, n) - a
        batches += math.ceil(m / args.batch_size)
    loader = DataLoader(ds, batch_size=None, num_workers=args.workers, pin_memory=True)
    return loader, batches


def train_one_epoch(model, optimizer, scheduler, scaler, loader, batches, device, amp_dtype,
                    use_amp, stage, args, log_prefix, on_periodic_save=None):
    model.train()
    t0 = time.time()
    seen = 0
    loss_acc = defaultdict(float)
    aux_weight = args.aux_weight
    w_sum = 0.0
    hi_w_sum = 0.0
    opt_steps = 0
    gpu_util = []
    gpu_mem_alloc = []
    gpu_mem_reserved = []
    gpu_mem_used = []
    for step, batch in enumerate(loader):
        batch = {k: v.to(device, non_blocking=True) for k, v in batch.items()}
        m = int(batch["action_id"].shape[0])
        pw = batch.pop("policy_weight", None)
        with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=use_amp):
            out = model(batch["feat"])
            losses = M.compute_losses(out, batch, pw)
            aux = M.aux_loss(losses)
            if stage == "3b":
                loss = losses["policy"] + aux_weight * aux
            else:
                loss = aux
        optimizer.zero_grad(set_to_none=True)
        if scaler is not None and scaler.is_enabled():
            scaler.scale(loss).backward()
            scaler.step(optimizer)
            scaler.update()
        else:
            loss.backward()
            optimizer.step()
        if scheduler is not None:
            scheduler.step()
        seen += m
        opt_steps += 1
        for k in ("policy", "value", "opp_tenpai", "opp_route", "danger_ron", "danger_pts", "belief",
                  "belief_kl", "belief_mse"):
            loss_acc[k] += float(losses[k].detach()) * m
        loss_acc["aux"] += float(aux.detach()) * m
        loss_acc["total"] += float(loss.detach()) * m
        st = batch["style_id"].cpu().numpy().astype(np.int64)
        if pw is not None:
            w = pw.detach().cpu().numpy().astype(np.float64)
        else:
            w = np.ones_like(st, dtype=np.float64)
        w_sum += float(w.sum())
        hi_w_sum += float(w[np.isin(st, list(POLICY_HI_STYLES))].sum())
        if on_periodic_save is not None and args.save_every_steps > 0 and \
                (step + 1) % args.save_every_steps == 0:
            on_periodic_save(step + 1, seen)
        if step % args.log_every == 0:
            el = max(1e-9, time.time() - t0)
            gs = query_gpu_stats()
            if gs:
                if "gpu_util_percent" in gs:
                    gpu_util.append(gs["gpu_util_percent"])
                if "gpu_mem_used_mb" in gs:
                    gpu_mem_used.append(gs["gpu_mem_used_mb"])
                if "torch_mem_allocated_mb" in gs:
                    gpu_mem_alloc.append(gs["torch_mem_allocated_mb"])
                if "torch_mem_reserved_mb" in gs:
                    gpu_mem_reserved.append(gs["torch_mem_reserved_mb"])
            gutil = f"{gs['gpu_util_percent']:.0f}%" if "gpu_util_percent" in gs else "n/a"
            gmem = f"{gs.get('torch_mem_allocated_mb', 0) / 1024:.2f}G" if gs else "n/a"
            msg = (f"{log_prefix} step {step}/{batches} samples={seen} {seen / el:.0f}/s "
                   f"gpu={gutil} mem={gmem} "
                   f"total={loss_acc['total'] / max(1, seen):.4f} "
                   f"pol={loss_acc['policy'] / max(1, seen):.4f} "
                   f"val={loss_acc['value'] / max(1, seen):.4f} "
                   f"tenpai={loss_acc['opp_tenpai'] / max(1, seen):.4f} "
                   f"route={loss_acc['opp_route'] / max(1, seen):.4f} "
                   f"dron={loss_acc['danger_ron'] / max(1, seen):.4f} "
                   f"dpts={loss_acc['danger_pts'] / max(1, seen):.4f} "
                   f"belief={loss_acc['belief'] / max(1, seen):.4f}")
            print(msg, flush=True)
    el = time.time() - t0
    gpu_summary = {}
    if gpu_util:
        gpu_summary["gpu_util_avg"] = float(np.mean(gpu_util))
        gpu_summary["gpu_util_min"] = float(np.min(gpu_util))
        gpu_summary["gpu_util_max"] = float(np.max(gpu_util))
    if gpu_mem_used:
        gpu_summary["gpu_mem_used_max_mb"] = float(np.max(gpu_mem_used))
    if gpu_mem_alloc:
        gpu_summary["torch_mem_allocated_max_mb"] = float(np.max(gpu_mem_alloc))
        gpu_summary["torch_mem_allocated_avg_mb"] = float(np.mean(gpu_mem_alloc))
    if gpu_mem_reserved:
        gpu_summary["torch_mem_reserved_max_mb"] = float(np.max(gpu_mem_reserved))
    gpu_summary["gpu_util_samples"] = gpu_util
    gpu_summary["gpu_mem_alloc_samples_mb"] = gpu_mem_alloc
    out = {
        "samples": seen, "steps": opt_steps, "seconds": el, "samples_per_sec": seen / max(1e-9, el),
        "losses": {k: v / max(1, seen) for k, v in loss_acc.items()},
        "policy_hi_weight_share": hi_w_sum / max(1e-9, w_sum),
        "policy_hi_weight_share_is_weighted": bool(getattr(args, "_policy_weights", False)),
        "gpu": gpu_summary,
    }
    return out


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="P3 two-stage supervised pretraining")
    ap.add_argument("--packed", default=str(ROOT / "training/.runs/p2-full-100k/packed"))
    ap.add_argument("--routes", default=str(ROOT / "training/.runs/p2-full-100k/routes"))
    ap.add_argument("--run-dir", default=str(ROOT / "training/.runs/p3-pretrain-v2"))
    ap.add_argument("--stage", choices=["3a", "3b", "both"], default="both")
    ap.add_argument("--epochs-a", type=int, default=2)
    ap.add_argument("--epochs-b", type=int, default=6)
    ap.add_argument("--batch-size", type=int, default=512)
    ap.add_argument("--chunk-size", type=int, default=4096)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--lr-min", type=float, default=1e-5)
    ap.add_argument("--weight-decay", type=float, default=1e-4)
    ap.add_argument("--aux-weight", type=float, default=0.3)
    ap.add_argument("--amp", choices=["bf16", "fp16", "off"], default="bf16")
    ap.add_argument("--device", default="cuda")
    ap.add_argument("--seed", type=int, default=20261227)
    ap.add_argument("--log-every", type=int, default=100)
    ap.add_argument("--save-every-steps", type=int, default=500, help="每多少步保存可恢复 resume.pt（0 关闭）")
    ap.add_argument("--max-train-samples", type=int, default=0)
    ap.add_argument("--max-val-samples", type=int, default=0)
    ap.add_argument("--eval-test", action="store_true", help="结束阶段后在 test split 上评估一次")
    ap.add_argument("--init-from", default="", help="从 checkpoint 初始化权重（例如只跑 3b 或仅权重续训）")
    ap.add_argument("--resume", action="store_true", help="从 run-dir/ckpt/resume.pt 完整恢复（模型+优化器+调度器+AMP+RNG+进度）")
    ap.add_argument("--start-stage", choices=["3a", "3b"], default="", help="非 --resume 初始化时从哪个阶段开始")
    ap.add_argument("--start-epoch-a", type=int, default=0, help="非 --resume 时 3a 从哪个 0-based epoch 开始（用于已完成轮次的续训）")
    ap.add_argument("--start-epoch-b", type=int, default=0, help="非 --resume 时 3b 从哪个 0-based epoch 开始")
    ap.add_argument("--carry-log", default="", help="新建 run-dir 时拷贝旧 train_log.jsonl 作为前缀")
    ap.add_argument("--carry-best", default="", help="新建 run-dir 时继承旧阶段最佳 checkpoint（用于 3a 跨目录比较）")
    ap.add_argument("--skip-3a-val-test", action="store_true")
    return ap.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    device = torch.device(args.device if torch.cuda.is_available() or args.device == "cpu" else "cpu")
    if args.device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA 不可用（检查 PYTHONPATH 是否指向 CUDA torch 安装目录）")
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    random.seed(args.seed)
    torch.backends.cudnn.benchmark = True
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        print(f"device={torch.cuda.get_device_name(0)} torch={torch.__version__} cuda={torch.version.cuda}", flush=True)
    else:
        print(f"device=cpu torch={torch.__version__}", flush=True)
    amp_dtype = torch.bfloat16 if args.amp == "bf16" else torch.float16
    use_amp = args.amp != "off" and device.type == "cuda"
    use_scaler = use_amp and amp_dtype == torch.float16

    run_dir = Path(args.run_dir).resolve()
    ck_dir = run_dir / "ckpt"
    ck_dir.mkdir(parents=True, exist_ok=True)
    lock = RunDirLock(run_dir)
    try:
        lock.acquire()
    except Exception as e:
        print(f"[ERROR] {e}", flush=True)
        return 2
    try:
        log_path = run_dir / "train_log.jsonl"
        if args.carry_log and not log_path.exists() and Path(args.carry_log).exists():
            shutil.copy2(args.carry_log, log_path)
            print(f"[carry] copied log prefix from {args.carry_log}", flush=True)

        print(f"loading stores: packed={args.packed} routes={args.routes}", flush=True)
        train_store = SplitStore(args.packed, args.routes, "train")
        val_store = SplitStore(args.packed, args.routes, "val")
        print(f"train samples={train_store.n} val samples={val_store.n} channels={train_store.channels} "
              f"width={train_store.width} route_channels={train_store.route_channels}", flush=True)

        model = M.V3Net(in_channels=FB.CHANNELS).to(device)
        print(f"model params: {M.count_parameters(model)} ({M.count_parameters(model) / 1e6:.2f}M)", flush=True)

        stages = ["3a", "3b"] if args.stage == "both" else [args.stage]
        stage_epochs = {"3a": args.epochs_a, "3b": args.epochs_b}
        stage_best_map = {}
        global_best = {"score": float("inf"), "path": None, "stage": None, "epoch": None, "metrics": None}
        global_step = 0
        start_stage = (args.start_stage or stages[0])
        if start_stage not in stages:
            start_stage = stages[0]
        start_epoch_map = {"3a": int(args.start_epoch_a), "3b": int(args.start_epoch_b)}
        resume_opt = resume_sched = resume_scaler = None
        resume_stage = None
        resume_mid_epoch = False
        resume_info = None

        if args.resume:
            rp = ck_dir / "resume.pt"
            if rp.exists():
                ck = torch.load(rp, map_location="cpu", weights_only=False)
                model.load_state_dict(ck["model_state"])
                restore_rng_state(ck.get("rng_state"))
                global_step = int(ck.get("global_step", 0))
                stage_best_map = dict(ck.get("stage_best_map") or {})
                gb = ck.get("global_best")
                if gb:
                    global_best = {**gb, "metrics": None}
                ck_stage = ck["stage"]
                ck_epoch = int(ck["epoch"])
                done = bool(ck.get("epoch_done", True))
                resume_stage = ck_stage
                resume_opt = ck.get("optimizer_state")
                resume_sched = ck.get("scheduler_state")
                resume_scaler = ck.get("scaler_state")
                if done:
                    ne = ck_epoch + 1
                    if ne < stage_epochs.get(ck_stage, 0):
                        start_stage = ck_stage
                        start_epoch_map[ck_stage] = ne
                    else:
                        idx = stages.index(ck_stage) if ck_stage in stages else len(stages) - 1
                        if idx + 1 < len(stages):
                            start_stage = stages[idx + 1]
                            start_epoch_map[start_stage] = 0
                        else:
                            start_stage = None
                    resume_mid_epoch = False
                else:
                    start_stage = ck_stage
                    start_epoch_map[ck_stage] = ck_epoch
                    resume_mid_epoch = True
                resume_info = {
                    "source": str(rp), "stage": ck_stage, "epoch": ck_epoch,
                    "epoch_done": done, "global_step": global_step,
                    "step_in_epoch": int(ck.get("step_in_epoch", 0)),
                    "restored_optimizer": resume_opt is not None,
                    "restored_scheduler": resume_sched is not None,
                    "restored_scaler": resume_scaler is not None,
                    "resumed_mid_epoch": resume_mid_epoch,
                    "saved_at": ck.get("saved_at"),
                }
                print(f"[resume] {resume_info}", flush=True)
            else:
                cand = ck_dir / f"last_{start_stage}.pt"
                if cand.exists():
                    ck = load_checkpoint_into(model, cand)
                    resume_info = {"source": str(cand), "weights_only": True,
                                   "optimizer_reinitialized": True, "scheduler_reinitialized": True,
                                   "note": "resume.pt 不存在，改用权重初始化继续"}
                    print(f"[resume] {resume_info}", flush=True)
                else:
                    print(f"[ERROR] --resume 但未找到 {rp} 或 {cand}", flush=True)
                    return 3
        elif args.init_from:
            ck = load_checkpoint_into(model, args.init_from)
            resume_info = {"source": args.init_from, "weights_only": True,
                           "loaded_stage": ck.get("stage"), "loaded_epoch": ck.get("epoch"),
                           "optimizer_reinitialized": True, "scheduler_reinitialized": True,
                           "amp_scaler_reinitialized": True,
                           "note": "旧 checkpoint 仅含模型权重，优化器/调度器/AMP/RNG 重新初始化"}
            print(f"initialized from {args.init_from} (stage={ck.get('stage')} epoch={ck.get('epoch')}); "
                  f"optimizer/scheduler/scaler reinitialized", flush=True)

        if args.carry_best and not args.resume and Path(args.carry_best).exists():
            src = Path(args.carry_best)
            dst = ck_dir / "best_val_3a.pt"
            if not dst.exists():
                shutil.copy2(src, dst)
            try:
                ckb = torch.load(dst, map_location="cpu", weights_only=False)
                mb = ckb.get("metrics") or {}
                if "total_loss" in mb and "3a" not in stage_best_map:
                    stage_best_map["3a"] = {"score": float(mb["total_loss"]), "path": str(dst),
                                            "epoch": int(ckb.get("epoch", 0)), "metrics": mb}
                    print(f"[carry-best] seeded 3a best from {src} "
                          f"(score={mb['total_loss']:.4f}, epoch={ckb.get('epoch')})", flush=True)
            except Exception as e:
                print(f"[carry-best][warn] {e}", flush=True)

        # 记录配置与恢复说明
        (run_dir / "config.json").write_text(json.dumps({
            "args": vars(args), "model_config": model_config_dict(model),
            "params": M.count_parameters(model), "aux_head_weights": M.AUX_HEAD_WEIGHTS,
            "policy_style_weight": POLICY_STYLE_WEIGHT,
            "resume_info": resume_info,
            "torch": torch.__version__, "cuda": torch.version.cuda,
            "device_name": torch.cuda.get_device_name(0) if device.type == "cuda" else "cpu",
        }, ensure_ascii=False, indent=2))

        summary = {"args": vars(args), "params": M.count_parameters(model), "stages": {},
                   "resume_info": resume_info, "lock_pid": os.getpid()}
        summary_path = run_dir / "pretrain_summary.json"
        if summary_path.exists():
            try:
                old = json.loads(summary_path.read_text(encoding="utf-8"))
                if isinstance(old.get("stages"), dict):
                    summary["stages"] = old["stages"]
            except Exception:
                pass

        if start_stage is None:
            print("[resume] 训练已完成，无需继续", flush=True)
            summary["global_best"] = {k: v for k, v in global_best.items() if k != "metrics"}
            summary["global_best_val"] = global_best.get("metrics")
            summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
            return 0

        started = False
        for stage in stages:
            if not started:
                if stage != start_stage:
                    continue
                started = True
            epochs = stage_epochs[stage]
            start_ep = start_epoch_map.get(stage, 0) if stage == start_stage else 0
            if start_ep >= epochs:
                continue
            policy_weights = stage == "3b"
            args._policy_weights = policy_weights
            loader, batches = make_train_loader(train_store, args, shuffle=True,
                                                policy_weights=policy_weights)
            optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay,
                                          betas=(0.9, 0.999), foreach=True)
            if stage == "3b":
                scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
                    optimizer, T_max=max(1, epochs * batches), eta_min=args.lr_min)
            else:
                scheduler = None
            scaler = torch.amp.GradScaler("cuda", enabled=use_scaler)
            if stage == resume_stage and resume_opt is not None:
                try:
                    optimizer.load_state_dict(resume_opt)
                    if scheduler is not None and resume_sched is not None:
                        scheduler.load_state_dict(resume_sched)
                    if scaler is not None and resume_scaler is not None:
                        scaler.load_state_dict(resume_scaler)
                    print(f"[resume] restored optimizer/scheduler/scaler for stage {stage} "
                          f"(global_step={global_step}, mid_epoch={resume_mid_epoch})", flush=True)
                except Exception as e:
                    print(f"[resume][warn] restore optimizer state failed: {e}", flush=True)
                resume_opt = resume_sched = resume_scaler = None

            stage_best = stage_best_map.get(stage) or {"score": float("inf"), "path": None,
                                                       "epoch": None, "metrics": None}
            stage_best_map[stage] = stage_best
            stage_info = summary["stages"].get(stage) or {"epochs": []}
            summary["stages"][stage] = stage_info

            for epoch in range(start_ep, epochs):
                prefix = f"[{stage} ep{epoch + 1}/{epochs}]"
                requeued = bool(resume_mid_epoch and stage == start_stage and epoch == start_ep)
                print(f"\n===== {prefix} lr={optimizer.param_groups[0]['lr']:.2e} "
                      f"global_step={global_step}{' (requeued epoch)' if requeued else ''} =====", flush=True)
                gs_base = global_step

                def _periodic(step_done, seen_done, _stage=stage, _epoch=epoch, _gs_base=gs_base):
                    save_checkpoint(
                        ck_dir / "resume.pt", model, _stage, _epoch,
                        {"step": int(step_done), "note": "mid-epoch"}, args,
                        optimizer=optimizer, scheduler=scheduler, scaler=scaler,
                        global_step=_gs_base + int(step_done), epoch_done=False,
                        step_in_epoch=int(step_done), seen_in_epoch=int(seen_done),
                        stage_best_map=stage_best_map, global_best=global_best,
                    )
                    print(f"{prefix} saved resume.pt at step {step_done}", flush=True)

                tr = train_one_epoch(model, optimizer, scheduler, scaler, loader, batches, device,
                                     amp_dtype, use_amp, stage, args, prefix,
                                     on_periodic_save=_periodic)
                global_step += int(tr["steps"])
                print(f"{prefix} train {tr['samples']} samples in {tr['seconds']:.1f}s "
                      f"({tr['samples_per_sec']:.0f}/s) hi_weight_share="
                      f"{tr['policy_hi_weight_share']:.4f} "
                      f"gpu_util_avg={tr.get('gpu', {}).get('gpu_util_avg', float('nan')):.1f}% "
                      f"mem_alloc_max={tr.get('gpu', {}).get('torch_mem_allocated_max_mb', 0):.0f}MB "
                      f"losses=" + json.dumps({k: round(v, 4) for k, v in tr["losses"].items()}), flush=True)
                val = evaluate(model, val_store, device, amp_dtype, use_amp, stage=stage,
                               aux_weight=args.aux_weight, max_samples=args.max_val_samples,
                               verbose=False)
                score = val["total_loss"]
                bl = val["belief_lan_honor_subset"]
                print(f"{prefix} val total={score:.4f} pol_loss={val['losses']['policy']:.4f} "
                      f"pol_acc={val['policy_acc']:.3f} top3={val['policy_top3_acc']:.3f} "
                      f"ent={val['policy_entropy']:.3f} hi_acc={val['policy_acc_hi_styles']:.3f} "
                      f"val_mae={val['value_mae']:.3f} val_corr={val['value_corr']:.3f} "
                      f"tenpai_auc={val['opp_tenpai_auc_mean']:.4f} route_auc={val['opp_route_auc_mean']:.4f} "
                      f"danger_auc={val['danger_auc']:.4f} danger_pr={val['danger_pr_auc']:.4f} "
                      f"ece15={val['danger_ece15']:.4f} "
                      f"belief_kl={val['belief_kl']:.4f} sub_mse={bl['mse_pred']:.4f} "
                      f"(unif={bl['mse_uniform']:.4f}, cap={bl['mse_capacity_prior']:.4f}, "
                      f"n={bl['pairs']})", flush=True)
                record = {
                    "stage": stage, "epoch": epoch, "lr": optimizer.param_groups[0]["lr"],
                    "global_step": global_step, "train": tr, "val": val,
                    "resume_info": resume_info, "resumed_mid_epoch_requeued": requeued,
                }
                with open(log_path, "a", encoding="utf-8") as f:
                    f.write(json.dumps(record, ensure_ascii=False) + "\n")
                epoch_entry = {
                    "stage": stage, "epoch": epoch, "lr": optimizer.param_groups[0]["lr"],
                    "global_step": global_step, "train_seconds": tr["seconds"],
                    "train_samples_per_sec": tr["samples_per_sec"],
                    "train_losses": tr["losses"], "gpu": tr.get("gpu", {}),
                    "val_total": score,
                }
                ent = [e for e in stage_info.get("epochs", [])
                       if not (e.get("stage", "3a") == stage and e.get("epoch") == epoch)]
                ent.append(epoch_entry)
                stage_info["epochs"] = ent

                common_ck = dict(optimizer=optimizer, scheduler=scheduler, scaler=scaler,
                                 global_step=global_step, epoch_done=True,
                                 stage_best_map=stage_best_map, global_best=global_best)
                save_checkpoint(ck_dir / f"last_{stage}.pt", model, stage, epoch, val, args, **common_ck)
                if score < stage_best["score"]:
                    stage_best = {"score": float(score), "path": str(ck_dir / f"best_val_{stage}.pt"),
                                  "epoch": int(epoch), "metrics": val}
                    stage_best_map[stage] = stage_best
                    common_ck["stage_best_map"] = stage_best_map
                    save_checkpoint(stage_best["path"], model, stage, epoch, val, args, **common_ck)
                    print(f"{prefix} saved best_val_{stage}.pt (score={score:.4f})", flush=True)
                if stage == stages[-1] and score < global_best["score"]:
                    global_best = {"score": float(score), "path": str(ck_dir / "best_val.pt"),
                                   "stage": stage, "epoch": int(epoch), "metrics": val}
                    common_ck["global_best"] = global_best
                    save_checkpoint(global_best["path"], model, stage, epoch, val, args, **common_ck)
                    print(f"{prefix} saved best_val.pt (score={score:.4f})", flush=True)
                save_checkpoint(ck_dir / "resume.pt", model, stage, epoch, val, args,
                                **common_ck, extra={"next_epoch": epoch + 1, "next_stage": stage})
                summary["global_best"] = {k: v for k, v in global_best.items() if k != "metrics"}
                summary["global_best_val"] = global_best.get("metrics")
                summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2),
                                        encoding="utf-8")
                resume_mid_epoch = False

            # 阶段结束：test 评估（可选）与权重导出
            if args.eval_test and not (stage == "3a" and args.skip_3a_val_test):
                test_store = SplitStore(args.packed, args.routes, "test")
                best_model_for_test = M.V3Net(in_channels=FB.CHANNELS).to(device)
                load_checkpoint_into(best_model_for_test, stage_best["path"])
                tst = evaluate(best_model_for_test, test_store, device, amp_dtype, use_amp, stage=stage,
                               aux_weight=args.aux_weight, max_samples=0, verbose=False)
                stage_info["test"] = tst
                bl = tst["belief_lan_honor_subset"]
                print(f"[{stage}] test total={tst['total_loss']:.4f} pol_acc={tst['policy_acc']:.3f} "
                      f"top3={tst['policy_top3_acc']:.3f} tenpai_auc={tst['opp_tenpai_auc_mean']:.4f} "
                      f"route_auc={tst['opp_route_auc_mean']:.4f} danger_auc={tst['danger_auc']:.4f} "
                      f"danger_pr={tst['danger_pr_auc']:.4f} ece15={tst['danger_ece15']:.4f} "
                      f"belief_sub_mse={bl['mse_pred']:.4f} unif={bl['mse_uniform']:.4f} "
                      f"cap={bl['mse_capacity_prior']:.4f} n={bl['pairs']}", flush=True)
            stage_info["best_val"] = {"score": stage_best["score"], "epoch": stage_best["epoch"],
                                      "path": stage_best["path"], "metrics": stage_best["metrics"]}
            summary["stages"][stage] = stage_info
            summary["global_best"] = {k: v for k, v in global_best.items() if k != "metrics"}
            summary["global_best_val"] = global_best.get("metrics")
            summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

            # 导出 JS 权重（best_val 与 last）
            exp_model = M.V3Net(in_channels=FB.CHANNELS).to("cpu")
            for tag, ckpt_path in (("best", stage_best["path"]),
                                   ("last", str(ck_dir / f"last_{stage}.pt"))):
                if ckpt_path and Path(ckpt_path).exists():
                    ck = load_checkpoint_into(exp_model, ckpt_path)
                    M.export_weights_for_js(exp_model, run_dir / "export" / f"{stage}_{tag}",
                                            extra={"stage": stage, "epoch": ck.get("epoch"),
                                                   "val_metrics": ck.get("metrics")})
            del loader

        summary["global_best"] = {k: v for k, v in global_best.items() if k != "metrics"}
        summary["global_best_val"] = global_best.get("metrics")
        summary["finished"] = True
        summary["finished_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\npretrain done: summary -> {summary_path}", flush=True)
        return 0
    finally:
        lock.release()
        print(f"[lock] released {run_dir}", flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
