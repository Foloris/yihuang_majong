'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const enc = require('../training/v3/encode');
const { analyze } = require('../training/v3/routes');
const { analyzeFast } = require('../training/v3/route_fast');

const t = (id) => ({ id });
const tiles = (id, n) => Array.from({ length: n }, () => t(id));

function baseGame() {
  const hand0 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(t);
  const players = [0, 1, 2, 3].map((s) => ({
    seat: s,
    hand: s === 0 ? hand0 : [],
    melds: [],
    discards: [],
    score: s === 0 ? 0 : 100,
    tempFuriten: false,
  }));
  return {
    phase: 'TURN',
    currentSeat: 0,
    dealerSeat: 0,
    totalDiscards: 0,
    liveWall: new Array(70).fill(null),
    players,
    pendingCall: null,
    mustDiscardAfterPon: false,
    rinshanDrawFlag: false,
  };
}

test('encode P3：三家分立副露（碰/直杠/补杠/暗杠数，暗杠不泄漏牌种）', () => {
  const g = baseGame();
  g.players[1].melds = [{ kind: 'pon', open: true, kanType: null, tiles: tiles(5, 3) }];
  g.players[2].melds = [
    { kind: 'kan', open: true, kanType: 'daiminkan', tiles: tiles(10, 4) },
    { kind: 'kan', open: true, kanType: 'kakan', tiles: tiles(20, 4) },
  ];
  g.players[3].melds = [{ kind: 'kan', open: false, kanType: 'ankan', tiles: tiles(30, 4) }];
  const f = enc.encode(g, 0, { events: [] });
  const ch = (base, local, tile) => f[(enc.B_PUBLIC + base + local) * enc.WIDTH + tile];
  const flag = (base, local) => f[(enc.B_PUBLIC + base + local) * enc.WIDTH];
  // r=0 下家(seat1): pon 5
  assert.equal(ch(5, 0, 5), 1);
  assert.equal(ch(5, 1, 5), 0);
  assert.equal(flag(5, 3), 1); // 副露数
  assert.equal(flag(5, 4), 0); // 暗杠数
  // r=1 对家(seat2): daiminkan 10 + kakan 20
  assert.equal(ch(10, 1, 10), 1);
  assert.equal(ch(10, 2, 20), 1);
  assert.equal(flag(10, 3), 2);
  assert.equal(flag(10, 4), 0);
  // r=2 上家(seat3): 暗杠 30 —— 只计数，不暴露牌种
  assert.equal(flag(15, 3), 1);
  assert.equal(flag(15, 4), 1);
  for (let tile = 0; tile < 34; tile++) {
    assert.equal(ch(15, 0, tile), 0);
    assert.equal(ch(15, 1, tile), 0);
    assert.equal(ch(15, 2, tile), 0);
  }
});

test('encode P3：CALL_WAIT 牌种/来源相对座位/抢杠/鸣牌标志', () => {
  const g = baseGame();
  g.phase = 'CALL_WAIT';
  g.players[0].hand = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(t);
  g.pendingCall = { kind: 'discard', fromSeat: 2, tile: t(12), waiters: [{ seat: 0 }, { seat: 3 }] };
  let f = enc.encode(g, 0, { events: [] });
  const cw = (local, tile = 0) => f[(enc.CALL_WAIT + local) * enc.WIDTH + tile];
  assert.equal(cw(0, 12), 1);
  for (let tile = 0; tile < 34; tile++) if (tile !== 12) assert.equal(cw(0, tile), 0);
  assert.equal(cw(1), 0); // 来源非下家
  assert.equal(cw(2), 1); // 来源对家(rel=2)
  assert.equal(cw(3), 0);
  assert.equal(cw(4), 0); // 非抢杠
  assert.equal(cw(5), 1); // 鸣牌响应
  g.pendingCall.kind = 'chankan';
  f = enc.encode(g, 0, { events: [] });
  assert.equal(f[(enc.CALL_WAIT + 4) * enc.WIDTH], 1);
  // 非鸣牌回合该区应全 0
  const g2 = baseGame();
  const f2 = enc.encode(g2, 0, { events: [] });
  for (let ch = enc.CALL_WAIT; ch < enc.CALL_WAIT + enc.CALL_WAIT_COUNT; ch++) {
    for (let tile = 0; tile < 34; tile++) assert.equal(f2[ch * enc.WIDTH + tile], 0);
  }
});

test('encode P3：真实事件序 prior 计入碰/杠亮出的公开牌', () => {
  const g = baseGame();
  const events = [
    ['discard', 1, 3, 0, null],       // 下家手切 3：prior=0
    ['pon', 2, 3, null, 1],           // 对家碰 3：亮出 2 张 → seen[3]=3
    ['discard', 3, 3, 1, null],       // 上家摸切 3：prior=3
  ];
  const f = enc.encode(g, 0, { events });
  const order = (r, d, tile) => f[(enc.C_DISCARD + r * 20 + d) * enc.WIDTH + tile];
  const prior = (r, d, tile) => f[(enc.C_DISCARD + 80 + r * 20 + d) * enc.WIDTH + tile];
  // r=0 下家(seat1)
  assert.equal(order(0, 0, 3), 1);
  assert.equal(prior(0, 0, 3), 1); // 1 + prior(0)
  // r=2 上家(seat3)
  assert.equal(order(2, 0, 3), 2); // 摸切
  assert.equal(prior(2, 0, 3), 4); // 1 + 3（舍牌 + 碰亮出的 2 张）
  // 连续摸切长度 r=2 为 1，r=0 为 0
  assert.equal(f[(enc.C_DISCARD + 164 + 2) * enc.WIDTH], 1);
  assert.equal(f[(enc.C_DISCARD + 164 + 0) * enc.WIDTH], 0);
});

test('encode P3：完整 encode 的 D_ROUTE 与 encodeRoutePlanes 逐字节一致（偏移不为 0 时）', () => {
  const g = baseGame();
  const full = enc.encode(g, 0, { events: [] });
  const planes = enc.encodeRoutePlanes(g, 0, { events: [] });
  let nonzero = 0;
  for (let i = 0; i < planes.length; i++) {
    const ch = enc.D_ROUTE + Math.floor(i / enc.WIDTH);
    assert.equal(full[ch * enc.WIDTH + (i % enc.WIDTH)], planes[i], `byte ${i}`);
    if (planes[i]) nonzero++;
  }
  assert.ok(nonzero > 0, 'D_ROUTE 不应全为 0');
});

test('route_fast 与 routes.analyze 逐字段一致', () => {
  let x = 42;
  const rnd = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
  const ROUTES = ['standard', 'lan', 'stars', 'pairs', 'pure', 'triplets', 'honors'];
  for (let trial = 0; trial < 150; trial++) {
    const c = new Int8Array(34);
    let sum = 0;
    while (sum < 13 + (trial % 2)) {
      const id = Math.floor(rnd() * 34);
      if (c[id] >= 4) continue;
      c[id]++; sum++;
    }
    const left = new Int8Array(34);
    for (let i = 0; i < 34; i++) left[i] = Math.max(0, Math.min(4 - c[i], Math.floor(rnd() * 5)));
    for (const r of ROUTES) {
      const a = analyze(r, c, left, []);
      const b = analyzeFast(r, c, left, []);
      if (a == null || b == null) { assert.equal(a, b, r); continue; }
      for (const k of ['shanten', 'outs', 'improveCount', 'improveGain']) {
        assert.equal(b[k], a[k], `${r}.${k} trial ${trial}`);
      }
    }
  }
});
