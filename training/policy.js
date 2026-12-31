'use strict';
const YihuangPolicy = (() => {
const engine = typeof module !== 'undefined' && module.exports
  ? require('../js/yihuang') : window.YihuangMahjong;
const {yihuangStandardShanten} = engine;
const kinds = ['discard','ankan','kakan','pon','kan','skip','ron','tsumo'];

// 只为合法动作打分。同种牌没有赤牌区别，出牌按牌种去重。
function candidates(g, seat, waiter) {
  const me = g.players[seat];
  const actions = [];
  if (waiter) {
    if (waiter.canRon) actions.push({type:'ron'});
    if (waiter.canDaiminkan) actions.push({type:'kan'});
    if (waiter.canPon) actions.push({type:'pon'});
    actions.push({type:'skip'});
  } else {
    const a = g.getAvailableTurnActions(seat);
    if (a.canTsumo) actions.push({type:'tsumo'});
    for (const tileId of a.ankanOptions) actions.push({type:'ankan',tileId});
    for (const tileId of a.kakanOptions) actions.push({type:'kakan',tileId});
    const seen = new Set();
    for (const t of me.hand) {
      if (!seen.has(t.id)) actions.push({type:'discard',tileUid:t.uid,tileId:t.id});
      seen.add(t.id);
    }
  }
  return actions;
}

function shape(counts, melds) {
  const suits = [0,0,0,0];
  let pairs=0, triples=0, doubles=0, spaced=0, adj=0, gap=0, middle=0;
  let prev=-9;
  for (let i=0;i<34;i++) {
    const n=counts[i], pos=i%9;
    if (pos===0) prev=-9;
    if (!n) continue;
    suits[Math.floor(i/9)]+=n;
    if (i>=27 || i-prev>=3) { spaced++; prev=i; }
    pairs+=Math.floor(n/2);
    if (n>=3) triples++;
    else if (n===2) doubles++;
    else if (i<27) {
      if (pos>0 && counts[i-1]) adj++;
      if (pos<8 && counts[i+1]) adj++;
      if (pos>1 && counts[i-2]) gap++;
      if (pos<7 && counts[i+2]) gap++;
      if (pos>=2 && pos<=6) middle++;
    }
  }
  for (const id of melds) suits[Math.floor(id/9)]+=3;
  return [yihuangStandardShanten(counts, melds.length),melds.length ? 8 : 6-pairs,
    melds.length ? 13 : 13-spaced, Math.max(0,Math.max(...suits)-8),Math.max(0,suits[3]-5),
    triples,doubles,adj,gap,middle];
}

// 输入严格限于自己手牌、自己的合法应答和公开信息，绝不读取其他人的暗手或后续摸牌。
function features(g, seat, waiter, actions) {
  const me=g.players[seat];
  const hand=new Int8Array(34), publicCounts=new Int8Array(34);
  for (const t of me.hand) hand[t.id]++;
  for (const p of g.players) {
    for (const d of p.discards) if (!d.called) publicCounts[d.tile.id]++;
    for (const m of p.melds) if (m.open) for (const t of m.tiles) publicCounts[t.id]++;
  }
  const melds=me.melds.map(m=>m.tiles[0].id);
  const shapes=actions.map(a=>{
    const id=waiter ? g.pendingCall.tile.id : a.tileId;
    const c=hand.slice(), m=melds.slice();
    if (a.type==='discard' || a.type==='kakan') c[id]--;
    if (['pon','kan','ankan'].includes(a.type)) {
      c[id]-=a.type==='pon'?2:a.type==='kan'?3:4;
      m.push(id);
    }
    return shape(c,m);
  });
  const best=[0,1,2].map(i=>Math.min(...shapes.map(row=>row[i])));
  return actions.map((a,i)=>{
    const id=waiter ? g.pendingCall.tile.id : (a.tileId ?? me.hand.at(-1).id);
    const s=shapes[i];
    return [...kinds.map(k=>Number(a.type===k)),...s.map(x=>x/5),
      ...best.map((v,j)=>s[j]-v), Math.min(s[0],s[1],s[2])/5,
      hand[id]/4, publicCounts[id]/4, Number(id>=27),
      g.liveWall.length/84, Number(g.liveWall.length<4),Number(g.dealerSeat===seat),
      Number(!!me.tempFuriten),Number(!!g.mustDiscardAfterPon),melds.length/4];
  });
}

function infer(model, row) {
  let x=row;
  for (const {weight,bias} of model.layers) {
    x=weight.map((w,j)=>{
      let v=bias[j];
      for (let k=0;k<w.length;k++) v+=w[k]*x[k];
      return weight.length===1 ? v : Math.max(v,0);
    });
  }
  return x[0];
}

function scoreActions(model,g,seat,waiter) {
  const acts=candidates(g,seat,waiter);
  const scores=features(g,seat,waiter,acts).map(row=>infer(model,row));
  return {acts,scores};
}

function choose(model,g,seat,waiter) {
  const {acts,scores}=scoreActions(model,g,seat,waiter);
  return acts[scores.indexOf(Math.max(...scores))];
}
// 回放分析：支持自己回合（waiter=null）及他人出牌/补杠响应（CALL_WAIT）。
function replayOptions(model, state, waiter = null, pendingCall = null) {
  const seat = waiter ? waiter.seat : state.currentSeat;
  const view=Object.assign(Object.create(engine.Game.prototype), {
    currentSeat:state.currentSeat, phase:waiter?'CALL_WAIT':'TURN', firstTurnOpen:false,
    dealerSeat:state.dealerSeat, mustDiscardAfterPon:!waiter && state.mustDiscardAfterPon,
    pendingCall:waiter ? pendingCall : null,
    liveWall:{length:state.wallRemain},
    players:state.players.map((p,i)=>({
      discards:p.discards, melds:p.melds.filter(m=>i===seat || m.open),
      hand:i===seat ? p.hand : [],
      tempFuriten:!!p.tempFuriten
    }))
  });
  if (!view.players[seat]?.hand.length || !Number.isFinite(state.wallRemain)) return [];
  // 按训练时的合法动作集合做 softmax。碰/杠/胡/自摸/跳过均参与归一化。
  const {acts,scores}=scoreActions(model,view,seat,waiter);
  const best=Math.max(...scores);
  const weights=scores.map(s=>Math.exp(s-best));
  const total=weights.reduce((a,b)=>a+b,0);
  if (!Number.isFinite(total) || !total) return [];
  return acts.map((action,i)=>({action,probability:weights[i]/total}))
    .sort((a,b)=>b.probability-a.probability);
}
function replayTurn(model, state) {
  return replayOptions(model,state)[0]?.action ?? null;
}
return {candidates,features,choose,replayTurn,replayOptions,infer};
})();
if (typeof module !== 'undefined' && module.exports) module.exports=YihuangPolicy;
else window.YihuangPolicy=YihuangPolicy;
