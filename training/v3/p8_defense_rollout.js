'use strict';
/*
 * P4 GPU 批量采样 Node 端环境池（二进制 stdin/stdout 协议，配合 ppo_gpu.py）。
 * - 维护并发 envSlots 个牌局，非模型席位直接用 pool.js 推进。
 * - 当所有活跃牌局都停在 MODEL_KEY 决策点时，将 (feats[B,257*34] u8, masks[B,38] u8)
 *   一次性写入 stdout，从 stdin 读回 (chosenIds[B] u8, logps[B] f32) 后继续推进。
 * - 严禁向 stdout 打印任何文本日志，日志一律走 stderr。
 */

const fs = require('node:fs');
const path = require('node:path');
const { Game } = require('../../js/yihuang');
const fair = require('../../js/fair');
const { candidates } = require('../policy');
const { randomFor, checkRound } = require('../rl/check');
const { visible, choose } = require('./pool');
const { encode } = require('./encode');
const { distance } = require('./routes');
const { analyzeFast } = require('./route_fast');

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

// 默认对手池：50% 纯自博弈 + 25% v2 对手 + 25% 风格池
// （balanced/lan/pairs/speed/rules/careful 轮转，确保 4 局一组内比例精确为 50/25/25）
const STYLE_POOL = ['balanced', 'lan', 'pairs', 'speed', 'rules', 'careful'];

function getLineup(gi) {
  const m = gi % 4;
  const group = Math.floor(gi / 4);
  if (m < 2) return [MODEL_KEY, MODEL_KEY, MODEL_KEY, MODEL_KEY];
  if (m === 2) return [MODEL_KEY, 'v2', 'v2', 'v2'];
  const a = STYLE_POOL[(group * 3) % STYLE_POOL.length];
  const b = STYLE_POOL[(group * 3 + 1) % STYLE_POOL.length];
  const c = STYLE_POOL[(group * 3 + 2) % STYLE_POOL.length];
  return [MODEL_KEY, a, b, c];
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

// 训练用安全标签：只用于监督损失，绝不进入模型输入特征。
// 对当前可打的每个牌种计算“若现在打出，会被哪家荣和、合计支付多少分”。
function computeDangerLabels(g, seat) {
  const pts = new Float32Array(34);
  const cnt = new Float32Array(34);
  if (g.phase !== 'TURN' || g.currentSeat !== seat) return { pts, cnt };
  const p = g.players[seat];
  const seen = new Set();
  for (const t of p.hand) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const waiters = g.collectDiscardWaiters(seat, { id: t.id });
    let sum = 0;
    let n = 0;
    for (const w of waiters) {
      if (!w.canRon) continue;
      const res = g.evaluateSeatWin(w.seat, t.id, { tsumo: false });
      if (res) {
        sum += res.unitPoints;
        n++;
      }
    }
    pts[t.id] = sum;
    cnt[t.id] = n;
  }
  return { pts, cnt };
}

function createEnv(seedStr, gi) {
  const g = new Game({ humanSeat: -1 });
  const events = [];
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
  g.nextDealerSeat = 0;
  g.startRound(fair.createRoundWall(seedStr, 'offline-' + seedStr));
  const base = getLineup(gi);
  const rot = gi % 4;
  return {
    g,
    gi,
    events,
    rng: randomFor(seedStr),
    seatStyles: [0, 1, 2, 3].map((s) => base[(s + rot) % 4]),
    records: [],
    waiters: null,
    waiterIdx: 0,
    decisions: 0,
    pending: null,
  };
}

function writeAll(fd, buf) {
  let off = 0;
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off, buf.length - off);
    } catch (e) {
      if (e.code === 'EAGAIN') continue;
      throw e;
    }
  }
}

function readExact(fd, len) {
  const buf = Buffer.allocUnsafe(len);
  let off = 0;
  while (off < len) {
    try {
      const n = fs.readSync(fd, buf, off, len - off, null);
      if (n === 0) throw Error('unexpected EOF from GPU server');
      off += n;
    } catch (e) {
      if (e.code === 'EAGAIN') continue;
      throw e;
    }
  }
  return buf;
}

function parseArgs() {
  const args = {};
  for (const a of process.argv.slice(2)) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) args[m[1]] = m[2];
  }
  return args;
}

function main() {
  const args = parseArgs();
  const outDir = args['out-dir'];
  const games = Number(args.games || 300);
  const slots = Math.max(1, Math.min(Number(args.slots || 64), games));
  const seed = String(args.seed || '1');
  const startIdx = Number(args.start || 0);
  if (!outDir) {
    console.error('missing --out-dir');
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });

  const outFd = 1;
  const inFd = 0;

  let nextGi = 0;
  let finished = 0;
  const envs = [];
  for (let i = 0; i < slots && nextGi < games; i++) {
    envs.push(createEnv(`p4-gpu-${seed}-g${startIdx + nextGi}`, startIdx + nextGi));
    nextGi++;
  }

  const featChunks = [];
  const maskChunks = [];
  const actList = [];
  const logpList = [];
  const retList = [];
  const dangerPtsChunks = [];
  const dangerCntChunks = [];
  let sumNet = 0, wins = 0, dealIns = 0, draws = 0, modelSeatsTotal = 0;
  const lineupCounts = { selfplay: 0, v2: 0, style: 0 };

  function finalizeEnv(env) {
    const g = env.g;
    checkRound(g);
    const res = g.lastRoundResult;
    const nonModel = env.seatStyles.filter((x) => x !== MODEL_KEY);
    if (nonModel.length === 0) lineupCounts.selfplay++;
    else if (nonModel.every((x) => x === 'v2')) lineupCounts.v2++;
    else lineupCounts.style++;
    const isWin = res.type === 'win';
    const isTsumo = !!(isWin && res.isTsumo);
    const winSeats = new Set(isWin && Array.isArray(res.winners) ? res.winners.map((w) => w.seat) : []);
    for (let s = 0; s < 4; s++) {
      if (env.seatStyles[s] !== MODEL_KEY) continue;
      modelSeatsTotal++;
      sumNet += res.deltas[s];
      if (!isWin) draws++;
      else if (winSeats.has(s)) wins++;
      else if (!isTsumo && res.loserSeat === s) dealIns++;
    }
    for (const rec of env.records) {
      featChunks.push(rec.feat);
      maskChunks.push(rec.mask);
      actList.push(rec.chosenId);
      logpList.push(rec.logp);
      retList.push(res.deltas[rec.seat] / 6.0);
      dangerPtsChunks.push(rec.dangerPts);
      dangerCntChunks.push(rec.dangerCnt);
    }
    finished++;
  }

  function advanceUntilNeedModel(env) {
    const g = env.g;
    while (true) {
      if (g.phase === 'ROUND_END') {
        finalizeEnv(env);
        return false; // finished
      }
      if (++env.decisions > 600) throw Error('stalled env ' + env.gi);
      let seat, waiter = null;
      if (g.phase === 'CALL_WAIT') {
        if (!env.waiters || env.waiterIdx >= env.waiters.length) {
          env.waiters = g.pendingCall.waiters.slice();
          env.waiterIdx = 0;
        }
        waiter = env.waiters[env.waiterIdx++];
        seat = waiter.seat;
      } else {
        env.waiters = null;
        env.waiterIdx = 0;
        seat = g.currentSeat;
      }
      const legal = candidates(g, seat, waiter);
      const style = env.seatStyles[seat];
      if (style === MODEL_KEY) {
        if (legal.length === 1) {
          applyAction(g, seat, waiter, legal[0]);
          continue;
        }
        const feat = encode(g, seat, { events: env.events, analyzeFn: analyzeFast });
        const mask = new Uint8Array(ACT_DIM);
        for (const a of legal) mask[canonicalId(a)] = 1;
        const danger = waiter ? { pts: new Float32Array(34), cnt: new Float32Array(34) } : computeDangerLabels(g, seat);
        env.pending = {
          seat, waiter, legal, feat: new Uint8Array(feat), mask,
          dangerPts: danger.pts, dangerCnt: danger.cnt,
        };
        return true; // waiting for GPU
      }
      const left = visible(g, seat);
      const action = choose(style, g, seat, waiter, env.rng, legal, left);
      applyAction(g, seat, waiter, action);
    }
  }

  const hdr = Buffer.allocUnsafe(4);
  while (envs.length > 0) {
    const waiting = [];
    for (let i = envs.length - 1; i >= 0; i--) {
      const env = envs[i];
      if (env.pending) {
        waiting.push(env);
      } else if (advanceUntilNeedModel(env)) {
        waiting.push(env);
      } else {
        if (nextGi < games) {
          envs[i] = createEnv(`p4-gpu-${seed}-g${startIdx + nextGi}`, startIdx + nextGi);
          nextGi++;
          i++; // re-process replacement
        } else {
          envs.splice(i, 1);
        }
      }
    }
    if (!waiting.length) continue;

    const B = waiting.length;
    const fBuf = Buffer.allocUnsafe(B * FEAT_LEN);
    const mBuf = Buffer.allocUnsafe(B * ACT_DIM);
    for (let i = 0; i < B; i++) {
      fBuf.set(waiting[i].pending.feat, i * FEAT_LEN);
      mBuf.set(waiting[i].pending.mask, i * ACT_DIM);
    }
    hdr.writeUInt32LE(B, 0);
    writeAll(outFd, hdr);
    writeAll(outFd, fBuf);
    writeAll(outFd, mBuf);

    const reply = readExact(inFd, B * 5); // B bytes chosenId + B*4 bytes float32 logp
    for (let i = 0; i < B; i++) {
      const chosenId = reply[i];
      const logp = reply.readFloatLE(B + i * 4);
      const env = waiting[i];
      const pend = env.pending;
      env.pending = null;
      const action = mapActionId(env.g, pend.seat, pend.legal, chosenId);
      env.records.push({
        seat: pend.seat, feat: pend.feat, mask: pend.mask, chosenId, logp,
        dangerPts: pend.dangerPts, dangerCnt: pend.dangerCnt,
      });
      applyAction(env.g, pend.seat, pend.waiter, action);
    }
  }

  // Send EOF sentinel (B = 0)
  hdr.writeUInt32LE(0, 0);
  writeAll(outFd, hdr);

  const N = actList.length;
  const feats = new Uint8Array(N * FEAT_LEN);
  const masks = new Uint8Array(N * ACT_DIM);
  const acts = new Uint8Array(N);
  const logps = new Float32Array(N);
  const rets = new Float32Array(N);
  const dangerPts = new Float32Array(N * 34);
  const dangerCnt = new Float32Array(N * 34);
  for (let i = 0; i < N; i++) {
    feats.set(featChunks[i], i * FEAT_LEN);
    masks.set(maskChunks[i], i * ACT_DIM);
    acts[i] = actList[i];
    logps[i] = logpList[i];
    rets[i] = retList[i];
    dangerPts.set(dangerPtsChunks[i], i * 34);
    dangerCnt.set(dangerCntChunks[i], i * 34);
  }
  fs.writeFileSync(path.join(outDir, 'feats.u8'), feats);
  fs.writeFileSync(path.join(outDir, 'masks.u8'), masks);
  fs.writeFileSync(path.join(outDir, 'actions.u8'), acts);
  fs.writeFileSync(path.join(outDir, 'old_logp.f32'), Buffer.from(logps.buffer));
  fs.writeFileSync(path.join(outDir, 'returns.f32'), Buffer.from(rets.buffer));
  fs.writeFileSync(path.join(outDir, 'danger_pts.f32'), Buffer.from(dangerPts.buffer));
  fs.writeFileSync(path.join(outDir, 'danger_cnt.f32'), Buffer.from(dangerCnt.buffer));
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify({
    games: finished,
    model_seats: modelSeatsTotal,
    samples: N,
    sum_net: sumNet,
    wins,
    deal_ins: dealIns,
    draws,
    lineup_counts: lineupCounts
  }));
}

main();
