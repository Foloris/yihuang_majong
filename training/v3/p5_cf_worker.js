/*
 * P5 反事实成对随机牌山 rollout worker（GPU 批量协议）。
 *
 * 输入 keys.jsonl 中指定 key 范围，每个 key 生成：
 *   pairs 个成对随机牌山 × 每个候选动作
 * 所有候选动作共享同一 (key, pair) 的剩余牌山洗牌顺序；对局后续所有座位使用
 * P4 final 的确定性 greedy policy 推进，结算真实规则 delta。
 *
 * stdout 二进制协议（每批）：
 *   写入 uint32 B + B×257×34 feat u8 + B×38 mask u8
 *   读入 B 字节 chosenId u8（greedy argmax）
 * EOF: 写入 uint32 B=0
 * 日志只走 stderr。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { candidates } = require('../policy');
const { checkRound } = require('../rl/check');
const { encode } = require('./encode');
const { analyzeFast } = require('./route_fast');
const C = require('./p5_common');

function parseArgs() {
  const o = {};
  for (const a of process.argv.slice(2)) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) o[m[1]] = m[2];
  }
  return o;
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

function main() {
  const args = parseArgs();
  const keysFile = path.resolve(args.keys || 'training/.runs/p5-ev/dataset/keys.jsonl');
  const featsFile = path.resolve(args.feats || 'training/.runs/p5-ev/dataset/keys_feats.u8');
  const outDir = path.resolve(args['out-dir']);
  const startKey = Number(args.start || 0);
  const endKey = Number(args.end || 1000000);
  const pairs = Number(args.pairs || 2);
  const slots = Math.max(1, Number(args.slots || 32));
  fs.mkdirSync(outDir, { recursive: true });

  const keys = fs.readFileSync(keysFile, 'utf8').trim().split('\n').filter(Boolean)
    .map((line) => JSON.parse(line));
  const keyByIndex = new Map();
  for (const k of keys) keyByIndex.set(k.keyIndex, k);
  const keyList = [];
  for (let idx = startKey; idx < endKey; idx++) if (keyByIndex.has(idx)) keyList.push(keyByIndex.get(idx));

  // 生成 job 描述：key-major，同一 (key,pair) 的候选动作相邻
  const jobDescs = [];
  for (const k of keyList) {
    for (let pair = 0; pair < pairs; pair++) {
      for (const candId of k.candidates) {
        jobDescs.push({ keyIndex: k.keyIndex, pair, candId });
      }
    }
  }

  const featFd = fs.openSync(featsFile, 'r');
  const featBuf = Buffer.allocUnsafe(C.FEAT_LEN);
  const verifiedKeys = new Set();
  const rows = [];
  let jobsDone = 0;
  let nextJob = 0;
  const active = [];
  let totalDecisions = 0;
  const t0 = Date.now();

  function verifyAndInit(desc) {
    const key = keyByIndex.get(desc.keyIndex);
    const r = C.replayToDecision(key.gameSeed, key.actionsPrefix, key.keyOrd);
    const { g, events, seat, waiter, legal } = r;
    if (seat !== key.seat || !!waiter !== !!key.waiterFlag) {
      throw Error(`key replay seat/waiter mismatch key=${key.keyIndex} got seat=${seat} waiter=${!!waiter}`);
    }
    // 同一 key 只校验一次：公开特征哈希 + 合法动作 mask 完全一致
    if (!verifiedKeys.has(key.keyIndex)) {
      const feat = encode(g, seat, { events, analyzeFn: analyzeFast });
      const fh = C.featureHash(feat);
      if (fh !== key.featHash) {
        throw Error(`key feature hash mismatch key=${key.keyIndex} stored=${key.featHash} replay=${fh}`);
      }
      const mask = new Uint8Array(C.ACT_DIM);
      for (const id of C.legalCanonicalIds(g, seat, waiter).ids) mask[id] = 1;
      for (let i = 0; i < C.ACT_DIM; i++) {
        if (mask[i] !== key.mask[i]) throw Error(`key mask mismatch key=${key.keyIndex} id=${i}`);
      }
      // 顺带确认显示存储特征真的与重放一致（抽查哈希已足够；额外读文件核对首尾 64 字节）
      fs.readSync(featFd, featBuf, 0, C.FEAT_LEN, key.keyIndex * C.FEAT_LEN);
      for (let i = 0; i < 64; i++) {
        if (featBuf[i] !== feat[i] || featBuf[C.FEAT_LEN - 1 - i] !== feat[C.FEAT_LEN - 1 - i]) {
          throw Error(`key stored feat file mismatch key=${key.keyIndex}`);
        }
      }
      verifiedKeys.add(key.keyIndex);
    }

    const ng = C.cloneGame(g);
    const pairEvents = events.map((e) => e.slice());
    C.attachEvents(ng, pairEvents);
    // 成对随机牌山：同一 (key, pair) 的所有候选动作共享相同洗牌顺序
    C.shuffleWallInPlace(ng.liveWall, key.keyIndex, desc.pair);
    // 根候选动作映射与执行
    const candAction = C.mapActionId(ng, seat, legal, desc.candId);
    let rootWaiter = null;
    if (waiter) {
      rootWaiter = ng.pendingCall && ng.pendingCall.waiters.find((w) => w.seat === seat);
      if (!rootWaiter) throw Error(`root waiter missing key=${key.keyIndex}`);
    }
    C.applyAction(ng, seat, rootWaiter, candAction);
    const job = {
      keyIndex: key.keyIndex, pair: desc.pair, candId: desc.candId,
      heroSeat: key.seat, g: ng, events: pairEvents,
      initialWaiters: null, pending: null, singleton: null, decisions: 0,
    };
    if (ng.phase === 'CALL_WAIT' && ng.pendingCall) {
      job.initialWaiters = ng.pendingCall.waiters.filter((w) => !ng.pendingCall.responses[w.seat]);
    }
    job.singleton = C.makeCursor(ng, job.initialWaiters);
    return job;
  }

  function finishJob(job) {
    try {
      checkRound(job.g);
    } catch (e) {
      throw Error(`checkRound failed key=${job.keyIndex} pair=${job.pair} cand=${job.candId}: ${e.message}`);
    }
    const res = job.g.lastRoundResult;
    if (!res || !Array.isArray(res.deltas)) throw Error('missing round result');
    if (res.deltas.reduce((a, b) => a + b, 0) !== 0) throw Error('nonzero sum');
    rows.push({
      key: job.keyIndex, pair: job.pair, cand: job.candId, heroSeat: job.heroSeat,
      delta: res.deltas[job.heroSeat], draw: res.type !== 'win',
      decisions: job.decisions,
    });
    jobsDone++;
    if (rows.length > 2000) {
      fs.appendFileSync(path.join(outDir, 'rows.jsonl'),
        rows.splice(0).map((r) => JSON.stringify(r)).join('\n') + '\n');
    }
  }

  function advanceJob(job) {
    const g = job.g;
    while (true) {
      if (g.phase === 'ROUND_END') { finishJob(job); return false; }
      if (++job.decisions > 700) throw Error(`job stalled key=${job.keyIndex} pair=${job.pair}`);
      const d = job.singleton();
      if (!d) { finishJob(job); return false; }
      const legal = candidates(g, d.seat, d.waiter);
      if (legal.length === 1) {
        C.applyAction(g, d.seat, d.waiter, legal[0]);
        continue;
      }
      const { ids } = C.legalCanonicalIds(g, d.seat, d.waiter);
      const mask = new Uint8Array(C.ACT_DIM);
      for (const id of ids) mask[id] = 1;
      const feat = new Uint8Array(encode(g, d.seat, { events: job.events, analyzeFn: analyzeFast }));
      job.pending = { seat: d.seat, waiter: d.waiter, legal, mask, feat };
      totalDecisions++;
      return true;
    }
  }

  function fillSlots() {
    while (active.length < slots && nextJob < jobDescs.length) {
      const job = verifyAndInit(jobDescs[nextJob++]);
      if (advanceJob(job)) active.push(job);
    }
  }

  const hdr = Buffer.allocUnsafe(4);
  fillSlots();
  let lastLog = Date.now();
  while (active.length > 0) {
    const waiting = active.filter((j) => j.pending);
    if (!waiting.length) { fillSlots(); continue; }
    const B = waiting.length;
    const fBuf = Buffer.allocUnsafe(B * C.FEAT_LEN);
    const mBuf = Buffer.allocUnsafe(B * C.ACT_DIM);
    for (let i = 0; i < B; i++) {
      fBuf.set(waiting[i].pending.feat, i * C.FEAT_LEN);
      mBuf.set(waiting[i].pending.mask, i * C.ACT_DIM);
    }
    hdr.writeUInt32LE(B, 0);
    writeAll(1, hdr); writeAll(1, fBuf); writeAll(1, mBuf);
    const reply = readExact(0, B);
    for (let i = 0; i < B; i++) {
      const job = waiting[i];
      const pend = job.pending;
      const chosenId = reply[i];
      const action = C.mapActionId(job.g, pend.seat, pend.legal, chosenId);
      C.applyAction(job.g, pend.seat, pend.waiter, action);
      job.pending = null;
    }
    // 已完成的 job 移出，补新 job
    for (let i = active.length - 1; i >= 0; i--) {
      const job = active[i];
      if (!job.pending) {
        const still = advanceJob(job);
        if (!still) active.splice(i, 1);
      }
    }
    fillSlots();
    if (Date.now() - lastLog > 10000) {
      lastLog = Date.now();
      console.error(`[p5-cf w${process.env.P5_WORKER_ID || '?'}] jobs=${jobsDone}/${jobDescs.length} ` +
        `active=${active.length} decisions=${totalDecisions} elapsed=${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
  }
  hdr.writeUInt32LE(0, 0);
  writeAll(1, hdr);
  if (rows.length) {
    fs.appendFileSync(path.join(outDir, 'rows.jsonl'),
      rows.splice(0).map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  fs.closeSync(featFd);
  const meta = {
    keys: keyList.length, jobs: jobDescs.length, jobs_done: jobsDone,
    pairs, slots, decisions: totalDecisions, seconds: (Date.now() - t0) / 1000,
    out_dir: outDir,
  };
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2));
}

try {
  main();
} catch (e) {
  console.error(e && e.stack ? e.stack : String(e));
  process.exit(1);
}
