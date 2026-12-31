'use strict';

/*
 * Mortal 风格 (C, 34) 可见信息特征编码器（P3 修订版）。
 *
 * C = 257，按 [通道][34 种牌] 展平为 Uint8Array(257 * 34)。
 * 所有值均落在 0..255，便于逐字节比较/缓存；训练侧按通道分组缩放。
 *
 * 通道分区：
 *   0..15     自己手牌与副露（A_HAND，16 通道）
 *   16..43    公开场况 + 三家分立副露（B_PUBLIC，28 通道）
 *   44..49    被鸣牌（CALL_WAIT）信息（6 通道）
 *   50..221   四家舍牌时序（C_DISCARD，172 通道，基于真实事件序 prior）
 *   222..256  路线与改良先验（D_ROUTE，35 通道）
 *
 * 严格只读取玩家可见信息：
 *   - 自己的手牌、自己的副露、自己的振听；
 *   - 四家公开舍牌与手切/摸切、公开副露（对手暗杠不暴露牌种）；
 *   - 当前被询问的鸣牌牌种/来源座位/是否抢杠（CALL_WAIT）；
 *   - 牌山只读剩余长度，不读顺序；不读对手暗手；
 *   - 不读其他玩家的未公开应答/临时振听。
 *
 * 相对座位 r=0..3 固定为：0 下家(seat+1)、1 对家(seat+2)、2 上家(seat+3)、3 自己。
 *
 * 通道表（每个通道为长度 34 的牌面平面）：
 *
 * A_HAND (0..15)：
 *   0..3   手牌恰好 1/2/3/4 张 one-hot
 *   4      手牌张数 0..4
 *   5      本次刚摸到的牌（牌位为 1；碰后/非摸牌回合为全 0）
 *   6      碰后待出牌标志（广播）
 *   7      岭上摸牌标志（广播）
 *   8      自己同巡振听（广播）
 *   9      自己副露数量（广播）
 *   10     自己副露牌种指示
 *   11     自己碰牌种指示
 *   12     自己直杠牌种指示
 *   13     自己补杠牌种指示
 *   14     自己暗杠牌种指示（自己可见）
 *   15     自己副露占用实体牌总数（广播）
 *
 * B_PUBLIC (16..43)：
 *   0..4   未见枚数 = 0/1/2/3/4 one-hot（5 通道）
 *   5..19  三家分立副露（每家 5 通道，相对座位 下/对/上）：
 *            +0 碰牌种平面
 *            +1 直杠牌种平面（daiminkan）
 *            +2 补杠牌种平面（kakan）
 *            +3 该对手副露总数（广播，含暗杠）
 *            +4 该对手暗杠数量（广播，不暴露暗杠牌种）
 *   20     剩余牌山长度/84 * 255（广播）
 *   21     巡目 floor(totalDiscards/4)（广播）
 *   22     自己是否为庄（广播）
 *   23     公开舍牌总数（广播）
 *   24..26 下家/对家/上家 相对自己的分数差，diff+128（广播）
 *   27     当前是否自己可行动（回合或鸣牌响应，广播）
 *
 * CALL_WAIT (44..49)：
 *   +0     当前被询问的鸣牌牌种 one-hot（非 CALL_WAIT 全 0）
 *   +1     来源为下家（广播 one-hot）
 *   +2     来源为对家（广播）
 *   +3     来源为上家（广播）
 *   +4     是否抢杠（chankan，广播）
 *   +5     是否为鸣牌响应决策（CALL_WAIT，广播）
 *
 * C_DISCARD (50..221)：
 *   0..79    4 家 × 最近 20 次舍牌位置/切牌方式：牌位值 1=手切、2=摸切（d=0 最近）
 *   80..159  同布局的“舍牌前该牌已公开出现次数”：牌位值 1+prior；
 *            prior 基于真实公开事件序累计（弃牌、碰亮出的 2 张、明杠亮出的 3 张、
 *            补杠亮出的 1 张；暗杠不公开牌种不计入）。
 *   160..163 4 家最近 4 次舍牌中各牌种出现次数
 *   164..167 4 家当前连续摸切长度（广播）
 *   168..171 4 家全部舍牌中各牌种累计次数
 *
 * D_ROUTE (222..256)：
 *   每条路线 5 通道，路线顺序 standard, lan, stars, pairs, pure, triplets, honors：
 *   +0 当前手牌该路线向听（广播，编码 -1→1,0→2,...,0 保留给不可用）
 *   +1 切出该牌后该路线向听（34 维，牌位为该切牌）
 *   +2 切出该牌后直接有效进张枚数 outs
 *   +3 切出该牌后可改良牌种数 improveCount
 *   +4 切出该牌后的同向听改良进张增益 improveGain（截断到 0..255）
 *
 * 事件流约定（opts.events）：
 *   ['discard', seat, tileId, tsumogiri(0/1), null]
 *   ['pon', seat, tileId, null, fromSeat]
 *   ['kan', seat, tileId|null, kanType|null, fromSeat]   // ankan tileId=null
 *   调用方必须传入“截至当前决策”的公开事件前缀；若未传则回退到旧的轮转近似。
 */

const { distance, analyze } = require('./routes');

const WIDTH = 34;
const CHANNELS = 257;
const ROUTES = ['standard', 'lan', 'stars', 'pairs', 'pure', 'triplets', 'honors'];

const A_HAND = 0;
const A_HAND_COUNT = 16;
const B_PUBLIC = 16;
const B_PUBLIC_COUNT = 28;
const CALL_WAIT = 44;
const CALL_WAIT_COUNT = 6;
const C_DISCARD = 50;
const C_DISCARD_COUNT = 172;
const D_ROUTE = 222;
const D_ROUTE_COUNT = 35;

const LAYOUT = [
  { name: 'A_HAND', start: A_HAND, count: A_HAND_COUNT },
  { name: 'B_PUBLIC', start: B_PUBLIC, count: B_PUBLIC_COUNT },
  { name: 'CALL_WAIT', start: CALL_WAIT, count: CALL_WAIT_COUNT },
  { name: 'C_DISCARD', start: C_DISCARD, count: C_DISCARD_COUNT },
  { name: 'D_ROUTE', start: D_ROUTE, count: D_ROUTE_COUNT }
];

const N_RECENT = 20; // 每家最近 20 次舍牌
const POW5 = [1, 5, 25, 125, 625, 3125, 15625, 78125, 390625];

function clampByte(v) {
  if (!Number.isFinite(v)) return 0;
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function encShanten(v) {
  if (!Number.isFinite(v)) return 0;
  const x = v + 2; // -1(和牌)->1, 0(听牌)->2, ..., 8->10；0 保留给“不可用”
  return x < 0 ? 0 : x > 255 ? 255 : x;
}

function relSeatsOf(seat) {
  return [(seat + 1) % 4, (seat + 2) % 4, (seat + 3) % 4, seat];
}

function relIndexFromSeat(seat, other) {
  if (other === seat) return 3;
  return ((other - seat + 4) % 4) - 1; // +1->0, +2->1, +3->2
}

function visibleUnseen(g, seat, ownHandCounts, p) {
  const left = new Int8Array(34);
  left.fill(4);
  for (let i = 0; i < 34; i++) left[i] -= ownHandCounts[i];
  for (const q of g.players) {
    for (const d of q.discards) {
      if (!d.called) left[d.tile.id]--;
    }
    for (const m of q.melds) {
      if (m.open || q.seat === seat) {
        for (const t of m.tiles) left[t.id]--;
      }
    }
  }
  if (g.pendingCall && g.pendingCall.kind === 'chankan') {
    left[g.pendingCall.tile.id]--;
  }
  for (let i = 0; i < 34; i++) if (left[i] < 0) left[i] = 0;
  return left;
}

function callWaitInfo(g, seat) {
  if (g.phase !== 'CALL_WAIT' || !g.pendingCall) return null;
  const pc = g.pendingCall;
  if (Array.isArray(pc.waiters)) {
    let isW = false;
    for (const w of pc.waiters) {
      if (w && w.seat === seat) { isW = true; break; }
    }
    if (!isW) return null;
  }
  return {
    tileId: pc.tile ? pc.tile.id : -1,
    fromSeat: pc.fromSeat,
    chankan: pc.kind === 'chankan'
  };
}

/* ------------------------- 舍牌序列与 prior ------------------------- */

function mergeDiscardHistoryFallback(g, seat) {
  // 无公开事件前缀时的回退：按庄家起轮转近似 + 仅统计舍牌 prior。
  const relSeats = relSeatsOf(seat);
  const byRel = [[], [], [], []];
  let maxLen = 0;
  for (const s of relSeats) {
    const n = g.players[s].discards.length;
    if (n > maxLen) maxLen = n;
  }
  const seen = new Int8Array(34);
  const orderSeats = [];
  for (let k = 0; k < 4; k++) orderSeats.push((g.dealerSeat + k) % 4);
  for (let r = 0; r < maxLen; r++) {
    for (const s of orderSeats) {
      const list = g.players[s].discards;
      const e = list[r];
      if (!e) continue;
      const tile = e.tile.id;
      const prior = seen[tile];
      if (seen[tile] < 255) seen[tile]++;
      byRel[relIndexFromSeat(seat, s)].push({ tile, tsumogiri: !!e.tsumogiri, prior });
    }
  }
  return byRel;
}

function mergeDiscardHistoryFromEvents(events, seat) {
  const relSeats = relSeatsOf(seat);
  const relOf = new Int8Array(4);
  for (let k = 0; k < 4; k++) relOf[relSeats[k]] = k;
  const byRel = [[], [], [], []];
  const seen = new Int16Array(34);
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e) continue;
    const kind = e[0];
    if (kind === 'discard') {
      const s = e[1];
      const tile = e[2];
      if (tile == null || tile < 0 || tile >= 34) continue;
      const prior = seen[tile] > 255 ? 255 : seen[tile];
      const ts = e[3];
      const tsumogiri = ts === 1 || ts === true || ts === '1';
      const r = relOf[s];
      if (r >= 0 && r < 4) byRel[r].push({ tile, tsumogiri, prior });
      if (seen[tile] < 255) seen[tile]++;
    } else if (kind === 'pon') {
      // 碰亮出 2 张（被碰的舍牌此前已计入 discard 事件）
      const tile = e[2];
      if (tile != null && tile >= 0 && tile < 34) seen[tile] = Math.min(255, seen[tile] + 2);
    } else if (kind === 'kan') {
      const tile = e[2];
      if (tile == null || tile < 0 || tile >= 34) continue; // 暗杠不公开牌种
      const kt = e[3];
      if (kt === 'kakan') seen[tile] = Math.min(255, seen[tile] + 1);
      else if (kt === 'ankan') continue;
      else seen[tile] = Math.min(255, seen[tile] + 3); // 直杠亮出 3 张
    }
  }
  return byRel;
}

/* ------------------------------ 各分区写入 ------------------------------ */

function writeHandAndMelds(data, seat, g, p, handCounts, drawn) {
  const base = A_HAND * WIDTH;
  for (let i = 0; i < 34; i++) {
    const n = handCounts[i];
    if (n === 1) data[base + 0 * WIDTH + i] = 1;
    if (n === 2) data[base + 1 * WIDTH + i] = 1;
    if (n === 3) data[base + 2 * WIDTH + i] = 1;
    if (n === 4) data[base + 3 * WIDTH + i] = 1;
    data[base + 4 * WIDTH + i] = n;
  }
  if (drawn >= 0) data[base + 5 * WIDTH + drawn] = 1;
  const flag = (ch, v) => {
    for (let i = 0; i < 34; i++) data[base + ch * WIDTH + i] = v;
  };
  if (g.mustDiscardAfterPon) flag(6, 1);
  if (g.rinshanDrawFlag && drawn >= 0) flag(7, 1);
  if (p.tempFuriten) flag(8, 1);
  flag(9, Math.min(255, p.melds.length));

  let meldTiles = 0;
  for (const m of p.melds) {
    meldTiles += m.tiles.length;
    const id = m.tiles[0].id;
    if (id >= 0 && id < 34) {
      data[base + 10 * WIDTH + id] = 1;
      if (m.kind === 'pon') data[base + 11 * WIDTH + id] = 1;
      else if (m.kind === 'kan') {
        if (m.kanType === 'daiminkan') data[base + 12 * WIDTH + id] = 1;
        else if (m.kanType === 'kakan') data[base + 13 * WIDTH + id] = 1;
        else data[base + 14 * WIDTH + id] = 1; // ankan（自己知道牌种）
      }
    }
  }
  flag(15, Math.min(255, meldTiles));
}

function writePublic(data, seat, g, p, left, callWait) {
  const base = B_PUBLIC * WIDTH;
  for (let i = 0; i < 34; i++) {
    const u = left[i];
    if (u >= 0 && u <= 4) data[base + u * WIDTH + i] = 1;
  }
  const rel = relSeatsOf(seat);
  for (let r = 0; r < 3; r++) {
    const q = g.players[rel[r]];
    const ob = base + (5 + r * 5) * WIDTH;
    let meldCount = 0;
    let ankanCount = 0;
    for (const m of q.melds) {
      meldCount++;
      if (!m.open) {
        ankanCount++; // 对手暗杠不暴露牌种
        continue;
      }
      const id = m.tiles[0].id;
      if (id < 0 || id >= 34) continue;
      if (m.kind === 'pon') {
        data[ob + 0 * WIDTH + id] = 1;
      } else if (m.kind === 'kan') {
        if (m.kanType === 'kakan') data[ob + 2 * WIDTH + id] = 1;
        else data[ob + 1 * WIDTH + id] = 1; // daiminkan
      }
    }
    const flag = (ch, v) => {
      const val = clampByte(v);
      for (let i = 0; i < 34; i++) data[ob + ch * WIDTH + i] = val;
    };
    flag(3, Math.min(255, meldCount));
    flag(4, Math.min(255, ankanCount));
  }
  const flagB = (ch, v) => {
    const val = clampByte(v);
    for (let i = 0; i < 34; i++) data[base + ch * WIDTH + i] = val;
  };
  const wallLen = g.liveWall ? g.liveWall.length : 0;
  flagB(20, Math.min(255, wallLen * 255 / 84));
  flagB(21, Math.min(255, Math.floor((g.totalDiscards || 0) / 4)));
  flagB(22, g.dealerSeat === seat ? 1 : 0);
  let publicDiscards = 0;
  for (const q of g.players) publicDiscards += q.discards.length;
  flagB(23, Math.min(255, publicDiscards));

  const selfScore = Math.round(g.players[seat].score || 0);
  for (let r = 0; r < 3; r++) {
    const diff = Math.round(g.players[rel[r]].score || 0) - selfScore;
    const v = Math.max(0, Math.min(255, diff + 128));
    flagB(24 + r, v);
  }
  let canAct = 0;
  if (g.phase === 'TURN' && g.currentSeat === seat) canAct = 1;
  else if (callWait) canAct = 1;
  flagB(27, canAct);
  void p;
}

function writeCallWait(data, seat, callWait) {
  if (!callWait) return;
  const base = CALL_WAIT * WIDTH;
  if (callWait.tileId >= 0 && callWait.tileId < 34) {
    data[base + 0 * WIDTH + callWait.tileId] = 1;
  }
  const rel = ((callWait.fromSeat - seat + 4) % 4);
  if (rel >= 1 && rel <= 3) {
    const ch = base + rel * WIDTH; // local 1=下家, 2=对家, 3=上家
    for (let i = 0; i < 34; i++) data[ch + i] = 1;
  }
  const flag = (localCh, v) => {
    const off = base + localCh * WIDTH;
    for (let i = 0; i < 34; i++) data[off + i] = v;
  };
  flag(4, callWait.chankan ? 1 : 0);
  flag(5, 1);
}

function writeDiscards(data, seat, g, opts) {
  const byRel = opts && Array.isArray(opts.events)
    ? mergeDiscardHistoryFromEvents(opts.events, seat)
    : mergeDiscardHistoryFallback(g, seat);
  const orderBase = C_DISCARD;
  const priorBase = C_DISCARD + 80;
  const recentBase = C_DISCARD + 160;
  const tsumoBase = C_DISCARD + 164;
  const totalBase = C_DISCARD + 168;

  for (let r = 0; r < 4; r++) {
    const seq = byRel[r];
    const len = seq.length;
    const recentCount = new Int8Array(34);
    for (let d = 0; d < N_RECENT && d < len; d++) {
      const e = seq[len - 1 - d];
      data[(orderBase + r * N_RECENT + d) * WIDTH + e.tile] = e.tsumogiri ? 2 : 1;
      data[(priorBase + r * N_RECENT + d) * WIDTH + e.tile] = Math.min(255, 1 + e.prior);
      if (d < 4) recentCount[e.tile]++;
    }
    for (let i = 0; i < 34; i++) {
      if (recentCount[i]) data[(recentBase + r) * WIDTH + i] = recentCount[i];
    }
    let streak = 0;
    while (streak < len && seq[len - 1 - streak].tsumogiri) streak++;
    const tval = Math.min(255, streak);
    for (let i = 0; i < 34; i++) data[(tsumoBase + r) * WIDTH + i] = tval;
    const totals = new Int16Array(34);
    for (const e of seq) totals[e.tile]++;
    for (let i = 0; i < 34; i++) {
      if (totals[i]) data[(totalBase + r) * WIDTH + i] = Math.min(255, totals[i]);
    }
  }
}

function writeRoutePlanes(data, seat, g, p, handCounts, left, canDiscard, baseOffset, opts) {
  const ownMelds = p.melds;
  const base = baseOffset;
  const analyzeFn = (opts && opts.analyzeFn) || analyze;
  const distanceFn = (opts && opts.distanceFn) || distance;

  for (let q = 0; q < ROUTES.length; q++) {
    const ch = q * 5;
    const sh = distanceFn(ROUTES[q], handCounts, ownMelds);
    const val = encShanten(sh);
    for (let i = 0; i < 34; i++) data[(base + ch) * WIDTH + i] = val;
  }

  if (!canDiscard) return;
  for (let t = 0; t < 34; t++) {
    if (handCounts[t] <= 0) continue;
    const cCut = Int8Array.from(handCounts);
    cCut[t]--;
    for (let q = 0; q < ROUTES.length; q++) {
      const res = analyzeFn(ROUTES[q], cCut, left, ownMelds);
      if (!res) continue;
      const ch = q * 5;
      data[(base + ch + 1) * WIDTH + t] = encShanten(res.shanten);
      data[(base + ch + 2) * WIDTH + t] = clampByte(res.outs);
      data[(base + ch + 3) * WIDTH + t] = clampByte(res.improveCount);
      data[(base + ch + 4) * WIDTH + t] = clampByte(res.improveGain);
    }
  }
}

function stateInputs(g, seat) {
  const p = g.players[seat];
  const handCounts = new Int8Array(34);
  for (const t of p.hand) handCounts[t.id]++;
  let drawn = -1;
  if (g.phase === 'TURN' && g.currentSeat === seat && !g.mustDiscardAfterPon &&
    p.hand.length > 0 && p.hand.length % 3 === 2) {
    drawn = p.hand[p.hand.length - 1].id;
  }
  const canDiscard = p.hand.length % 3 === 2;
  const left = visibleUnseen(g, seat, handCounts, p);
  return { p, handCounts, drawn, canDiscard, left };
}

function encode(g, seat, opts = {}) {
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new Error('bad seat');
  const { p, handCounts, drawn, canDiscard, left } = stateInputs(g, seat);
  const callWait = callWaitInfo(g, seat);
  const data = new Uint8Array(CHANNELS * WIDTH);

  writeHandAndMelds(data, seat, g, p, handCounts, drawn);
  writePublic(data, seat, g, p, left, callWait);
  writeCallWait(data, seat, callWait);
  writeDiscards(data, seat, g, opts);
  if (opts.routePlanes !== false) {
    writeRoutePlanes(data, seat, g, p, handCounts, left, canDiscard,
      D_ROUTE, opts);
  }
  return data;
}

// 仅计算 D_ROUTE 35 通道（返回 35*34 的紧凑字节），用于预计算路线特征。
function encodeRoutePlanes(g, seat, opts = {}) {
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new Error('bad seat');
  const { p, handCounts, canDiscard, left } = stateInputs(g, seat);
  const out = new Uint8Array(D_ROUTE_COUNT * WIDTH);
  writeRoutePlanes(out, seat, g, p, handCounts, left, canDiscard, 0, opts);
  return out;
}

module.exports = {
  encode,
  encodeRoutePlanes,
  CHANNELS,
  WIDTH,
  ROUTES,
  LAYOUT,
  A_HAND,
  A_HAND_COUNT,
  B_PUBLIC,
  B_PUBLIC_COUNT,
  CALL_WAIT,
  CALL_WAIT_COUNT,
  C_DISCARD,
  C_DISCARD_COUNT,
  D_ROUTE,
  D_ROUTE_COUNT,
  N_RECENT
};
