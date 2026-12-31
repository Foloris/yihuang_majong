#!/usr/bin/env python3
"""P3 非路线通道构建器（Python/NumPy 向量化）。

从 packed 紧凑字段构建 encode.js 257 通道中的前 222 个通道
（A_HAND 16 + B_PUBLIC 28 + CALL_WAIT 6 + C_DISCARD 172），
D_ROUTE 35 通道由 features.js 预计算后拼接。

与 encode.js 的对应关系（索引完全一致）：
  A_HAND      0..15   手牌计数/摸牌/碰后/岭上/振听/自己副露
  B_PUBLIC    16..43  未见枚数、三家分立副露、牌山/巡目/庄/舍牌数/分差/可行动
  CALL_WAIT   44..49  被询问牌种、来源相对座位(下/对/上)、抢杠、鸣牌响应标志
  C_DISCARD   50..221 四家最近 20 次舍牌 + 真实事件序 prior + 最近4枚计数 + 连续摸切 + 累计
  D_ROUTE     222..256 路线特征（外部预热）
"""

import numpy as np

CHANNELS = 257
WIDTH = 34
A_HAND = 0
A_HAND_COUNT = 16
B_PUBLIC = 16
B_PUBLIC_COUNT = 28
CALL_WAIT = 44
CALL_WAIT_COUNT = 6
C_DISCARD = 50
C_DISCARD_COUNT = 172
D_ROUTE = 222
D_ROUTE_COUNT = 35
NONROUTE_CHANNELS = D_ROUTE  # 222

REQUIRED_FIELDS = [
    "obs_hand", "obs_unseen", "obs_discards", "obs_scores", "obs_scalars",
    "obs_drawn_rinshan", "obs_call", "obs_rel_melds", "obs_recent_discards",
    "obs_tsumo_streak",
]


def _scatter_plane(out: np.ndarray, ch: int, rows: np.ndarray, tiles: np.ndarray, vals) -> None:
    """out[rows, ch, tiles] = vals（vals 为标量或与 rows 等长）。"""
    if rows.size == 0:
        return
    out[rows, ch, tiles] = vals


def build_nonroute(fields: dict) -> np.ndarray:
    """fields: 每项为 (B, ...) 的 numpy 数组（packed 字段的连续切片）。"""
    hand = np.asarray(fields["obs_hand"], dtype=np.uint8)
    B = hand.shape[0]
    out = np.zeros((B, NONROUTE_CHANNELS, WIDTH), dtype=np.uint8)
    all_rows = np.arange(B, dtype=np.int64)

    scalars = np.asarray(fields["obs_scalars"], dtype=np.int64)
    seat = scalars[:, 0]
    dealer = scalars[:, 2]
    wall = scalars[:, 3]
    turn = scalars[:, 4]
    total_discards = scalars[:, 5]
    after_pon = scalars[:, 6]
    furiten = scalars[:, 7]

    # ---------------- A_HAND (0..15) ----------------
    out[:, 0, :] = (hand == 1).astype(np.uint8)
    out[:, 1, :] = (hand == 2).astype(np.uint8)
    out[:, 2, :] = (hand == 3).astype(np.uint8)
    out[:, 3, :] = (hand == 4).astype(np.uint8)
    out[:, 4, :] = hand

    drawn_r = np.asarray(fields["obs_drawn_rinshan"], dtype=np.int64)
    drawn_p1 = drawn_r[:, 0]
    has_drawn = drawn_p1 > 0
    d_rows = np.nonzero(has_drawn)[0]
    if d_rows.size:
        out[d_rows, 5, drawn_p1[d_rows] - 1] = 1
    rinshan_flag = ((drawn_r[:, 1] > 0) & has_drawn).astype(np.uint8)
    out[:, 6, :] = (after_pon > 0).astype(np.uint8)[:, None]
    out[:, 7, :] = rinshan_flag[:, None]
    out[:, 8, :] = (furiten > 0).astype(np.uint8)[:, None]

    rel_melds = np.asarray(fields["obs_rel_melds"])  # (B,4,4,4)
    m3 = rel_melds[:, 3].astype(np.int64)  # 自己 (B,4,4): kind,kan,tilePlus1,open
    m3_kind = m3[:, :, 0]
    m3_kan = m3[:, :, 1]
    m3_tp1 = m3[:, :, 2]
    own_meld_count = (m3_kind > 0).sum(axis=1)
    out[:, 9, :] = np.minimum(255, own_meld_count).astype(np.uint8)[:, None]

    for mi in range(4):
        kind = m3_kind[:, mi]
        kan = m3_kan[:, mi]
        tp1 = m3_tp1[:, mi]
        rows = np.nonzero((kind > 0) & (tp1 > 0))[0]
        if rows.size == 0:
            continue
        tiles = tp1[rows] - 1
        _scatter_plane(out, 10, rows, tiles, 1)
        kk = kind[rows]
        rows_p = rows[kk == 1]
        if rows_p.size:
            _scatter_plane(out, 11, rows_p, tp1[rows_p] - 1, 1)
        rows_k = rows[kk == 2]
        if rows_k.size:
            kc = kan[rows_k]
            # daiminkan(1) -> 12, kakan(2) -> 13, 其余(ankan/0) -> 14
            for code, ch in ((1, 12), (2, 13)):
                sel = rows_k[kc == code]
                if sel.size:
                    _scatter_plane(out, ch, sel, tp1[sel] - 1, 1)
            sel = rows_k[(kc != 1) & (kc != 2)]
            if sel.size:
                _scatter_plane(out, 14, sel, tp1[sel] - 1, 1)
    meld_tiles = (m3_kind == 1).sum(axis=1) * 3 + (m3_kind == 2).sum(axis=1) * 4
    out[:, 15, :] = np.minimum(255, meld_tiles).astype(np.uint8)[:, None]

    # ---------------- B_PUBLIC (16..43) ----------------
    unseen = np.asarray(fields["obs_unseen"], dtype=np.uint8)
    for u in range(5):
        out[:, B_PUBLIC + u, :] = (unseen == u).astype(np.uint8)

    for r in range(3):
        base = B_PUBLIC + 5 + r * 5
        m = rel_melds[:, r].astype(np.int64)
        kind = m[:, :, 0]
        kan = m[:, :, 1]
        tp1 = m[:, :, 2]
        meld_count = (kind > 0).sum(axis=1)
        ankan_count = ((kind == 2) & (kan == 3)).sum(axis=1)
        out[:, base + 3, :] = np.minimum(255, meld_count).astype(np.uint8)[:, None]
        out[:, base + 4, :] = np.minimum(255, ankan_count).astype(np.uint8)[:, None]
        for mi in range(4):
            k = kind[:, mi]
            kc = kan[:, mi]
            t = tp1[:, mi]
            valid = (k > 0) & (t > 0)
            rows = np.nonzero(valid & (k == 1))[0]
            if rows.size:
                _scatter_plane(out, base + 0, rows, t[rows] - 1, 1)
            rows = np.nonzero(valid & (k == 2) & (kc == 1))[0]
            if rows.size:
                _scatter_plane(out, base + 1, rows, t[rows] - 1, 1)
            rows = np.nonzero(valid & (k == 2) & (kc == 2))[0]
            if rows.size:
                _scatter_plane(out, base + 2, rows, t[rows] - 1, 1)

    # JS Math.round 为四舍五入（half up），而 np.rint 是 banker's rounding，故用 floor(x+0.5)
    wall_scaled = np.clip(np.floor(wall.astype(np.float64) * 255.0 / 84.0 + 0.5), 0, 255).astype(np.uint8)
    out[:, B_PUBLIC + 20, :] = wall_scaled[:, None]
    out[:, B_PUBLIC + 21, :] = np.minimum(255, turn).astype(np.uint8)[:, None]
    out[:, B_PUBLIC + 22, :] = (dealer == seat).astype(np.uint8)[:, None]
    discards = np.asarray(fields["obs_discards"])  # (B,4,34) uint8 绝对座位
    public_discards = discards.astype(np.int64).sum(axis=(1, 2))
    out[:, B_PUBLIC + 23, :] = np.minimum(255, public_discards).astype(np.uint8)[:, None]

    scores = np.asarray(fields["obs_scores"], dtype=np.float32)
    self_score = np.rint(scores[all_rows, seat]).astype(np.int64)
    for r in range(3):
        abs_seat = (seat + 1 + r) % 4
        opp_score = np.rint(scores[all_rows, abs_seat]).astype(np.int64)
        diff = np.clip(opp_score - self_score + 128, 0, 255).astype(np.uint8)
        out[:, B_PUBLIC + 24 + r, :] = diff[:, None]

    call = np.asarray(fields["obs_call"], dtype=np.int64)  # (B,3): kind(0/1/2), from, tile
    call_kind = call[:, 0]
    call_from = call[:, 1]
    call_tile = call[:, 2]
    is_call = call_kind > 0
    can_act = (~is_call) | (call_from != seat)
    out[:, B_PUBLIC + 27, :] = can_act.astype(np.uint8)[:, None]

    # ---------------- CALL_WAIT (44..49) ----------------
    rows_call_tile = np.nonzero(is_call & (call_tile >= 0) & (call_tile < 34))[0]
    if rows_call_tile.size:
        out[rows_call_tile, CALL_WAIT + 0, call_tile[rows_call_tile]] = 1
    rel = np.where(is_call, (call_from - seat + 4) % 4, 0)
    for rel_v in (1, 2, 3):
        out[:, CALL_WAIT + rel_v, :] = ((rel == rel_v) & is_call).astype(np.uint8)[:, None]
    out[:, CALL_WAIT + 4, :] = (call_kind == 2).astype(np.uint8)[:, None]
    out[:, CALL_WAIT + 5, :] = is_call.astype(np.uint8)[:, None]

    # ---------------- C_DISCARD (50..221) ----------------
    recent = np.asarray(fields["obs_recent_discards"])  # (B,4,20,3)
    order_base = C_DISCARD
    prior_base = C_DISCARD + 80
    recent4_base = C_DISCARD + 160
    streak_base = C_DISCARD + 164
    total_base = C_DISCARD + 168
    streak = np.asarray(fields["obs_tsumo_streak"])

    for r in range(4):
        rec_count = np.zeros((B, WIDTH), dtype=np.uint8)
        for dd in range(20):
            tp1 = recent[:, r, dd, 0]
            rows = np.nonzero(tp1 > 0)[0]
            if rows.size == 0:
                continue
            tiles = tp1[rows].astype(np.int64) - 1
            mode = recent[rows, r, dd, 1]
            prior = recent[rows, r, dd, 2].astype(np.int64)
            out[rows, order_base + r * 20 + dd, tiles] = mode
            out[rows, prior_base + r * 20 + dd, tiles] = np.minimum(255, 1 + prior).astype(np.uint8)
            if dd < 4:
                np.add.at(rec_count, (rows, tiles), 1)
        out[:, recent4_base + r, :] = rec_count
        out[:, streak_base + r, :] = streak[:, r][:, None]
        abs_seat = (seat + 1 + r) % 4
        out[:, total_base + r, :] = discards[all_rows, abs_seat, :]

    return out
