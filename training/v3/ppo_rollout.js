'use strict';
/*
 * P4 PPO 在线采样器（worker_threads 并行）。
 * 使用当前导出的 JSModel 策略进行 softmax 采样，收集 model 席位的
 * (feat[257*34] u8, mask[38] u8, action_id u8, old_logp f32, return f32)。
 * 奖励严格使用引擎真实净得分 delta / 6.0，不加人工放铳惩罚。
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
const { analyzeFast } = require('./route_fast');
const { JSModel } = require('./model_js');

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

function sampleAction(g, seat, legal, logits, rng, temp) {
  const mask = new Uint8Array(ACT_DIM);
  for (const a of legal) mask[canonicalId(a)] = 1;
  let maxL = -Infinity;
  let legalCnt = 0;
  for (let i = 0; i < ACT_DIM; i++) {
    if (!mask[i]) continue;
    legalCnt++;
    const v = logits[i] / temp;
    if (v > maxL) maxL = v;
  }
  const probs = new Float64Array(ACT_DIM);
  let sum = 0;
  for (let i = 0; i < ACT_DIM; i++) {
    if (!mask[i]) continue;
    const e = Math.exp(logits[i] / temp - maxL);
    probs[i] = e;
    sum += e;
  }
  let r = rng() * sum;
  let chosenId = -1;
  for (let i = 0; i < ACT_DIM; i++) {
    if (!mask[i]) continue;
    r -= probs[i];
    if (r <= 0) { chosenId = i; break; }
    chosenId = i;
  }
  const logp = Math.log(Math.max(1e-12, probs[chosenId] / sum));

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
  return { action, chosenId, mask, logp, legalCnt };
}

function getLineup(gameIdx) {
  const m = gameIdx % 4;
  if (m === 0) return [MODEL_KEY, MODEL_KEY, MODEL_KEY, MODEL_KEY]; // 纯自博弈
  if (m === 1) return [MODEL_KEY, 'v2', 'balanced', 'lan'];
  if (m === 2) return [MODEL_KEY, 'v2', 'pairs', 'speed'];
  return [MODEL_KEY, 'v2', 'rules', 'careful'];
}

if (!isMainThread) {
  const { seed, modelDir, start, end, temp } = workerData;
  const model = new JSModel(modelDir);
  const featChunks = [];
  const maskChunks = [];
  const actList = [];
  const logpList = [];
  const retList = [];
  let games = 0;
  let sumNet = 0;
  let wins = 0;
  let dealIns = 0;
  let draws = 0;
  let modelSeatsTotal = 0;

  for (let gi = start; gi < end; gi++) {
    const seedStr = `p4-ppo-${seed}-g${gi}`;
    const rng = randomFor(seedStr);
    const base = getLineup(gi);
    const rot = gi % 4;
    const seatStyles = [0, 1, 2, 3].map((s) => base[(s + rot) % 4]);
    const records = []; // { seat, feat, mask, chosenId, logp }
    const events = [];
    let hooked = false;

    simulate(seedStr, null, -1, null, (g, seat, waiter) => {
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
      const legal = candidates(g, seat, waiter);
      const style = seatStyles[seat];
      if (style === MODEL_KEY) {
        if (legal.length === 1) return legal[0];
        const feat = encode(g, seat, { events, analyzeFn: analyzeFast });
        const logits = model.policyLogits(feat);
        const res = sampleAction(g, seat, legal, logits, rng, temp);
        records.push({
          seat,
          feat: new Uint8Array(feat),
          mask: res.mask,
          chosenId: res.chosenId,
          logp: res.logp
        });
        return res.action;
      }
      const left = visible(g, seat);
      return choose(style, g, seat, waiter, rng, legal, left);
    }, (g) => {
      checkRound(g);
      const res = g.lastRoundResult;
      const isWin = res.type === 'win';
      const isTsumo = !!(isWin && res.isTsumo);
      const winSeats = new Set(isWin && Array.isArray(res.winners) ? res.winners.map((w) => w.seat) : []);
      for (let s = 0; s < 4; s++) {
        if (seatStyles[s] !== MODEL_KEY) continue;
        modelSeatsTotal++;
        sumNet += res.deltas[s];
        if (!isWin) draws++;
        else if (winSeats.has(s)) wins++;
        else if (!isTsumo && res.loserSeat === s) dealIns++;
      }
      for (const rec of records) {
        const ret = res.deltas[rec.seat] / 6.0;
        featChunks.push(rec.feat);
        maskChunks.push(rec.mask);
        actList.push(rec.chosenId);
        logpList.push(rec.logp);
        retList.push(ret);
      }
    });
    games++;
  }

  const N = actList.length;
  const feats = new Uint8Array(N * FEAT_LEN);
  const masks = new Uint8Array(N * ACT_DIM);
  const acts = new Uint8Array(N);
  const logps = new Float32Array(N);
  const rets = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    feats.set(featChunks[i], i * FEAT_LEN);
    masks.set(maskChunks[i], i * ACT_DIM);
    acts[i] = actList[i];
    logps[i] = logpList[i];
    rets[i] = retList[i];
  }
  parentPort.postMessage({
    games, samples: N, sumNet, wins, dealIns, draws, modelSeatsTotal,
    feats, masks, acts, logps, rets
  }, [feats.buffer, masks.buffer, acts.buffer, logps.buffer, rets.buffer]);
} else {
  const args = {};
  for (const a of process.argv.slice(2)) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) args[m[1]] = m[2];
  }
  const modelDir = args.model;
  const outDir = args['out-dir'];
  const games = Number(args.games || 1200);
  const workers = Math.max(1, Math.min(Number(args.workers || Math.min(20, os.availableParallelism())), games));
  const seed = String(args.seed || '1');
  const temp = Number(args.temp || 1.0);
  if (!modelDir || !outDir) {
    console.error('usage: node ppo_rollout.js --model=DIR --out-dir=DIR [--games=1200] [--workers=20] [--seed=1] [--temp=1.0]');
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const t0 = Date.now();
  const per = Math.ceil(games / workers);
  const promises = [];
  for (let w = 0; w < workers; w++) {
    const start = w * per;
    const end = Math.min(games, start + per);
    if (start >= end) break;
    promises.push(new Promise((resolve, reject) => {
      const worker = new Worker(__filename, { workerData: { seed, modelDir, start, end, temp } });
      worker.once('message', resolve);
      worker.once('error', reject);
    }));
  }
  Promise.all(promises).then((parts) => {
    let totalSamples = 0, totalGames = 0, sumNet = 0, wins = 0, dealIns = 0, draws = 0, modelSeatsTotal = 0;
    for (const p of parts) {
      totalSamples += p.samples;
      totalGames += p.games;
      sumNet += p.sumNet;
      wins += p.wins;
      dealIns += p.dealIns;
      draws += p.draws;
      modelSeatsTotal += p.modelSeatsTotal;
    }
    const fdF = fs.openSync(path.join(outDir, 'feats.u8'), 'w');
    const fdM = fs.openSync(path.join(outDir, 'masks.u8'), 'w');
    const fdA = fs.openSync(path.join(outDir, 'actions.u8'), 'w');
    const fdL = fs.openSync(path.join(outDir, 'old_logp.f32'), 'w');
    const fdR = fs.openSync(path.join(outDir, 'returns.f32'), 'w');
    for (const p of parts) {
      fs.writeSync(fdF, p.feats);
      fs.writeSync(fdM, p.masks);
      fs.writeSync(fdA, p.acts);
      fs.writeSync(fdL, Buffer.from(p.logps.buffer, p.logps.byteOffset, p.logps.byteLength));
      fs.writeSync(fdR, Buffer.from(p.rets.buffer, p.rets.byteOffset, p.rets.byteLength));
    }
    fs.closeSync(fdF); fs.closeSync(fdM); fs.closeSync(fdA); fs.closeSync(fdL); fs.closeSync(fdR);
    const meta = {
      games: totalGames,
      model_seats: modelSeatsTotal,
      samples: totalSamples,
      avg_net: modelSeatsTotal ? sumNet / modelSeatsTotal : 0,
      win_rate: modelSeatsTotal ? wins / modelSeatsTotal : 0,
      deal_in_rate: modelSeatsTotal ? dealIns / modelSeatsTotal : 0,
      draw_rate: modelSeatsTotal ? draws / modelSeatsTotal : 0,
      elapsed_s: (Date.now() - t0) / 1000
    };
    fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2));
    console.log(JSON.stringify(meta));
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
