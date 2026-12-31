'use strict';
/*
 * P3 路线特征预计算：仅生成 encode.js 中耗时最大的 D_ROUTE 35 通道
 * （35×34=1190 字节/样本，约 5.5GB），其余 222 通道由 feature_builder.py
 * 在 DataLoader 中从 packed 紧凑字段实时构建。
 *
 * 对局流程与 P2 collect.js 完全一致（确定性重放），每个决策点调用
 * encode.encodeRoutePlanes(g, seat, {analyzeFn: analyzeFast})；
 * analyzeFast 与 routes.analyze 已做逐字段一致性校验。
 *
 * 输出（按 packed 全局样本顺序）：
 *   DIR/route.u8       (samples, 35, 34) uint8 原始字节
 *   DIR/manifest.json
 *
 * 用法：
 *   node training/v3/features.js --out=DIR --offsets=FILE [--workers=24]
 *        [--games=0:100000] [--seed=20261227]
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { simulate } = require('../sim');
const { candidates } = require('../policy');
const { randomFor } = require('../rl/check');
const { visible, choose } = require('./pool');
const { baseTableForWall, DEFAULT_SEED } = require('./collect');
const { encodeRoutePlanes, D_ROUTE_COUNT, WIDTH, ROUTES } = require('./encode');
const { analyzeFast } = require('./route_fast');

const ROW_BYTES = D_ROUTE_COUNT * WIDTH; // 35 * 34 = 1190
const FLUSH_ROWS = 1024; // ~1.2 MB 顺序缓冲

function gameRoutes(gameId, opts, onRow) {
  const seed = opts.seed == null ? DEFAULT_SEED : (opts.seed >>> 0);
  const wallId = Math.floor(gameId / 4);
  const rotation = gameId % 4;
  const wallSeed = `v3-p2-${seed}-w${wallId}`;
  const baseTable = baseTableForWall(seed, wallId);
  const table = baseTable.map((_, k) => baseTable[(k + rotation) % 4]);
  const rng = randomFor((Math.imul(seed, 100003) + wallId * 4 + rotation) >>> 0);
  simulate(wallSeed, null, -1, null, (g, seat, waiter) => {
    const left = visible(g, seat);
    const legal = candidates(g, seat, waiter);
    const action = choose(table[seat], g, seat, waiter, rng, legal, left);
    if (!action || typeof action.type !== 'string') throw Error('invalid action game ' + gameId);
    onRow(encodeRoutePlanes(g, seat, { analyzeFn: analyzeFast }));
    return action;
  });
}

function runWorker() {
  const { startGame, endGame, seed, offsetsFile, partFile, reportEvery } = workerData;
  const raw = fs.readFileSync(offsetsFile);
  const offsets = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  if (offsets.length < endGame + 1) throw Error('offsets file too short');
  const fd = fs.openSync(partFile, 'w');
  const buf = Buffer.allocUnsafe(FLUSH_ROWS * ROW_BYTES);
  let bufRows = 0;
  let written = 0;
  let doneGames = 0;
  const t0 = Date.now();

  const flush = () => {
    if (!bufRows) return;
    fs.writeSync(fd, buf, 0, bufRows * ROW_BYTES);
    written += bufRows;
    bufRows = 0;
  };

  try {
    for (let gid = startGame; gid < endGame; gid++) {
      let rows = 0;
      gameRoutes(gid, { seed }, (feat) => {
        if (feat.length !== ROW_BYTES) throw Error('bad route feature length');
        if (bufRows === FLUSH_ROWS) flush();
        buf.set(feat, bufRows * ROW_BYTES);
        bufRows++;
        rows++;
      });
      const expect = offsets[gid + 1] - offsets[gid];
      if (rows !== expect) {
        throw Error(`sample count mismatch game ${gid}: got ${rows} expected ${expect}`);
      }
      doneGames++;
      if (reportEvery && doneGames % reportEvery === 0) {
        parentPort.postMessage({ progress: true, n: reportEvery });
      }
    }
    flush();
    fs.closeSync(fd);
    parentPort.postMessage({ ok: true, games: doneGames, samples: written, seconds: (Date.now() - t0) / 1000 });
  } catch (err) {
    try { flush(); } catch (_) {}
    try { fs.closeSync(fd); } catch (_) {}
    parentPort.postMessage({ error: err && err.stack ? err.stack : String(err) });
  }
}

function parseArgs(argv) {
  const opts = {
    out: null, offsets: null, workers: Math.max(1, Math.min(24, os.cpus().length - 4)),
    start: 0, end: null, seed: DEFAULT_SEED
  };
  for (const a of argv) {
    if (a.startsWith('--out=')) opts.out = a.slice(6);
    else if (a.startsWith('--offsets=')) opts.offsets = a.slice(10);
    else if (a.startsWith('--workers=')) opts.workers = Number(a.slice(10));
    else if (a.startsWith('--games=')) {
      const m = /^(\d+):(\d+)$/.exec(a.slice(8));
      if (!m) throw Error('bad --games');
      opts.start = Number(m[1]); opts.end = Number(m[2]);
    } else if (a.startsWith('--seed=')) opts.seed = Number(a.slice(7)) >>> 0;
    else throw Error('unknown arg ' + a);
  }
  if (!opts.out || !opts.offsets) throw Error('需要 --out 与 --offsets');
  return opts;
}

async function concatParts(parts, outFile) {
  const fd = fs.openSync(outFile, 'w');
  const CHUNK = 64 * 1024 * 1024;
  const buf = Buffer.allocUnsafe(CHUNK);
  let total = 0;
  for (const p of parts) {
    const fdIn = fs.openSync(p, 'r');
    try {
      for (;;) {
        const n = fs.readSync(fdIn, buf, 0, CHUNK, null);
        if (n <= 0) break;
        fs.writeSync(fd, buf, 0, n);
        total += n;
      }
    } finally {
      fs.closeSync(fdIn);
    }
  }
  fs.closeSync(fd);
  return total;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.start !== 0) throw Error('全局样本对齐要求 --games=0:N');
  const outDir = path.resolve(opts.out);
  fs.mkdirSync(outDir, { recursive: true });
  const offsetsRaw = fs.readFileSync(path.resolve(opts.offsets));
  const offsets = new Uint32Array(offsetsRaw.buffer, offsetsRaw.byteOffset, offsetsRaw.byteLength / 4);
  const totalGames = offsets.length - 1;
  const end = opts.end == null ? totalGames : opts.end;
  if (!(end > 0 && end <= totalGames)) throw Error('bad game range');
  const totalSamples = Number(offsets[end]);
  console.log(`route features: games 0..${end - 1} samples=${totalSamples} bytes=${(totalSamples * ROW_BYTES / 1e9).toFixed(2)}GB workers=${opts.workers}`);

  const nWorkers = Math.max(1, Math.min(opts.workers, end));
  const jobs = [];
  for (let j = 0; j < nWorkers; j++) {
    const a = Math.floor(j * end / nWorkers);
    const b = Math.floor((j + 1) * end / nWorkers);
    if (b > a) jobs.push({ startGame: a, endGame: b, partFile: path.join(outDir, `part_${j}.u8`) });
  }
  const t0 = Date.now();
  let gamesDone = 0;
  let lastPrint = 0;
  let workerSamples = 0;
  const results = await Promise.all(jobs.map((job) => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {
      workerData: {
        startGame: job.startGame, endGame: job.endGame, seed: opts.seed,
        offsetsFile: path.resolve(opts.offsets), partFile: job.partFile, reportEvery: 25
      }
    });
    let settled = false;
    worker.on('message', (m) => {
      if (m && m.progress) {
        gamesDone += m.n || 1;
        const now = Date.now();
        if (now - lastPrint > 10000) {
          lastPrint = now;
          console.log(`progress games=${gamesDone}/${end} elapsed=${((now - t0) / 1000).toFixed(0)}s`);
        }
        return;
      }
      if (settled) return;
      settled = true;
      if (m && m.ok) { workerSamples += m.samples; resolve(m); }
      else reject(Error(m && m.error ? m.error : 'worker failed'));
    });
    worker.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    worker.on('exit', (code) => {
      if (settled) return;
      settled = true;
      reject(Error('worker exited without result code ' + code));
    });
  })));
  const expectedBytes = totalSamples * ROW_BYTES;
  if (workerSamples !== totalSamples) {
    throw Error(`worker sample total ${workerSamples} != expected ${totalSamples}`);
  }
  const outFile = path.join(outDir, 'route.u8');
  const mergedBytes = await concatParts(jobs.map((j) => j.partFile), outFile);
  if (mergedBytes !== expectedBytes) {
    throw Error(`merged bytes ${mergedBytes} != expected ${expectedBytes}`);
  }
  for (const j of jobs) fs.unlinkSync(j.partFile);
  const manifest = {
    version: 'p3-routes-v1',
    encoder: 'training/v3/encode.js#encodeRoutePlanes + route_fast.analyzeFast',
    section: 'D_ROUTE',
    channels: D_ROUTE_COUNT,
    width: WIDTH,
    dtype: 'uint8',
    row_bytes: ROW_BYTES,
    file: 'route.u8',
    order: 'packed global sample order; channels are encode.js D_ROUTE local 0..34',
    routes: ROUTES,
    games: [0, end],
    samples: totalSamples,
    seed: opts.seed,
    wall_seed_format: `v3-p2-${opts.seed}-w{wallId}`,
    offsets_file: path.basename(path.resolve(opts.offsets)),
    seconds: (Date.now() - t0) / 1000
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`route features done: samples=${totalSamples} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s -> ${outFile}`);
}

if (!isMainThread && workerData && workerData.startGame != null) {
  runWorker();
} else if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = { gameRoutes, ROW_BYTES };
