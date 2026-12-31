/*
 * P5 反事实 EV 采样公共工具：
 * - 动作 ID 映射 / 应用（与 P3/P4 encode & eval 完全一致的公开规则接口）
 * - 还原 Game 局面的重放游标（只依赖公开记录下来的动作序列，不读隐藏信息做决策）
 * - 深拷贝局面用于成对随机牌山分支
 * - 成对随机牌山洗牌（同 (key, pair) 的所有候选动作使用同一洗牌序列）
 */
'use strict';

const { Game } = require('../../js/yihuang');
const fair = require('../../js/fair');
const { candidates } = require('../policy');
const { distance } = require('./routes');

const FEAT_LEN = 257 * 34;
const ACT_DIM = 38;
const MODEL_KEY = 'model';

function canonicalId(a) {
  if (a.type === 'discard') return a.tileId;
  if (a.type === 'pon') return 34;
  if (a.type === 'kan' || a.type === 'ankan' || a.type === 'kakan') return 35;
  if (a.type === 'tsumo' || a.type === 'ron') return 36;
  if (a.type === 'skip') return 37;
  throw Error('unknown action type ' + a.type);
}

function actionTypeOfId(id) {
  if (id < 34) return 'discard';
  if (id === 34) return 'pon';
  if (id === 35) return 'kan';
  if (id === 36) return 'tsumo/ron';
  return 'skip';
}

function pickKanAction(g, seat, kanActions) {
  if (kanActions.length === 1) return kanActions[0];
  const p = g.players[seat];
  const counts = new Int8Array(34);
  for (const t of p.hand) counts[t.id]++;
  let best = kanActions[0];
  let bestSh = Infinity;
  let bestPri = 99;
  for (const a of kanActions) {
    const c = Int8Array.from(counts);
    let meldsPlus = false;
    if (a.type === 'ankan') { c[a.tileId] -= 4; meldsPlus = true; }
    else if (a.type === 'kakan') { c[a.tileId] -= 1; }
    else if (a.type === 'kan') { meldsPlus = true; }
    else continue;
    const melds = meldsPlus ? p.melds.concat([{ kind: 'kan', tiles: [] }]) : p.melds;
    const sh = distance('standard', c, melds);
    const pri = a.type === 'ankan' ? 0 : (a.type === 'kakan' ? 1 : 2);
    if (sh < bestSh || (sh === bestSh && pri < bestPri)) {
      best = a; bestSh = sh; bestPri = pri;
    }
  }
  return best;
}

function mapActionId(g, seat, legal, chosenId) {
  let action = null;
  if (chosenId < 34) {
    action = legal.find((a) => a.type === 'discard' && a.tileId === chosenId);
  } else if (chosenId === 34) {
    action = legal.find((a) => a.type === 'pon');
  } else if (chosenId === 35) {
    const kans = legal.filter((a) => a.type === 'kan' || a.type === 'ankan' || a.type === 'kakan');
    action = kans.length ? pickKanAction(g, seat, kans) : null;
  } else if (chosenId === 36) {
    action = legal.find((a) => a.type === 'tsumo' || a.type === 'ron');
  } else if (chosenId === 37) {
    action = legal.find((a) => a.type === 'skip');
  }
  if (!action) throw Error(`failed to map actionId=${chosenId}`);
  return action;
}

function applyAction(g, seat, waiter, a) {
  if (waiter) {
    if (!g.submitCallResponse(seat, a)) throw Error('call rejected');
  } else {
    const ok = a.type === 'tsumo' ? g.declareTsumo(seat)
      : a.type === 'ankan' ? g.declareAnkan(seat, a.tileId)
        : a.type === 'kakan' ? g.declareKakan(seat, a.tileId)
          : g.discardTile(seat, a.tileUid);
    if (!ok) throw Error('turn rejected');
  }
}

// 与 ppo_gpu_rollout.js / eval_p3.js 完全相同的公开事件记录钩子。
function attachEvents(g, events) {
  g.finalizeRoundReplay = () => {};
  g.pushReplayStep = (kind, s, label, extra = {}) => {
    if (kind === 'discard') {
      const p = g.players[s];
      const d = p.discards[p.discards.length - 1];
      events.push(['discard', s, extra.tileId ?? (d && d.tile ? d.tile.id : null),
        d ? Number(d.tsumogiri) : null, null]);
    } else if (kind === 'pon' || kind === 'kan') {
      const p = g.players[s];
      let m = null;
      for (let i = p.melds.length - 1; i >= 0; i--) {
        const x = p.melds[i];
        if (x.tiles[0].id === extra.tileId) { m = x; break; }
      }
      if (!m) {
        events.push([kind, s, extra.tileId ?? null, null, null]);
        return;
      }
      if (!m.open) events.push(['kan', s, null, m.kanType ?? 'ankan', null]);
      else {
        events.push([kind, s, extra.tileId ?? m.tiles[0].id, m.kanType ?? null,
          m.fromSeat == null ? null : m.fromSeat]);
      }
    }
  };
}

function createGame(gameSeed) {
  const g = new Game({ humanSeat: -1 });
  const events = [];
  attachEvents(g, events);
  g.nextDealerSeat = 0;
  g.startRound(fair.createRoundWall(gameSeed, 'offline-' + gameSeed));
  return { g, events };
}

// 返回下一个需要决策的 (seat, waiter)；与 rollout 中 CALL_WAIT 轮询顺序一致。
function makeCursor(g, initialWaiters = null) {
  let waiters = initialWaiters;
  let waiterIdx = 0;
  return function next() {
    if (g.phase === 'ROUND_END') return null;
    if (g.phase === 'CALL_WAIT') {
      if (!waiters || waiterIdx >= waiters.length) {
        waiters = g.pendingCall.waiters.slice();
        waiterIdx = 0;
      }
      const waiter = waiters[waiterIdx++];
      return { seat: waiter.seat, waiter };
    }
    waiters = null;
    waiterIdx = 0;
    return { seat: g.currentSeat, waiter: null };
  };
}

// 从 gameSeed + 已记录的非强制决策动作前缀重放到第 keyOrd 个待决策点（尚未执行该动作）。
function replayToDecision(gameSeed, actionsPrefix, keyOrd) {
  const { g, events } = createGame(gameSeed);
  const next = makeCursor(g);
  let ord = 0;
  let guard = 0;
  while (true) {
    if (++guard > 800) throw Error('replay stalled ' + gameSeed);
    const d = next();
    if (!d) throw Error(`replay ended before keyOrd=${keyOrd} game=${gameSeed}`);
    const legal = candidates(g, d.seat, d.waiter);
    if (legal.length === 1) {
      applyAction(g, d.seat, d.waiter, legal[0]);
      continue;
    }
    if (ord === keyOrd) {
      return { g, events, seat: d.seat, waiter: d.waiter, legal };
    }
    const chosenId = actionsPrefix[ord];
    if (chosenId === undefined) throw Error(`missing prefix action ord=${ord} keyOrd=${keyOrd}`);
    const action = mapActionId(g, d.seat, legal, chosenId);
    applyAction(g, d.seat, d.waiter, action);
    ord++;
  }
}

function cloneValue(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const a = new Array(v.length);
    for (let i = 0; i < v.length; i++) a[i] = cloneValue(v[i]);
    return a;
  }
  if (v instanceof Set) return new Set(v);
  if (v instanceof Map) {
    const m = new Map();
    for (const [k, x] of v.entries()) m.set(cloneValue(k), cloneValue(x));
    return m;
  }
  const o = {};
  for (const k of Object.keys(v)) {
    const x = v[k];
    if (typeof x === 'function') continue;
    o[k] = cloneValue(x);
  }
  return o;
}

const SKIP_CLONE_KEYS = new Set([
  'wallBundle', 'completedReplays', 'roundHistory', 'roundSteps', 'lastRoundReplay',
  'onEvent', 'aiPolicy', 'matchId', 'names', 'humanSeats',
]);

function cloneGame(g) {
  // 记录 pendingCall.discardEntry 在原局面中的引用位置，克隆后恢复别名关系。
  let pcDiscardPos = null;
  let pcTileAlias = false;
  let lastDiscardTilePos = null;
  if (g.pendingCall && g.pendingCall.discardEntry) {
    for (let s = 0; s < 4 && !pcDiscardPos; s++) {
      const idx = g.players[s].discards.findIndex((d) => d === g.pendingCall.discardEntry);
      if (idx >= 0) pcDiscardPos = { seat: s, idx };
    }
    if (pcDiscardPos) {
      pcTileAlias = g.pendingCall.tile === g.pendingCall.discardEntry.tile;
    }
  }
  if (g.lastDiscardInfo && g.lastDiscardInfo.tile) {
    for (let s = 0; s < 4 && !lastDiscardTilePos; s++) {
      const idx = g.players[s].discards.findIndex((d) => d.tile === g.lastDiscardInfo.tile);
      if (idx >= 0) lastDiscardTilePos = { seat: s, idx };
    }
  }
  const ng = Object.create(Object.getPrototypeOf(g));
  for (const k of Object.keys(g)) {
    const x = g[k];
    if (typeof x === 'function') continue;
    if (SKIP_CLONE_KEYS.has(k)) {
      if (k === 'names') ng.names = x ? x.slice() : x;
      else if (k === 'humanSeats') ng.humanSeats = x ? new Set(x) : x;
      else if (k === 'roundHistory' || k === 'roundSteps' || k === 'completedReplays') ng[k] = [];
      else if (k === 'wallBundle' || k === 'lastRoundReplay' || k === 'aiPolicy' || k === 'onEvent') ng[k] = null;
      else ng[k] = null;
      continue;
    }
    ng[k] = cloneValue(x);
  }
  if (pcDiscardPos && ng.pendingCall) {
    const entry = ng.players[pcDiscardPos.seat].discards[pcDiscardPos.idx];
    ng.pendingCall.discardEntry = entry;
    if (pcTileAlias) ng.pendingCall.tile = entry.tile;
  }
  if (lastDiscardTilePos && ng.lastDiscardInfo) {
    const entry = ng.players[lastDiscardTilePos.seat].discards[lastDiscardTilePos.idx];
    ng.lastDiscardInfo.tile = entry.tile;
  }
  ng.pushReplayStep = () => {};
  ng.finalizeRoundReplay = () => {};
  ng.onEvent = () => {};
  return ng;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function shuffleWallInPlace(liveWall, keyIndex, pairIndex) {
  const rng = mulberry32((Math.imul(keyIndex + 1, 0x9E3779B1) ^ Math.imul(pairIndex + 7, 0x85EBCA77)) >>> 0);
  for (let i = liveWall.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = liveWall[i]; liveWall[i] = liveWall[j]; liveWall[j] = t;
  }
}

function legalCanonicalIds(g, seat, waiter) {
  const legal = candidates(g, seat, waiter);
  const ids = [];
  const seen = new Set();
  for (const a of legal) {
    const id = canonicalId(a);
    if (!seen.has(id)) { seen.add(id); ids.push(id); }
  }
  return { legal, ids };
}

function featureHash(feat) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < feat.length; i++) {
    h ^= feat[i];
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function softmaxSample(logits, ids, temp, rng) {
  let mx = -Infinity;
  for (const id of ids) if (logits[id] > mx) mx = logits[id];
  let sum = 0;
  const ws = ids.map((id) => {
    const v = Math.exp((logits[id] - mx) / temp);
    sum += v;
    return v;
  });
  let r = rng() * sum;
  for (let i = 0; i < ids.length; i++) {
    r -= ws[i];
    if (r <= 0) return ids[i];
  }
  return ids[ids.length - 1];
}

module.exports = {
  FEAT_LEN, ACT_DIM, MODEL_KEY,
  canonicalId, actionTypeOfId, pickKanAction, mapActionId, applyAction,
  attachEvents, createGame, makeCursor, replayToDecision,
  cloneValue, cloneGame, mulberry32, hashString, shuffleWallInPlace,
  legalCanonicalIds, featureHash, softmaxSample,
};
