'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Game} = require('../js/yihuang');
const {candidates, features, choose, replayOptions, replayTurn} = require('../training/policy');
const {simulate} = require('../training/sim');
const model = require('../training/v1.json');

test('更换对手暗手和牌山顺序不改变推理输入', () => {
  const g = new Game({humanSeat:-1});
  const seat = g.currentSeat;
  const input = () => features(g, seat, null, candidates(g, seat));
  const before = input();
  g.liveWall.reverse();
  for (const p of g.players) if (p.seat !== seat) p.hand = [];
  assert.deepEqual(input(), before);
  assert.ok(before.every(row => row.length === 31 && row.every(Number.isFinite)));
});

test('碰后只提供手切，过胡时没有荣和候选', () => {
  const g = new Game({humanSeat:-1});
  const seat = g.currentSeat;
  g.mustDiscardAfterPon = true;
  g.players[seat].hand = [0,0,0,0,1,2,3,4,5,6,7].map((id,uid)=>({id,uid}));
  assert.equal(candidates(g,seat).length,8);
  assert.equal(choose(model,g,seat).type,'discard');
  assert.deepEqual(candidates(g,seat,{canPon:true,canRon:false}).map(a=>a.type),['pon','skip']);
});

test('回放没有临时振听字段，摸牌后推理应与实时引擎相同', () => {
  const g = new Game({humanSeat:-1});
  const seat = g.currentSeat;
  const state = {
    currentSeat:seat, dealerSeat:g.dealerSeat, wallRemain:g.liveWall.length,
    players:g.players.map(({hand,melds,discards})=>({hand,melds,discards}))
  };
  const live=choose(model,g,seat);
  assert.ok(live);
  assert.deepEqual(replayTurn(model,state),live);
  const options = replayOptions(model,state);
  assert.deepEqual(options[0].action,live);
  assert.ok(Math.abs(options.reduce((sum,o)=>sum+o.probability,0)-1)<1e-12);
  assert.ok(options.every((o,i)=>o.probability>=0 && (!i || o.probability<=options[i-1].probability)));
  assert.deepEqual(replayOptions(model,{...state,wallRemain:null}),[]);
});

test('回放按牌种分配概率，重复牌不重复计入，极大分数仍稳定', () => {
  const g = new Game({humanSeat:-1});
  const seat = g.currentSeat;
  const state = {currentSeat:seat, dealerSeat:g.dealerSeat, players:g.players,
    wallRemain:g.liveWall.length, mustDiscardAfterPon:true};
  g.players[seat].hand = [0,0,0,0,1,2,3,4,5,6,7].map((id,uid)=>({id,uid}));
  const equal = {layers:[{weight:[Array(31).fill(0)],bias:[1000]}]};
  const options = replayOptions(equal,state);
  assert.deepEqual(options.map(o=>o.action.tileId),[0,1,2,3,4,5,6,7]);
  assert.ok(options.every(o=>o.action.type==='discard' && o.probability===1/8));
});

test('模型四席轮换均可完局，同种子同席位重放结果相同', () => {
  for (let seat=0;seat<4;seat++) {
    const run = () => simulate('test-v1', model, seat).deltas;
    const deltas = run();
    assert.equal(deltas.reduce((a,b)=>a+b),0);
    assert.deepEqual(run(), deltas);
  }
});

test('Game 接入 aiPolicy 后四家 AI 全程使用训练模型完局且严格零和', () => {
  let policyCalls = 0;
  const wrappedPolicy = {
    model,
    choose: (m, g, s, w) => { policyCalls++; return choose(m, g, s, w); }
  };
  const g = new Game({ humanSeats: [], aiPolicy: wrappedPolicy });
  let steps = 0;
  while (g.phase !== 'ROUND_END' && steps++ < 500) g.stepAI();
  assert.equal(g.phase, 'ROUND_END');
  assert.ok(policyCalls > 0);
  assert.equal(g.players.reduce((sum, p) => sum + p.score, 0), 0);
});
