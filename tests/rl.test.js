'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Game} = require('../js/yihuang');
const {createRoundWall} = require('../js/fair');
const {observe, select, WIDTH} = require('../training/rl/actor');
const {randomFor, checkRound} = require('../training/rl/check');
const {simulate} = require('../training/sim');
const v2 = require('../training/rl/v2.json');
const {match} = require('../training/rl/match');
const zero = {layers:[{weight:[Array(WIDTH-1).fill(0)],bias:[0]}]};

function game() {
  const g = new Game({humanSeats:[]});
  g.nextDealerSeat = 0;
  g.startRound(createRoundWall('yh-obs-test'));
  return g;
}

test('策略不依赖对方暗手、未来摸牌或其他人的应答', () => {
  const g = game();
  const a = observe(g,0);
  assert.ok(a.x.every(row => row.length===WIDTH && row.every(Number.isFinite)));
  g.liveWall.reverse();
  for (const p of g.players.slice(1)) {
    p.hand = [];
    p.tempFuriten = true;
  }
  assert.deepEqual(observe(g,0),a);
  const w={seat:0, canPon:true,canDaiminkan:false,canRon:false};
  g.pendingCall={fromSeat:1,tile:g.players[0].hand[0],responses:{}};
  const before=observe(g,0,w);
  g.pendingCall.responses[3]={type:'ron'};
  assert.deepEqual(observe(g,0,w),before);
});

test('训练按合法动作归一化抽样，贪心评估选择最高分', () => {
  const obs=observe(game(),0);
  const scores=obs.x.map(row=>row[0]);
  const z=scores.reduce((s,v)=>s+Math.exp(v),0);
  const rng=randomFor(420);
  for (let i=0;i<100;i++) {
    const {index,logp}=select(zero,obs,rng);
    assert.ok(Math.abs(logp-(scores[index]-Math.log(z)))<1e-8);
  }
  assert.equal(select(zero,obs).index,scores.indexOf(Math.max(...scores)));
});

test('碰后无杠与自摸，荣和可用时固定选择荣和', () => {
  const g=game();
  g.mustDiscardAfterPon=true;
  assert.ok(observe(g,0).legal.every(a=>a.type==='discard'));
  assert.deepEqual(observe(g,0,{canRon:true,canPon:true}).legal,[{type:'ron'}]);
});

test('冻结策略的输入维度正确，能以四个座位连续轮庄', () => {
  assert.equal(v2.version,'yh-ppo-v2');
  assert.equal(v2.layers[0].weight[0].length,WIDTH-1);
  for (let seat=0;seat<4;seat++) {
    const series=match(v2,seat,seat%2?'rules':'v1','rl-test-frozen',3);
    assert.equal(series.length,3);
    assert.equal(series[0].dealer,seat===0);
    for (const r of series) assert.equal(r.net,r.hu+r.kan+r.burn);
  }
});

test('同种子自我对局可以复现，逐枚计数检查能发现重牌', () => {
  function run() {
    const rng=randomFor(11);
    return simulate('yh-reproduce',null,-1,null,(g,s,w)=>{
      const obs=observe(g,s,w);
      return obs.legal[select(zero,obs,rng).index];
    },g=>{
      checkRound(g);
      g.players[0].hand.push(g.players[1].hand[0]);
      assert.throws(()=>checkRound(g),/invalid tile/);
    }).deltas;
  }
  assert.deepEqual(run(),run());
});
