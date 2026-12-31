/*
 * P5 关键局面抽取（P4 自博弈，仅公开可见特征）。
 *
 * 运行：
 *   node training/v3/p5_extract.js --model=training/.runs/p4-ppo-v1/export/g300000 \
 *     --games=800 --workers=12 --seed=20261510 --out=training/.runs/p5-ev/dataset
 *
 * 产物（可复现输入，不训练/不修改模型）：
 *   keys.jsonl       每行一个关键局面元数据（含 base game seed、此前非强制动作序列、候选项）
 *   keys_feats.u8    N × 257 × 34 uint8 公开可见特征（严格来自 encode.js）
 *   keys_masks.u8    N × 38 uint8 合法动作掩码
 *   dataset_summary.json
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { candidates } = require('../policy');
const { checkRound, randomFor } = require('../rl/check');
const { visible } = require('./pool');
const { encode } = require('./encode');
const { distance } = require('./routes');
const { analyzeFast } = require('./route_fast');
const { JSModel } = require('./model_js');
const C = require('./p5_common');

const CATEGORY_CAPS = {
  pon: 220, win_skip: 120, route: 320, danger: 320, uncertain: 160, generic: 160,
};
const CATEGORY_ORDER = ['pon', 'win_skip', 'route', 'danger', 'uncertain', 'generic'];
const MAX_KEYS_PER_WORKER = 1400;

function tileName(id) {
  const names = [];
  for (const suit of ['万', '筒', '条']) for (let n = 1; n <= 9; n++) names.push(`${n}${suit}`);
  for (const h of ['东', '南', '西', '北', '中', '发', '白']) names.push(h);
  return names[id] || `#${id}`;
}

function topLogitIds(logits, ids, limit) {
  return ids.slice().sort((a, b) => logits[b] - logits[a]).slice(0, limit);
}

function safeDiscardExtra(g, seat, legal, already) {
  // 纯公开信息的安全替代：优先选择已被所有对手舍过的牌（现物），再按公开可见枚数。
  const oppSeen = [new Set(), new Set(), new Set(), new Set()];
  for (let s = 0; s < 4; s++) {
    if (s === seat) continue;
    for (const d of g.players[s].discards) oppSeen[s].add(d.tile.id);
  }
  const left = visible(g, seat);
  let best = null;
  let bestScore = -Infinity;
  for (const a of legal) {
    if (a.type !== 'discard' || already.has(a.tileId)) continue;
    let genbutsu = 0;
    for (let s = 0; s < 4; s++) if (s !== seat && oppSeen[s].has(a.tileId)) genbutsu++;
    const score = genbutsu * 100 + (4 - left[a.tileId]) * 3;
    if (score > bestScore) { bestScore = score; best = a.tileId; }
  }
  return best;
}

function computeFlags(g, seat, waiter, legal, p, logits, ids) {
  const categories = [];
  let candidatesIds = [];
  const isCall = !!waiter;
  if (isCall) {
    const idSet = new Set(ids);
    if (waiter.canPon) categories.push('pon');
    if (waiter.canRon) categories.push('win_skip');
    const cand = [];
    if (waiter.canRon && idSet.has(36)) cand.push(36);
    if (waiter.canPon && idSet.has(34)) cand.push(34);
    if (waiter.canDaiminkan && idSet.has(35) && cand.length < 3) cand.push(35);
    if (idSet.has(37)) cand.push(37);
    if (cand.length < 2) for (const id of topLogitIds(logits, ids, 4)) if (!cand.includes(id)) cand.push(id);
    candidatesIds = cand.slice(0, 4);
    if (!categories.length) categories.push('generic');
    return { categories, candidatesIds };
  }

  // TURN 决策：优先捕捉出牌/路线转换/高危攻防/不确定
  const discardIds = [];
  const seen = new Set();
  for (const a of legal) {
    if (a.type === 'discard' && !seen.has(a.tileId)) { seen.add(a.tileId); discardIds.push(a.tileId); }
  }
  for (const id of topLogitIds(logits, ids, 4)) {
    if (!candidatesIds.includes(id) && (id < 34 || id >= 34)) candidatesIds.push(id);
    if (candidatesIds.length >= 2) break;
  }
  if (discardIds.length) {
    const pHand = g.players[seat];
    if (pHand.hand.length % 3 === 2) {
      const counts = new Int8Array(34);
      for (const t of pHand.hand) counts[t.id]++;
      let std = 99;
      let lan = 99;
      try {
        std = distance('standard', counts, pHand.melds);
        lan = distance('lan', counts, pHand.melds);
      } catch (_) { /* ignore */ }
      // 平胡/十三烂转换候选：门清且平胡 0~3 向听、十三烂仍有 5 向听内转换潜力
      if (pHand.melds.length === 0 && std <= 3 && lan <= 5) {
        categories.push('route');
      }
    }
    let oppMelds2 = false;
    let anyOppMeld = false;
    for (let s = 0; s < 4; s++) {
      if (s === seat) continue;
      if (g.players[s].melds.length >= 2) oppMelds2 = true;
      if (g.players[s].melds.length >= 1) anyOppMeld = true;
    }
    if (oppMelds2 || (anyOppMeld && g.totalDiscards >= 20)) categories.push('danger');

    // 该项是出牌决策：候选取 policy logits 最高 3 个不同牌种；高危时补一个公开最安全牌
    const topDisc = topLogitIds(logits, discardIds, 3);
    candidatesIds = topDisc.slice();
    if (categories.includes('danger')) {
      const safeId = safeDiscardExtra(g, seat, legal, new Set(candidatesIds));
      if (safeId !== null) candidatesIds.push(safeId);
    }
    // 若有自摸/杠等非出牌候选，也保留 policy 最高非出牌候选（最多总 4 个）
    const nonDisc = topLogitIds(logits, ids.filter((id) => !discardIds.includes(id)), 1);
    for (const id of nonDisc) if (!candidatesIds.includes(id) && candidatesIds.length < 4) candidatesIds.push(id);
    // 不确定：合法动作 policy 概率 top1-top2 gap 小
    let mx = -Infinity;
    for (const id of ids) if (logits[id] > mx) mx = logits[id];
    let sum = 0;
    const probs = [];
    for (const id of ids) { const v = Math.exp(logits[id] - mx); probs.push(v); sum += v; }
    probs.sort((a, b) => b - a);
    const gap = probs.length >= 2 ? (probs[0] - probs[1]) / Math.max(1e-9, sum) : 1;
    if (gap < 0.12) categories.push('uncertain');
    categories.push('generic');
    // 去重
    candidatesIds = [...new Set(candidatesIds)];
    if (candidatesIds.length < 2) {
      for (const id of ids) if (!candidatesIds.includes(id)) candidatesIds.push(id);
      if (candidatesIds.length > 1) candidatesIds = candidatesIds.slice(0, 2);
    }
  } else {
    // 仅 tsumo/kan 等非出牌 TURN 决策
    candidatesIds = topLogitIds(logits, ids, 3);
    if (ids.includes(36)) categories.push('win_skip');
    categories.push('generic');
  }
  if (!categories.length) categories.push('generic');
  candidatesIds = candidatesIds.filter((id) => ids.includes(id));
  return { categories, candidatesIds };
}

function runWorker() {
  const { workerId, startGame, endGame, seed, modelDir, outDir, temp } = workerData;
  const model = new JSModel(modelDir);
  fs.mkdirSync(outDir, { recursive: true });
  const keys = [];
  const featBufs = [];
  const counts = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, 0]));
  const categoryFlags = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, 0]));
  let totalDecisions = 0;
  let gamesDone = 0;
  const t0 = Date.now();

  try {
    for (let gi = startGame; gi < endGame; gi++) {
      if (keys.length >= MAX_KEYS_PER_WORKER) break;
      const gameSeed = `p5-ev-${seed}-w${workerId}-g${gi}`;
      const rng = randomFor(`p5-ev-rng-${seed}-w${workerId}-g${gi}`);
      const { g, events } = C.createGame(gameSeed);
      const next = C.makeCursor(g);
      const actionsLog = [];
      let guard = 0;
      while (true) {
        if (++guard > 900) throw Error('stalled game ' + gameSeed);
        const d = next();
        if (!d) break;
        const legal = candidates(g, d.seat, d.waiter);
        if (legal.length === 1) {
          C.applyAction(g, d.seat, d.waiter, legal[0]);
          continue;
        }
        totalDecisions++;
        const ids = [];
        const seen = new Set();
        for (const a of legal) {
          const id = C.canonicalId(a);
          if (!seen.has(id)) { seen.add(id); ids.push(id); }
        }
        const feat = encode(g, d.seat, { events, analyzeFn: analyzeFast });
        const logits = model.policyLogits(feat);
        const p = g.players[d.seat];
        const { categories, candidatesIds } = computeFlags(g, d.seat, d.waiter, legal, p, logits, ids);
        for (const c of categories) if (categoryFlags[c] !== undefined) categoryFlags[c]++;
        const bucket = categories.find((c) => counts[c] !== undefined && counts[c] < CATEGORY_CAPS[c]);
        if (bucket && keys.length < MAX_KEYS_PER_WORKER && candidatesIds.length >= 2) {
          const mask = new Uint8Array(C.ACT_DIM);
          for (const id of ids) mask[id] = 1;
          const fcopy = new Uint8Array(feat);
          const keyIdx = keys.length;
          keys.push({
            worker: workerId,
            localIdx: keyIdx,
            gameSeed,
            gameKey: `w${workerId}-g${gi}`,
            keyOrd: actionsLog.length,
            seat: d.seat,
            waiterFlag: !!d.waiter,
            bucket,
            categories,
            candidates: candidatesIds,
            actionsPrefix: actionsLog.slice(),
            mask: Array.from(mask),
            featHash: C.featureHash(fcopy),
          });
          featBufs.push(Buffer.from(fcopy.buffer));
          counts[bucket]++;
        }
        const chosenId = C.softmaxSample(logits, ids, temp, rng);
        const action = C.mapActionId(g, d.seat, legal, chosenId);
        C.applyAction(g, d.seat, d.waiter, action);
        actionsLog.push(chosenId);
      }
      checkRound(g);
      const res = g.lastRoundResult;
      if (!res || res.deltas.reduce((a, b) => a + b, 0) !== 0) throw Error('bad round result ' + gameSeed);
      gamesDone++;
    }

    const featPath = path.join(outDir, `w${workerId}_feats.u8`);
    fs.writeFileSync(featPath, Buffer.concat(featBufs));
    const meta = {
      worker: workerId, games: gamesDone, start_game: startGame, end_game: endGame,
      decisions: totalDecisions, keys: keys.length, counts, category_flags: categoryFlags,
      temp, seconds: (Date.now() - t0) / 1000,
    };
    fs.writeFileSync(path.join(outDir, `w${workerId}_meta.json`), JSON.stringify(meta));
    fs.writeFileSync(path.join(outDir, `w${workerId}_keys.jsonl`),
      keys.map((k) => JSON.stringify(k)).join('\n') + (keys.length ? '\n' : ''));
    parentPort.postMessage({ ok: true, worker: workerId, meta });
  } catch (err) {
    parentPort.postMessage({ error: err && err.stack ? err.stack : String(err) });
  }
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

async function main() {
  const args = {};
  for (const a of process.argv.slice(2)) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) args[m[1]] = m[2];
  }
  const modelDir = path.resolve(args.model || 'training/.runs/p4-ppo-v1/export/g300000');
  const games = Number(args.games || 800);
  const workers = Math.max(1, Math.min(Number(args.workers || 12), games));
  const seed = Number(args.seed || 20261510);
  const target = Number(args.target || 10000);
  const temp = Number(args.temp || 1.0);
  const outDir = path.resolve(args.out || 'training/.runs/p5-ev/dataset');
  fs.mkdirSync(outDir, { recursive: true });
  const scratch = path.join(outDir, 'shards');
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });

  const jobs = [];
  for (let w = 0; w < workers; w++) {
    const a = Math.floor(w * games / workers);
    const b = Math.floor((w + 1) * games / workers);
    if (b > a) jobs.push({ workerId: w, startGame: a, endGame: b });
  }
  const t0 = Date.now();
  let doneWorkers = 0;
  const metas = [];
  await Promise.all(jobs.map((job) => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {
      workerData: { ...job, seed, modelDir, outDir: scratch, temp },
    });
    worker.on('message', (msg) => {
      if (msg && msg.ok) {
        doneWorkers++;
        metas.push(msg.meta);
        console.log(`extract worker ${msg.worker} done games=${msg.meta.games} keys=${msg.meta.keys} ` +
          `decisions=${msg.meta.decisions} elapsed=${((Date.now() - t0) / 1000).toFixed(0)}s`);
        resolve();
      } else if (msg && msg.error) {
        reject(new Error(msg.error));
      }
    });
    worker.on('error', reject);
  })));

  // 合并各 worker shard，按类别配额随机抽取（确定性 seed）
  const rng = C.mulberry32((seed ^ 0xA5A5A5A5) >>> 0);
  const allKeys = [];
  for (const job of jobs) {
    const w = job.workerId;
    const meta = JSON.parse(fs.readFileSync(path.join(scratch, `w${w}_meta.json`), 'utf8'));
    const lines = fs.readFileSync(path.join(scratch, `w${w}_keys.jsonl`), 'utf8').trim().split('\n').filter(Boolean);
    const featPath = path.join(scratch, `w${w}_feats.u8`);
    for (let i = 0; i < lines.length; i++) {
      const k = JSON.parse(lines[i]);
      k._shard = w;
      k._idx = i;
      k._featPath = featPath;
      allKeys.push(k);
    }
  }
  shuffleInPlace(allKeys, rng);
  const quotas = { pon: 1500, win_skip: 700, route: 3000, danger: 2800, uncertain: 1000 };
  const selected = [];
  const chosenSet = new Set();
  const selectedByFlag = {};
  for (const cat of ['pon', 'win_skip', 'route', 'danger', 'uncertain']) {
    let n = 0;
    for (const k of allKeys) {
      if (selected.length >= target) break;
      if (n >= quotas[cat]) break;
      if (chosenSet.has(k)) continue;
      if (!k.categories.includes(cat)) continue;
      selected.push(k); chosenSet.add(k); n++; selectedByFlag[cat] = (selectedByFlag[cat] || 0) + 1;
    }
  }
  for (const k of allKeys) {
    if (selected.length >= target) break;
    if (!chosenSet.has(k)) { selected.push(k); chosenSet.add(k); selectedByFlag.fallback = (selectedByFlag.fallback || 0) + 1; }
  }
  // 保持随机顺序但固定
  const N = selected.length;
  const feats = Buffer.allocUnsafe(N * C.FEAT_LEN);
  const masks = Buffer.allocUnsafe(N * C.ACT_DIM);
  const outLines = [];
  const shardFeatCache = new Map();
  for (let i = 0; i < N; i++) {
    const k = selected[i];
    let fb = shardFeatCache.get(k._shard);
    if (!fb) {
      fb = fs.readFileSync(k._featPath);
      shardFeatCache.set(k._shard, fb);
    }
    const off = k._idx * C.FEAT_LEN;
    fb.copy(feats, i * C.FEAT_LEN, off, off + C.FEAT_LEN);
    masks.set(Uint8Array.from(k.mask), i * C.ACT_DIM);
    const out = {
      keyIndex: i,
      gameSeed: k.gameSeed,
      gameKey: k.gameKey,
      keyOrd: k.keyOrd,
      seat: k.seat,
      waiterFlag: k.waiterFlag,
      bucket: k.bucket,
      categories: k.categories,
      candidates: k.candidates,
      actionsPrefix: k.actionsPrefix,
      featHash: k.featHash,
      mask: k.mask,
    };
    outLines.push(JSON.stringify(out));
  }
  fs.writeFileSync(path.join(outDir, 'keys_feats.u8'), feats);
  fs.writeFileSync(path.join(outDir, 'keys_masks.u8'), masks);
  fs.writeFileSync(path.join(outDir, 'keys.jsonl'), outLines.join('\n') + (N ? '\n' : ''));
  const flagCounts = (cat) => selected.filter((k) => k.categories.includes(cat)).length;
  const summary = {
    created_at: new Date().toISOString(),
    model: modelDir, seed, games, workers, temp, target, selected: N,
    pool_keys: allKeys.length,
    seconds: (Date.now() - t0) / 1000,
    worker_metas: metas,
    selected_by_flag: {
      pon: flagCounts('pon'), win_skip: flagCounts('win_skip'), route: flagCounts('route'),
      danger: flagCounts('danger'), uncertain: flagCounts('uncertain'), generic: flagCounts('generic'),
    },
    selected_by_bucket: selected.reduce((o, k) => { o[k.bucket] = (o[k.bucket] || 0) + 1; return o; }, {}),
    selected_games: new Set(selected.map((k) => k.gameKey)).size,
    actions_by_key_avg: selected.reduce((s, k) => s + k.actionsPrefix.length, 0) / Math.max(1, N),
  };
  fs.writeFileSync(path.join(outDir, 'dataset_summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  // 保留 shards 以便复核，但记录路径；不删除原始抽取。
  fs.writeFileSync(path.join(outDir, '.shards_path.txt'), scratch + '\n');
}

if (isMainThread) {
  main().catch((e) => { console.error(e); process.exit(1); });
} else {
  runWorker();
}
