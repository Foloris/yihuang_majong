"""P5 独立逐动作 EV 头（冻结 P4 主干特征之上）。

输入：
  tile_feat: (B, tile_hidden, 34)  P4 主干 tile_fc + SiLU 后的公开特征
  global_feat: (B, global_hidden)  P4 主干 global_fc + SiLU 后的公开特征
输出：
  ev: (B, 38) 每个合法动作的预计净得分，采用 P4 reward 尺度 delta/6（×6 即得分）
该头不读取、不修改 policy 概率，也不接收任何隐藏信息。
"""
import torch
import torch.nn as nn


class ActionEVHead(nn.Module):
    def __init__(self, tile_dim: int = 64, global_dim: int = 256,
                 tile_hidden: int = 32, global_hidden: int = 64):
        super().__init__()
        self.tile_dim = tile_dim
        self.global_dim = global_dim
        self.tile_hidden = tile_hidden
        self.global_hidden = global_hidden
        self.discard_head = nn.Sequential(
            nn.Conv1d(tile_dim, tile_hidden, kernel_size=1),
            nn.SiLU(),
            nn.Conv1d(tile_hidden, 1, kernel_size=1),
        )
        self.call_head = nn.Sequential(
            nn.Linear(global_dim, global_hidden),
            nn.SiLU(),
            nn.Linear(global_hidden, 4),
        )

    def forward(self, tile_feat, global_feat):
        discard = self.discard_head(tile_feat).squeeze(1)  # (B, 34)
        call = self.call_head(global_feat)                  # (B, 4)
        return torch.cat([discard, call], dim=1)            # (B, 38)

    def config(self):
        return {
            "tile_dim": self.tile_dim,
            "global_dim": self.global_dim,
            "tile_hidden": self.tile_hidden,
            "global_hidden": self.global_hidden,
            "action_dim": 38,
        }
