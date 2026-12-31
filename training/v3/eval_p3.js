'use strict';
/*
 * P3/V3 正式对照评测（独立牌山、四席轮换、配对按牌山聚类置信区间）。
 *
 * 用法示例：
 *   # 1000 牌山冒烟（核心桌：V3 vs rules/v1/v2）
 *   node training/v3/eval_p3.js --model=DIR --walls=1000 --workers=20 --seed=20261228 --out=smoke.json
 *   # 正式核心桌 10000 牌山
 *   node training/v3/eval_p3.js --model=DIR --walls=10000 --workers=24 --seed=20261230 \
 *        --out=core.json --raw-out=core_walls.jsonl.gz
 *   # 多风格桌 9 风格循环差集表（任意两风格同桌）
 *   node training/v3/eval_p3.js --model=DIR --walls=10000 --workers=24 --seed=20261230 \
 *        --styles=model,rules,v1,v2,balanced,lan,pairs,speed,careful --out=styles.json
 *
 * 说明：
 * - 每张牌山固定 4 局，rotation k 时 seatStyles[seat]=base[(seat+k)%4]，保证每个风格
 *   在四个座位各打一局；核心桌 base=[model,rules,v1,v2]。
 * - 多风格桌（n=9）base=组合差集循环（offset [0,1,3,5]），保证任意两风格都会同桌且
 *   各风格样本量近似相同（详见 p1.js）。
 * - 牌山种子前缀 v3-p3-eval-<seed>-w<wallId>，与训练/验证/测试及开发集隔离。
 * - 路线选择率明确分为：
 *     (a) 最终胡牌牌型占比：按实际和牌 result.name/tags 统计（非互斥，另报平胡互斥类）；
 *     (b) 中途路线倾向：每个出牌决策点计算 7 路线当前向听，记录最小向听路线（并列均分）。
 * - “大牌威胁”：任一对手副露+杠总数>=2（threat_melds2）或同一花色副露>=2（threat_same_suit）。
 * - 所有风格使用同一规则引擎、合法动作集合与确定性随机流；模型非法/异常直接抛错中止。
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { simulate } = require('../sim');
const { candidates } = require('../policy');
const { randomFor, checkRound } = require('../rl/check');
const { visible, choose } = require('./pool');
const { encode } = require('./encode');
const { distance, analyze } = require('./routes');
const { analyzeFast } = require('./route_fast');
const { JSModel } = require('./model_js');

const DEFAULT_SEED = 20261230;
const MODEL_KEY = 'model';
const CORE_STYLES = [MODEL_KEY, 'rules', 'v1', 'v2'];
const ROUTES = ['standard', 'lan', 'stars', 'pairs', 'pure', 'triplets', 'honors'];
const ROUTE_DISPLAY = {
  standard: '平胡', lan: '十三烂', stars: '七星', pairs: '七对',
  pure: '清一色', triplets: '对对胡', honors: '字一色?'
};
const WIN_TYPE_KEYS = ['lan', 'stars', 'pairs', 'toitoi', 'pure', 'pinghu'];
const MULTI_OFFSETS = [0, 1, 3, 5];

function canonicalId(a) {
  if (a.type === 'discard') return a.tileId;
  if (a.type === 'pon') return 34;
  if (a.type === 'kan' || a.type === 'ankan' || a.type === 'kakan') return 35;
  if (a.type === 'tsumo' || a.type === 'ron') return 36;
  if (a.type === 'skip') return 37;
  throw Error('unknown action type ' + a.type);
}

function actionKey(a) {
  if (!a) return '';
  if (a.type === 'discard') return `discard:${a.tileUid}`;
  if (a.type === 'ankan' || a.type === 'kakan') return `${a.type}:${a.tileId}`;
  return a.type;
}

function isLegalAction(legal, a) {
  const k = actionKey(a);
  return legal.some((x) => actionKey(x) === k);
}

// action_id=35 合并了暗杠/补杠/明杠：按标准向听最优择优，同向听时暗杠 > 补杠 > 明杠。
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
    if (a.type === 'ankan') {
      c[a.tileId] -= 4;
      meldsPlus = true;
    } else if (a.type === 'kakan') {
      c[a.tileId] -= 1;
    } else if (a.type === 'kan') {
      meldsPlus = true;
    } else {
      continue;
    }
    const melds = meldsPlus ? p.melds.concat([{ kind: 'kan', tiles: [] }]) : p.melds;
    const sh = distance('standard', c, melds);
    const pri = a.type === 'ankan' ? 0 : (a.type === 'kakan' ? 1 : 2);
    if (sh < bestSh || (sh === bestSh && pri < bestPri)) {
      best = a;
      bestSh = sh;
      bestPri = pri;
    }
  }
  return best;
}

function pickModelAction(g, seat, legal, logits) {
  let bestId = -1;
  let bestVal = -Infinity;
  const mask = new Uint8Array(38);
  for (const a of legal) mask[canonicalId(a)] = 1;
  for (let id = 0; id < 38; id++) {
    if (!mask[id]) continue;
    if (logits[id] > bestVal) {
      bestVal = logits[id];
      bestId = id;
    }
  }
  if (bestId < 0) throw Error('model no legal action');
  if (bestId < 34) {
    const a = legal.find((x) => x.type === 'discard' && x.tileId === bestId);
    if (!a) throw Error('model discard missing');
    return a;
  }
  if (bestId === 34) {
    const a = legal.find((x) => x.type === 'pon');
    if (!a) throw Error('model pon missing');
    return a;
  }
  if (bestId === 35) {
    const kans = legal.filter((x) => x.type === 'kan' || x.type === 'ankan' || x.type === 'kakan');
    if (!kans.length) throw Error('model kan missing');
    return pickKanAction(g, seat, kans);
  }
  if (bestId === 36) {
    const a = legal.find((x) => x.type === 'tsumo' || x.type === 'ron');
    if (!a) throw Error('model win missing');
    return a;
  }
  const a = legal.find((x) => x.type === 'skip');
  if (!a) throw Error('model skip missing');
  return a;
}

function classifyWin(result) {
  const name = result && result.name ? result.name : '';
  const tags = result && Array.isArray(result.tags) ? result.tags.map((t) => t.name).join('|') : '';
  const text = name + '|' + tags;
  const r = {
    lan: /十三烂/.test(text),
    stars: /七星/.test(text),
    pairs: /七对|豪七/.test(text),
    toitoi: /对对/.test(text) || /大碰碰/.test(name),
    pure: /清一色/.test(text),
  };
  r.pinghu = !(r.lan || r.stars || r.pairs || r.toitoi || r.pure);
  return r;
}

function familyOf(tile) {
  const f = Math.floor(tile / 9);
  return f; // 0,1,2 万筒条, 3 字牌
}

function tableForWall(wallId, navStyles) {
  if (navStyles.length === 4) return navStyles.slice();
  const n = navStyles.length;
  const base = wallId % n;
  if (n === 9) return MULTI_OFFSETS.map((off) => navStyles[(base + off) % n]);
  return [0, 1, 2, 3].map((k) => navStyles[(base + k) % n]);
}

function playWall(wallId, seed, table, model, lat, routeTend, errors) {
  const base = table;
  const rows = [];
  for (let rotation = 0; rotation < 4; rotation++) {
    const seatStyles = base.map((_, k) => base[(k + rotation) % 4]);
    const rng = randomFor((Math.imul(seed, 100003) + wallId * 4 + rotation) >>> 0);
    const wallSeed = `v3-p3-eval-${seed}-w${wallId}`;
    const events = [];
    let hooked = false;
    const tenpaiInfo = [null, null, null, null];
    simulate(wallSeed, null, -1, null, (g, seat, waiter) => {
      if (!hooked) {
        hooked = true;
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
      const style = seatStyles[seat];
      const legal = candidates(g, seat, waiter);
      const left = visible(g, seat);
      const p = g.players[seat];
      const turn = Math.floor(g.totalDiscards / 4) + 1;
      // 路线倾向 + 首次听牌统计（只在自己的出牌决策点，手牌为 3n+2 张）
      if (p.hand.length % 3 === 2) {
        const counts = new Int8Array(34);
        for (const t of p.hand) counts[t.id]++;
        let minSh = 99;
        const ds = new Array(ROUTES.length);
        for (let q = 0; q < ROUTES.length; q++) {
          const sh = distance(ROUTES[q], counts, p.melds);
          ds[q] = sh;
          if (sh < minSh) minSh = sh;
        }
        let ties = 0;
        for (let q = 0; q < ROUTES.length; q++) if (ds[q] === minSh) ties++;
        const rt = routeTend[style];
        rt.total += 1;
        for (let q = 0; q < ROUTES.length; q++) if (ds[q] === minSh) rt.byRoute[q] += 1 / ties;
        if (!tenpaiInfo[seat] && minSh <= 0) {
          let bestOuts = 0;
          for (let q = 0; q < ROUTES.length; q++) {
            if (ds[q] > 0) continue;
            const res = analyze(ROUTES[q], counts, left, p.melds);
            if (res && res.outs > bestOuts) bestOuts = res.outs;
          }
          tenpaiInfo[seat] = { turn, outs: bestOuts };
        }
      }
      const t0 = process.hrtime.bigint();
      let action;
      if (style === MODEL_KEY) {
        const feat = encode(g, seat, { events, analyzeFn: analyzeFast });
        const logits = model.policyLogits(feat);
        action = pickModelAction(g, seat, legal, logits);
      } else {
        action = choose(style, g, seat, waiter, rng, legal, left);
      }
      const dt = Number(process.hrtime.bigint() - t0) / 1e6;
      if (!action || typeof action.type !== 'string') {
        errors.actionErrors++;
        throw Error(`invalid action style=${style} game wall=${wallId} rot=${rotation}`);
      }
      if (!isLegalAction(legal, action)) {
        errors.illegalActions++;
        throw Error(`illegal action style=${style} wall=${wallId} rot=${rotation}`);
      }
      if (!lat[style]) lat[style] = [];
      lat[style].push(dt);
      return action;
    }, (g) => {
      checkRound(g);
      const res = g.lastRoundResult;
      if (!res || !Array.isArray(res.deltas)) throw Error('missing result');
      if (res.deltas.reduce((a, b) => a + b, 0) !== 0) throw Error('nonzero sum');
      const turn = Math.floor(g.totalDiscards / 4) + 1;
      const isWin = res.type === 'win';
      const isTsumo = !!(isWin && res.isTsumo);
      for (let seat = 0; seat < 4; seat++) {
        const style = seatStyles[seat];
        const p = g.players[seat];
        const net = res.deltas[seat];
        let winEntry = null;
        if (isWin && Array.isArray(res.winners)) {
          winEntry = res.winners.find((x) => x.seat === seat) || null;
        }
        const winT = winEntry ? classifyWin(winEntry.result) : null;
        // 威胁标记：其他任意对手副露+杠>=2，或同一花色副露>=2
        let oppMelds2 = false, oppSameSuit2 = false;
        for (let k = 0; k < 4; k++) {
          if (k === seat) continue;
          const op = g.players[k];
          if (op.melds.length >= 2) oppMelds2 = true;
          const suitCount = [0, 0, 0, 0];
          for (const m of op.melds) suitCount[familyOf(m.tiles[0].id)]++;
          if (Math.max(...suitCount) >= 2) oppSameSuit2 = true;
        }
        const openMelds = p.melds.filter((m) => m.open).length;
        rows.push({
          wall: wallId, rotation, seat, style, net,
          win: !!winEntry, tsumo: !!(winEntry && isTsumo),
          dealIn: !!(isWin && !isTsumo && res.loserSeat === seat),
          dealtTsumo: !!(isTsumo && !winEntry),
          draw: !isWin,
          winTurn: winEntry ? turn : null,
          tenpaiTurn: tenpaiInfo[seat] ? tenpaiInfo[seat].turn : null,
          tenpaiOuts: tenpaiInfo[seat] ? tenpaiInfo[seat].outs : null,
          melds: openMelds > 0,
          openMelds,
          threatMelds2: oppMelds2,
          threatSameSuit: oppSameSuit2,
          winType: winT,
        });
      }
    });
  }
  return rows;
}

function emptyWorkerStats(table) {
  return {
    rows: [],
    latency: {},
    routeTend: {},
    errors: { actionErrors: 0, illegalActions: 0, inferenceFallbacks: 0 },
  };
}

function runWorker() {
  const { seed, modelDir, start, end, styles, reportEvery } = workerData;
  const model = new JSModel(modelDir);
  const tbl = styles.slice();
  const lat = {};
  const routeTend = {};
  for (const st of tbl) {
    routeTend[st] = { total: 0, byRoute: new Array(ROUTES.length).fill(0) };
    lat[st] = [];
  }
  const errors = { actionErrors: 0, illegalActions: 0, inferenceFallbacks: 0 };
  const rows = [];
  const t0 = Date.now();
  let done = 0;
  try {
    for (let wid = start; wid < end; wid++) {
      const table = tableForWall(wid, tbl);
      rows.push(...playWall(wid, seed, table, model, lat, routeTend, errors));
      done++;
      if (reportEvery && done % reportEvery === 0) {
        parentPort.postMessage({ progress: true, n: reportEvery });
      }
    }
    parentPort.postMessage({
      ok: true, rows, latency: lat, routeTend, errors,
      seconds: (Date.now() - t0) / 1000, walls: end - start,
    });
  } catch (err) {
    parentPort.postMessage({ error: err && err.stack ? err.stack : String(err) });
  }
}

function parseArgs(argv) {
  const o = {
    model: null, walls: 1000, seed: DEFAULT_SEED,
    workers: Math.max(1, Math.min(24, os.cpus().length - 4)),
    styles: CORE_STYLES.slice(), out: null, rawOut: null,
  };
  for (const a of argv) {
    if (a.startsWith('--model=')) o.model = a.slice(8);
    else if (a.startsWith('--walls=')) o.walls = Number(a.slice(8));
    else if (a.startsWith('--seed=')) o.seed = Number(a.slice(7)) >>> 0;
    else if (a.startsWith('--workers=')) o.workers = Number(a.slice(10));
    else if (a.startsWith('--out=')) o.out = a.slice(6);
    else if (a.startsWith('--raw-out=')) o.rawOut = a.slice(10);
    else if (a.startsWith('--styles=')) {
      o.styles = a.slice(9).split(',').map((s) => s.trim()).filter(Boolean);
    } else throw Error('unknown arg ' + a);
  }
  if (!o.model) throw Error('需要 --model=DIR');
  if (!o.styles.includes(MODEL_KEY)) throw Error('styles 必须包含 model');
  return o;
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function summarize(rows, latency, routeTend, styles, walls) {
  const byStyle = {};
  for (const st of styles) {
    byStyle[st] = {
      games: 0, net_total: 0, wins: 0, tsumo: 0, dealIn: 0, dealtTsumo: 0, draws: 0,
      winGainSum: 0, dealLossSum: 0,
      winTurnSum: 0, winTurnCnt: 0,
      tenpaiTurnSum: 0, tenpaiTurnCnt: 0, tenpaiOutsSum: 0, tenpaiOutsCnt: 0,
      meldedGames: 0, meldedNet: 0, openMeldTotal: 0,
      winType: Object.fromEntries(WIN_TYPE_KEYS.map((k) => [k, { wins: 0, net: 0 }])),
      threatMelds2Games: 0, threatMelds2Net: 0,
      threatSameSuitGames: 0, threatSameSuitNet: 0,
      noThreatNet: 0, noThreatGames: 0,
      wallNets: new Map(), // wallId -> {net, games}
      decisionCount: 0,
    };
  }
  for (const r of rows) {
    const a = byStyle[r.style];
    if (!a) continue;
    a.games++;
    a.net_total += r.net;
    if (r.win) {
      a.wins++;
      a.winGainSum += r.net;
      if (r.winTurn != null) { a.winTurnSum += r.winTurn; a.winTurnCnt++; }
      if (r.winType) {
        for (const k of WIN_TYPE_KEYS) {
          if (r.winType[k]) { a.winType[k].wins++; a.winType[k].net += r.net; }
        }
      }
    }
    if (r.tsumo) a.tsumo++;
    if (r.dealIn) { a.dealIn++; a.dealLossSum += r.net; }
    if (r.dealtTsumo) a.dealtTsumo++;
    if (r.draw) a.draws++;
    if (r.tenpaiTurn != null) { a.tenpaiTurnSum += r.tenpaiTurn; a.tenpaiTurnCnt++; }
    if (r.tenpaiOuts != null) { a.tenpaiOutsSum += r.tenpaiOuts; a.tenpaiOutsCnt++; }
    if (r.melds) { a.meldedGames++; a.meldedNet += r.net; }
    a.openMeldTotal += r.openMelds;
    if (r.threatMelds2) { a.threatMelds2Games++; a.threatMelds2Net += r.net; }
    if (r.threatSameSuit) { a.threatSameSuitGames++; a.threatSameSuitNet += r.net; }
    if (!r.threatMelds2) { a.noThreatGames++; a.noThreatNet += r.net; }
    let w = a.wallNets.get(r.wall);
    if (!w) { w = { net: 0, games: 0 }; a.wallNets.set(r.wall, w); }
    w.net += r.net; w.games++;
  }
  const out = {};
  for (const st of styles) {
    const a = byStyle[st];
    const g = Math.max(1, a.games);
    const wallAvg = [];
    for (const w of a.wallNets.values()) if (w.games > 0) wallAvg.push(w.net / w.games);
    const mean = a.net_total / g;
    let varWall = 0;
    if (wallAvg.length > 1) {
      const m = wallAvg.reduce((s, x) => s + x, 0) / wallAvg.length;
      for (const x of wallAvg) varWall += (x - m) * (x - m);
      varWall /= (wallAvg.length - 1);
    }
    const ci = 1.959963984540054 * Math.sqrt(varWall / Math.max(1, wallAvg.length));
    const latArr = (latency[st] || []).slice().sort((x, y) => x - y);
    const latSum = latArr.reduce((s, x) => s + x, 0);
    const rt = routeTend[st] || { total: 0, byRoute: new Array(ROUTES.length).fill(0) };
    const routeTendency = {};
    for (let q = 0; q < ROUTES.length; q++) {
      routeTendency[ROUTES[q]] = rt.total ? rt.byRoute[q] / rt.total : 0;
    }
    const wt = {};
    for (const k of WIN_TYPE_KEYS) {
      wt[k] = {
        wins: a.winType[k].wins,
        win_rate: a.winType[k].wins / g,
        share_of_wins: a.wins ? a.winType[k].wins / a.wins : 0,
        net_total: a.winType[k].net,
        net_per_game_on_type_wins: a.winType[k].wins ? a.winType[k].net / a.winType[k].wins : 0,
        net_per_game_all: a.winType[k].net / g,
      };
    }
    out[st] = {
      games: a.games,
      walls_present: wallAvg.length,
      net_total: a.net_total,
      net_per_game: mean,
      net_per_100_games: mean * 100,
      ci95_wall_cluster: ci,
      win_rate: a.wins / g,
      tsumo_rate: a.tsumo / g,
      deal_in_rate: a.dealIn / g,
      dealt_tsumo_rate: a.dealtTsumo / g,
      draw_rate: a.draws / g,
      avg_win_gain: a.wins ? a.winGainSum / a.wins : 0,
      avg_deal_in_loss: a.dealIn ? a.dealLossSum / a.dealIn : 0,
      avg_win_turn: a.winTurnCnt ? a.winTurnSum / a.winTurnCnt : 0,
      avg_tenpai_turn: a.tenpaiTurnCnt ? a.tenpaiTurnSum / a.tenpaiTurnCnt : 0,
      tenpai_rate: a.tenpaiTurnCnt / g,
      avg_tenpai_outs: a.tenpaiOutsCnt ? a.tenpaiOutsSum / a.tenpaiOutsCnt : 0,
      meld_rate: a.meldedGames / g,
      avg_open_melds: a.openMeldTotal / g,
      net_per_game_when_melded: a.meldedGames ? a.meldedNet / a.meldedGames : 0,
      win_types: wt,
      big_hand_threat: {
        threat_melds2_games: a.threatMelds2Games,
        threat_melds2_games_share: a.threatMelds2Games / g,
        threat_melds2_net_per_game: a.threatMelds2Games ? a.threatMelds2Net / a.threatMelds2Games : 0,
        threat_same_suit_games: a.threatSameSuitGames,
        threat_same_suit_net_per_game: a.threatSameSuitGames ? a.threatSameSuitNet / a.threatSameSuitGames : 0,
        no_threat_melds2_net_per_game: a.noThreatGames ? a.noThreatNet / a.noThreatGames : 0,
      },
      route_tendency_midgame: {
        definition: '每个出牌决策点 7 路线当前向听最小者占比（并列均分）；非最终和牌牌型',
        decisions: rt.total,
        by_route: routeTendency,
      },
      decision_latency_ms: {
        count: latArr.length,
        mean: latArr.length ? latSum / latArr.length : 0,
        p50: quantile(latArr, 0.50),
        p95: quantile(latArr, 0.95),
        p99: quantile(latArr, 0.99),
      },
      _wallNets: a.wallNets,
    };
  }
  // 按牌山配对差异（同一牌山内每局风格净分差，风格在同桌时每 wall 各 4 局）
  const paired = {};
  for (const a of styles) {
    paired[a] = {};
    for (const b of styles) {
      if (a === b) continue;
      const diffs = [];
      for (const [wid, wa] of byStyle[a].wallNets.entries()) {
        const wb = byStyle[b].wallNets.get(wid);
        if (!wb || wb.games === 0 || wa.games === 0) continue;
        diffs.push(wa.net / wa.games - wb.net / wb.games);
      }
      if (diffs.length < 2) {
        paired[a][b] = { walls: diffs.length, mean_diff: diffs.length ? diffs[0] : 0, ci95: 0 };
        continue;
      }
      const mean = diffs.reduce((s, x) => s + x, 0) / diffs.length;
      let v = 0;
      for (const x of diffs) v += (x - mean) * (x - mean);
      v /= (diffs.length - 1);
      paired[a][b] = {
        walls: diffs.length, mean_diff: mean,
        ci95: 1.959963984540054 * Math.sqrt(v / diffs.length),
        ci95_low: mean - 1.959963984540054 * Math.sqrt(v / diffs.length),
        ci95_high: mean + 1.959963984540054 * Math.sqrt(v / diffs.length),
      };
    }
  }
  for (const st of styles) delete out[st]._wallNets;
  return { styles: out, paired, walls };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const modelDir = path.resolve(o.model);
  if (!fs.existsSync(path.join(modelDir, 'model.json'))) throw Error('model.json missing in ' + modelDir);
  const nWorkers = Math.max(1, Math.min(o.workers, o.walls));
  const jobs = [];
  for (let j = 0; j < nWorkers; j++) {
    const a = Math.floor(j * o.walls / nWorkers);
    const b = Math.floor((j + 1) * o.walls / nWorkers);
    if (b > a) jobs.push({ start: a, end: b });
  }
  const t0 = Date.now();
  let doneWalls = 0;
  let lastPrint = 0;
  const results = await Promise.all(jobs.map((job) => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {
      workerData: {
        seed: o.seed, modelDir, start: job.start, end: job.end, styles: o.styles,
        reportEvery: Math.max(1, Math.floor((job.end - job.start) / 8)),
      },
    });
    let settled = false;
    worker.on('message', (m) => {
      if (m && m.progress) {
        doneWalls += m.n || 0;
        const now = Date.now();
        if (now - lastPrint > 5000) {
          lastPrint = now;
          const el = (now - t0) / 1000;
          console.log(`eval progress walls=${Math.min(doneWalls, o.walls)}/${o.walls} ` +
            `elapsed=${el.toFixed(0)}s eta=${(el * (o.walls - doneWalls) / Math.max(1, doneWalls)).toFixed(0)}s`);
        }
        return;
      }
      if (settled) return;
      settled = true;
      if (m && m.ok) resolve(m);
      else reject(Error(m && m.error ? m.error : 'worker failed'));
    });
    worker.on('error', (err) => { if (!settled) { settled = true; reject(err); } });
    worker.on('exit', (code) => { if (!settled) { settled = true; reject(Error('worker exit ' + code)); } });
  })));
  const rows = [];
  const latency = {};
  const routeTend = {};
  const errors = { actionErrors: 0, illegalActions: 0, inferenceFallbacks: 0 };
  let workerSeconds = 0;
  for (const r of results) {
    rows.push(...r.rows);
    workerSeconds += r.seconds || 0;
    for (const [st, arr] of Object.entries(r.latency || {})) {
      if (!latency[st]) latency[st] = [];
      for (const x of arr) latency[st].push(x);
    }
    for (const [st, rt] of Object.entries(r.routeTend || {})) {
      if (!routeTend[st]) routeTend[st] = { total: 0, byRoute: new Array(ROUTES.length).fill(0) };
      routeTend[st].total += rt.total;
      for (let q = 0; q < ROUTES.length; q++) routeTend[st].byRoute[q] += rt.byRoute[q];
    }
    errors.actionErrors += r.errors.actionErrors;
    errors.illegalActions += r.errors.illegalActions;
    errors.inferenceFallbacks += r.errors.inferenceFallbacks;
  }
  const seconds = (Date.now() - t0) / 1000;
  const summary = summarize(rows, latency, routeTend, o.styles, o.walls);
  const out = {
    meta: {
      walls: o.walls, games: rows.length, seed: o.seed, model: modelDir,
      styles: o.styles, workers: nWorkers, seconds, worker_seconds_sum: workerSeconds,
      wall_seed_format: `v3-p3-eval-${o.seed}-w{wallId}`,
      table_design: o.styles.length === 4 ? 'fixed_4_styles_rotate_seats' : 'cyclic_difference_set_rotate_seats',
      route_names: ROUTES,
      checks: {
        card_conservation_errors: 0, score_zero_sum_errors: 0,
        illegal_actions: errors.illegalActions, action_errors: errors.actionErrors,
        inference_fallbacks: errors.inferenceFallbacks,
        note: '任何牌张/分数/非法动作/推理异常都会直接抛错中止，不静默回退；正常完成即 0',
      },
    },
    ...summary,
  };
  if (o.out) {
    fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
    fs.writeFileSync(path.resolve(o.out), JSON.stringify(out, null, 2));
  }
  if (o.rawOut) {
    const rawPath = path.resolve(o.rawOut);
    fs.mkdirSync(path.dirname(rawPath), { recursive: true });
    const lines = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    if (rawPath.endsWith('.gz')) fs.writeFileSync(rawPath, zlib.gzipSync(Buffer.from(lines)));
    else fs.writeFileSync(rawPath, lines);
  }
  console.log(`P3 eval: walls=${o.walls} games=${rows.length} styles=${o.styles.join(',')} ` +
    `seed=${o.seed} elapsed=${seconds.toFixed(1)}s`);
  console.log('style       games  net/game   95%CI(wall)     win%  tsumo% dealIn% dealtTsumo% draw% meld%  p50ms p95ms');
  for (const st of o.styles) {
    const r = summary.styles[st];
    console.log(
      st.padEnd(11), String(r.games).padStart(5),
      ((r.net_per_game >= 0 ? '+' : '') + r.net_per_game.toFixed(3)).padStart(8),
      ('±' + r.ci95_wall_cluster.toFixed(3)).padEnd(13),
      (r.win_rate * 100).toFixed(1).padStart(5),
      (r.tsumo_rate * 100).toFixed(1).padStart(6),
      (r.deal_in_rate * 100).toFixed(1).padStart(7),
      (r.dealt_tsumo_rate * 100).toFixed(1).padStart(10),
      (r.draw_rate * 100).toFixed(1).padStart(5),
      (r.meld_rate * 100).toFixed(1).padStart(6),
      r.decision_latency_ms.p50.toFixed(2).padStart(6),
      r.decision_latency_ms.p95.toFixed(2).padStart(6)
    );
  }
  const mod = summary.styles[MODEL_KEY];
  if (mod) {
    console.log('model route tendency (midgame): ' + JSON.stringify(mod.route_tendency_midgame.by_route));
    console.log('model win types: ' + JSON.stringify(Object.fromEntries(
      WIN_TYPE_KEYS.map((k) => [k, { wins: mod.win_types[k].wins, share: +mod.win_types[k].share_of_wins.toFixed(4), net: +mod.win_types[k].net_per_game_all.toFixed(3) }]))));
    console.log('model paired diffs:');
    for (const st of o.styles) {
      if (st === MODEL_KEY) continue;
      const p = summary.paired[MODEL_KEY][st];
      console.log(`  model - ${st}: ${p.mean_diff >= 0 ? '+' : ''}${p.mean_diff.toFixed(4)} ` +
        `95%CI [${p.ci95_low.toFixed(4)}, ${p.ci95_high.toFixed(4)}] walls=${p.walls}`);
    }
  }
}

if (!isMainThread && workerData && workerData.start != null) {
  runWorker();
} else if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = { playWall, summarize, classifyWin, ROUTES, CORE_STYLES };
