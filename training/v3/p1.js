'use strict';
const os = require('node:os');
const { simulate } = require('../sim');
const { candidates } = require('../policy');
const { randomFor, checkRound } = require('../rl/check');
const { styles, visible, choose } = require('./pool');

// 5000 组牌山 × 4 席轮换。11 种风格用差集覆盖模 11 的 4 席组合，
// 保证任意两种风格都能在牌桌上相遇，同时每风格获得近似相同样本量。
const SEAT_OFFSETS = [0, 1, 4, 6];
const DEFAULT_WALLS = 5000;
const DEFAULT_SEED = 20261227;

function tableForWall(wallId) {
  const n = styles.length;
  if (n === 11) {
    const base = wallId % n;
    return SEAT_OFFSETS.map((off) => styles[(base + off) % n]);
  }
  const base = wallId % n;
  return [0, 1, 2, 3].map((k) => styles[(base + k) % n]);
}

function emptyWallRow(style) {
  return {
    style,
    games: 0,
    net: 0,
    wins: 0,
    tsumo: 0,
    dealIns: 0,
    winTurnSum: 0,
    winTurnCount: 0,
    lan: 0,
    stars: 0,
    pairs: 0,
    toitoi: 0,
    pure: 0,
    melds: 0,
    kanNet: 0
  };
}

function classifyWin(result) {
  const name = result && result.name ? result.name : '';
  const tags = result && Array.isArray(result.tags) ? result.tags.map((t) => t.name).join('|') : '';
  const text = name + '|' + tags;
  return {
    lan: /十三烂/.test(text),
    stars: /七星/.test(text),
    pairs: /七对|豪七/.test(text),
    toitoi: /对对/.test(text) || /大碰碰/.test(name),
    pure: /清一色/.test(text)
  };
}

function runWall(wallId, seed) {
  const base = tableForWall(wallId);
  const rows = new Map();
  for (const style of base) rows.set(style, emptyWallRow(style));

  for (let rotation = 0; rotation < 4; rotation++) {
    const seatStyles = base.map((_, k) => base[(k + rotation) % 4]);
    const rng = randomFor((Math.imul(seed, 100003) + wallId * 4 + rotation) >>> 0);
    const wallSeed = `p1-${seed}-w${wallId}`;

    simulate(wallSeed, null, -1, null, (g, seat, waiter) => {
      const legal = candidates(g, seat, waiter);
      const left = visible(g, seat);
      const action = choose(seatStyles[seat], g, seat, waiter, rng, legal, left);
      if (!action || typeof action.type !== 'string') throw Error('invalid action');
      return action;
    }, (g) => {
      checkRound(g);
      const res = g.lastRoundResult;
      if (res.deltas.reduce((a, b) => a + b, 0) !== 0) throw Error('nonzero sum');
      const turn = Math.floor(g.totalDiscards / 4) + 1;
      const kanBySeat = res.kanLogs || [];

      for (let seat = 0; seat < 4; seat++) {
        const style = seatStyles[seat];
        const row = rows.get(style);
        const p = g.players[seat];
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
          const cls = classifyWin(winEntry.result);
          if (cls.lan) row.lan++;
          if (cls.stars) row.stars++;
          if (cls.pairs) row.pairs++;
          if (cls.toitoi) row.toitoi++;
          if (cls.pure) row.pure++;
        }
        if (res.type === 'win' && !res.isTsumo && res.loserSeat === seat) {
          row.dealIns++;
        }
        if (p.melds.some((m) => m.open)) row.melds++;
        for (const log of kanBySeat) {
          if (/杠/.test(log.label)) row.kanNet += log.deltas[seat];
        }
      }
    });
  }
  return { wallId, rows: base.map((style) => rows.get(style)) };
}

function emptyAcc(style) {
  return {
    style,
    games: 0,
    net: 0,
    wins: 0,
    tsumo: 0,
    dealIns: 0,
    winTurnSum: 0,
    winTurnCount: 0,
    lan: 0,
    stars: 0,
    pairs: 0,
    toitoi: 0,
    pure: 0,
    melds: 0,
    kanNet: 0,
    wallNets: []
  };
}

function aggregate(wallResults) {
  const acc = new Map();
  for (const style of styles) acc.set(style, emptyAcc(style));
  const sorted = wallResults.slice().sort((a, b) => a.wallId - b.wallId);
  for (const wall of sorted) {
    for (const row of wall.rows) {
      const a = acc.get(row.style);
      if (!a) throw Error('unknown style ' + row.style);
      if (row.games !== 4) throw Error('wall style games != 4: ' + row.games);
      a.games += row.games;
      a.net += row.net;
      a.wins += row.wins;
      a.tsumo += row.tsumo;
      a.dealIns += row.dealIns;
      a.winTurnSum += row.winTurnSum;
      a.winTurnCount += row.winTurnCount;
      a.lan += row.lan;
      a.stars += row.stars;
      a.pairs += row.pairs;
      a.toitoi += row.toitoi;
      a.pure += row.pure;
      a.melds += row.melds;
      a.kanNet += row.kanNet;
      a.wallNets.push(row.net / row.games);
    }
  }

  const report = {};
  for (const style of styles) {
    const a = acc.get(style);
    const games = a.games;
    const netPerGame = a.net / games;
    const k = a.wallNets.length;
    let ci = 0;
    if (k > 1) {
      let sumSq = 0;
      for (const x of a.wallNets) {
        const d = x - netPerGame;
        sumSq += d * d;
      }
      const variance = sumSq / (k - 1);
      ci = 1.959963984540054 * Math.sqrt(variance / k);
    }
    const wins = a.wins || 0;
    const route = (cnt) => ({
      wins: cnt,
      rate: cnt / games,
      share: wins ? cnt / wins : 0
    });
    report[style] = {
      games,
      wallGroups: k,
      netPerGame,
      ci95: ci,
      winRate: a.wins / games,
      tsumoRate: a.tsumo / games,
      dealInRate: a.dealIns / games,
      avgWinTurn: a.winTurnCount ? a.winTurnSum / a.winTurnCount : 0,
      routes: {
        lan: route(a.lan),
        stars: route(a.stars),
        pairs: route(a.pairs),
        toitoi: route(a.toitoi),
        pure: route(a.pure)
      },
      meldRate: a.melds / games,
      kanNetPerGame: a.kanNet / games
    };
  }
  return report;
}

function twoProportionZ(p1, n1, p2, n2) {
  if (n1 <= 0 || n2 <= 0) return 0;
  const pooled = (p1 * n1 + p2 * n2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  return se > 0 ? (p1 - p2) / se : 0;
}

function evaluateSignatures(report) {
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail });

  const r = report;
  const stylesWithout = (style) => styles.filter((s) => s !== style);

  // 1. lan 十三烂率显著最高（按每局胡牌率比较）
  const lanRate = r.lan.routes.lan.rate;
  let lanSecond = null;
  for (const s of stylesWithout('lan')) {
    if (!lanSecond || r[s].routes.lan.rate > r[lanSecond].routes.lan.rate) lanSecond = s;
  }
  const lanZ = twoProportionZ(lanRate, r.lan.games, r[lanSecond].routes.lan.rate, r[lanSecond].games);
  add('lan 十三烂率最高且显著', lanRate > r[lanSecond].routes.lan.rate && lanZ >= 1.96,
    `lan=${(lanRate * 100).toFixed(2)}% 次高 ${lanSecond}=${(r[lanSecond].routes.lan.rate * 100).toFixed(2)}% z=${lanZ.toFixed(2)}`);

  // 2. pairs 七对率最高，且胡牌率不再掉到 13% 附近
  const pairsRate = r.pairs.routes.pairs.rate;
  let pairsSecond = null;
  for (const s of stylesWithout('pairs')) {
    if (!pairsSecond || r[s].routes.pairs.rate > r[pairsSecond].routes.pairs.rate) pairsSecond = s;
  }
  const pairsZ = twoProportionZ(pairsRate, r.pairs.games, r[pairsSecond].routes.pairs.rate, r[pairsSecond].games);
  add('pairs 七对率最高且显著', pairsRate > r[pairsSecond].routes.pairs.rate && pairsZ >= 1.96,
    `pairs=${(pairsRate * 100).toFixed(2)}% 次高 ${pairsSecond}=${(r[pairsSecond].routes.pairs.rate * 100).toFixed(2)}% z=${pairsZ.toFixed(2)}`);
  const minWin = Math.min(...styles.map((s) => r[s].winRate));
  add('pairs 胡牌率脱离 13% 弱智区间', r.pairs.winRate >= 0.16 && r.pairs.winRate > minWin + 0.005,
    `pairs win=${(r.pairs.winRate * 100).toFixed(1)}% 最低=${(minWin * 100).toFixed(1)}%`);

  // 3. pure 清一色率最高
  const pureRate = r.pure.routes.pure.rate;
  let pureSecond = null;
  for (const s of stylesWithout('pure')) {
    if (!pureSecond || r[s].routes.pure.rate > r[pureSecond].routes.pure.rate) pureSecond = s;
  }
  const pureZ = twoProportionZ(pureRate, r.pure.games, r[pureSecond].routes.pure.rate, r[pureSecond].games);
  add('pure 清一色率最高且显著', pureRate > r[pureSecond].routes.pure.rate && pureZ >= 1.96,
    `pure=${(pureRate * 100).toFixed(2)}% 次高 ${pureSecond}=${(r[pureSecond].routes.pure.rate * 100).toFixed(2)}% z=${pureZ.toFixed(2)}`);

  // 4. triplets 对对率最高
  const toiRate = r.triplets.routes.toitoi.rate;
  let toiSecond = null;
  for (const s of stylesWithout('triplets')) {
    if (!toiSecond || r[s].routes.toitoi.rate > r[toiSecond].routes.toitoi.rate) toiSecond = s;
  }
  const toiZ = twoProportionZ(toiRate, r.triplets.games, r[toiSecond].routes.toitoi.rate, r[toiSecond].games);
  add('triplets 对对率最高且显著', toiRate > r[toiSecond].routes.toitoi.rate && toiZ >= 1.96,
    `triplets=${(toiRate * 100).toFixed(2)}% 次高 ${toiSecond}=${(r[toiSecond].routes.toitoi.rate * 100).toFixed(2)}% z=${toiZ.toFixed(2)}`);

  // 5. careful 放铳率更低
  const others = stylesWithout('careful');
  let otherDealSum = 0;
  let otherGames = 0;
  for (const s of others) {
    otherDealSum += r[s].dealInRate * r[s].games;
    otherGames += r[s].games;
  }
  const otherDeal = otherDealSum / otherGames;
  const dealZ = twoProportionZ(r.careful.dealInRate, r.careful.games, otherDeal, otherGames);
  const lowerThanBaselines = r.careful.dealInRate < r.rules.dealInRate &&
    r.careful.dealInRate < r.v1.dealInRate &&
    r.careful.dealInRate < r.balanced.dealInRate;
  add('careful 放铳率更低', r.careful.dealInRate < otherDeal && dealZ <= -1.96 && lowerThanBaselines,
    `careful=${(r.careful.dealInRate * 100).toFixed(2)}% 其他均值=${(otherDeal * 100).toFixed(2)}% z=${dealZ.toFixed(2)}`);

  // 6. balanced 综合强度明显高于 rules/v1
  const netCI = (a, b) => Math.sqrt(a.ci95 * a.ci95 / 1.96 / 1.96 + b.ci95 * b.ci95 / 1.96 / 1.96);
  const diffRules = r.balanced.netPerGame - r.rules.netPerGame;
  const diffV1 = r.balanced.netPerGame - r.v1.netPerGame;
  const seDiffRules = netCI(r.balanced, r.rules);
  const seDiffV1 = netCI(r.balanced, r.v1);
  const netSigRules = diffRules > 1.96 * seDiffRules;
  const netSigV1 = diffV1 > 1.96 * seDiffV1;
  add('balanced 综合强度明显高于 rules/v1',
    netSigRules && netSigV1 &&
    r.balanced.winRate > r.rules.winRate && r.balanced.winRate > r.v1.winRate,
    `balanced net=${r.balanced.netPerGame.toFixed(2)}±${r.balanced.ci95.toFixed(2)} ` +
    `rules=${r.rules.netPerGame.toFixed(2)} v1=${r.v1.netPerGame.toFixed(2)} ` +
    `win=${(r.balanced.winRate * 100).toFixed(1)}% vs rules ${(r.rules.winRate * 100).toFixed(1)}% v1 ${(r.v1.winRate * 100).toFixed(1)}%`);

  // 7. balanced 路线分布贴近真人：以平胡为主，有少量十三烂，不被单一怪牌型主导
  const b = r.balanced;
  const stdShare = 1 - b.routes.lan.share - b.routes.pairs.share - b.routes.toitoi.share - b.routes.pure.share;
  const lanShare = b.routes.lan.share;
  const exoticShare = b.routes.pairs.share + b.routes.toitoi.share + b.routes.pure.share;
  add('balanced 路线分布贴近真人',
    stdShare >= 0.55 && lanShare >= 0.005 && lanShare <= 0.35 && exoticShare <= 0.35 &&
    lanShare < r.lan.routes.lan.share,
    `平胡≈${(stdShare * 100).toFixed(1)}% 十三烂=${(lanShare * 100).toFixed(1)}% ` +
    `七对/对对/清一色=${(exoticShare * 100).toFixed(1)}% lan风十三烂占胜局=${(r.lan.routes.lan.share * 100).toFixed(1)}%`);

  return checks;
}

function formatReport(report) {
  const pct = (x) => (x * 100).toFixed(1);
  const lines = [];
  lines.push('风格      场次    净分/局   95%CI        胡牌% 自摸% 放铳% 巡目 十三烂% 七星% 七对% 对对% 清一色% 副露% 杠净分');
  for (const style of styles) {
    const x = report[style];
    lines.push(
      style.padEnd(9) + ' ' +
      String(x.games).padStart(5) + ' ' +
      (x.netPerGame >= 0 ? '+' : '') + x.netPerGame.toFixed(2).padStart(6) + ' ' +
      ('±' + x.ci95.toFixed(2)).padEnd(11) + ' ' +
      pct(x.winRate).padStart(5) + ' ' +
      pct(x.tsumoRate).padStart(5) + ' ' +
      pct(x.dealInRate).padStart(5) + ' ' +
      x.avgWinTurn.toFixed(1).padStart(4) + ' ' +
      pct(x.routes.lan.rate).padStart(6) + ' ' +
      pct(x.routes.stars.rate).padStart(5) + ' ' +
      pct(x.routes.pairs.rate).padStart(5) + ' ' +
      pct(x.routes.toitoi.rate).padStart(5) + ' ' +
      pct(x.routes.pure.rate).padStart(6) + ' ' +
      pct(x.meldRate).padStart(5) + ' ' +
      (x.kanNetPerGame >= 0 ? '+' : '') + x.kanNetPerGame.toFixed(2)
    );
  }
  lines.push('');
  lines.push('注：十三烂/七星/七对/对对/清一色列为该路线胡牌局数 / 该风格总场次；七对含豪七，对对含清一色大碰碰。');
  return lines.join('\n');
}

function parseArgs(argv) {
  const opts = {
    walls: DEFAULT_WALLS,
    workers: Math.max(1, Math.min(8, os.cpus().length - 1)),
    seed: DEFAULT_SEED,
    json: null,
    check: true
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-check') opts.check = false;
    else if (a.startsWith('--walls=')) opts.walls = Number(a.slice(8));
    else if (a.startsWith('--workers=')) opts.workers = Number(a.slice(10));
    else if (a.startsWith('--seed=')) opts.seed = Number(a.slice(7));
    else if (a.startsWith('--json=')) opts.json = a.slice(7);
    else if (/^\d+$/.test(a)) positional.push(Number(a));
    else throw Error('unknown arg ' + a);
  }
  if (positional.length >= 1) opts.walls = positional[0];
  if (positional.length >= 2) opts.workers = positional[1];
  if (!Number.isSafeInteger(opts.walls) || opts.walls < 1) throw Error('invalid walls');
  if (!Number.isInteger(opts.workers) || opts.workers < 1 || opts.workers > 32) throw Error('invalid workers');
  if (!Number.isSafeInteger(opts.seed)) throw Error('invalid seed');
  return opts;
}

async function runParallel(walls, workers, seed) {
  const { Worker } = require('node:worker_threads');
  const nWorkers = Math.min(workers, walls);
  const jobs = [];
  for (let j = 0; j < nWorkers; j++) {
    const start = Math.floor(j * walls / nWorkers);
    const end = Math.floor((j + 1) * walls / nWorkers);
    if (end <= start) continue;
    jobs.push({ start, end });
  }
  const results = await Promise.all(jobs.map((job) => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {
      workerData: { kind: 'p1', start: job.start, end: job.end, seed }
    });
    let settled = false;
    worker.on('message', (msg) => {
      if (settled) return;
      settled = true;
      if (msg && msg.ok) resolve(msg.rows);
      else reject(Error(msg && msg.error ? msg.error : 'worker failed'));
    });
    worker.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    worker.on('exit', (code) => {
      if (settled) return;
      settled = true;
      reject(Error('worker exited without result, code ' + code));
    });
  })));
  return results.flat();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const wallResults = await runParallel(opts.walls, opts.workers, opts.seed);
  if (wallResults.length !== opts.walls) throw Error('wall count mismatch ' + wallResults.length);
  let playerGames = 0;
  for (const w of wallResults) {
    if (w.rows.length !== 4) throw Error('wall table size');
    for (const row of w.rows) playerGames += row.games;
  }
  if (playerGames !== opts.walls * 16) throw Error('player game count mismatch ' + playerGames);
  const report = aggregate(wallResults);
  const signatures = evaluateSignatures(report);
  const strict = opts.walls >= 1000;
  const failed = signatures.filter((x) => !x.pass);

  console.log(`P1 陪练池评测：${opts.walls} 组牌山 × 4 席轮换 = ${opts.walls * 4} 局，seed=${opts.seed}`);
  console.log(`异常=0 卡局=0 136张守恒=通过 零和=通过`);
  console.log('');
  console.log(formatReport(report));
  console.log('');
  console.log('风格签名检查' + (strict ? '' : '（小样本仅展示，不作硬判定）') + '：');
  for (const c of signatures) {
    console.log(`  ${c.pass ? 'PASS' : 'FAIL'} ${c.name}  [${c.detail}]`);
  }
  console.log('');

  if (opts.json) {
    const fs = require('node:fs');
    const payload = {
      version: 1,
      seed: opts.seed,
      walls: opts.walls,
      games: opts.walls * 4,
      styles,
      report,
      signatures
    };
    fs.writeFileSync(opts.json, JSON.stringify(payload, null, 2) + '\n');
  }
  if (strict && opts.check && failed.length > 0) {
    throw Error('P1 风格签名验收失败: ' + failed.map((x) => x.name).join('; '));
  }
}

const { isMainThread, workerData, parentPort } = require('node:worker_threads');
if (!isMainThread && workerData && workerData.kind === 'p1') {
  try {
    const rows = [];
    for (let w = workerData.start; w < workerData.end; w++) {
      rows.push(runWall(w, workerData.seed));
    }
    parentPort.postMessage({ ok: true, rows });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: err && err.stack ? err.stack : String(err) });
  }
} else if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}

module.exports = { runWall, aggregate, evaluateSignatures, formatReport, tableForWall };
