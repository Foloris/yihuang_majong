#!/usr/bin/env python3
"""P3 模型：Mortal 式 1D-ResNet (b12c128 + SE) 多任务网络。

输入 (B, C=240, 34) 可见信息特征（encode.js 布局，原始 uint8 值 0..255，
forward 内部统一除以 255）。

主干：
  Conv1d(240, 128, k=3, pad=1) + BN + SiLU
  → 12 个残差块（Conv1d(k=3)+BN+SiLU→Conv1d(k=3)+BN → SE 通道注意力 → 残差 + SiLU）
  → 每块 2×Conv1d(128,128,3) + SE(hidden=64)，约 160 万参数（b12c128 量级）

多任务输出头：
  policy_logits      (B, 38)   0..33 打牌牌种，34 碰，35 杠，36 自摸/胡，37 过（合法 mask）
  value              (B,)      预期剩余净得分 final_return
  opp_tenpai_logits  (B, 3)    三家对手听牌概率
  opp_route_logits   (B, 3, 5) 三家对手路线多标签倾向
  danger_ron_logits  (B, 3, 34) 点炮概率 logits
  danger_pts         (B, 3, 34) 预期失分（unitPoints）
  belief_logits      (B, 4, 34) 上/对/下/牌山四处分布 logits（softmax × unseen）
"""

import json
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

IN_CHANNELS = 257
SEQ_LEN = 34
ACTION_DIM = 38
ROUTE_DIM = 5

# encode.js 257 通道分区
A_HAND = 0
B_PUBLIC = 16
CALL_WAIT = 44
C_DISCARD = 50
D_ROUTE = 222


def make_input_scale_bias():
    """按通道语义分组缩放，避免 0/1 平面被 /255 压到 0.004。

    - 0/1 平面：scale=1
    - 手牌/副露/舍牌等计数：/4（副露占用牌数 /16、连续摸切 /24）
    - 路线向听编码：/12；路线 outs/improveCount：/16；improveGain（clamped byte）：/255
    - 本来是 0..255 的比例通道（牌山长度/舍牌数）：/255
    - 分数差（diff+128，0..255）：(v-128)/128
    """
    scale = np.ones(IN_CHANNELS, dtype=np.float32)
    bias = np.zeros(IN_CHANNELS, dtype=np.float32)

    # A_HAND 0..15
    scale[A_HAND + 4] = 1.0 / 4.0
    scale[A_HAND + 9] = 1.0 / 4.0
    scale[A_HAND + 15] = 1.0 / 16.0

    # B_PUBLIC 16..43
    scale[B_PUBLIC + 20] = 1.0 / 255.0
    scale[B_PUBLIC + 21] = 1.0 / 24.0
    scale[B_PUBLIC + 23] = 1.0 / 80.0
    for r in range(3):
        base = B_PUBLIC + 5 + 5 * r
        scale[base + 3] = 1.0 / 4.0
        scale[base + 4] = 1.0 / 4.0
    for r in range(3):
        ch = B_PUBLIC + 24 + r
        scale[ch] = 1.0 / 128.0
        bias[ch] = -1.0

    # C_DISCARD 50..221
    for ch in range(C_DISCARD, C_DISCARD + 80):       # order 1/2
        scale[ch] = 1.0 / 2.0
    for ch in range(C_DISCARD + 80, C_DISCARD + 160):  # prior 1+prior
        scale[ch] = 1.0 / 4.0
    for ch in range(C_DISCARD + 160, C_DISCARD + 164): # recent4 counts
        scale[ch] = 1.0 / 4.0
    for ch in range(C_DISCARD + 164, C_DISCARD + 168): # tsumogiri streak
        scale[ch] = 1.0 / 24.0
    for ch in range(C_DISCARD + 168, C_DISCARD + 172): # totals
        scale[ch] = 1.0 / 4.0

    # D_ROUTE 222..256
    for q in range(7):
        base = D_ROUTE + q * 5
        scale[base + 0] = 1.0 / 12.0
        scale[base + 1] = 1.0 / 12.0
        scale[base + 2] = 1.0 / 16.0
        scale[base + 3] = 1.0 / 16.0
        scale[base + 4] = 1.0 / 255.0
    return scale, bias


class SEBlock(nn.Module):
    def __init__(self, channels: int, hidden: int = 64):
        super().__init__()
        self.fc1 = nn.Linear(channels, hidden)
        self.fc2 = nn.Linear(hidden, channels)

    def forward(self, x):
        s = x.mean(dim=-1)  # (B, C)
        s = torch.sigmoid(self.fc2(F.silu(self.fc1(s))))
        return x * s.unsqueeze(-1)


class ResBlock(nn.Module):
    def __init__(self, channels: int, se_hidden: int = 64):
        super().__init__()
        self.conv1 = nn.Conv1d(channels, channels, kernel_size=3, padding=1, bias=False)
        self.bn1 = nn.BatchNorm1d(channels)
        self.conv2 = nn.Conv1d(channels, channels, kernel_size=3, padding=1, bias=False)
        self.bn2 = nn.BatchNorm1d(channels)
        self.se = SEBlock(channels, se_hidden)

    def forward(self, x):
        h = F.silu(self.bn1(self.conv1(x)))
        h = self.bn2(self.conv2(h))
        h = self.se(h)
        return F.silu(x + h)


class V3Net(nn.Module):
    def __init__(self, in_channels: int = IN_CHANNELS, width: int = 128, blocks: int = 12,
                 se_hidden: int = 64, global_hidden: int = 256, tile_hidden: int = 64,
                 scalar_hidden: int = 64):
        super().__init__()
        self.in_channels = in_channels
        self.width = width
        self.blocks_n = blocks
        self.se_hidden = se_hidden
        self.global_hidden = global_hidden
        self.tile_hidden = tile_hidden
        self.scalar_hidden = scalar_hidden

        scale, bias = make_input_scale_bias()
        if in_channels != IN_CHANNELS:
            scale = np.ones(in_channels, dtype=np.float32)
            bias = np.zeros(in_channels, dtype=np.float32)
        self.register_buffer("input_scale", torch.from_numpy(scale))
        self.register_buffer("input_bias", torch.from_numpy(bias))

        self.stem_conv = nn.Conv1d(in_channels, width, kernel_size=3, padding=1, bias=False)
        self.stem_bn = nn.BatchNorm1d(width)
        self.blocks = nn.ModuleList([ResBlock(width, se_hidden) for _ in range(blocks)])

        # 逐牌位分支（danger / belief / discard policy）
        self.tile_fc = nn.Conv1d(width, tile_hidden, kernel_size=1)
        self.policy_discard = nn.Conv1d(tile_hidden, 1, kernel_size=1)
        self.danger_ron = nn.Conv1d(tile_hidden, 3, kernel_size=1)
        self.danger_pts = nn.Conv1d(tile_hidden, 3, kernel_size=1)
        self.belief_fc = nn.Conv1d(tile_hidden, 4, kernel_size=1)

        # 全局分支（mean+max 池化）
        self.global_fc = nn.Linear(width * 2, global_hidden)
        self.policy_call = nn.Linear(global_hidden, 4)  # pon, kan, tsumo/ron, skip

        self.value_fc1 = nn.Linear(global_hidden, scalar_hidden)
        self.value_fc2 = nn.Linear(scalar_hidden, 1)
        self.tenpai_fc1 = nn.Linear(global_hidden, scalar_hidden)
        self.tenpai_fc2 = nn.Linear(scalar_hidden, 3)
        self.route_fc1 = nn.Linear(global_hidden, scalar_hidden)
        self.route_fc2 = nn.Linear(scalar_hidden, 3 * ROUTE_DIM)

    def forward(self, x):
        # x: (B, C, 34)，原始 uint8 特征；按通道分组缩放（0/1 平面保持 0/1）
        x = x.float() * self.input_scale.view(1, -1, 1) + self.input_bias.view(1, -1, 1)
        h = F.silu(self.stem_bn(self.stem_conv(x)))
        for blk in self.blocks:
            h = blk(h)

        tile = F.silu(self.tile_fc(h))  # (B, tile_hidden, 34)
        discard_logits = self.policy_discard(tile).squeeze(1)  # (B, 34)
        danger_ron = self.danger_ron(tile)  # (B, 3, 34)
        danger_pts = self.danger_pts(tile)  # (B, 3, 34)
        belief = self.belief_fc(tile)  # (B, 4, 34)

        mean = h.mean(dim=-1)
        mx = h.amax(dim=-1)
        g = F.silu(self.global_fc(torch.cat([mean, mx], dim=1)))  # (B, global_hidden)

        call_logits = self.policy_call(g)  # (B, 4)
        policy_logits = torch.cat([discard_logits, call_logits], dim=1)  # (B, 38)

        value = self.value_fc2(F.silu(self.value_fc1(g))).squeeze(1)
        tenpai = self.tenpai_fc2(F.silu(self.tenpai_fc1(g)))
        route = self.route_fc2(F.silu(self.route_fc1(g))).reshape(-1, 3, ROUTE_DIM)

        return {
            "policy_logits": policy_logits,
            "value": value,
            "opp_tenpai_logits": tenpai,
            "opp_route_logits": route,
            "danger_ron_logits": danger_ron,
            "danger_pts": danger_pts,
            "belief_logits": belief,
        }


# ------------------------------------------------------------------ 损失
# Step3b 中辅助头总权重 0.30 的分配（内部按相对重要性归一化到 1.0）。
AUX_HEAD_WEIGHTS = {
    "value": 0.20,
    "opp_tenpai": 0.17,
    "opp_route": 0.17,
    "danger_ron": 0.16,
    "danger_pts": 0.10,
    "belief": 0.20,
}


def masked_policy_loss(logits, mask, target, weight):
    """合法动作 mask 下的加权交叉熵（按权重归一化）。"""
    neg = torch.finfo(logits.dtype).min / 2
    masked = logits.masked_fill(mask <= 0, neg)
    loss = F.cross_entropy(masked, target, reduction="none")
    w = weight.float()
    return (loss * w).sum() / w.sum().clamp_min(1e-6), loss.detach()


def belief_loss(logits, counts):
    """belief: logits (B,4,34) → 每张牌 4 处 softmax × unseen。

    目标 belief_counts (B,4,34) 逐牌满足 sum_k == unseen。
    返回 (kl_weighted + 0.5 * mse_counts, kl_weighted, mse_counts, pred_prob)。
    """
    counts = counts.float()
    u = counts.sum(dim=1)  # (B, 34)
    valid = (u > 0).float()
    target_prob = counts / u.clamp_min(1.0).unsqueeze(1)
    logp = F.log_softmax(logits.float(), dim=1)
    kl = (target_prob * (torch.log(target_prob.clamp_min(1e-9)) - logp)).sum(dim=1)  # (B,34)
    denom = (u * valid).sum().clamp_min(1.0)
    kl_w = (kl * u * valid).sum() / denom
    p = logp.exp()
    pred_counts = p * u.unsqueeze(1)
    mse = (((pred_counts - counts) ** 2) * valid.unsqueeze(1)).sum() / (valid.sum() * 4.0).clamp_min(1.0)
    return kl_w + 0.5 * mse, kl_w, mse, p


def compute_losses(out, batch, policy_weight=None):
    """计算各头未加权/加权（不含阶段权重）的损失字典（统一 float32 计算）。"""
    out = {k: v.float() for k, v in out.items()}
    losses = {}
    # policy
    policy_loss, _ = masked_policy_loss(
        out["policy_logits"], batch["action_mask"], batch["action_id"],
        policy_weight if policy_weight is not None else torch.ones_like(out["value"]),
    )
    losses["policy"] = policy_loss

    losses["value"] = F.huber_loss(out["value"], batch["final_return"].float(), delta=1.0)

    losses["opp_tenpai"] = F.binary_cross_entropy_with_logits(
        out["opp_tenpai_logits"], batch["opp_tenpai"].float())

    losses["opp_route"] = F.binary_cross_entropy_with_logits(
        out["opp_route_logits"], batch["opp_route"].float())

    losses["danger_ron"] = F.binary_cross_entropy_with_logits(
        out["danger_ron_logits"], batch["danger_ron"].float())

    losses["danger_pts"] = F.smooth_l1_loss(
        out["danger_pts"], batch["danger_pts"].float(), beta=1.0)

    bl, kl_w, mse, _ = belief_loss(out["belief_logits"], batch["belief_counts"])
    losses["belief"] = bl
    losses["belief_kl"] = kl_w
    losses["belief_mse"] = mse
    return losses


def aux_loss(losses):
    total = 0.0
    for name, w in AUX_HEAD_WEIGHTS.items():
        total = total + w * losses[name]
    return total


def count_parameters(model):
    return sum(p.numel() for p in model.parameters())


# ------------------------------------------------------------- JS 权重导出
def export_weights_for_js(model, out_dir, extra=None):
    """导出 float32 权重二进制 + tensor 索引 JSON，供 eval512 的 JS 前向使用。"""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    sd = model.state_dict()
    ordered = []
    blobs = []
    offset = 0
    for name, tensor in sd.items():
        if name.endswith("num_batches_tracked"):
            continue
        arr = tensor.detach().float().cpu().contiguous().numpy().astype("<f4")
        ordered.append({
            "name": name,
            "shape": list(arr.shape),
            "offset_floats": offset,
            "numel": int(arr.size),
        })
        blobs.append(arr.tobytes())
        offset += int(arr.size)
    (out_dir / "weights.f32").write_bytes(b"".join(blobs))
    meta = {
        "config": {
            "in_channels": model.in_channels,
            "width": model.width,
            "blocks": model.blocks_n,
            "se_hidden": model.se_hidden,
            "global_hidden": model.global_hidden,
            "tile_hidden": model.tile_hidden,
            "scalar_hidden": model.scalar_hidden,
            "seq_len": SEQ_LEN,
            "action_dim": ACTION_DIM,
            "route_dim": ROUTE_DIM,
        },
        "tensors": ordered,
    }
    if extra:
        meta.update(extra)
    (out_dir / "model.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1))
    return meta
