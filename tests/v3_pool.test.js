'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { distance, analyze } = require('../training/v3/routes');
const {
  styles,
  EXTREME_STYLES,
  P2_DEMO_WEIGHTS,
  P45_OPPONENT_WEIGHTS,
  weightedStyle,
  choose
} = require('../training/v3/pool');
const { runWall } = require('../training/v3/p1');

function rngFrom(seed) {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 4294967296;
  };
}

function fakeGame(handCounts, melds = []) {
  const hand = [];
  for (let id = 0; id < 34; id++) {
    for (let k = 0; k < handCounts[id]; k++) hand.push({ id });
  }
  const empty = { seat: 1, hand: [], melds: [], discards: [], tempFuriten: 0 };
  return {
    players: [
      { seat: 0, hand, melds, discards: [], tempFuriten: 0 },
      empty,
      { ...empty, seat: 2 },
      { ...empty, seat: 3 }
    ],
    pendingCall: null,
    liveWall: new Array(20)
  };
}

function discardLegal(handCounts) {
  const legal = [];
  for (let id = 0; id < 34; id++) {
    if (handCounts[id] > 0) legal.push({ type: 'discard', tileId: id, tileUid: id });
  }
  return legal;
}

test('P1 配比定稿：P2 示范与 P4/P5 对手池权重合法', () => {
  assert.ok(styles.includes('balanced'));
  assert.deepEqual(EXTREME_STYLES, ['lan', 'pairs', 'speed', 'pure', 'triplets', 'attack', 'careful']);

  const sum2 = Object.values(P2_DEMO_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum2 - 1) < 1e-9);
  assert.equal(P2_DEMO_WEIGHTS.v2, 0.40);
  assert.equal(P2_DEMO_WEIGHTS.balanced, 0.35);
  assert.equal(P2_DEMO_WEIGHTS.rules, 0.10);
  const extreme2 = EXTREME_STYLES.reduce((a, s) => a + P2_DEMO_WEIGHTS[s], 0);
  assert.ok(Math.abs(extreme2 - 0.15) < 1e-9);
  assert.equal(P2_DEMO_WEIGHTS.v1, undefined);

  const sum45 = Object.values(P45_OPPONENT_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum45 - 1) < 1e-9);
  assert.ok(P45_OPPONENT_WEIGHTS.selfplay >= 0.5);
  assert.ok(P45_OPPONENT_WEIGHTS.v3Snapshot > 0);
  const extreme45 = EXTREME_STYLES.reduce((a, s) => a + P45_OPPONENT_WEIGHTS[s], 0);
  assert.ok(Math.abs(extreme45 - 0.10) < 1e-9);

  const r1 = rngFrom(123);
  const r2 = rngFrom(123);
  for (let i = 0; i < 50; i++) {
    assert.equal(weightedStyle(P2_DEMO_WEIGHTS, r1), weightedStyle(P2_DEMO_WEIGHTS, r2));
  }
});

test('balanced 暗杠/补杠回归：distance 必须传副露数组，不再恒为 false', () => {
  // 暗杠：4 张 1 万 + 其余 10 张；杠后向听不劣于杠前，balanced 必须选择 ankan。
  const ankanCounts = [4, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1];
  const cA = Int8Array.from(ankanCounts);
  const gA = fakeGame(cA, []);
  const legalA = [{ type: 'ankan', tileId: 0 }, ...discardLegal(cA)];
  const leftA = new Array(34).fill(2); leftA[0] = 0;
  const actA = choose('balanced', gA, 0, null, rngFrom(7), legalA, leftA);
  assert.equal(actA.type, 'ankan', 'balanced 应保留合法的暗杠选项');
  assert.equal(actA.tileId, 0);

  // 补杠：已有 1 万碰，手里第 4 张 1 万；补杠不改变副露数，balanced 必须选择 kakan。
  const kakanCounts = [1, 0, 0, 1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0];
  const cK = Int8Array.from(kakanCounts);
  const meldsK = [{ kind: 'pon', open: true, kanType: null, tiles: [{ id: 0 }, { id: 0 }, { id: 0 }] }];
  const gK = fakeGame(cK, meldsK);
  const legalK = [{ type: 'kakan', tileId: 0 }, ...discardLegal(cK)];
  const leftK = new Array(34).fill(2); leftK[0] = 0;
  const actK = choose('balanced', gK, 0, null, rngFrom(7), legalK, leftK);
  assert.equal(actK.type, 'kakan', 'balanced 应保留合法的补杠选项');
  assert.equal(actK.tileId, 0);
});

test('pure 不会暗杠非本门杂牌毁清一色', () => {
  const counts = new Int8Array(34);
  counts[0] = 1; counts[1] = 1; counts[2] = 1; counts[4] = 1; counts[5] = 1; // 5 万
  counts[18] = 4; // 3条 四张（杂门）
  counts[27] = 1; counts[28] = 1; // 东、南
  const melds = [{ kind: 'pon', open: true, tiles: [{ id: 6 }, { id: 6 }, { id: 6 }] }];
  // 本门万；手牌 5+4+2=11 = 14-3
  const g = fakeGame(counts, melds);
  const legal = [{ type: 'ankan', tileId: 18 }, ...discardLegal(counts)];
  const left = new Array(34).fill(2);
  const act = choose('pure', g, 0, null, rngFrom(7), legal, left);
  assert.equal(act.type, 'discard', '非本门暗杠必须跳过改为弃牌');
  // 本门四张暗杠可以杠
  const g2 = fakeGame(counts, melds);
  const legal2 = [{ type: 'ankan', tileId: 0 }, ...discardLegal(counts)];
  const act2 = choose('pure', g2, 0, null, rngFrom(7), legal2, left);
  assert.equal(act2.type, 'ankan');
  assert.equal(act2.tileId, 0);
  void distance;
});

test('pairs 保护对子/豪七四张，按未见枚数打掉最死孤张', () => {
  const counts = new Int8Array(34);
  // 4 对（东4张=豪七2对 + 南对 + 西对）+ 6 个互不相连孤张
  counts[27] = 4;
  counts[28] = 2;
  counts[29] = 2;
  for (const id of [3, 9, 15, 21, 24, 31]) counts[id] = 1;
  let sum = 0;
  for (let i = 0; i < 34; i++) sum += counts[i];
  assert.equal(sum, 14);
  assert.equal(distance('pairs', counts, []), 2);
  const g = fakeGame(counts);
  const legal = discardLegal(counts);
  const left = new Array(34).fill(3);
  left[3] = 0; // 4索已见光，是最死孤张
  left[31] = 1;
  // 确保随机噪声不改变最死孤张的选择
  for (let t = 0; t < 8; t++) {
    const act = choose('pairs', g, 0, null, rngFrom(100 + t), legal, left);
    assert.equal(act.type, 'discard');
    assert.equal(counts[act.tileId], 1, '必须从孤张中切牌，不拆对子/四张');
    assert.equal(act.tileId, 3, '应打掉未见枚数最少的孤张');
  }

  // 手里有刻子时，同枚数潜力下保留刻子摸第四张的豪七潜力
  const c2 = new Int8Array(34);
  c2[27] = 3; // 刻子，第四张未见=1
  c2[28] = 2;
  c2[29] = 2;
  for (const id of [3, 6, 9, 12, 15, 21]) c2[id] = 1; // 3+2+2+6=13? 需 14 张
  c2[24] = 1;
  const g2 = fakeGame(c2);
  const left2 = new Array(34).fill(3);
  left2[27] = 1; // 刻子第四张还剩 1 枚
  left2[3] = 1; // 与刻子同为 1 枚潜力，应打孤张保留豪七潜力
  const act2 = choose('pairs', g2, 0, null, rngFrom(3), discardLegal(c2), left2);
  assert.equal(c2[act2.tileId], 1, '不应拆对子');
  assert.notEqual(act2.tileId, 27, '同等潜力优先保留刻子第四张的豪七潜力');
});

test('lan 风格接入 analyze(lan) 的改良增益：十六摸四打六', () => {
  // 与 P0 改良用例一致的 13 张听牌 + 摸到 4 万
  const base = [0, 5, 9, 12, 15, 18, 21, 24, 27, 28, 29, 30, 31];
  const c14 = new Int8Array(34);
  for (const id of base) c14[id] = 1;
  c14[3] = 1; // 摸到 4 万 -> 14 张
  const g = fakeGame(c14);
  const legal = discardLegal(c14);
  const left = new Int8Array(34);
  for (let i = 0; i < 34; i++) left[i] = 4 - c14[i];
  // 确认 routes.analyze 语义：打 6 万留下 1/4 万可改良出 20 枚进张
  const cCut6 = Int8Array.from(c14);
  cCut6[5]--;
  const a6 = analyze('lan', cCut6, left, []);
  const cCut4 = Int8Array.from(c14);
  cCut4[3]--;
  const a4 = analyze('lan', cCut4, left, []);
  assert.equal(a6.shanten, 0);
  assert.ok(a6.outs + a6.improveGain * 0.03 > a4.outs + a4.improveGain * 0.03);

  const act = choose('lan', g, 0, null, rngFrom(11), legal, left);
  assert.equal(act.type, 'discard');
  assert.equal(act.tileId, 5, '十六摸四应打六万保留一四万改良');
});

test('所有风格走确定性 rng、防 Math.random，同种子跨线程复跑一致', () => {
  const orig = Math.random;
  Math.random = () => {
    throw Error('pool/p1 must not call Math.random');
  };
  try {
    // walls 0..4 覆盖全部 11 种风格
    for (let w = 0; w < 5; w++) {
      const r = runWall(w, 24680);
      assert.equal(r.rows.length, 4);
      for (const row of r.rows) {
        assert.equal(row.games, 4);
        assert.ok(Number.isInteger(row.net));
      }
    }
    const a = runWall(0, 24680);
    const b = runWall(0, 24680);
    assert.deepEqual(a, b);
  } finally {
    Math.random = orig;
  }
});
