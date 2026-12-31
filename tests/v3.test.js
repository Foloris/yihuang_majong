'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Game, evaluateWin, yihuangStandardShanten } = require('../js/yihuang');
const { distance, analyze } = require('../training/v3/routes');
const enc = require('../training/v3/encode');

const ROUTES = ['standard', 'lan', 'stars', 'pairs', 'pure', 'triplets', 'honors'];

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function meldIds(m) {
  const out = [];
  for (const x of m) for (const t of x.tiles) out.push(typeof t === 'number' ? t : t.id);
  return out;
}

// 独立于 routes.js 的规则判定（用于和 evaluateWin / routes 双向对拍）
function canSets(c, need) {
  if (need === 0) {
    for (let i = 0; i < 34; i++) if (c[i]) return false;
    return true;
  }
  let i = 0;
  while (i < 34 && c[i] === 0) i++;
  if (i >= 34) return false;
  if (c[i] >= 3) {
    c[i] -= 3;
    const ok = canSets(c, need - 1);
    c[i] += 3;
    if (ok) return true;
  }
  if (i < 27 && i % 9 <= 6 && c[i + 1] > 0 && c[i + 2] > 0) {
    c[i]--;
    c[i + 1]--;
    c[i + 2]--;
    const ok = canSets(c, need - 1);
    c[i]++;
    c[i + 1]++;
    c[i + 2]++;
    if (ok) return true;
  }
  return false;
}

function standardWin(c, m) {
  const need = 4 - m.length;
  if (need < 0) return false;
  let sum = 0;
  for (let i = 0; i < 34; i++) sum += c[i];
  if (sum !== 14 - 3 * m.length) return false;
  for (let p = 0; p < 34; p++) {
    if (c[p] >= 2) {
      const cc = Int8Array.from(c);
      cc[p] -= 2;
      if (canSets(cc, need)) return true;
    }
  }
  return false;
}

function pairsWin(c, m) {
  if (m.length !== 0) return false;
  let pairs = 0;
  let sum = 0;
  for (let i = 0; i < 34; i++) {
    const n = c[i];
    sum += n;
    if (n === 0) continue;
    if (n === 2) pairs++;
    else if (n === 4) pairs += 2;
    else return false;
  }
  return sum === 14 && pairs === 7;
}

function lanWin(c, m, stars) {
  if (m.length !== 0) return false;
  let total = 0;
  let honors = 0;
  for (let i = 0; i < 34; i++) {
    if (c[i] > 1) return false;
    if (c[i] === 1) {
      total++;
      if (i >= 27) honors++;
    }
  }
  if (total !== 14) return false;
  for (let s = 0; s < 3; s++) {
    let prev = -10;
    for (let p = 0; p < 9; p++) {
      if (c[s * 9 + p] === 1) {
        if (p - prev < 3) return false;
        prev = p;
      }
    }
  }
  return stars ? honors === 7 : true;
}

function pureWin(c, m) {
  const f = m.length ? Math.floor(meldIds(m)[0] / 9) : -1;
  let sum = 0;
  let suit = f;
  if (m.length) {
    if (f < 0 || f > 2) return false;
    for (const id of meldIds(m)) if (id >= 27 || Math.floor(id / 9) !== f) return false;
  }
  for (let i = 0; i < 34; i++) {
    const n = c[i];
    if (!n) continue;
    sum += n;
    if (i >= 27) return false;
    const s = Math.floor(i / 9);
    if (suit < 0) suit = s;
    else if (suit !== s) return false;
  }
  if (sum !== 14 - 3 * m.length) return false;
  return suit >= 0;
}

function honorsWin(c, m) {
  for (const id of meldIds(m)) if (id < 27) return false;
  let sum = 0;
  for (let i = 0; i < 34; i++) {
    if (c[i] > 0 && i < 27) return false;
    sum += c[i];
  }
  return sum === 14 - 3 * m.length && sum > 0;
}

function toitoiWin(c, m) {
  for (const x of m) if (x.kind !== 'pon' && x.kind !== 'kan') return false;
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < 34; i++) {
    const n = c[i];
    sum += n;
    if (n === 0 || n === 3) continue;
    if (n === 2) pairs++;
    else return false;
  }
  return sum === 14 - 3 * m.length && pairs === 1;
}

function routeWin(route, c, m) {
  switch (route) {
    case 'standard': return standardWin(c, m);
    case 'lan': return lanWin(c, m, false);
    case 'stars': return lanWin(c, m, true);
    case 'pairs': return pairsWin(c, m);
    case 'pure': return pureWin(c, m);
    case 'triplets': return toitoiWin(c, m);
    case 'honors': return honorsWin(c, m);
    default: throw new Error(route);
  }
}

// 生成 13/14 张整体手牌；先抽副露并从副露牌种以外的牌中抽暗手，避免 5 张同牌歧义
function randomState(total, rng) {
  const m = Math.floor(rng() * 5);
  const counts = new Int8Array(34);
  const melds = [];
  if (total - 3 * m < 0) return randomState(total, rng);
  const used = new Uint8Array(34);
  for (let i = 0; i < m; i++) {
    const kind = rng() < 0.25 ? 'kan' : 'pon';
    let id = Math.floor(rng() * 34);
    while (used[id] > 0) id = Math.floor(rng() * 34);
    const n = kind === 'kan' ? 4 : 3;
    used[id] = 1;
    melds.push({ kind, tiles: Array.from({ length: n }, () => ({ id })) });
  }
  let left = total - 3 * m;
  const available = [];
  for (let i = 0; i < 34; i++) if (!used[i]) available.push(i);
  // 以一定概率先放入一个 4 张同牌的牌种（保持总张数不变），覆盖暗杠/豪七/对对
  if (left >= 4 && rng() < 0.05) {
    const id = available[Math.floor(rng() * available.length)];
    counts[id] = 4;
    left -= 4;
  }
  while (left > 0) {
    const id = available[Math.floor(rng() * available.length)];
    if (counts[id] < 4) {
      counts[id]++;
      left--;
    }
  }
  return { counts, melds };
}

function tenpaiByEnumeration(route, counts, melds) {
  // 与 evaluateWin 的结构语义一致：不限制第 5 张的虚拟补牌，只看牌型是否成和
  for (let k = 0; k < 34; k++) {
    counts[k]++;
    const ok = routeWin(route, counts, melds);
    counts[k]--;
    if (ok) return true;
  }
  return false;
}

test('7 条路线向听与 evaluateWin 对拍（10 万随机 13/14 张手牌，0 偏差）', () => {
  const rng = makeRng(20261227);
  const N = 100000;
  for (let t = 0; t < N; t++) {
    const total = t % 2 === 0 ? 14 : 13;
    const { counts, melds } = randomState(total, rng);
    const isWinHand = total === 14;

    if (isWinHand) {
      // evaluateWin 只看 14 张手牌是否成和；把任意一张当作和牌张
      const ids = [];
      for (let i = 0; i < 34; i++) for (let k = 0; k < counts[i]; k++) ids.push(i);
      const winTile = ids.pop();
      const engineHit = !!evaluateWin(ids, melds, winTile, {});
      let anyRoute = false;
      for (const route of ROUTES) {
        const w = routeWin(route, counts, melds);
        if (w) anyRoute = true;
        const d = distance(route, counts, melds);
        if (d === -1) {
          assert.equal(w, true, `route=${route} 胡牌误报 t=${t} hand=${counts.join('')}`);
        } else {
          assert.equal(w, false, `route=${route} 胡牌漏报 t=${t} hand=${counts.join('')} d=${d}`);
          assert.ok(d >= 0, `route=${route} 未胡牌却 d=${d} t=${t}`);
        }
      }
      assert.equal(engineHit, anyRoute, `evaluateWin 与 7 路线胡牌并集不一致 t=${t}`);
    } else {
      for (const route of ROUTES) {
        const d = distance(route, counts, melds);
        const tenpai = tenpaiByEnumeration(route, counts, melds);
        if (tenpai) {
          assert.equal(d, 0, `route=${route} 听牌但向听=${d} t=${t} hand=${counts.join('')}`);
        } else {
          assert.notEqual(d, 0, `route=${route} 未听牌却向听 0 t=${t} hand=${counts.join('')}`);
          assert.ok(d >= 1 || d === Infinity, `route=${route} 未听牌却 d=${d} t=${t}`);
        }
      }
    }
  }

  // 13 张听牌状态再与 evaluateWin 的补牌成和语义直接对拍
  const rngTenpai = makeRng(11223344);
  for (let t = 0; t < 3000; t++) {
    const { counts, melds } = randomState(13, rngTenpai);
    const anyRouteTenpai = ROUTES.some((route) => distance(route, counts, melds) === 0);
    const ids = [];
    for (let i = 0; i < 34; i++) for (let k = 0; k < counts[i]; k++) ids.push(i);
    let engineTenpai = false;
    for (let k = 0; k < 34 && !engineTenpai; k++) {
      if (evaluateWin(ids, melds, k, {})) engineTenpai = true;
    }
    assert.equal(
      engineTenpai,
      anyRouteTenpai,
      `evaluateWin 听牌语义与 7 路线听牌并集不一致 t=${t} hand=${counts.join('')}`
    );
  }

  // 平胡向听额外和引擎旧实现对拍
  const rng2 = makeRng(998244353);
  for (let t = 0; t < 3000; t++) {
    const total = t % 2 === 0 ? 14 : 13;
    const { counts, melds } = randomState(total, rng2);
    assert.equal(
      distance('standard', counts, melds),
      yihuangStandardShanten(counts, melds.length),
      `standard 对拍引擎失败 t=${t} hand=${counts.join('')} m=${melds.length}`
    );
  }
});

test('对对胡 4 张同牌（暗杠牌/未杠四张）向听不忽略余张且与 evaluateWin 听牌一致', () => {
  const cases = [];
  // 4 张同牌 + 3 个刻子，13 张：余下的第 4 张不能当将，距离应为 1 而不是 0
  {
    const c = new Int8Array(34);
    c[0] = 4; c[9] = 3; c[18] = 3; c[27] = 3;
    cases.push({ c, m: [], expect: 1 });
  }
  // 3 个刻子(含杠副露) + 4 张同牌暗手
  {
    const c = new Int8Array(34);
    c[1] = 4;
    const m = [
      { kind: 'pon', tiles: [{ id: 9 }, { id: 9 }, { id: 9 }] },
      { kind: 'pon', tiles: [{ id: 18 }, { id: 18 }, { id: 18 }] },
      { kind: 'pon', tiles: [{ id: 27 }, { id: 27 }, { id: 27 }] }
    ];
    cases.push({ c, m, expect: 1 });
  }
  // 已暗杠（作为副露）：10 张暗手 = 3 刻子 + 1 单张 → 单骑听牌 0
  {
    const c = new Int8Array(34);
    c[3] = 3; c[12] = 3; c[21] = 3; c[30] = 1;
    const m = [{ kind: 'kan', kanType: 'ankan', open: false, tiles: [{ id: 0 }, { id: 0 }, { id: 0 }, { id: 0 }] }];
    cases.push({ c, m, expect: 0 });
  }
  for (const { c, m, expect } of cases) {
    const d = distance('triplets', c, m);
    assert.equal(d, expect);
    // 14 张补一张的胡牌/听牌枚举验证
    const mExp = m.length;
    const isWin14 = (() => {
      for (let k = 0; k < 34; k++) {
        if (c[k] >= 4) continue;
        c[k]++;
        const w = toitoiWin(c, m);
        c[k]--;
        if (w) return true;
      }
      return false;
    })();
    assert.equal(isWin14, d === 0, `triplets 听牌枚举不一致 expect=${expect} d=${d}`);
    void mExp;
  }
});

test('改良专项：十六摸四打六 -> 十四，直接进张与改良不混算', () => {
  const c = new Int8Array(34);
  // 万 1、6；筒 1、4、7；索 1、4、7；东南西北中
  for (const id of [0, 5, 9, 12, 15, 18, 21, 24, 27, 28, 29, 30, 31]) c[id] = 1;
  const left = new Int8Array(34);
  for (let i = 0; i < 34; i++) left[i] = 4 - c[i];

  const r = analyze('lan', c, left, []);
  assert.equal(r.shanten, 0);
  assert.deepEqual(r.direct, [8, 32, 33]); // 9 万、发、白
  assert.equal(r.outs, left[8] + left[32] + left[33]); // 12

  const imp = r.improvements.find((x) => x.draw === 3 && x.cut === 5); // 摸 4 万打 6 万
  assert.ok(imp, '必须识别摸 4 万打 6 万改良');
  assert.equal(imp.outs, left[6] + left[7] + left[8] + left[32] + left[33]); // 7/8/9 万 + 发 + 白 = 20
  assert.equal(r.improveCount, 3);
  assert.equal(r.improveGain, 64);
  assert.equal(r.gain, r.improveGain);
  // 直接进张不得混入 improvements
  for (const x of r.improvements) assert.ok(!r.direct.includes(x.draw));
  // 所有改良的摸牌都必须是同向听（draw 本身不是直接有效张），且改良后进张确实变宽
  for (const x of r.improvements) {
    assert.ok(x.outs > r.outs);
  }

  // 平胡 analyze 也检查同向听判定与直接/改良互斥
  const rng = makeRng(424242);
  for (let t = 0; t < 60; t++) {
    const { counts } = randomState(13, rng);
    const p = new Int8Array(34);
    for (let i = 0; i < 34; i++) p[i] = Math.max(0, 2 - counts[i]);
    const a = analyze('standard', counts, p, []);
    if (!a) continue;
    for (const d of a.direct) {
      counts[d]++;
      assert.ok(distance('standard', counts, []) < a.shanten);
      counts[d]--;
      assert.ok(!a.improvements.some((x) => x.draw === d));
    }
    for (const x of a.improvements) {
      assert.ok(x.outs > a.outs);
      assert.ok(p[x.draw] > 0);
      counts[x.draw]++;
      assert.equal(distance('standard', counts, []), a.shanten, '改良摸牌本身不能改变向听');
      counts[x.cut]--;
      assert.equal(distance('standard', counts, []), a.shanten, '改良切牌后向听应保持不变');
      const pool2 = Int8Array.from(p);
      pool2[x.draw]--;
      const after = analyze('standard', counts, pool2, []);
      assert.equal(after.outs, x.outs, '切牌后的直接进张枚数应与记录一致');
      counts[x.cut]++;
      counts[x.draw]--;
    }
  }
});

test('标准形 analyze 与朴素穷举实现一致（含副露）', () => {
  const rng = makeRng(13579);
  function naive(route, counts, left, m) {
    const c = Int8Array.from(counts);
    const pool = Int8Array.from(left);
    const sh0 = distance(route, c, m);
    if (!Number.isFinite(sh0)) return null;
    const direct = [];
    let outs = 0;
    for (let d = 0; d < 34; d++) {
      if (pool[d] <= 0 || c[d] >= 4) continue;
      c[d]++;
      if (distance(route, c, m) < sh0) {
        direct.push(d);
        outs += pool[d];
      }
      c[d]--;
    }
    const improvements = [];
    let improveCount = 0;
    let improveGain = 0;
    for (let d = 0; d < 34; d++) {
      const pd = pool[d];
      if (pd <= 0 || c[d] >= 4 || direct.includes(d)) continue;
      c[d]++;
      pool[d]--;
      let best = outs;
      let bestCut = -1;
      for (let j = 0; j < 34; j++) {
        if (j === d || c[j] <= 0) continue;
        c[j]--;
        if (distance(route, c, m) === sh0) {
          let n = 0;
          for (let k = 0; k < 34; k++) {
            if (pool[k] <= 0 || c[k] >= 4) continue;
            c[k]++;
            if (distance(route, c, m) < sh0) n += pool[k];
            c[k]--;
          }
          if (n > best) {
            best = n;
            bestCut = j;
          }
        }
        c[j]++;
      }
      pool[d]++;
      c[d]--;
      if (bestCut >= 0) {
        improvements.push({ draw: d, cut: bestCut, outs: best });
        improveCount++;
        improveGain += (best - outs) * pd;
      }
    }
    return { shanten: sh0, direct, outs, improvements, improveCount, improveGain, gain: improveGain };
  }

  for (let t = 0; t < 40; t++) {
    const mcount = t % 5;
    if (13 - 3 * mcount < 0) continue;
    const { counts, melds } = randomState(13, rng); // 随机副露数可能不同，改为构造对应数量
    const m = melds.slice(0, mcount).map((x) => ({ kind: x.kind, tiles: x.tiles }));
    while (m.length < mcount) m.push({ kind: 'pon', tiles: [{ id: 33 }, { id: 33 }, { id: 33 }] });
    // 让暗手数量与副露数匹配
    let sum = 0;
    for (let i = 0; i < 34; i++) sum += counts[i];
    const target = 13 - 3 * mcount;
    const cc = Int8Array.from(counts);
    let diff = sum - target;
    for (let i = 33; i >= 0 && diff > 0; i--) {
      while (cc[i] > 0 && diff > 0) { cc[i]--; diff--; }
    }
    for (let i = 0; i < 34 && diff < 0; i++) {
      while (cc[i] < 4 && diff < 0) { cc[i]++; diff++; }
    }
    const left = new Int8Array(34);
    for (let i = 0; i < 34; i++) left[i] = Math.max(0, 4 - cc[i]);
    const got = analyze('standard', cc, left, m);
    const exp = naive('standard', cc, left, m);
    assert.deepEqual(got, exp, `标准形 analyze 与穷举不一致 t=${t}`);
  }
});

test('性能：distance/analyze(standard) 低于 P0 验收线', (t) => {
  const rng = makeRng(20260101);
  const hands = [];
  for (let i = 0; i < 200; i++) {
    const counts = new Int8Array(34);
    for (let k = 0; k < 13; k++) {
      let id = Math.floor(rng() * 34);
      while (counts[id] >= 4) id = Math.floor(rng() * 34);
      counts[id]++;
    }
    const left = new Int8Array(34);
    for (let k = 0; k < 34; k++) left[k] = Math.max(0, 4 - counts[k]);
    hands.push({ counts, left });
  }

  // 预热查表缓存
  for (let i = 0; i < 40; i++) analyze('standard', hands[i].counts, hands[i].left, []);

  let t0 = process.hrtime.bigint();
  for (let i = 0; i < 10000; i++) distance('standard', hands[i % hands.length].counts, []);
  const distUs = Number(process.hrtime.bigint() - t0) / 1000 / 10000;

  t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) analyze('standard', hands[i].counts, hands[i].left, []);
  const analyzeMs = Number(process.hrtime.bigint() - t0) / 1e6 / 200;

  t.diagnostic(`distance('standard') 平均 ${distUs.toFixed(3)} µs/次`);
  t.diagnostic(`analyze('standard') 平均 ${analyzeMs.toFixed(3)} ms/次`);
  assert.ok(distUs < 3, `distance 太慢: ${distUs} µs`);
  assert.ok(analyzeMs < 0.5, `analyze 太慢: ${analyzeMs} ms`);
});

test('编码器：Mortal 式 (C,34) 形状、取值范围与防泄漏', () => {
  const g = new Game({ humanSeat: -1 });
  assert.equal(g.phase, 'TURN');
  const seat = g.currentSeat;
  assert.equal(enc.WIDTH, 34);
  assert.ok(enc.CHANNELS >= 240 && enc.CHANNELS <= 300);

  const checkLeak = (game) => {
    const before = Buffer.from(enc.encode(game, seat));
    assert.equal(before.length, enc.CHANNELS * enc.WIDTH);
    for (let i = 0; i < before.length; i++) assert.ok(before[i] >= 0 && before[i] <= 255);

    // 交换三家暗手（轮换并反转），反转未摸牌山顺序，同时翻转对手私有标记
    const others = [0, 1, 2, 3].filter((s) => s !== seat);
    const saved = others.map((s) => game.players[s].hand);
    for (let i = 0; i < others.length; i++) {
      game.players[others[i]].hand = saved[(i + 1) % saved.length].slice().reverse();
      game.players[others[i]].tempFuriten = !game.players[others[i]].tempFuriten;
    }
    game.liveWall.reverse();

    const after = Buffer.from(enc.encode(game, seat));
    assert.deepEqual(after, before, '编码读取了隐藏信息（对手暗手/牌山顺序/对手私有状态）');
    return before;
  };

  const first = checkLeak(g);
  // 应该有非零特征（手牌/未见/场况/路线）
  assert.ok(first.some((v) => v !== 0));

  // 走几步公开对局后再测一次，覆盖舍牌、摸切、路线平面
  const g2 = new Game({ humanSeat: -1 });
  const seat2 = g2.currentSeat;
  while (g2.phase !== 'END' && g2.totalDiscards < 10) g2.stepAI();
  if (g2.phase !== 'END') {
    const before = Buffer.from(enc.encode(g2, seat2));
    const others = [0, 1, 2, 3].filter((s) => s !== seat2);
    const saved = others.map((s) => g2.players[s].hand);
    for (let i = 0; i < others.length; i++) {
      g2.players[others[i]].hand = saved[(i + 1) % saved.length].slice().reverse();
    }
    g2.liveWall.reverse();
    const after = Buffer.from(enc.encode(g2, seat2));
    assert.deepEqual(after, before, '对局进行中编码读取了隐藏信息');
    // 舍牌通道区域应有非零值
    let discardNonZero = false;
    for (let ch = enc.C_DISCARD; ch < enc.C_DISCARD + 172; ch++) {
      for (let t = 0; t < 34; t++) if (before[ch * 34 + t] !== 0) discardNonZero = true;
    }
    assert.ok(discardNonZero, '走过舍牌后舍牌时序平面应该非零');
  }

  // 对四个座位都能编码且形状/范围正确
  const g3 = new Game({ humanSeat: -1 });
  for (let s = 0; s < 4; s++) {
    const buf = enc.encode(g3, s);
    assert.equal(buf.length, enc.CHANNELS * enc.WIDTH);
    assert.ok(buf.some((v) => v !== 0));
  }
});
