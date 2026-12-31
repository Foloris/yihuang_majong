'use strict';
/*
 * P2 数据校验：逐分片校验 manifest 哈希、事件 5 元组、obs/labels 隔离、
 * 动作合法性、belief 守恒、final_return、听牌/危险度/路线标签范围与 split 隔离。
 *
 * 用法：
 *   node training/v3/validate.js <runNameOrDir> [--sample=10] [--json=out.json]
 */

const fs = require('node:fs');
const path = require('node:path');
const z = require('node:zlib');
const crypto = require('node:crypto');
const { SCHEMA_VERSION, splitForWall } = require('./collect');
const { styles } = require('./pool');

const LABEL_KEYS = [
  'action_target', 'final_return', 'opp_tenpai', 'opp_route',
  'danger_ron', 'danger_pts', 'belief_counts'
].sort();
const ACTION_TYPES = new Set(['discard', 'ankan', 'kakan', 'tsumo', 'ron', 'pon', 'kan', 'skip']);
const CALL_ACTION_TYPES = new Set(['ron', 'pon', 'kan', 'skip']);
const EVENT_KINDS = new Set(['draw', 'discard', 'pon', 'kan', 'burn', 'win', 'draw_end']);

function resolveRunDir(arg) {
  const direct = path.resolve(arg);
  if (fs.existsSync(direct) && fs.statSync(direct).isDirectory()) return direct;
  return path.resolve(__dirname, '../.runs', arg);
}

function parseAction(s) {
  if (typeof s !== 'string') return null;
  const idx = s.indexOf(':');
  const type = idx < 0 ? s : s.slice(0, idx);
  if (!ACTION_TYPES.has(type)) return null;
  if (type === 'discard' || type === 'ankan' || type === 'kakan') {
    if (idx < 0) return null;
    const id = Number(s.slice(idx + 1));
    if (!Number.isInteger(id) || id < 0 || id > 33) return null;
    return { type, tileId: id };
  }
  if (idx >= 0) return null;
  return { type, tileId: null };
}

function isTileVector34(a) {
  if (!Array.isArray(a) || a.length !== 34) return false;
  for (let i = 0; i < 34; i++) {
    const v = a[i];
    if (!Number.isInteger(v) || v < 0 || v > 4) return false;
  }
  return true;
}

function validateRun(runDir, opts = {}) {
  const errors = [];
  const addErr = (msg) => { if (errors.length < 200) errors.push(msg); };
  const manifestPath = path.join(runDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw Error('manifest missing: ' + manifestPath);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.schema_version !== SCHEMA_VERSION) addErr('manifest schema_version mismatch');
  if (!Number.isInteger(manifest.n) || manifest.n < 1) addErr('manifest n invalid');
  if (!Array.isArray(manifest.shards) || manifest.shards.length === 0) addErr('manifest shards missing');
  if (!manifest.seed || manifest.seed.base_seed == null) addErr('manifest seed info missing');
  if (!manifest.weights || typeof manifest.weights !== 'object') addErr('manifest weights missing');

  const n = manifest.n;
  const walls = Math.ceil(n / 4);
  const shards = (manifest.shards || []).slice().sort((a, b) => a.start - b.start);
  let cursor = 0;
  let totalGames = 0;
  let totalSamples = 0;

  const stats = {
    games: 0,
    samples: 0,
    callSamples: 0,
    turnSamples: 0,
    actionTypes: {},
    styleSamples: {},
    actionTargetInvalid: 0,
    conservationErrors: 0,
    finalReturnErrors: 0,
    eventErrors: 0,
    illegalActions: 0,
    oppTenpaiSlots: 0,
    oppTenpaiDecisions: 0,
    dangerPositiveSlots: 0,
    dangerDecisions: 0,
    routeBits: [0, 0, 0, 0, 0],
    routeDecisions: [0, 0, 0, 0, 0],
    routeMultiLabelDecisions: 0,
    beliefSumErrors: 0,
    winTypes: {},
    winRouteCounts: { lan: 0, stars: 0, pairs: 0, toitoi: 0, pure: 0 },
    splitGames: { train: 0, val: 0, test: 0 },
    splitSamples: { train: 0, val: 0, test: 0 },
    shardHashesVerified: 0
  };
  for (const s of styles) stats.styleSamples[s] = 0;

  const wallSplit = new Map(); // wall_seed -> split
  const sampleGames = new Map(); // game id -> row (for sample)
  const sampleEvery = opts.sample && opts.sample > 0 ? Math.max(1, Math.floor(n / opts.sample)) : 0;
  const sampleIds = new Set();
  if (sampleEvery > 0) {
    for (let k = 0; k < opts.sample; k++) {
      const gid = Math.min(n - 1, k * sampleEvery);
      sampleIds.add(gid);
    }
  }

  for (const sh of shards) {
    if (!Number.isInteger(sh.start) || !Number.isInteger(sh.games) || sh.games < 1) {
      addErr('shard meta invalid ' + JSON.stringify(sh));
      continue;
    }
    if (sh.start !== cursor) {
      addErr(`shard coverage gap/overlap expected ${cursor} got ${sh.start}`);
      cursor = sh.start;
    }
    cursor += sh.games;
    const file = path.join(runDir, sh.file || (sh.start + '.jsonl.gz'));
    if (!fs.existsSync(file)) { addErr('shard file missing ' + sh.file); continue; }
    const gz = fs.readFileSync(file);
    const sha = crypto.createHash('sha256').update(gz).digest('hex');
    if (sh.sha256 !== sha) addErr(`shard sha256 mismatch ${sh.file}`);
    else stats.shardHashesVerified++;
    let lines;
    try {
      lines = z.gunzipSync(gz).toString('utf8').split('\n');
    } catch (e) {
      addErr(`gunzip failed ${sh.file}: ${e.message}`);
      continue;
    }
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (lines.length !== sh.games) addErr(`shard ${sh.file} games lines=${lines.length} meta=${sh.games}`);
    let shardSamples = 0;

    for (let li = 0; li < lines.length; li++) {
      let row;
      try { row = JSON.parse(lines[li]); }
      catch (e) { addErr(`bad json ${sh.file}:${li + 1} ${e.message}`); continue; }
      const expectedGid = sh.start + li;
      if (row.schema_version !== SCHEMA_VERSION) addErr(`row schema ${expectedGid}`);
      if (row.game !== expectedGid) addErr(`row game id mismatch ${row.game} expected ${expectedGid}`);
      if (row.wall !== Math.floor(expectedGid / 4)) addErr(`wall id mismatch ${expectedGid}`);
      if (row.rotation !== expectedGid % 4) addErr(`rotation mismatch ${expectedGid}`);
      if (!Number.isInteger(row.base_seed)) addErr(`base_seed invalid ${expectedGid}`);
      if (row.wall_seed !== `v3-p2-${row.base_seed}-w${row.wall}`) addErr(`wall_seed format ${expectedGid}`);
      if (row.split !== splitForWall(row.wall, walls)) addErr(`split mismatch game=${expectedGid}`);
      if (!Array.isArray(row.table) || row.table.length !== 4 || row.table.some((s) => !styles.includes(s))) {
        addErr(`table invalid ${expectedGid}`);
      }
      if (!Number.isInteger(row.dealer) || row.dealer < 0 || row.dealer > 3) addErr(`dealer invalid ${expectedGid}`);
      if (!Array.isArray(row.finalScores) || row.finalScores.length !== 4 ||
          row.finalScores.some((x) => !Number.isFinite(x))) addErr(`finalScores invalid ${expectedGid}`);
      if (!Array.isArray(row.deltas) || row.deltas.length !== 4 ||
          row.deltas.reduce((a, b) => a + b, 0) !== 0) addErr(`deltas nonzero ${expectedGid}`);
      if (!row.result || !Array.isArray(row.result.deltas) ||
          row.result.deltas.reduce((a, b) => a + b, 0) !== 0) addErr(`result deltas nonzero ${expectedGid}`);

      if (row.split && row.wall_seed) {
        const prev = wallSplit.get(row.wall_seed);
        if (prev && prev !== row.split) addErr(`wallSeed ${row.wall_seed} crosses split ${prev}/${row.split}`);
        else wallSplit.set(row.wall_seed, row.split);
      }
      stats.games++;
      stats.splitGames[row.split] = (stats.splitGames[row.split] || 0) + 1;
      totalGames++;
      if (sampleIds.has(row.game)) sampleGames.set(row.game, row);

      // 事件 5 元组与 win 完整性
      const evs = row.events;
      if (!Array.isArray(evs) || evs.length === 0) {
        addErr(`events empty ${expectedGid}`);
      } else {
        for (let ei = 0; ei < evs.length; ei++) {
          const e = evs[ei];
          if (!Array.isArray(e) || e.length !== 5) {
            addErr(`event not 5-tuple game=${expectedGid} idx=${ei}`);
            stats.eventErrors++;
            continue;
          }
          if (!EVENT_KINDS.has(e[0])) { addErr(`event kind invalid game=${expectedGid} ${e[0]}`); stats.eventErrors++; }
          if (!Number.isInteger(e[1]) || e[1] < 0 || e[1] > 3) { addErr(`event seat invalid game=${expectedGid}`); stats.eventErrors++; }
          if (e[0] === 'draw' && e[2] !== null) {
            addErr(`draw event leaks tile game=${expectedGid} idx=${ei}`);
            stats.eventErrors++;
          }
          if (e[0] === 'kan' && e[3] === 'ankan' && e[2] !== null) {
            addErr(`ankan event leaks tile game=${expectedGid} idx=${ei}`);
            stats.eventErrors++;
          }
          if (e[0] === 'discard' && (!Number.isInteger(e[2]) || e[2] < 0 || e[2] > 33 || (e[3] !== 0 && e[3] !== 1))) {
            addErr(`discard event invalid game=${expectedGid} idx=${ei}`);
            stats.eventErrors++;
          }
          if (e[0] === 'win') {
            if (!Number.isInteger(e[2]) || e[2] < 0 || e[2] > 33) { addErr(`win tile invalid game=${expectedGid}`); stats.eventErrors++; }
            if (!['tsumo', 'ron', 'chankan'].includes(e[3])) { addErr(`win flag invalid game=${expectedGid}`); stats.eventErrors++; }
            if (e[3] === 'tsumo' && e[4] !== null) { addErr(`tsumo winner fromSeat not null game=${expectedGid}`); stats.eventErrors++; }
            if ((e[3] === 'ron' || e[3] === 'chankan') && (!Number.isInteger(e[4]) || e[4] < 0 || e[4] > 3)) {
              addErr(`ron loser missing game=${expectedGid}`); stats.eventErrors++;
            }
          }
        }
        if (evs[0][0] !== 'draw' || evs[0][1] !== row.dealer) addErr(`opening draw event invalid game=${expectedGid}`);
        const winEvs = evs.filter((e) => e[0] === 'win');
        if (row.result && row.result.type === 'win') {
          const ws = row.result.winners || [];
          if (winEvs.length !== ws.length) addErr(`win events count game=${expectedGid}`);
          for (const w of ws) {
            const expectedFlag = row.result.isTsumo ? 'tsumo' : (row.result.isChankan ? 'chankan' : 'ron');
            const expectedLoser = row.result.isTsumo ? null : row.result.loserSeat;
            const ev = winEvs.find((e) => e[1] === w.seat && e[2] === w.tile);
            if (!ev || ev[3] !== expectedFlag || ev[4] !== expectedLoser) {
              addErr(`win event missing winner/loser game=${expectedGid} seat=${w.seat}`);
              stats.eventErrors++;
            }
            stats.winTypes[w.name] = (stats.winTypes[w.name] || 0) + 1;
            const text = w.name || '';
            if (/十三烂/.test(text)) stats.winRouteCounts.lan++;
            if (/七星/.test(text)) stats.winRouteCounts.stars++;
            if (/七对|豪七/.test(text)) stats.winRouteCounts.pairs++;
            if (/对对|大碰碰/.test(text)) stats.winRouteCounts.toitoi++;
            if (/清一色/.test(text)) stats.winRouteCounts.pure++;
          }
        } else if (row.result && row.result.type === 'exhaustive_draw') {
          if (winEvs.length !== 0) addErr(`draw game has win events game=${expectedGid}`);
          if (!evs.some((e) => e[0] === 'draw_end')) addErr(`draw_end missing game=${expectedGid}`);
        } else {
          addErr(`result type invalid game=${expectedGid}`);
        }
      }

      if (!Array.isArray(row.decisions)) { addErr(`decisions missing ${expectedGid}`); continue; }
      for (let di = 0; di < row.decisions.length; di++) {
        const d = row.decisions[di];
        const obs = d && d.obs;
        const lab = d && d.labels;
        const where = `game=${expectedGid} dec=${di}`;
        if (!obs || !lab) { addErr(`obs/labels missing ${where}`); continue; }
        if (obs.idx !== di) addErr(`obs idx mismatch ${where}`);
        if (!Number.isInteger(obs.seat) || obs.seat < 0 || obs.seat > 3) { addErr(`seat invalid ${where}`); continue; }
        if (!styles.includes(obs.style)) addErr(`style invalid ${where}`);
        if (!Number.isInteger(obs.dealer) || obs.dealer < 0 || obs.dealer > 3) addErr(`obs.dealer invalid ${where}`);
        if (!Array.isArray(obs.scores) || obs.scores.length !== 4 || obs.scores.some((x) => !Number.isFinite(x))) {
          addErr(`obs.scores invalid ${where}`);
        }
        if (!Number.isInteger(obs.until) || obs.until < 1 || obs.until > evs.length) {
          addErr(`obs.until invalid ${where}`);
        }
        if (!Array.isArray(obs.hand) || obs.hand.some((id) => !Number.isInteger(id) || id < 0 || id > 33)) {
          addErr(`obs.hand invalid ${where}`);
        }
        if (obs.drawnTile !== null && (!Number.isInteger(obs.drawnTile) || obs.drawnTile < 0 || obs.drawnTile > 33)) {
          addErr(`obs.drawnTile invalid ${where}`);
        }
        if (typeof obs.rinshan !== 'boolean') addErr(`obs.rinshan invalid ${where}`);
        if (!Array.isArray(obs.melds) || obs.melds.some((m) => !Array.isArray(m) || m.length < 6)) {
          addErr(`obs.melds/open invalid ${where}`);
        }
        if (!Array.isArray(obs.publicMelds) || obs.publicMelds.length !== 4) {
          addErr(`obs.publicMelds invalid ${where}`);
        }
        if (obs.call !== null) {
          if (!Array.isArray(obs.call) || obs.call.length !== 3 ||
              !['discard', 'chankan'].includes(obs.call[0]) ||
              !Number.isInteger(obs.call[1]) || obs.call[1] < 0 || obs.call[1] > 3 ||
              !Number.isInteger(obs.call[2]) || obs.call[2] < 0 || obs.call[2] > 33) {
            addErr(`obs.call invalid ${where}`);
          }
        }

        // labels key 集合必须严格匹配，不能混入公开/隐藏非监督字段
        const lkeys = Object.keys(lab).sort();
        if (lkeys.length !== LABEL_KEYS.length || lkeys.some((k, i) => k !== LABEL_KEYS[i])) {
          addErr(`labels keys mismatch ${where}: ${lkeys.join(',')}`);
        }
        const act = lab.action_target;
        if (!Number.isInteger(act) || act < 0 || act >= (obs.moves || []).length) {
          addErr(`action_target out of range ${where}`);
          stats.actionTargetInvalid++;
        }
        if (!Array.isArray(obs.moves) || obs.moves.length === 0) addErr(`moves empty ${where}`);
        else {
          const parsed = [];
          const seenMoves = new Set();
          const handCounts = new Array(34).fill(0);
          for (const id of (obs.hand || [])) handCounts[id]++;
          for (const m of obs.moves) {
            if (seenMoves.has(m)) { addErr(`duplicate move ${where} ${m}`); stats.illegalActions++; }
            seenMoves.add(m);
            const pa = parseAction(m);
            if (!pa) { addErr(`bad move ${where} ${m}`); stats.illegalActions++; continue; }
            parsed.push(pa);
            if (obs.call === null) {
              if (!['discard', 'ankan', 'kakan', 'tsumo'].includes(pa.type)) {
                addErr(`turn move has call type ${where} ${m}`); stats.illegalActions++;
              }
              if (pa.type === 'discard') {
                if (handCounts[pa.tileId] <= 0) { addErr(`discard not in hand ${where} ${m}`); stats.illegalActions++; }
              } else if (pa.type === 'ankan') {
                if (handCounts[pa.tileId] !== 4 || obs.wall < 1) { addErr(`illegal ankan ${where} ${m}`); stats.illegalActions++; }
              } else if (pa.type === 'kakan') {
                const hasPon = (obs.melds || []).some((mm) => mm[0] === 'pon' && mm[1] === pa.tileId && mm[3] === true);
                if (!hasPon || handCounts[pa.tileId] < 1 || obs.wall < 1) { addErr(`illegal kakan ${where} ${m}`); stats.illegalActions++; }
              } else if (pa.type === 'tsumo') {
                if (obs.afterPon || obs.hand.length % 3 !== 2) { addErr(`illegal tsumo state ${where}`); stats.illegalActions++; }
              }
            } else {
              if (!CALL_ACTION_TYPES.has(pa.type)) {
                addErr(`call move invalid type ${where} ${m}`); stats.illegalActions++;
              }
              const tile = obs.call[2];
              if (pa.type === 'pon' && handCounts[tile] < 2) { addErr(`illegal pon ${where}`); stats.illegalActions++; }
              if (pa.type === 'kan' && (handCounts[tile] < 3 || obs.wall < 1)) { addErr(`illegal call kan ${where}`); stats.illegalActions++; }
              if (pa.type === 'ron' && obs.call[0] === 'chankan' && !obs.moves.includes('ron')) { /* unreachable */ }
            }
          }
          if (obs.call !== null && !obs.moves.includes('skip')) { addErr(`call without skip ${where}`); stats.illegalActions++; }
          if (act >= 0 && act < parsed.length) {
            const ta = parsed[act];
            stats.actionTypes[ta.type] = (stats.actionTypes[ta.type] || 0) + 1;
          }
        }
        if (obs.call === null) stats.turnSamples++;
        else stats.callSamples++;

        // unseen 与 belief 守恒
        const unseen = obs.unseen;
        if (typeof unseen !== 'string' || unseen.length !== 34) {
          addErr(`unseen format invalid ${where}`);
          stats.conservationErrors++;
        } else {
          const u = new Array(34);
          let unseenOk = true;
          for (let id = 0; id < 34; id++) {
            const v = unseen.charCodeAt(id) - 48;
            if (!(v >= 0 && v <= 4)) { unseenOk = false; break; }
            u[id] = v;
          }
          if (!unseenOk) { addErr(`unseen digit invalid ${where}`); stats.conservationErrors++; }
          const bc = lab.belief_counts;
          if (!Array.isArray(bc) || bc.length !== 4 || bc.some((r) => !isTileVector34(r))) {
            addErr(`belief_counts shape/range invalid ${where}`);
            stats.conservationErrors++;
            stats.beliefSumErrors++;
          } else if (unseenOk) {
            for (let id = 0; id < 34; id++) {
              const s = bc[0][id] + bc[1][id] + bc[2][id] + bc[3][id];
              if (s !== u[id]) {
                addErr(`belief sum mismatch ${where} id=${id} sum=${s} unseen=${u[id]}`);
                stats.conservationErrors++;
                stats.beliefSumErrors++;
                break;
              }
            }
          }
        }

        // 其余监督标签
        if (typeof lab.final_return !== 'number' || !Number.isFinite(lab.final_return)) {
          addErr(`final_return invalid ${where}`);
          stats.finalReturnErrors++;
        } else if (Array.isArray(row.finalScores) && row.finalScores.length === 4 &&
                   Array.isArray(obs.scores) && Number.isFinite(obs.scores[obs.seat])) {
          const expected = (row.finalScores[obs.seat] - obs.scores[obs.seat]) / 6;
          if (Math.abs(expected - lab.final_return) > 1e-9) {
            addErr(`final_return mismatch ${where} got=${lab.final_return} exp=${expected}`);
            stats.finalReturnErrors++;
          }
        }
        const tp = lab.opp_tenpai;
        if (!Array.isArray(tp) || tp.length !== 3 || tp.some((x) => x !== 0 && x !== 1)) {
          addErr(`opp_tenpai invalid ${where}`);
        } else {
          let any = 0;
          for (const x of tp) { stats.oppTenpaiSlots += x; if (x) any = 1; }
          stats.oppTenpaiDecisions += any;
        }
        const route = lab.opp_route;
        let routeOk = Array.isArray(route) && route.length === 3;
        if (routeOk) {
          for (let j = 0; j < 3; j++) {
            if (!Array.isArray(route[j]) || route[j].length !== 5 ||
                route[j].some((x) => x !== 0 && x !== 1)) { routeOk = false; break; }
          }
        }
        if (!routeOk) addErr(`opp_route invalid ${where}`);
        else {
          const routeAny = [0, 0, 0, 0, 0];
          for (let j = 0; j < 3; j++) {
            let cnt = 0;
            for (let k = 0; k < 5; k++) {
              if (route[j][k]) {
                stats.routeBits[k]++;
                routeAny[k] = 1;
                cnt++;
              }
            }
            if (cnt === 0) addErr(`opp_route empty row ${where}`);
            if (cnt > 1) stats.routeMultiLabelDecisions++;
          }
          for (let k = 0; k < 5; k++) if (routeAny[k]) stats.routeDecisions[k]++;
        }
        const dr = lab.danger_ron;
        const dp = lab.danger_pts;
        let dOk = Array.isArray(dr) && dr.length === 3 && Array.isArray(dp) && dp.length === 3;
        if (dOk) {
          for (let j = 0; j < 3; j++) {
            if (!Array.isArray(dr[j]) || dr[j].length !== 34 ||
                !Array.isArray(dp[j]) || dp[j].length !== 34) { dOk = false; break; }
            for (let id = 0; id < 34; id++) {
              const r = dr[j][id];
              const p = dp[j][id];
              if (r !== 0 && r !== 1) { dOk = false; break; }
              if (typeof p !== 'number' || !Number.isFinite(p) || p < 0) { dOk = false; break; }
              if (r === 0 && p !== 0) { dOk = false; break; }
              if (r === 1 && p <= 0) { dOk = false; break; }
            }
            if (!dOk) break;
          }
        }
        if (!dOk) addErr(`danger labels invalid ${where}`);
        else {
          let any = 0;
          for (let j = 0; j < 3; j++) {
            for (let id = 0; id < 34; id++) {
              if (dr[j][id]) { stats.dangerPositiveSlots++; any = 1; }
            }
          }
          stats.dangerDecisions += any;
        }
        stats.samples++;
        stats.splitSamples[row.split]++;
        stats.styleSamples[obs.style]++;
        shardSamples++;
        totalSamples++;
      }
      if (row.decisions.length === 0) addErr(`game has zero decisions ${expectedGid}`);
    }

    if (manifest.shards) {
      const meta = manifest.shards.find((x) => x.start === sh.start);
      if (meta && meta.samples !== shardSamples) addErr(`shard ${sh.file} samples meta=${meta.samples} actual=${shardSamples}`);
    }
  }

  if (cursor !== n) addErr(`shard coverage total=${cursor} expected=${n}`);
  if (manifest.samples != null && manifest.samples !== totalSamples) {
    addErr(`manifest samples=${manifest.samples} actual=${totalSamples}`);
  }
  if (manifest.split) {
    for (const sp of ['train', 'val', 'test']) {
      const ms = manifest.split[sp];
      if (ms) {
        if (ms.games != null && ms.games !== stats.splitGames[sp]) {
          addErr(`manifest ${sp} games=${ms.games} actual=${stats.splitGames[sp]}`);
        }
        if (ms.samples != null && ms.samples !== stats.splitSamples[sp]) {
          addErr(`manifest ${sp} samples=${ms.samples} actual=${stats.splitSamples[sp]}`);
        }
      }
    }
  }
  if (n === 100000) {
    if (stats.splitGames.train !== 85000 || stats.splitGames.val !== 5000 || stats.splitGames.test !== 10000) {
      addErr(`100k split not 85000/5000/10000: ${JSON.stringify(stats.splitGames)}`);
    }
  }

  const S = stats.samples || 1;
  const denominatorSlots = stats.samples * 3;
  const summary = {
    ok: errors.length === 0,
    schema_version: manifest.schema_version,
    runDir,
    manifest: {
      n: manifest.n,
      samples: manifest.samples,
      seed: manifest.seed,
      weights: manifest.weights,
      split: manifest.split,
      shards: manifest.shards ? manifest.shards.length : 0
    },
    games: stats.games,
    samples: stats.samples,
    shards_verified: stats.shardHashesVerified,
    split_games: stats.splitGames,
    split_samples: stats.splitSamples,
    illegal_actions: stats.actionTargetInvalid + stats.illegalActions,
    action_target_invalid: stats.actionTargetInvalid,
    conservation_errors: stats.conservationErrors,
    belief_sum_errors: stats.beliefSumErrors,
    final_return_errors: stats.finalReturnErrors,
    event_errors: stats.eventErrors,
    action_types: stats.actionTypes,
    style_samples: stats.styleSamples,
    coverage: {
      turn_samples: stats.turnSamples,
      call_samples: stats.callSamples,
      opp_tenpai_slot_rate: stats.oppTenpaiSlots / denominatorSlots,
      opp_tenpai_decision_rate: stats.oppTenpaiDecisions / S,
      danger_positive_slot_rate: stats.dangerPositiveSlots / (denominatorSlots * 34),
      danger_decision_rate: stats.dangerDecisions / S,
      opp_route_bits: {
        standard: stats.routeBits[0] / denominatorSlots,
        lan: stats.routeBits[1] / denominatorSlots,
        pairs: stats.routeBits[2] / denominatorSlots,
        triplets: stats.routeBits[3] / denominatorSlots,
        pure: stats.routeBits[4] / denominatorSlots
      },
      opp_route_decision_rate: {
        standard: stats.routeDecisions[0] / S,
        lan: stats.routeDecisions[1] / S,
        pairs: stats.routeDecisions[2] / S,
        triplets: stats.routeDecisions[3] / S,
        pure: stats.routeDecisions[4] / S
      },
      opp_route_multilabel_decision_rate: stats.routeMultiLabelDecisions / S,
      win_route_counts: stats.winRouteCounts,
      win_types: stats.winTypes
    },
    errors: errors.slice(0, 50),
    error_count: errors.length,
    samples_human: sampleGames.size ? buildSampleReport(sampleGames, Array.from(sampleIds)) : []
  };
  return summary;
}

function tileCounts(beliefRow) {
  return beliefRow.map((x) => x).join(',');
}

function buildSampleReport(sampleGames, sampleIds) {
  const out = [];
  for (const gid of sampleIds.sort((a, b) => a - b)) {
    const row = sampleGames.get(gid);
    if (!row) continue;
    const picks = row.decisions.length <= 2 ? row.decisions.map((_, i) => i) : [0, row.decisions.length - 1];
    const decisions = picks.map((di) => {
      const { obs, labels } = row.decisions[di];
      const oppSeats = [1, 2, 3].map((off) => (obs.seat + off) % 4);
      const danger = [0, 1, 2].map((j) => {
        const waits = [];
        for (let id = 0; id < 34; id++) if (labels.danger_ron[j][id]) waits.push(`${id}(${labels.danger_pts[j][id]})`);
        return { oppSeat: oppSeats[j], tenpai: labels.opp_tenpai[j], route: labels.opp_route[j], waits };
      });
      const unseen = Array.from(obs.unseen, (c) => Number(c));
      const sumBelief = [];
      for (let id = 0; id < 34; id++) {
        sumBelief.push(labels.belief_counts[0][id] + labels.belief_counts[1][id] +
          labels.belief_counts[2][id] + labels.belief_counts[3][id]);
      }
      return {
        idx: di,
        seat: obs.seat,
        style: obs.style,
        until: obs.until,
        hand: obs.hand,
        drawnTile: obs.drawnTile,
        rinshan: obs.rinshan,
        dealer: obs.dealer,
        wall: obs.wall,
        turn: obs.turn,
        scores: obs.scores,
        call: obs.call,
        melds: obs.melds,
        publicMelds: obs.publicMelds,
        moves: obs.moves,
        action_target: labels.action_target,
        action: obs.moves[labels.action_target],
        final_return: labels.final_return,
        danger,
        belief_rows: labels.belief_counts.map(tileCounts),
        belief_sum_ok: unseen.every((v, id) => v === sumBelief[id])
      };
    });
    out.push({
      game: row.game,
      wall: row.wall,
      wall_seed: row.wall_seed,
      split: row.split,
      dealer: row.dealer,
      table: row.table,
      result: row.result,
      events: row.events,
      decisions
    });
  }
  return out;
}

function formatSummary(s) {
  const lines = [];
  lines.push(`P2 validate ${s.ok ? 'PASS' : 'FAIL'} schema=${s.schema_version} games=${s.games} samples=${s.samples}`);
  lines.push(`splitGames=${JSON.stringify(s.split_games)} splitSamples=${JSON.stringify(s.split_samples)} shards=${s.shards_verified}`);
  lines.push(`illegalActions=${s.illegal_actions} conservationErrors=${s.conservation_errors} beliefSumErrors=${s.belief_sum_errors} finalReturnErrors=${s.final_return_errors} eventErrors=${s.event_errors}`);
  lines.push(`actionTypes=${JSON.stringify(s.action_types)}`);
  const c = s.coverage;
  lines.push(`sampleCoverage: turn=${c.turn_samples} call=${c.call_samples} ` +
    `oppTenpaiSlot=${(c.opp_tenpai_slot_rate * 100).toFixed(2)}% oppTenpaiDecision=${(c.opp_tenpai_decision_rate * 100).toFixed(2)}%`);
  lines.push(`dangerSlot=${(c.danger_positive_slot_rate * 100).toFixed(3)}% dangerDecision=${(c.danger_decision_rate * 100).toFixed(2)}%`);
  lines.push(`oppRouteBitRates=${JSON.stringify(Object.fromEntries(Object.entries(c.opp_route_bits).map(([k, v]) => [k, +(v * 100).toFixed(2)])))}`);
  lines.push(`winRouteCounts=${JSON.stringify(c.win_route_counts)}`);
  if (s.errors.length) lines.push('errors:\n  ' + s.errors.join('\n  '));
  return lines.join('\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const target = args[0];
  if (!target) {
    console.error('usage: node training/v3/validate.js <runNameOrDir> [--sample=10] [--json=out.json]');
    process.exit(1);
  }
  let sample = 0;
  let jsonOut = null;
  for (const a of args.slice(1)) {
    if (a.startsWith('--sample=')) sample = Number(a.slice(9)) || 0;
    else if (a.startsWith('--json=')) jsonOut = a.slice(7);
  }
  const runDir = resolveRunDir(target);
  const summary = validateRun(runDir, { sample });
  console.log(formatSummary(summary));
  if (sample && summary.samples_human) {
    console.log('\n=== 抽样人工核对 ===');
    for (const g of summary.samples_human) {
      console.log(`\nGame ${g.game} wall=${g.wall} ${g.wall_seed} split=${g.split} dealer=${g.dealer} table=${g.table.join('/')}`);
      console.log(`  result=${JSON.stringify(g.result)}`);
      console.log(`  events(${g.events.length})=${JSON.stringify(g.events)}`);
      for (const d of g.decisions) {
        console.log(`  dec#${d.idx} seat=${d.seat} style=${d.style} hand=[${d.hand}] drawn=${d.drawnTile} rinshan=${d.rinshan} dealer=${d.dealer} wall=${d.wall} turn=${d.turn} scores=${JSON.stringify(d.scores)} call=${JSON.stringify(d.call)}`);
        console.log(`    melds=${JSON.stringify(d.melds)} publicMelds=${JSON.stringify(d.publicMelds)}`);
        console.log(`    moves=${JSON.stringify(d.moves)} target=${d.action_target}(${d.action}) final_return=${d.final_return}`);
        for (const op of d.danger) {
          console.log(`    opp${op.oppSeat}: tenpai=${op.tenpai} route=${JSON.stringify(op.route)} waits=${op.waits.join(',') || '-'}`);
        }
        console.log(`    belief_sum_ok=${d.belief_sum_ok} belief_rows=${JSON.stringify(d.belief_rows)}`);
      }
    }
  }
  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(summary, null, 2));
    console.log('wrote ' + jsonOut);
  }
  if (!summary.ok) process.exit(1);
}

module.exports = { validateRun, formatSummary, resolveRunDir, parseAction };
