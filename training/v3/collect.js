'use strict';
/*
 * P2 数据采集：冻结 schema p2-v1。
 *
 * 事件流（标准 5 元组）：
 *   [kind, seat, tileId|null, flag|null, fromSeat|null]
 *   - draw:      [ 'draw', seat, null, null, null ]
 *                （所有摸牌事件都不暴露摸到的牌种；开局摸牌也统一为 5 元组）
 *   - discard:   [ 'discard', seat, tileId, tsumogiri(0/1), null ]
 *   - pon:       [ 'pon', seat, tileId, null, fromSeat ]
 *   - kan:       [ 'kan', seat, tileId|null, kanType, fromSeat|null ]
 *                （暗杠 tileId 为 null，避免向对手泄漏暗杠牌种；直杠/补杠公开）
 *   - burn:      [ 'burn', seat, null, null, null ]
 *   - win:       荣和/一炮多响时每个赢家一条：
 *                [ 'win', winnerSeat, winTileId, 'ron'|'chankan', loserSeat ]
 *                自摸：[ 'win', winnerSeat, winTileId, 'tsumo', null ]
 *   - draw_end:  [ 'draw_end', seat, null, null, null ]
 *
 * obs 仅含玩家可见/公开信息（严格物理隔离）：
 *   seat, style, idx, until, dealer, wall, turn, totalDiscards, hand, unseen,
 *   afterPon, furiten, drawnTile, rinshan, scores, melds, publicMelds, call,
 *   moves。
 *   公开事件流由 row.events 前缀 row.events[0..obs.until) 给出；事件流不含
 *   隐牌信息（摸牌/暗杠牌种均隐藏）。
 *
 * labels 只含监督目标：
 *   action_target  采取的合法动作在 obs.moves 中的下标
 *   final_return   (局末分数 - 决策前已入账分数) / 6（当前行动者）
 *   opp_tenpai     3 维 0/1：相对座位 seat+1, seat+2, seat+3 真实是否听牌
 *   opp_route      3×5 0/1 多标签：平胡/十三烂/七对/对对/清一色（当前手牌
 *                  在各路线归一化向听中处于主导区间）
 *   danger_ron     3×34 0/1：当前行动者若打出该牌种，各对手能否荣和
 *                  （含同巡振听修正）
 *   danger_pts     3×34 float：对应荣和失点（unitPoints；地和首打计 10）
 *   belief_counts  4×34 uint8：三家对手的未公开牌（暗手 + 暗杠）+ 真实牌山，
 *                  逐牌严格满足四行之和 == obs.unseen
 */

const fs = require('node:fs');
const path = require('node:path');
const z = require('node:zlib');
const crypto = require('node:crypto');
const { isMainThread, workerData, parentPort } = require('node:worker_threads');
const { simulate } = require('../sim');
const { randomFor, checkRound } = require('../rl/check');
const { styles, visible, choose, weightedStyle, P2_DEMO_WEIGHTS } = require('./pool');
const { candidates } = require('../policy');
const { distance } = require('./routes');
const { evaluateWin } = require('../../js/yihuang');

const SCHEMA_VERSION = 'p2-v1';
const DEFAULT_SEED = 20261227;
const DEFAULT_CHUNK = 100;
const ROUTE_NAMES = ['standard', 'lan', 'pairs', 'triplets', 'pure']; // 平胡/十三烂/七对/对对/清一色
const ROUTE_MAX_DIST = [8, 13, 6, 9, 13];
const ROUTE_TIE_BAND = 0.08;
const ZERO34 = new Array(34).fill(0);

const actionKey = (a) => a.type + (a.tileId == null ? '' : ':' + a.tileId);

function handCountArray(tiles) {
  const c = new Array(34).fill(0);
  for (const t of tiles) c[t.id]++;
  return c;
}

function leftUnseen(g, seat) {
  return visible(g, seat);
}

function winEventsFromResult(res, fallbackSeat, fallbackTile) {
  if (!res || res.type !== 'win' || !Array.isArray(res.winners)) {
    return [['win', fallbackSeat, fallbackTile == null ? null : fallbackTile, null, null]];
  }
  const out = [];
  for (const w of res.winners) {
    const tileId = w.winTile && typeof w.winTile.id === 'number'
      ? w.winTile.id
      : (fallbackTile == null ? null : fallbackTile);
    if (res.isTsumo) out.push(['win', w.seat, tileId, 'tsumo', null]);
    else out.push(['win', w.seat, tileId, res.isChankan ? 'chankan' : 'ron', res.loserSeat]);
  }
  return out;
}

/* -------------------------- 公开观测（防泄漏边界） -------------------------- */

function observationFor(g, seat, waiter, ctx = {}) {
  const p = g.players[seat];
  const left = ctx.left || leftUnseen(g, seat);
  const legal = ctx.legal || candidates(g, seat, waiter);
  const until = ctx.until == null ? (ctx.events ? ctx.events.length : 0) : ctx.until;
  const hand = p.hand.map((t) => t.id);
  const hasDrawn = g.phase === 'TURN' && g.currentSeat === seat &&
    !g.mustDiscardAfterPon && p.hand.length % 3 === 2 && p.hand.length > 0;
  const drawnTile = hasDrawn ? p.hand[p.hand.length - 1].id : null;
  const rinshan = !!(g.phase === 'TURN' && g.currentSeat === seat && g.rinshanDrawFlag);

  // 自己是唯一看到自己暗杠牌种的座位；publicMelds 对所有暗杠隐藏牌种。
  const melds = p.melds.map((m) => [
    m.kind, m.tiles[0].id, m.tiles.length, !!m.open, m.kanType ?? null, m.fromSeat ?? null
  ]);
  const publicMelds = g.players.map((q) => q.melds.map((m) => (
    m.open
      ? [m.kind, m.tiles[0].id, m.tiles.length, m.kanType ?? null, m.fromSeat ?? null]
      : [m.kind, null, m.tiles.length, m.kanType ?? 'ankan', null]
  )));

  return {
    seat,
    style: ctx.style,
    idx: ctx.idx == null ? 0 : ctx.idx,
    until,
    dealer: g.dealerSeat,
    wall: g.liveWall.length,
    turn: Math.floor(g.totalDiscards / 4),
    totalDiscards: g.totalDiscards,
    hand,
    unseen: left.join(''),
    afterPon: !!g.mustDiscardAfterPon,
    furiten: !!p.tempFuriten,
    drawnTile,
    rinshan,
    scores: g.players.map((q) => q.score),
    melds,
    publicMelds,
    call: waiter ? [g.pendingCall.kind, g.pendingCall.fromSeat, g.pendingCall.tile.id] : null,
    moves: legal.map(actionKey)
  };
}

/* -------------------- 对手状态缓存：听牌/危险度/路线标签 -------------------- */

function stateKeyFor(counts, melds) {
  let key = '';
  for (let i = 0; i < 34; i++) key += counts[i];
  key += '|';
  for (const m of melds) {
    key += m.kind + ':' + (m.kanType ?? '') + ':';
    for (const t of m.tiles) {
      const id = typeof t === 'number' ? t : t.id;
      key += id + '.';
    }
    key += '|';
  }
  return key;
}

function evaluateOpponentState(p, cache) {
  const counts = handCountArray(p.hand);
  const key = stateKeyFor(counts, p.melds);
  const cached = cache.get(key);
  if (cached) return cached;

  const handIds = p.hand.map((t) => t.id);
  const waits = new Array(34).fill(0);
  const pts = new Array(34).fill(0);
  let tenpai = 0;
  // 与引擎 getWaitingTiles 一致：同牌种已有 4 张时不再枚举第 5 张。
  for (let id = 0; id < 34; id++) {
    if (counts[id] >= 4) continue;
    const res = evaluateWin(handIds, p.melds, id, { tsumo: false });
    if (res) {
      waits[id] = 1;
      pts[id] = res.unitPoints;
      tenpai = 1;
    }
  }

  const route = new Array(5).fill(0);
  const dists = ROUTE_NAMES.map((name) => distance(name, counts, p.melds));
  let best = Infinity;
  const scores = new Array(5).fill(Infinity);
  for (let i = 0; i < 5; i++) {
    const d = dists[i];
    if (!Number.isFinite(d)) continue;
    const s = Math.max(0, d) / ROUTE_MAX_DIST[i];
    scores[i] = s;
    if (s < best) best = s;
  }
  if (Number.isFinite(best)) {
    for (let i = 0; i < 5; i++) {
      if (scores[i] <= best + ROUTE_TIE_BAND + 1e-9) route[i] = 1;
    }
  } else {
    route[0] = 1;
  }

  const state = { tenpai, waits, pts, route };
  cache.set(key, state);
  return state;
}

/* ------------------------------- 单局采集 ------------------------------- */

function splitForWall(wallId, walls) {
  const trainWalls = Math.floor(walls * 85 / 100);
  const valWalls = Math.floor(walls * 5 / 100);
  if (wallId < trainWalls) return 'train';
  if (wallId < trainWalls + valWalls) return 'val';
  return 'test';
}

function baseTableForWall(seed, wallId) {
  const rng = randomFor((Math.imul(seed >>> 0, 2654435761) + Math.imul(wallId + 1, 40503)) >>> 0);
  return Array.from({ length: 4 }, () => weightedStyle(P2_DEMO_WEIGHTS, rng));
}

function game(gameId, opts = {}) {
  const seed = opts.seed == null ? DEFAULT_SEED : (opts.seed >>> 0);
  const wallId = Math.floor(gameId / 4);
  const rotation = gameId % 4;
  const walls = opts.walls == null ? Math.max(1, wallId + 1) : opts.walls;
  const wallSeed = `v3-p2-${seed}-w${wallId}`;
  const baseTable = baseTableForWall(seed, wallId);
  const table = baseTable.map((_, k) => baseTable[(k + rotation) % 4]);
  const rng = randomFor((Math.imul(seed, 100003) + wallId * 4 + rotation) >>> 0);

  const decisions = [];
  const pendingScores = [];
  const events = [];
  const oppCache = new Map();
  let hookInstalled = false;
  let dealer = 0;
  let finalScores = null;

  const installHook = (g) => {
    if (hookInstalled) return;
    hookInstalled = true;
    dealer = g.dealerSeat;
    // 开局庄家摸牌发生在首个决策之前，原引擎 pushReplayStep 被 simulate 静默；
    // 统一补成标准 5 元组，且不暴露摸牌牌种。
    events.push(['draw', dealer, null, null, null]);
    g.pushReplayStep = (kind, seat, label, extra = {}) => {
      if (kind === 'start') return;
      if (kind === 'draw') {
        events.push(['draw', seat, null, null, null]);
        return;
      }
      if (kind === 'discard') {
        const p = g.players[seat];
        const d = p.discards[p.discards.length - 1];
        events.push(['discard', seat, extra.tileId ?? (d && d.tile ? d.tile.id : null),
          d ? Number(d.tsumogiri) : null, null]);
        return;
      }
      if (kind === 'pon' || kind === 'kan') {
        const p = g.players[seat];
        let m = null;
        for (let i = p.melds.length - 1; i >= 0; i--) {
          const x = p.melds[i];
          if (x.tiles[0].id === extra.tileId) { m = x; break; }
        }
        if (!m) {
          events.push([kind, seat, extra.tileId ?? null, null, null]);
          return;
        }
        if (!m.open) {
          // 暗杠：不向对手公开牌种。
          events.push(['kan', seat, null, m.kanType ?? 'ankan', null]);
        } else {
          events.push([kind, seat, extra.tileId ?? m.tiles[0].id, m.kanType ?? null,
            m.fromSeat == null ? null : m.fromSeat]);
        }
        return;
      }
      if (kind === 'burn') {
        events.push(['burn', seat, null, null, null]);
        return;
      }
      if (kind === 'win') {
        const winEvs = winEventsFromResult(g.lastRoundResult, seat, extra.tileId ?? null);
        for (const we of winEvs) events.push(we);
        return;
      }
      if (kind === 'draw_end') {
        events.push(['draw_end', seat, null, null, null]);
        return;
      }
      events.push([kind, seat, extra.tileId ?? null, null, null]);
    };
  };

  const result = simulate(wallSeed, null, -1, null, (g, seat, waiter) => {
    installHook(g);
    const p = g.players[seat];
    const left = leftUnseen(g, seat);
    const legal = candidates(g, seat, waiter);
    const action = choose(table[seat], g, seat, waiter, rng, legal, left);
    if (!action || typeof action.type !== 'string') throw Error('invalid action ' + gameId);
    const moves = legal.map(actionKey);
    const target = legal.findIndex((a) => a.type === action.type &&
      (a.type === 'discard' ? a.tileUid === action.tileUid : actionKey(a) === actionKey(action)));
    if (target < 0 || left.some((x) => x < 0)) throw Error('invalid sample ' + gameId);

    const obs = observationFor(g, seat, waiter, {
      style: table[seat], events, idx: decisions.length, until: events.length, legal, left
    });

    const oppTenpai = [0, 0, 0];
    const oppRoute = [];
    const dangerRon = [];
    const dangerPts = [];
    const belief = [];

    const oppSeats = [(seat + 1) % 4, (seat + 2) % 4, (seat + 3) % 4];
    // 假设当前行动者打出一张牌，庄家首打可能触发地和（失点固定 10）。
    const chiihouPossible = g.phase === 'TURN' && g.firstTurnOpen &&
      g.totalDiscards === 0 && seat === g.dealerSeat;
    for (let j = 0; j < 3; j++) {
      const os = oppSeats[j];
      const op = g.players[os];
      const st = evaluateOpponentState(op, oppCache);
      oppTenpai[j] = st.tenpai;
      oppRoute.push(st.route.slice());
      if (op.tempFuriten) {
        dangerRon.push(ZERO34.slice());
        dangerPts.push(ZERO34.slice());
      } else {
        const ron = st.waits.slice();
        const pts = st.pts.slice();
        if (chiihouPossible) {
          for (let id = 0; id < 34; id++) if (ron[id]) pts[id] = 10;
        }
        dangerRon.push(ron);
        dangerPts.push(pts);
      }
      const bc = handCountArray(op.hand);
      // 对手暗杠的 4 张牌对观察者仍不可见，计入该对手的未公开牌，保证与 unseen 守恒。
      for (const m of op.melds) {
        if (m.open) continue;
        for (const t of m.tiles) bc[typeof t === 'number' ? t : t.id]++;
      }
      belief.push(bc);
    }
    const wallCounts = new Array(34).fill(0);
    for (const t of g.liveWall) wallCounts[t.id]++;
    belief.push(wallCounts);

    for (let id = 0; id < 34; id++) {
      const s = belief[0][id] + belief[1][id] + belief[2][id] + belief[3][id];
      if (s !== left[id] || s > 4) throw Error(`belief mismatch game=${gameId} id=${id} s=${s} left=${left[id]}`);
    }

    const labels = {
      action_target: target,
      final_return: null,
      opp_tenpai: oppTenpai,
      opp_route: oppRoute,
      danger_ron: dangerRon,
      danger_pts: dangerPts,
      belief_counts: belief
    };
    decisions.push({ obs, labels });
    pendingScores.push({ row: decisions[decisions.length - 1], seat, before: p.score });
    return action;
  }, (g) => {
    checkRound(g);
    const res = g.lastRoundResult;
    if (res.deltas.reduce((a, b) => a + b, 0) !== 0) throw Error('nonzero sum ' + gameId);
    finalScores = g.players.map((q) => q.score);
    for (let i = 0; i < decisions.length; i++) {
      const ps = pendingScores[i];
      const value = (finalScores[ps.seat] - ps.before) / 6;
      if (!Number.isFinite(value)) throw Error('missing final_return ' + gameId);
      decisions[i].labels.final_return = value;
    }
  });
  if (!finalScores) throw Error('round did not finish ' + gameId);
  const winners = (result.winners || []).map((w) => ({
    seat: w.seat,
    tile: w.winTile ? w.winTile.id : null,
    name: w.result.name,
    basePoints: w.result.basePoints,
    unitPoints: w.result.unitPoints,
    delta: w.delta
  }));
  return {
    schema_version: SCHEMA_VERSION,
    game: gameId,
    wall: wallId,
    rotation,
    base_seed: seed,
    wall_seed: wallSeed,
    split: splitForWall(wallId, walls),
    dealer,
    table,
    events,
    decisions,
    result: {
      type: result.type,
      isTsumo: !!result.isTsumo,
      isChankan: !!result.isChankan,
      loserSeat: result.loserSeat == null ? null : result.loserSeat,
      winners,
      deltas: result.deltas.slice()
    },
    winners,
    deltas: result.deltas.slice(),
    finalScores
  };
}

/* ------------------------------- 分片与 manifest ------------------------------- */

function countStyles(rows, acc) {
  if (!acc.styleGames) {
    acc.styleGames = {};
    acc.styleSamples = {};
    for (const s of styles) { acc.styleGames[s] = 0; acc.styleSamples[s] = 0; }
  }
  for (const row of rows) {
    for (const s of row.table) acc.styleGames[s] = (acc.styleGames[s] || 0) + 1;
    for (const d of row.decisions) acc.styleSamples[d.obs.style] = (acc.styleSamples[d.obs.style] || 0) + 1;
  }
}

function shard(start, n, dir, opts = {}) {
  const rows = [];
  let samples = 0;
  const styleAcc = {};
  const splitSamples = { train: 0, val: 0, test: 0 };
  const walls = opts.walls;
  for (let i = start; i < start + n; i++) {
    const row = game(i, { seed: opts.seed, walls });
    rows.push(JSON.stringify(row));
    samples += row.decisions.length;
    splitSamples[row.split] += row.decisions.length;
    countStyles([row], styleAcc);
  }
  const data = z.gzipSync(rows.join('\n') + '\n', { level: 1 });
  const base = String(start) + '.jsonl.gz';
  const file = path.join(dir, base);
  fs.writeFileSync(file + '.partial', data, { flag: 'wx' });
  fs.renameSync(file + '.partial', file);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  return {
    start, games: n, samples, file: base, sha256,
    splitSamples,
    styleGames: styleAcc.styleGames,
    styleSamples: styleAcc.styleSamples
  };
}

function splitSummary(n, walls) {
  const out = {
    train: { walls: [0, 0], games: 0, samples: 0 },
    val: { walls: [0, 0], games: 0, samples: 0 },
    test: { walls: [0, 0], games: 0, samples: 0 }
  };
  const counts = { train: { games: 0, samples: 0 }, val: { games: 0, samples: 0 }, test: { games: 0, samples: 0 } };
  for (let gid = 0; gid < n; gid++) {
    const wid = Math.floor(gid / 4);
    const sp = splitForWall(wid, walls);
    counts[sp].games++;
  }
  const trainWalls = Math.floor(walls * 85 / 100);
  const valWalls = Math.floor(walls * 5 / 100);
  out.train = { wall_id_range: [0, trainWalls - 1], games: counts.train.games };
  out.val = { wall_id_range: [trainWalls, trainWalls + valWalls - 1], games: counts.val.games };
  out.test = { wall_id_range: [trainWalls + valWalls, walls - 1], games: counts.test.games };
  return out;
}

async function runMain(argv) {
  const name = argv[0];
  const n = Number(argv[1]);
  let threads = argv[2] && !String(argv[2]).startsWith('--') ? Number(argv[2]) : 8;
  let seed = DEFAULT_SEED;
  let chunk = DEFAULT_CHUNK;
  for (const a of argv.slice(2)) {
    if (a.startsWith('--seed=')) seed = Number(a.slice(7)) >>> 0;
    else if (a.startsWith('--workers=')) threads = Number(a.slice(10));
    else if (a.startsWith('--chunk=')) chunk = Number(a.slice(8));
  }
  if (!/^[a-z0-9_-]+$/i.test(String(name)) || !Number.isSafeInteger(n) || n < 1 ||
      !Number.isInteger(threads) || threads < 1 || threads > 32 ||
      !Number.isInteger(chunk) || chunk < 1 || chunk > 1000) {
    throw Error('usage: node training/v3/collect.js <name> <games> [workers] [--seed=N] [--chunk=N]');
  }
  const dir = path.resolve(__dirname, '../.runs', name);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.mkdirSync(dir);
  const walls = Math.ceil(n / 4);
  const { Worker } = require('node:worker_threads');
  const numWorkers = Math.min(threads, Math.ceil(n / chunk));
  const shardResults = [];
  const styleGames = {};
  const styleSamples = {};
  for (const s of styles) { styleGames[s] = 0; styleSamples[s] = 0; }
  let doneGames = 0;
  let doneSamples = 0;
  const time = Date.now();
  let failed = false;
  let finishedWorkers = 0;
  const workers = [];

  await new Promise((resolve, reject) => {
    const fail = (err) => {
      if (failed) return;
      failed = true;
      reject(err instanceof Error ? err : Error(String(err)));
    };
    for (let j = 0; j < numWorkers; j++) {
      const worker = new Worker(__filename, {
        workerData: { j, n, threads: numWorkers, dir, seed, walls, chunk }
      });
      workers.push(worker);
      const state = { done: false };
      worker.on('message', (m) => {
        if (failed) return;
        if (m && m.error) { fail(new Error(m.error)); return; }
        if (m && m.done) {
          state.done = true;
          finishedWorkers++;
          if (finishedWorkers === numWorkers) {
            if (doneGames === n) resolve();
            else fail(new Error(`all workers finished but games=${doneGames}/${n}`));
          }
          return;
        }
        shardResults.push(m);
        doneGames += m.games;
        doneSamples += m.samples;
        for (const s of styles) {
          styleGames[s] += (m.styleGames && m.styleGames[s]) || 0;
          styleSamples[s] += (m.styleSamples && m.styleSamples[s]) || 0;
        }
        if (doneGames % 5000 === 0 || doneGames === n) {
          console.log({ done: doneGames, samples: doneSamples, seconds: Math.round((Date.now() - time) / 100) / 10 });
        }
      });
      worker.on('error', (err) => fail(new Error(`worker error: ${err && err.stack ? err.stack : err}`)));
      worker.on('exit', (code) => {
        if (failed) return;
        if (code !== 0) {
          fail(new Error(`worker exited with code ${code}`));
          return;
        }
        if (!state.done) {
          // 允许已 postMessage 但尚未派发的 done 消息先到达；若确实无 done 则报错。
          setImmediate(() => {
            if (!failed && !state.done) fail(new Error('worker exited before completion'));
          });
        }
      });
    }
  }).catch((err) => {
    for (const w of workers) { try { w.terminate(); } catch (_) {} }
    throw err;
  });

  if (failed || doneGames !== n || shardResults.length === 0) throw Error('incomplete collection');
  shardResults.sort((a, b) => a.start - b.start);
  // 检查分片覆盖全部 gameId，杜绝静默缺局/重复。
  const seenStart = new Set();
  let cursor = 0;
  for (const sh of shardResults) {
    if (sh.start !== cursor || seenStart.has(sh.start)) {
      throw Error(`shard coverage error at ${cursor} (got ${sh.start})`);
    }
    seenStart.add(sh.start);
    cursor += sh.games;
  }
  if (cursor !== n) throw Error(`shard coverage incomplete ${cursor}/${n}`);

  const split = splitSummary(n, walls);
  for (const sp of ['train', 'val', 'test']) {
    let samples = 0;
    for (const sh of shardResults) samples += (sh.splitSamples && sh.splitSamples[sp]) || 0;
    split[sp].samples = samples;
  }

  const manifest = {
    schema_version: SCHEMA_VERSION,
    version: 2,
    n,
    samples: doneSamples,
    seed: {
      base_seed: seed,
      wall_seed_format: `v3-p2-${seed}-w{wallId}`,
      wall_id_range: [0, walls - 1],
      game_id_range: [0, n - 1]
    },
    weights: P2_DEMO_WEIGHTS,
    styles,
    style_counts: { games: styleGames, samples: styleSamples },
    split,
    shards: shardResults
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

if (require.main === module && !isMainThread) {
  (async () => {
    try {
      const { j, n, threads, dir, seed, walls, chunk } = workerData;
      for (let i = j * chunk; i < n; i += threads * chunk) {
        const games = Math.min(chunk, n - i);
        const res = shard(i, games, dir, { seed, walls });
        parentPort.postMessage(res);
      }
      parentPort.postMessage({ done: true });
    } catch (err) {
      try { parentPort.postMessage({ error: err && err.stack ? err.stack : String(err) }); } catch (_) {}
      throw err;
    }
  })();
} else if (require.main === module) {
  runMain(process.argv.slice(2)).catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
}

module.exports = {
  SCHEMA_VERSION,
  DEFAULT_SEED,
  ROUTE_NAMES,
  game,
  shard,
  observationFor,
  evaluateOpponentState,
  splitForWall,
  splitSummary,
  baseTableForWall,
  winEventsFromResult,
  actionKey
};
