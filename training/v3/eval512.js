'use strict';
/*
 * P3 512 牌山快评：模型（JS 前向）与 rules / v1 / v2 同池对战。
 *
 * 每张牌山 4 席轮换：base = [model, rules, v1, v2]，rotation k 时
 * seatStyles[seat] = base[(seat + k) % 4]，保证模型与每个对手在四个座位各交手一次。
 * 评估牌山使用独立种子前缀 v3-p3-eval-<seed>-w<wallId>，与训练/验证/测试牌山无重叠。
 *
 * 用法：
 *   node training/v3/eval512.js --model=DIR --walls=512 --workers=24 --out=FILE.json
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { simulate } = require('../sim');
const { candidates } = require('../policy');
const { randomFor, checkRound } = require('../rl/check');
const { visible, choose } = require('./pool');
const { encode } = require('./encode');
const { distance } = require('./routes');
const { JSModel } = require('./model_js');

const DEFAULT_SEED = 20261227;
const MODEL_KEY = 'model';
const BASE_STYLES = [MODEL_KEY, 'rules', 'v1', 'v2'];

function canonicalId(a) {
  if (a.type === 'discard') return a.tileId;
  if (a.type === 'pon') return 34;
  if (a.type === 'kan' || a.type === 'ankan' || a.type === 'kakan') return 35;
  if (a.type === 'tsumo' || a.type === 'ron') return 36;
  if (a.type === 'skip') return 37;
  throw Error('unknown action type ' + a.type);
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
      meldsPlus = true; // 明杠（荣和/加杠等待中的大明杠）不消耗手牌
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

function pickModelAction(g, seat, waiter, legal, logits) {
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
  if (bestId < 0) throw Error('no legal action');
  if (bestId < 34) {
    const a = legal.find((x) => x.type === 'discard' && x.tileId === bestId);
    if (!a) throw Error('discard action missing');
    return a;
  }
  if (bestId === 34) {
    const a = legal.find((x) => x.type === 'pon');
    if (!a) throw Error('pon missing');
    return a;
  }
  if (bestId === 35) {
    const kans = legal.filter((x) => x.type === 'kan' || x.type === 'ankan' || x.type === 'kakan');
    if (!kans.length) throw Error('kan missing');
    return pickKanAction(g, seat, kans);
  }
  if (bestId === 36) {
    const a = legal.find((x) => x.type === 'tsumo' || x.type === 'ron');
    if (!a) throw Error('win missing');
    return a;
  }
  const a = legal.find((x) => x.type === 'skip');
  if (!a) throw Error('skip missing');
  return a;
}

function emptyRow() {
  return {
    games: 0, net: 0, wins: 0, tsumo: 0, dealIns: 0,
    winTurnSum: 0, winTurnCount: 0, melds: 0
  };
}

function runWall(wallId, seed, model) {
  const rows = {};
  for (const st of BASE_STYLES) rows[st] = emptyRow();
  for (let rotation = 0; rotation < 4; rotation++) {
    const seatStyles = BASE_STYLES.map((_, k) => BASE_STYLES[(k + rotation) % 4]);
    const rng = randomFor((Math.imul(seed, 100003) + wallId * 4 + rotation) >>> 0);
    const wallSeed = `v3-p3-eval-${seed}-w${wallId}`;
    const events = [];
    let hooked = false;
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
      if (style === MODEL_KEY) {
        const legal = candidates(g, seat, waiter);
        const feat = encode(g, seat, { events });
        const logits = model.policyLogits(feat);
        return pickModelAction(g, seat, waiter, legal, logits);
      }
      const legal = candidates(g, seat, waiter);
      const left = visible(g, seat);
      const action = choose(style, g, seat, waiter, rng, legal, left);
      if (!action || typeof action.type !== 'string') throw Error('invalid action');
      return action;
    }, (g) => {
      checkRound(g);
      const res = g.lastRoundResult;
      if (!res || !Array.isArray(res.deltas)) throw Error('missing result');
      if (res.deltas.reduce((a, b) => a + b, 0) !== 0) throw Error('nonzero sum');
      const turn = Math.floor(g.totalDiscards / 4) + 1;
      for (let seat = 0; seat < 4; seat++) {
        const style = seatStyles[seat];
        const row = rows[style];
        row.games++;
        row.net += res.deltas[seat];
        let winEntry = null;
        if (res.type === 'win' && Array.isArray(res.winners)) {
          winEntry = res.winners.find((x) => x.seat === seat) || null;
        }
        if (winEntry) {
          row.wins++;
          if (res.isTsumo) row.tsumo++;
          row.winTurnSum += turn;
          row.winTurnCount++;
        }
        if (res.type === 'win' && !res.isTsumo && res.loserSeat === seat) row.dealIns++;
        if (g.players[seat].melds.some((m) => m.open)) row.melds++;
      }
    });
  }
  return { wallId, rows };
}

function runWorker() {
  const { walls, seed, modelDir, start, end, reportEvery } = workerData;
  const model = new JSModel(modelDir);
  const out = [];
  const t0 = Date.now();
  let done = 0;
  try {
    for (let wid = start; wid < end; wid++) {
      out.push(runWall(wid, seed, model));
      done++;
      if (reportEvery && done % reportEvery === 0) {
        parentPort.postMessage({ progress: true, n: reportEvery });
      }
    }
    parentPort.postMessage({ ok: true, walls: out, seconds: (Date.now() - t0) / 1000 });
  } catch (err) {
    parentPort.postMessage({ error: err && err.stack ? err.stack : String(err) });
  }
}

function parseArgs(argv) {
  const o = {
    model: null, walls: 512, seed: DEFAULT_SEED,
    workers: Math.max(1, Math.min(24, os.cpus().length - 4)), out: null
  };
  for (const a of argv) {
    if (a.startsWith('--model=')) o.model = a.slice(8);
    else if (a.startsWith('--walls=')) o.walls = Number(a.slice(8));
    else if (a.startsWith('--seed=')) o.seed = Number(a.slice(7)) >>> 0;
    else if (a.startsWith('--workers=')) o.workers = Number(a.slice(10));
    else if (a.startsWith('--out=')) o.out = a.slice(6);
    else throw Error('unknown arg ' + a);
  }
  if (!o.model) throw Error('需要 --model=DIR');
  return o;
}

function summarize(allWalls, wallsRequested) {
  const styles = BASE_STYLES;
  const acc = {};
  for (const st of styles) {
    acc[st] = {
      games: 0, net: 0, wins: 0, tsumo: 0, dealIns: 0,
      winTurnSum: 0, winTurnCount: 0, melds: 0, wallNets: []
    };
  }
  const sorted = allWalls.slice().sort((a, b) => a.wallId - b.wallId);
  for (const wall of sorted) {
    for (const st of styles) {
      const row = wall.rows[st];
      const a = acc[st];
      a.games += row.games;
      a.net += row.net;
      a.wins += row.wins;
      a.tsumo += row.tsumo;
      a.dealIns += row.dealIns;
      a.winTurnSum += row.winTurnSum;
      a.winTurnCount += row.winTurnCount;
      a.melds += row.melds;
      a.wallNets.push(row.net / row.games);
    }
  }
  const report = {};
  for (const st of styles) {
    const a = acc[st];
    const games = a.games;
    const netPerGame = a.net / games;
    const k = a.wallNets.length;
    let ci = 0;
    if (k > 1) {
      let sumSq = 0;
      for (const x of a.wallNets) sumSq += (x - netPerGame) * (x - netPerGame);
      const variance = sumSq / (k - 1);
      ci = 1.959963984540054 * Math.sqrt(variance / k);
    }
    report[st] = {
      games,
      netPerGame,
      ci95: ci,
      winRate: a.wins / games,
      tsumoRate: a.tsumo / games,
      dealInRate: a.dealIns / games,
      avgWinTurn: a.winTurnCount ? a.winTurnSum / a.winTurnCount : 0,
      meldsRate: a.melds / games
    };
  }
  return { walls: wallsRequested, styles: report };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const modelDir = path.resolve(o.model);
  // 校验导出目录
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
        walls: o.walls, seed: o.seed, modelDir, start: job.start, end: job.end, reportEvery: 4
      }
    });
    let settled = false;
    worker.on('message', (m) => {
      if (m && m.progress) {
        doneWalls += m.n || 1;
        const now = Date.now();
        if (now - lastPrint > 5000) {
          lastPrint = now;
          console.log(`eval progress walls=${doneWalls}/${o.walls} elapsed=${((now - t0) / 1000).toFixed(0)}s`);
        }
        return;
      }
      if (settled) return;
      settled = true;
      if (m && m.ok) resolve(m.walls);
      else reject(Error(m && m.error ? m.error : 'worker failed'));
    });
    worker.on('error', (err) => {
      if (settled) return; settled = true; reject(err);
    });
    worker.on('exit', (code) => {
      if (settled) return; settled = true;
      reject(Error('worker exited without result code ' + code));
    });
  })));
  const allWalls = [];
  for (const arr of results) for (const w of arr) allWalls.push(w);
  const summary = summarize(allWalls, o.walls);
  const seconds = (Date.now() - t0) / 1000;
  const out = {
    meta: {
      walls: o.walls, seed: o.seed, model: modelDir, workers: nWorkers,
      seconds, style_order: BASE_STYLES,
      wall_seed_format: `v3-p3-eval-${o.seed}-w{wallId}`
    },
    ...summary
  };
  if (o.out) {
    fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
    fs.writeFileSync(path.resolve(o.out), JSON.stringify(out, null, 2));
  }
  console.log(`P3 eval: ${o.walls} 牌山 × 4 席 = ${o.walls * 4} 局，seed=${o.seed}，耗时 ${seconds.toFixed(1)}s`);
  console.log('style    games  net/game   95%CI          win%   tsumo% dealIn% avgTurn melds%');
  for (const st of BASE_STYLES) {
    const r = summary.styles[st];
    console.log(
      st.padEnd(8),
      String(r.games).padStart(5),
      (r.netPerGame >= 0 ? '+' : '') + r.netPerGame.toFixed(3).padStart(7),
      ('±' + r.ci95.toFixed(3)).padEnd(11),
      (r.winRate * 100).toFixed(1).padStart(5),
      (r.tsumoRate * 100).toFixed(1).padStart(6),
      (r.dealInRate * 100).toFixed(1).padStart(6),
      r.avgWinTurn.toFixed(1).padStart(6),
      (r.meldsRate * 100).toFixed(1).padStart(6)
    );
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

module.exports = { runWall, pickModelAction, pickKanAction };
