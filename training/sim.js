'use strict';
const fs=require('node:fs');
const {Game}=require('../js/yihuang');
const fair=require('../js/fair');
const {candidates,features,choose}=require('./policy');

function simulate(seed, model, modelSeat, observe, control, check) {
  const g=new Game({humanSeat:-1});
  if (control) {
    // 批量训练不留整局回放，状态转移和结算仍走游戏引擎。
    g.pushReplayStep = g.finalizeRoundReplay = () => {};
  }
  g.nextDealerSeat=0;
  g.startRound(fair.createRoundWall(seed, 'offline-'+seed));
  let decisions=0;
  function decision(seat, waiter) {
    if (++decisions>500) throw Error('stalled '+seed);
    if (control) return control(g,seat,waiter);
    if (seat===modelSeat) return choose(model,g,seat,waiter);
    const a=waiter ? g.decideCallAction(seat,waiter) : g.decideTurnAction(seat);
    if (observe) {
      const acts=candidates(g,seat,waiter);
      const target=acts.findIndex(b=>a.type===b.type && (a.type==='discard' ?
        a.tileUid===b.tileUid : a.tileId===b.tileId));
      if (target<0) throw Error('illegal teacher action');
      observe(features(g,seat,waiter,acts),target,!!waiter,a.type);
    }
    return a;
  }
  while (g.phase!=='ROUND_END') {
    if (g.phase==='CALL_WAIT') {
      for (const w of g.pendingCall.waiters.slice()) {
        if (!g.submitCallResponse(w.seat,decision(w.seat,w))) throw Error('call rejected');
      }
    } else {
      const s=g.currentSeat, a=decision(s);
      const ok=a.type==='tsumo'?g.declareTsumo(s):a.type==='ankan'?g.declareAnkan(s,a.tileId):
        a.type==='kakan'?g.declareKakan(s,a.tileId):g.discardTile(s,a.tileUid);
      if (!ok) throw Error('turn rejected');
    }
  }
  const r=g.lastRoundResult;
  if (check) check(g);
  if (r.deltas.reduce((a,b)=>a+b,0)!==0) throw Error('nonzero sum');
  return r;
}

function collect(n, path) {
  const fd=fs.openSync(path,'wx');
  const freq={};
  let decisions=0;
  try {
    for (let i=0;i<n;i++) {
      const data=[];
      simulate('yh-bc-v1-'+i,null,-1,(rows,target,call,kind)=>{
        freq[kind]=(freq[kind]||0)+1;
        decisions++;
        data.push(i,rows.length,target,Number(call));
        for (const row of rows) {
          if (row.length!==31) throw Error('feature dimension');
          data.push(...row);
        }
      });
      fs.writeFileSync(fd,Buffer.from(new Float32Array(data).buffer));
      if ((i+1)%500===0) console.log(i+1,decisions);
    }
  } finally { fs.closeSync(fd); }
  console.log({games:n,decisions,freq});
}
module.exports={simulate};
if (require.main===module) collect(Number(process.argv[2]),process.argv[3]);
