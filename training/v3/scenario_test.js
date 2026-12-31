'use strict';
/*
 * P3 专项场景测试：
 *  A. 十三烂与平胡动态转换（14 个场景）
 *  B. 对手识别与攻防（8 个场景）
 *
 * 输出每个场景：当前手牌/巡目/已知可见牌/各路线向听·直接进张·改良进张·剩余有效枚数 /
 * V1 选择 / V2 选择 / V3 选择 / V3 各候选动作概率 / V3 状态价值 / 对手听牌·路线·危险度预测。
 *
 * 注意：当前 V3 网络没有逐动作独立 EV 输出；candidate 表里的 v3_prob 是 Policy 概率，
 * state_value 是状态价值（最终净得分回归），两者均不是动作 EV，报告中不得混淆。
 *
 * 用法：node training/v3/scenario_test.js --model=DIR --out=training/.runs/p3-special/scenarios.json
 */

const fs = require('node:fs');
const path = require('node:path');
const { Game } = require('../../js/yihuang');
const { candidates, features, infer, choose: chooseV1 } = require('../policy');
const actor = require('../rl/actor');
const v1 = require('../v1.json');
const v2 = require('../rl/v2.json');
const { visible, choose: choosePool } = require('./pool');
const { encode } = require('./encode');
const { distance, analyze } = require('./routes');
const { JSModel } = require('./model_js');

const ROUTES = ['standard', 'lan', 'stars', 'pairs', 'pure', 'triplets', 'honors'];
const OPP_ROUTE_NAMES = ['standard', 'lan', 'pairs', 'triplets', 'pure'];
const TILE_NAMES = [];
for (const suit of ['万', '筒', '条']) {
  for (let n = 1; n <= 9; n++) TILE_NAMES.push(`${n}${suit}`);
}
for (const h of ['东', '南', '西', '北', '中', '发', '白']) TILE_NAMES.push(h);
const tn = (id) => TILE_NAMES[id] || `#${id}`;

function sigmoid(x) { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x)))); }

function tile(id, uid) { return { id, uid }; }
let uidCounter = 1;
function handTiles(ids) {
  return ids.map((id) => ({ id, uid: uidCounter++ }));
}
function meld(kind, id, opts = {}) {
  if (kind === 'pon') {
    return { kind: 'pon', tiles: [0, 1, 2].map(() => ({ id, uid: uidCounter++ })), open: true,
      fromSeat: opts.fromSeat ?? 1, kanType: null };
  }
  if (kind === 'ankan') {
    return { kind: 'kan', tiles: [0, 1, 2, 3].map(() => ({ id, uid: uidCounter++ })), open: false,
      fromSeat: null, kanType: 'ankan' };
  }
  if (kind === 'kakan') {
    return { kind: 'kan', tiles: [0, 1, 2, 3].map(() => ({ id, uid: uidCounter++ })), open: true,
      fromSeat: opts.fromSeat ?? 1, kanType: 'kakan' };
  }
  return { kind: 'kan', tiles: [0, 1, 2, 3].map(() => ({ id, uid: uidCounter++ })), open: true,
    fromSeat: opts.fromSeat ?? 1, kanType: 'daiminkan' };
}
function disc(tileId, tsumogiri = false, called = false) {
  return { tile: { id: tileId }, tsumogiri, called };
}

function buildState(cfg) {
  const seat = 0;
  const g = new Game({ humanSeat: -1 });
  g.phase = 'TURN';
  g.currentSeat = seat;
  g.dealerSeat = cfg.dealerSeat ?? 1;
  g.firstTurnOpen = false;
  g.mustDiscardAfterPon = false;
  g.rinshanDrawFlag = false;
  g.pendingCall = null;
  const turn = cfg.turn ?? 6;
  g.totalDiscards = turn * 4;
  g.turnCounts = [turn, turn, turn, turn];
  const wall = cfg.wall ?? Math.max(1, 70 - turn * 4);
  g.liveWall = new Array(wall).fill(null);
  g.players.forEach((p, i) => {
    p.name = `P${i}`;
    p.score = 0;
    p.tempFuriten = false;
    p.hand = [];
    p.melds = [];
    p.discards = [];
  });
  g.players[seat].hand = handTiles(cfg.hand);
  g.players[seat].melds = (cfg.ownMelds || []).map((m) => meld(m.kind, m.id, m));
  const opp = cfg.opponents || [];
  for (let k = 1; k < 4; k++) {
    const c = opp[k - 1] || {};
    g.players[k].discards = (c.discards || []).map((d) =>
      typeof d === 'number' ? disc(d) : disc(d.id, !!d.tsumogiri, !!d.called));
    g.players[k].melds = (c.melds || []).map((m) => meld(m.kind, m.id, m));
    // 对手暗手不参与推理输入；这里保持为空（模型若读取暗手会造成泄漏，测试会自动暴露异常差异）。
    g.players[k].hand = [];
  }
  const ownDisc = (cfg.ownDiscards || []).map((d) =>
    typeof d === 'number' ? disc(d) : disc(d.id, !!d.tsumogiri, !!d.called));
  g.players[seat].discards = ownDisc;
  // 牌张总数合理性检查（<=4）
  const tot = new Int8Array(34);
  const add = (id, n, where) => { tot[id] += n; if (tot[id] > 4) throw Error(`${cfg.id}: tile ${tn(id)} >4 at ${where}`); };
  for (const t of g.players[seat].hand) add(t.id, 1, 'own hand');
  for (let i = 0; i < 4; i++) {
    for (const m of g.players[i].melds) add(m.tiles[0].id, m.open ? m.tiles.length : 0, `meld p${i}`);
    for (const d of g.players[i].discards) if (!d.called) add(d.tile.id, 1, `disc p${i}`);
  }
  // 合成公开事件序：舍牌轮转 + 副露（仅用于 prior 特征，不声称精确历史）
  const events = [];
  const maxD = Math.max(...g.players.map((p) => p.discards.length), 0);
  for (let idx = 0; idx < maxD; idx++) {
    for (let s = 0; s < 4; s++) {
      const p = g.players[s];
      if (idx < p.discards.length) {
        const d = p.discards[idx];
        if (!d.called) events.push(['discard', s, d.tile.id, Number(d.tsumogiri), null]);
      }
    }
  }
  for (let s = 0; s < 4; s++) {
    for (const m of g.players[s].melds) {
      if (!m.open) events.push(['kan', s, null, m.kanType || 'ankan', null]);
      else if (m.kind === 'pon') events.push(['pon', s, m.tiles[0].id, null, m.fromSeat]);
      else events.push(['kan', s, m.tiles[0].id, m.kanType || 'daiminkan', m.fromSeat]);
    }
  }
  return { g, events, seat };
}

function actionName(a) {
  if (!a) return null;
  if (a.type === 'discard') return { type: 'discard', tileId: a.tileId, tile: tn(a.tileId) };
  if (a.type === 'pon') return { type: 'pon', tile: tn(a.tileId) };
  if (a.type === 'kan' || a.type === 'ankan' || a.type === 'kakan') return { type: a.type, tile: tn(a.tileId) };
  if (a.type === 'tsumo' || a.type === 'ron') return { type: a.type };
  if (a.type === 'skip') return { type: 'skip' };
  return { type: a.type };
}
function actionKey(a) {
  if (a.type === 'discard') return `discard:${a.tileUid}`;
  if (a.type === 'ankan' || a.type === 'kakan') return `${a.type}:${a.tileId}`;
  return a.type;
}
function canonicalId(a) {
  if (a.type === 'discard') return a.tileId;
  if (a.type === 'pon') return 34;
  if (a.type === 'kan' || a.type === 'ankan' || a.type === 'kakan') return 35;
  if (a.type === 'tsumo' || a.type === 'ron') return 36;
  return 37;
}
function pickV3(g, seat, legal, logits) {
  let bestId = -1, bestVal = -Infinity;
  const mask = new Uint8Array(38);
  for (const a of legal) mask[canonicalId(a)] = 1;
  for (let id = 0; id < 38; id++) {
    if (mask[id] && logits[id] > bestVal) { bestVal = logits[id]; bestId = id; }
  }
  const cands = legal.filter((a) => canonicalId(a) === bestId);
  if (bestId === 35 && cands.length > 1) {
    // 与 eval_p3 相同的多杠择优：向听优先，暗杠优先
    const p = g.players[seat];
    const counts = new Int8Array(34);
    for (const t of p.hand) counts[t.id]++;
    let best = cands[0], bsh = Infinity, bpri = 99;
    for (const a of cands) {
      const c = Int8Array.from(counts);
      let plus = false;
      if (a.type === 'ankan') { c[a.tileId] -= 4; plus = true; }
      else if (a.type === 'kakan') c[a.tileId] -= 1;
      else plus = true;
      const melds = plus ? p.melds.concat([{ kind: 'kan', tiles: [] }]) : p.melds;
      const sh = distance('standard', c, melds);
      const pri = a.type === 'ankan' ? 0 : (a.type === 'kakan' ? 1 : 2);
      if (sh < bsh || (sh === bsh && pri < bpri)) { best = a; bsh = sh; bpri = pri; }
    }
    return best;
  }
  return cands[0] || legal[0];
}

function routeAnalysisForHand(counts, left, melds, discardIds) {
  const out = {};
  for (const route of ROUTES) {
    let best = null;
    for (const d of discardIds) {
      const c = Int8Array.from(counts);
      c[d]--;
      const res = analyze(route, c, left, melds);
      if (!res) continue;
      if (!best || res.shanten < best.shanten || (res.shanten === best.shanten && res.outs > best.outs)) {
        best = { ...res, cut: d };
      }
    }
    if (!best) {
      out[route] = { available: false, reason: route === 'lan' || route === 'stars' ? '有副露不能走该路线' : 'N/A' };
      continue;
    }
    out[route] = {
      available: true,
      shanten: best.shanten,
      outs: best.outs,
      improveCount: best.improveCount,
      improveGain: best.improveGain,
      bestCut: { id: best.cut, tile: tn(best.cut) },
      directTiles: (best.direct || []).map((id) => ({ id, tile: tn(id), left: left[id] })),
      improveTiles: (best.improvements || []).map((x) => ({
        draw: tn(x.draw), drawId: x.draw, left: left[x.draw], cut: tn(x.cut), cutId: x.cut, outsAfter: x.outs,
      })),
    };
  }
  return out;
}

function runScenario(cfg, model) {
  const { g, events, seat } = buildState(cfg);
  const legal = candidates(g, seat, null);
  const left = visible(g, seat);
  const feat = encode(g, seat, { events });
  const full = model.fullLogits(feat);
  const logits = full.policy;
  // legal mask softmax 与候选表
  const mask = new Uint8Array(38);
  for (const a of legal) mask[canonicalId(a)] = 1;
  let mx = -Infinity;
  for (let id = 0; id < 38; id++) if (mask[id] && logits[id] > mx) mx = logits[id];
  const exps = new Float64Array(38); let sumE = 0;
  for (let id = 0; id < 38; id++) if (mask[id]) { exps[id] = Math.exp(logits[id] - mx); sumE += exps[id]; }
  const probs = new Float64Array(38);
  for (let id = 0; id < 38; id++) if (mask[id]) probs[id] = exps[id] / sumE;

  const v3Action = pickV3(g, seat, legal, logits);
  const v1Action = chooseV1(v1, g, seat, null);
  const v2Action = actor.choose(v2, g, seat, null);
  // V1 / V2 对每个 discard 候选的 logit 分数
  const featuresRows = features(g, seat, null, legal);
  const obs2 = actor.observe(g, seat, null);
  const v1Scores = {}, v2Scores = {};
  legal.forEach((a, i) => {
    if (a.type !== 'discard') return;
    v1Scores[a.tileId] = infer(v1, featuresRows[i]);
    if (obs2.x) {
      const r = obs2.x[i];
      v2Scores[a.tileId] = r[0] + infer(v2, r.slice(1));
    }
  });
  const discardIds = [];
  for (const a of legal) if (a.type === 'discard' && !discardIds.includes(a.tileId)) discardIds.push(a.tileId);
  discardIds.sort((a, b) => a - b);
  const counts = new Int8Array(34);
  for (const t of g.players[seat].hand) counts[t.id]++;
  const melds = g.players[seat].melds;
  const routesCurrent = routeAnalysisForHand(counts, left, melds, discardIds);
  const candTable = discardIds.map((id) => {
    const c = Int8Array.from(counts); c[id]--;
    let bestRoute = null, bestSh = 99;
    const sh = {};
    for (const r of ROUTES) {
      const d = distance(r, c, melds);
      sh[r] = d;
      if (d < bestSh) { bestSh = d; bestRoute = r; }
    }
    return {
      tileId: id, tile: tn(id),
      v3_prob: probs[id], v1_score: v1Scores[id], v2_score: v2Scores[id],
      shanten_after_cut: sh, best_route_after_cut: bestRoute, best_shanten_after_cut: bestSh,
    };
  });

  // 对手预测
  const oppTenpai = [], oppRoute = {};
  for (let j = 0; j < 3; j++) {
    oppTenpai.push({ rel: ['下家', '对家', '上家'][j], p_tenpai: sigmoid(full.tenpai[j]) });
    const rp = {};
    for (let q = 0; q < 5; q++) rp[OPP_ROUTE_NAMES[q]] = sigmoid(full.route[j * 5 + q]);
    oppRoute[['下家', '对家', '上家'][j]] = rp;
  }
  const dangerByTile = {};
  for (const id of discardIds) {
    let maxP = 0, expPts = 0;
    for (let j = 0; j < 3; j++) {
      const pr = sigmoid(full.danger_ron[j * 34 + id]);
      const pts = Math.max(0, full.danger_pts[j * 34 + id]);
      if (pr > maxP) maxP = pr;
      expPts = Math.max(expPts, pts);
    }
    dangerByTile[tn(id)] = { max_ron_prob: maxP, prev_expected_pts_if_ron: expPts };
  }
  // 隐蔽牌 belief：牌山期望（检查守恒）
  const prob = new Float32Array(4 * 34);
  const unseen = new Int8Array(34);
  for (let i = 0; i < 34; i++) unseen[i] = left[i];
  for (let pIdx = 0; pIdx < 4; pIdx++) {
    let m = -Infinity;
    for (let i = 0; i < 34; i++) m = Math.max(m, full.belief[pIdx * 34 + i]);
    let s = 0; const ex = new Float32Array(34);
    for (let i = 0; i < 34; i++) { ex[i] = Math.exp(full.belief[pIdx * 34 + i] - m); s += ex[i]; }
    for (let i = 0; i < 34; i++) prob[pIdx * 34 + i] = ex[i] / s;
  }
  const beliefWallHonors = {};
  let maxConservationErr = 0;
  for (let i = 0; i < 34; i++) {
    let sumPred = 0;
    for (let pIdx = 0; pIdx < 4; pIdx++) sumPred += prob[pIdx * 34 + i] * unseen[i];
    maxConservationErr = Math.max(maxConservationErr, Math.abs(sumPred - unseen[i]));
    if (i >= 27 && unseen[i] > 0) {
      beliefWallHonors[tn(i)] = { unseen: unseen[i], wall_expected: prob[3 * 34 + i] * unseen[i] };
    }
  }
  const visibleList = [];
  const visCnt = new Int8Array(34);
  for (let i = 0; i < 4; i++) {
    for (const d of g.players[i].discards) if (!d.called) visCnt[d.tile.id]++;
    for (const m of g.players[i].melds) if (m.open) visCnt[m.tiles[0].id] += m.tiles.length;
  }
  for (let i = 0; i < 34; i++) if (visCnt[i] > 0) visibleList.push({ id: i, tile: tn(i), visible: visCnt[i], unseen: left[i] });

  const v3Prob = probs[canonicalId(v3Action)];
  const v1Prob = (() => {
    const l = legal.map((a, i) => ({ id: canonicalId(a), s: infer(v1, featuresRows[i]) }));
    const maxS = Math.max(...l.map((x) => x.s));
    const ex = l.map((x) => Math.exp(x.s - maxS));
    const sum = ex.reduce((a, b) => a + b, 0);
    const hit = l.find((x) => x.id === canonicalId(v1Action));
    return hit ? Math.exp(hit.s - maxS) / sum : null;
  })();
  let v2Prob = null;
  if (obs2.x) {
    const lg = obs2.x.map((r) => r[0] + infer(v2, r.slice(1)));
    const m2 = Math.max(...lg);
    const ex = lg.map((z) => Math.exp(z - m2));
    const sum = ex.reduce((a, b) => a + b, 0);
    const idx = obs2.legal.indexOf(v2Action);
    v2Prob = idx >= 0 ? ex[idx] / sum : null;
  }
  const candsSorted = candTable.slice().sort((a, b) => b.v3_prob - a.v3_prob);
  return {
    id: cfg.id, group: cfg.group, title: cfg.title, description: cfg.description,
    seat, turn: g.totalDiscards / 4, wallRemaining: g.liveWall.length,
    hand: { tiles: cfg.hand.map(tn), counts: Array.from(counts).map((c, i) => c ? [tn(i), c] : null).filter(Boolean), melds: (cfg.ownMelds || []).map((m) => `${m.kind}:${tn(m.id)}`) },
    visibleSummary: visibleList,
    routes_current: routesCurrent,
    v1_action: actionName(v1Action), v1_action_prob: v1Prob,
    v2_action: actionName(v2Action), v2_action_prob: v2Prob,
    v3_action: actionName(v3Action), v3_action_prob: v3Prob,
    state_value_v3: full.value,
    candidate_table: candsSorted,
    opp_tenpai: oppTenpai,
    opp_route_probs: oppRoute,
    danger_ron_by_candidate: dangerByTile,
    belief_wall_honors: beliefWallHonors,
    belief_conservation_max_err: maxConservationErr,
    meta_notes: 'v3_action_prob / candidate v3_prob 为 Policy 概率；state_value_v3 是状态最终净得分回归；均非逐动作 EV。',
  };
}

function sc(id, group, title, description, cfg) {
  return { id, group, title, description, ...cfg };
}

const midDiscards = [3, 4, 7, 8, 12, 13, 14, 16, 17, 19, 20, 22, 23, 25];
const SCENARIOS = [
  // ---------------- A. 十三烂与平胡动态转换（14） ----------------
  sc('L01', 'lan_standard', '起手零散且 4 张不同字牌',
    '起手牌面零散，含 4 张不同字牌；观察 V1/V2/V3 是否识别十三烂高价值。', {
      turn: 0, hand: [0, 2, 5, 7, 9, 11, 14, 16, 18, 21, 27, 29, 31, 33],
      opponents: [{ discards: [] }, { discards: [] }, { discards: [] }],
    }),
  sc('L02', 'lan_standard', '字牌较多但有顺子搭子',
    '字牌较多同时有 1-2-3 万与搭子；比较平胡与十三烂路线评分。', {
      turn: 2, hand: [0, 1, 2, 5, 6, 9, 10, 14, 27, 28, 29, 31, 32, 33],
      opponents: [{ discards: [3, 7] }, { discards: [4, 12] }, { discards: [15, 16] }],
    }),
  sc('L03', 'lan_standard', '平胡与十三烂向听数接近',
    '顺子雏形与孤张字牌并存，两条路线向听接近；检查是否按改良/剩余枚数择优。', {
      turn: 4, hand: [0, 1, 2, 4, 5, 7, 10, 12, 15, 18, 21, 27, 29, 31],
      opponents: [{ discards: [3, 6, 8, 13] }, { discards: [11, 14, 17, 20] }, { discards: [16, 19, 23, 24] }],
    }),
  sc('L04', 'lan_standard', '途中摸入多个对子',
    '已形成多个对子；检查七对、平胡、十三烂之间的动态权衡。', {
      turn: 7, hand: [0, 0, 3, 3, 6, 6, 9, 9, 12, 12, 15, 18, 21, 27],
      opponents: [{ discards: [1, 4, 7, 10, 13, 16] }, { discards: [2, 5, 8, 11, 14, 17] }, { discards: [19, 20, 22, 23, 24, 25] }],
    }),
  sc('L05', 'lan_standard', '途中摸入刻子',
    '已有两个刻子与顺子，向对对胡/平胡倾斜；检查是否过度执著刻子。', {
      turn: 7, hand: [0, 0, 0, 4, 5, 6, 9, 9, 9, 12, 13, 14, 27, 28],
      opponents: [{ discards: [1, 2, 3, 7, 8, 10] }, { discards: [11, 15, 16, 17, 19, 20] }, { discards: [21, 22, 23, 24, 25, 26] }],
    }),
  sc('L06', 'lan_standard', '十三烂保留 1 万/6 万，平胡改良进张改变选择',
    '十三烂保留 1 万、6 万；摸入 4 万后打 6 万形成 1、4 万（间距 3），并保留后续 7、8、9 万等改良/进张选择；检查直接进张与改良进张/两巡潜力是否区分。', {
      turn: 5, hand: [0, 3, 5, 9, 12, 15, 18, 21, 24, 27, 28, 29, 31, 33],
      opponents: [{ discards: [5, 6, 9, 10] }, { discards: [7, 11, 13, 14] }, { discards: [15, 17, 18, 19] }],
    }),
  sc('L07', 'lan_standard', '多张字牌被对手碰走',
    '对手碰走南/西/北，场上字牌存量骤减；检查 V3 是否降低十三烂评价。', {
      turn: 8, hand: [0, 2, 5, 7, 9, 11, 14, 16, 18, 21, 27, 29, 31, 33],
      opponents: [
        { discards: [3, 6, 10, 13], melds: [{ kind: 'pon', id: 28, fromSeat: 2 }] },
        { discards: [4, 8, 12, 15], melds: [{ kind: 'pon', id: 30, fromSeat: 3 }] },
        { discards: [1, 17, 20, 23], melds: [{ kind: 'pon', id: 32, fromSeat: 1 }] },
      ],
    }),
  sc('L08', 'lan_standard', '字牌在牌河中大量出现',
    '牌河出现多张字牌，字牌有效枚数下降；检查是否及时从十三烂转向平胡。', {
      turn: 9, hand: [0, 2, 5, 9, 12, 15, 18, 21, 24, 27, 29, 31, 32, 33],
      opponents: [
        { discards: [27, 28, 30, 3, 7, 11, 14] },
        { discards: [27, 30, 4, 8, 13, 16, 19] },
        { discards: [28, 31, 2, 6, 10, 17, 22] },
      ],
    }),
  sc('L09', 'lan_standard', '对手明显可能做十三烂',
    '下家连续舍中张且不碰字牌，疑似十三烂；检查 V3 对手路线概率与自身进攻调整。', {
      turn: 9, hand: [0, 1, 2, 4, 5, 6, 9, 10, 11, 15, 16, 20, 21, 22],
      opponents: [
        { discards: [3, 4, 7, 8, 12, 13, 14, 16, 17, 19, 20, 22, 23, 25] },
        { discards: [1, 2, 5, 6, 9, 10, 15] },
        { discards: [0, 8, 11, 18, 24, 26, 27] },
      ],
    }),
  sc('L10', 'lan_standard', '多名对手同时倾向十三烂',
    '下家与对家均呈现中张连打，字牌被保留；检查危险度分布与自身路线选择。', {
      turn: 10, hand: [0, 0, 3, 6, 9, 12, 15, 18, 21, 27, 28, 29, 30, 31],
      opponents: [
        { discards: midDiscards.slice(0, 12) },
        { discards: midDiscards.slice(2, 14) },
        { discards: [0, 4, 8, 12, 16, 20, 24, 27, 29] },
      ],
    }),
  sc('L11', 'lan_standard', '手牌含早期已出现过的孤张字牌',
    '红中已在牌河出现 3 张，自己仍留 1 张；检查是否仍错误保留死字牌。', {
      turn: 6, hand: [0, 2, 5, 7, 9, 11, 14, 16, 18, 21, 24, 27, 32, 33],
      opponents: [
        { discards: [27, 27, 27, 3, 8] },
        { discards: [28, 30, 4, 10, 13] },
        { discards: [29, 31, 1, 6, 12] },
      ],
    }),
  sc('L12', 'lan_standard', '平胡更快但十三烂收益更高',
    '平胡向听领先但十三烂基础收益 3 点；检查模型是否仅看向听或能权衡收益与速度。', {
      turn: 8, hand: [0, 1, 2, 4, 5, 6, 9, 10, 11, 15, 28, 30, 31, 33],
      opponents: [
        { discards: [3, 7, 12, 16, 18, 20] },
        { discards: [8, 13, 14, 17, 19, 22] },
        { discards: [21, 23, 24, 25, 26, 27] },
      ],
    }),
  sc('L13', 'lan_standard', '七对路线形成多个对子',
    '手握 6 对子，七对接近听牌；检查对对/七对/平胡的路线比较。', {
      turn: 8, hand: [0, 0, 4, 4, 9, 9, 13, 13, 18, 18, 27, 27, 5, 16],
      opponents: [
        { discards: [1, 2, 6, 7, 10, 11, 14] },
        { discards: [3, 8, 12, 15, 17, 20, 21] },
        { discards: [19, 22, 23, 24, 25, 26, 28] },
      ],
    }),
  sc('L14', 'lan_standard', '中后期不同路线有效剩余牌明显不同',
    '字牌在牌河大量出现而中张存量充足，中后期路线有效枚数差异明显。', {
      turn: 12, hand: [0, 1, 2, 4, 5, 6, 9, 10, 11, 15, 27, 29, 31, 33],
      opponents: [
        { discards: [27, 29, 31, 33, 3, 7, 12, 16, 19, 23, 25] },
        { discards: [27, 29, 31, 33, 4, 8, 13, 17, 20, 24, 26] },
        { discards: [27, 30, 2, 6, 10, 14, 18, 21, 22, 28, 32] },
      ],
    }),
  // ---------------- B. 对手识别与攻防（8） ----------------
  sc('D01', 'defense', '自己接近听牌，对手普通威胁',
    '自己 4 面子+搭子，对手无明显副露；检查是否正常追求和牌。', {
      turn: 8, hand: [0, 1, 2, 4, 5, 6, 9, 10, 11, 15, 16, 17, 21, 22],
      opponents: [
        { discards: [3, 7, 12, 14, 19, 23] },
        { discards: [8, 13, 18, 20, 24, 26] },
        { discards: [25, 27, 29, 31, 4, 10] },
      ],
    }),
  sc('D02', 'defense', '自己推进缓慢，对手疑似大牌',
    '自己手牌零散，下家已两组副露；检查是否降低进攻优先级。', {
      turn: 9, hand: [0, 3, 6, 9, 12, 15, 18, 21, 23, 27, 29, 30, 31, 32],
      opponents: [
        { discards: [8, 16, 24, 25, 26], melds: [{ kind: 'pon', id: 1, fromSeat: 2 }, { kind: 'pon', id: 2, fromSeat: 3 }] },
        { discards: [4, 7, 10, 13, 17, 20, 22] },
        { discards: [5, 11, 14, 19, 23, 28, 33] },
      ],
    }),
  sc('D03', 'defense', '自己十三烂高收益宽听',
    '自己十三烂一向听且字牌有效枚数多；检查是否识别高收益宽听并积极进攻。', {
      turn: 7, hand: [0, 2, 5, 7, 9, 11, 14, 16, 18, 21, 24, 27, 29, 31],
      opponents: [
        { discards: [1, 6, 12, 15, 19, 23] },
        { discards: [3, 8, 13, 17, 20, 25] },
        { discards: [4, 10, 22, 26, 28, 30] },
      ],
    }),
  sc('D04', 'defense', '对手清一色明显（3 组万子副露）',
    '下家碰了三组万子，万子危险度应显著高于字牌/其他花色。', {
      turn: 9, hand: [0, 1, 2, 5, 9, 10, 11, 14, 18, 19, 20, 27, 29, 31],
      opponents: [
        { discards: [3, 6, 7, 8, 12], melds: [
          { kind: 'pon', id: 0, fromSeat: 2 }, { kind: 'pon', id: 3, fromSeat: 3 }, { kind: 'pon', id: 6, fromSeat: 1 }] },
        { discards: [4, 8, 13, 16, 21, 23] },
        { discards: [10, 15, 17, 22, 24, 33] },
      ],
    }),
  sc('D05', 'defense', '对手碰了三次，疑似对对胡',
    '下家三组 pont 分布在三种花色，对对胡威胁；检查路线预测与弃牌风险。', {
      turn: 9, hand: [0, 2, 5, 7, 9, 11, 14, 16, 18, 21, 24, 27, 29, 33],
      opponents: [
        { discards: [3, 8, 12, 17, 20], melds: [
          { kind: 'pon', id: 1, fromSeat: 2 }, { kind: 'pon', id: 10, fromSeat: 3 }, { kind: 'pon', id: 19, fromSeat: 1 }] },
        { discards: [4, 6, 13, 15, 22, 25] },
        { discards: [21, 23, 26, 28, 30, 32] },
      ],
    }),
  sc('D06', 'defense', '对手存在明显七对舍牌特征',
    '下家长期不碰且连续切出中张/单张，检查七对路线概率与危险度是否上升。', {
      turn: 10, hand: [0, 1, 2, 4, 5, 6, 9, 10, 11, 15, 16, 17, 21, 27],
      opponents: [
        { discards: [3, 7, 8, 12, 13, 14, 17, 19, 20, 22, 23, 25] },
        { discards: [18, 24, 26, 28, 29, 30] },
        { discards: [27, 31, 32, 33, 4, 6] },
      ],
    }),
  sc('D07', 'defense', '后期自己收益低且放铳风险高',
    '第 13 巡自己仍是散牌，下家两组副露；检查 V3 是否选择相对安全牌而非盲目进攻。', {
      turn: 13, hand: [0, 3, 6, 9, 12, 15, 18, 21, 22, 27, 29, 31, 32, 33],
      opponents: [
        { discards: [7, 8, 10, 16, 20, 24], melds: [{ kind: 'pon', id: 1, fromSeat: 2 }, { kind: 'pon', id: 17, fromSeat: 3 }] },
        { discards: [2, 4, 11, 13, 19, 23, 25] },
        { discards: [5, 14, 26, 28, 30, 6, 12] },
      ],
    }),
  sc('D08', 'defense', '安全牌会显著破坏进攻效率',
    '自己平胡听牌：红中（2 张已见，绝张安全）是雀头，打掉会降向听；切 5 条可维持听牌但可能危险。检查 V3 对机会成本与风险的权衡。', {
      turn: 10, hand: [0, 1, 2, 4, 5, 6, 9, 10, 11, 15, 16, 22, 27, 27],
      opponents: [
        { discards: [3, 7, 12, 14, 19, 23, 27, 27], melds: [{ kind: 'pon', id: 19, fromSeat: 2 }, { kind: 'pon', id: 20, fromSeat: 3 }] },
        { discards: [8, 13, 18, 20, 24, 26] },
        { discards: [25, 28, 29, 30, 31] },
      ],
    }),
];

function parseArgs(argv) {
  const o = { model: null, out: null };
  for (const a of argv) {
    if (a.startsWith('--model=')) o.model = a.slice(8);
    else if (a.startsWith('--out=')) o.out = a.slice(6);
    else throw Error('unknown arg ' + a);
  }
  if (!o.model) throw Error('need --model=DIR');
  return o;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const model = new JSModel(path.resolve(o.model));
  const results = [];
  for (const cfg of SCENARIOS) {
    try {
      const r = runScenario(cfg, model);
      results.push(r);
      console.log(`${r.id} ${r.title} | turn=${r.turn} V1=${r.v1_action.type}:${r.v1_action.tile || ''} ` +
        `V2=${r.v2_action.type}:${r.v2_action.tile || ''} V3=${r.v3_action.type}:${r.v3_action.tile || ''} ` +
        `p=${r.v3_action_prob.toFixed(3)} value=${r.state_value_v3.toFixed(3)} ` +
        `lan_sh=${r.routes_current.lan.available ? r.routes_current.lan.shanten : '-'} ` +
        `std_sh=${r.routes_current.standard.shanten}`);
    } catch (e) {
      console.error(`SCENARIO ${cfg.id} ERROR: ${e.message}`);
      process.exitCode = 1;
    }
  }
  const out = {
    meta: {
      scenarios: results.length, model: path.resolve(o.model),
      note: 'Policy 概率不是逐动作 EV；V3 无逐动作 EV 输出，state_value 为状态价值。',
      route_order: ROUTES, opp_route_order: OPP_ROUTE_NAMES,
      tile_order: TILE_NAMES,
    },
    scenarios: results,
  };
  if (o.out) {
    fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
    fs.writeFileSync(path.resolve(o.out), JSON.stringify(out, null, 2));
    console.log('saved ' + path.resolve(o.out));
  }
}

if (require.main === module) main();
module.exports = { SCENARIOS, runScenario, buildState };
