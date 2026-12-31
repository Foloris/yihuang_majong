'use strict';
/*
 * 从正式评测 raw per-game 数据中抽取 V3 典型错误牌谱，重放并记录每个 V3 决策：
 * 手牌、巡目、V3 选择与 Policy 概率、状态价值、对手听牌/路线/危险度、候选列表、最终结果。
 *
 * 用法：
 *   node training/v3/error_cases.js --raw=core_walls.jsonl.gz --model=DIR --eval=core.json \
 *        --out=error_cases.json --top=6
 */

const fs = require('node:fs');
const zlib = require('node:zlib');
const path = require('node:path');
const { simulate } = require('../sim');
const { candidates } = require('../policy');
const { randomFor, checkRound } = require('../rl/check');
const { visible, choose } = require('./pool');
const { encode } = require('./encode');
const { distance } = require('./routes');
const { analyzeFast } = require('./route_fast');
const { JSModel } = require('./model_js');

const TILE_NAMES = [];
for (const s of ['万', '筒', '条']) for (let n = 1; n <= 9; n++) TILE_NAMES.push(`${n}${s}`);
for (const h of ['东', '南', '西', '北', '中', '发', '白']) TILE_NAMES.push(h);
const tn = (id) => TILE_NAMES[id] || `#${id}`;
const OPP_ROUTE = ['standard', 'lan', 'pairs', 'triplets', 'pure'];
const MULTI_OFFSETS = [0, 1, 3, 5];

function sigmoid(x) { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x)))); }
function canonicalId(a) {
  if (a.type === 'discard') return a.tileId;
  if (a.type === 'pon') return 34;
  if (a.type === 'kan' || a.type === 'ankan' || a.type === 'kakan') return 35;
  if (a.type === 'tsumo' || a.type === 'ron') return 36;
  return 37;
}
function tableForWall(wallId, styles) {
  if (styles.length === 4) return styles.slice();
  const n = styles.length;
  const base = wallId % n;
  if (n === 9) return MULTI_OFFSETS.map((o) => styles[(base + o) % n]);
  return [0, 1, 2, 3].map((k) => styles[(base + k) % n]);
}
function pickKanAction(g, seat, kanActions) {
  if (kanActions.length === 1) return kanActions[0];
  const p = g.players[seat];
  const counts = new Int8Array(34);
  for (const t of p.hand) counts[t.id]++;
  let best = kanActions[0];
  let bestSh = Infinity, bestPri = 99;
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
    if (sh < bestSh || (sh === bestSh && pri < bestPri)) { best = a; bestSh = sh; bestPri = pri; }
  }
  return best;
}
function pickModel(g, seat, legal, logits) {
  let bestId = -1, bestVal = -Infinity;
  const mask = new Uint8Array(38);
  for (const a of legal) mask[canonicalId(a)] = 1;
  for (let id = 0; id < 38; id++) if (mask[id] && logits[id] > bestVal) { bestVal = logits[id]; bestId = id; }
  if (bestId < 0) throw Error('model no legal action');
  if (bestId < 34) return legal.find((x) => x.type === 'discard' && x.tileId === bestId) || legal[0];
  if (bestId === 34) return legal.find((x) => x.type === 'pon') || legal[0];
  if (bestId === 35) {
    const kans = legal.filter((x) => x.type === 'kan' || x.type === 'ankan' || x.type === 'kakan');
    return kans.length ? pickKanAction(g, seat, kans) : legal[0];
  }
  if (bestId === 36) return legal.find((x) => x.type === 'tsumo' || x.type === 'ron') || legal[0];
  return legal.find((x) => x.type === 'skip') || legal[0];
}
function classifyWin(result) {
  const name = result && result.name ? result.name : '';
  const tags = result && Array.isArray(result.tags) ? result.tags.map((t) => t.name).join('|') : '';
  const text = name + '|' + tags;
  return {
    name: name, tags: tags,
    lan: /十三烂/.test(text), stars: /七星/.test(text), pairs: /七对|豪七/.test(text),
    toitoi: /对对/.test(text) || /大碰碰/.test(name), pure: /清一色/.test(text),
  };
}

function parseArgs(argv) {
  const o = { raw: null, model: null, baseline: null, evalJson: null, out: null, top: 6, seed: null };
  for (const a of argv) {
    if (a.startsWith('--raw=')) o.raw = a.slice(6);
    else if (a.startsWith('--model=')) o.model = a.slice(8);
    else if (a.startsWith('--baseline=')) o.baseline = a.slice(11);
    else if (a.startsWith('--eval=')) o.evalJson = a.slice(7);
    else if (a.startsWith('--out=')) o.out = a.slice(6);
    else if (a.startsWith('--top=')) o.top = Number(a.slice(6));
    else throw Error('unknown arg ' + a);
  }
  if (!o.raw || !o.model) throw Error('need --raw= --model=');
  return o;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const meta = JSON.parse(fs.readFileSync(path.resolve(o.evalJson), 'utf8')).meta;
  const styles = meta.styles;
  const seed = o.seed != null ? o.seed : meta.seed;
  let text;
  if (o.raw.endsWith('.gz')) text = zlib.gunzipSync(fs.readFileSync(path.resolve(o.raw))).toString('utf8');
  else text = fs.readFileSync(path.resolve(o.raw), 'utf8');
  const rows = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const modelRows = rows.filter((r) => r.style === 'model')
    .sort((a, b) => a.net - b.net || Number(b.dealIn) - Number(a.dealIn));
  const picked = [];
  for (const r of modelRows) {
    if (picked.length >= o.top) break;
    if (picked.some((p) => p.wall === r.wall)) continue;
    picked.push(r);
  }
  const model = new JSModel(path.resolve(o.model));
  const baselineModel = o.baseline ? new JSModel(path.resolve(o.baseline)) : null;
  const cases = [];
  for (const target of picked) {
    const table = tableForWall(target.wall, styles);
    const wallSeed = `v3-p3-eval-${seed}-w${target.wall}`;
    const rotation = target.rotation;
    const seatStyles = table.map((_, k) => table[(k + rotation) % 4]);
    const rng = randomFor((Math.imul(seed, 100003) + target.wall * 4 + rotation) >>> 0);
    const modelSeat = target.seat;
    if (seatStyles[modelSeat] !== 'model') continue;
    const events = [];
    let hooked = false;
    const decisions = [];
    let replayNet = null;
    let resultInfo = null;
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
            if (!m) { events.push([kind, s, extra.tileId ?? null, null, null]); return; }
            if (!m.open) events.push(['kan', s, null, m.kanType ?? 'ankan', null]);
            else events.push([kind, s, extra.tileId ?? m.tiles[0].id, m.kanType ?? null, m.fromSeat == null ? null : m.fromSeat]);
          }
        };
      }
      const style = seatStyles[seat];
      const legal = candidates(g, seat, waiter);
      const left = visible(g, seat);
      if (style === 'model') {
        const feat = encode(g, seat, { events, analyzeFn: analyzeFast });
        const logits = model.policyLogits(feat);
        const full = model.fullLogits(feat);
        const mask = new Uint8Array(38);
        for (const a of legal) mask[canonicalId(a)] = 1;
        let mx = -Infinity;
        for (let id = 0; id < 38; id++) if (mask[id]) mx = Math.max(mx, logits[id]);
        const ex = new Float64Array(38); let sum = 0;
        for (let id = 0; id < 38; id++) if (mask[id]) { ex[id] = Math.exp(logits[id] - mx); sum += ex[id]; }
        const probs = new Float64Array(38);
        for (let id = 0; id < 38; id++) if (mask[id]) probs[id] = ex[id] / sum;
        const action = pickModel(g, seat, legal, logits);
        const topDiscards = legal.filter((a) => a.type === 'discard')
          .map((a) => ({ id: a.tileId, tile: tn(a.tileId), prob: probs[a.tileId] }))
          .sort((a, b) => b.prob - a.prob).slice(0, 5);
        const tileDanger = (tileId) => {
          let mp = 0, mpts = 0;
          for (let j = 0; j < 3; j++) {
            mp = Math.max(mp, sigmoid(full.danger_ron[j * 34 + tileId]));
            mpts = Math.max(mpts, Math.max(0, full.danger_pts[j * 34 + tileId]));
          }
          return { max_ron_prob: mp, prev_expected_pts_if_ron: mpts };
        };
        const danger = {};
        for (const d of topDiscards) danger[d.tile] = tileDanger(d.id);
        let baselineInfo = null;
        if (baselineModel) {
          const bLogits = baselineModel.policyLogits(feat);
          let bmx = -Infinity;
          for (let id = 0; id < 38; id++) if (mask[id]) bmx = Math.max(bmx, bLogits[id]);
          const bex = new Float64Array(38); let bsum = 0;
          for (let id = 0; id < 38; id++) if (mask[id]) { bex[id] = Math.exp(bLogits[id] - bmx); bsum += bex[id]; }
          const bProbs = new Float64Array(38);
          for (let id = 0; id < 38; id++) if (mask[id]) bProbs[id] = bex[id] / bsum;
          const bAction = pickModel(g, seat, legal, bLogits);
          baselineInfo = {
            chosen: bAction.type === 'discard' ? `discard:${tn(bAction.tileId)}` : bAction.type,
            chosen_prob: bProbs[canonicalId(bAction)],
            chosen_danger: bAction.type === 'discard' ? tileDanger(bAction.tileId) : null,
          };
        }
        const oppRoute = [];
        for (let j = 0; j < 3; j++) {
          const rr = {};
          for (let q = 0; q < 5; q++) rr[OPP_ROUTE[q]] = sigmoid(full.route[j * 5 + q]);
          oppRoute.push({ rel: ['下家', '对家', '上家'][j], p_tenpai: sigmoid(full.tenpai[j]), route: rr });
        }
        decisions.push({
          turn: Math.floor(g.totalDiscards / 4) + 1,
          hand: g.players[seat].hand.map((t) => tn(t.id)),
          legalType: waiter ? 'CALL_WAIT' : 'TURN',
          chosen: action.type === 'discard' ? `discard:${tn(action.tileId)}` : action.type,
          chosen_prob: probs[canonicalId(action)],
          state_value: full.value,
          chosen_danger: action.type === 'discard' ? tileDanger(action.tileId) : null,
          top_discards: topDiscards,
          danger_by_top_discard: danger,
          opp_predictions: oppRoute,
          baseline: baselineInfo,
        });
        return action;
      }
      return choose(style, g, seat, waiter, rng, legal, left);
    }, (g) => {
      checkRound(g);
      const res = g.lastRoundResult;
      replayNet = res.deltas[modelSeat];
      const winEntry = res.type === 'win' && Array.isArray(res.winners) ? res.winners.find((x) => x.seat === modelSeat) : null;
      resultInfo = {
        type: res.type, net: replayNet, win: !!winEntry,
        winResult: winEntry ? classifyWin(winEntry.result) : null,
        isTsumo: !!res.isTsumo,
        dealIn: !!(res.type === 'win' && !res.isTsumo && res.loserSeat === modelSeat),
        winnerSeat: res.type === 'win' && res.winners && res.winners[0] ? res.winners[0].seat : null,
        deltas: res.deltas.slice(),
        turn: Math.floor(g.totalDiscards / 4) + 1,
      };
    });
    const match = replayNet === target.net;
    cases.push({
      wall: target.wall, rotation, modelSeat,
      table: seatStyles, seed,
      rawNet: target.net, replayNet, replay_match: match,
      result: resultInfo, decisions,
      note: match ? '重放与评测 raw 净分一致' : '重放与 raw 不一致（需检查）',
    });
    console.log(`wall=${target.wall} rot=${rotation} net=${target.net} replay=${replayNet} ` +
      `dealIn=${target.dealIn} decisions=${decisions.length} match=${match}`);
  }
  const out = { meta: { raw: o.raw, eval: o.evalJson, model: o.model, baseline: o.baseline, seed, top: o.top }, cases };
  if (o.out) {
    fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
    fs.writeFileSync(path.resolve(o.out), JSON.stringify(out, null, 2));
    console.log('saved ' + path.resolve(o.out));
  }
}
if (require.main === module) main();
