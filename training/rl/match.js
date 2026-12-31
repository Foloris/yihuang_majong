'use strict';
const fs = require('node:fs');
const {Game} = require('../../js/yihuang');
const {createRoundWall} = require('../../js/fair');
const v1 = require('../v1.json');
const base = require('../policy');
const {choose} = require('./actor');
const {checkRound} = require('./check');

// 独立验收使用正式引擎的 stepAI。直接绑定决策方法，推理异常会中止，禁止静默回退。
function match(model, seat, opponent, tag, rounds) {
  const g = new Game({humanSeats:[]});
  g.nextDealerSeat=0;
  const rows=[];
  let latencies;
  function decision(s,w) {
    if (s!==seat) {
      if (opponent==='v1') return base.choose(v1,g,s,w);
      if (opponent!=='rules') throw Error('unknown opponent');
      return w?Game.prototype.decideCallAction.call(g,s,w):Game.prototype.decideTurnAction.call(g,s);
    }
    const t=performance.now();
    const action=choose(model,g,s,w);
    latencies.push(performance.now()-t);
    return action;
  }
  g.decideTurnAction=decision;
  g.decideCallAction=decision;
  for (let i=0; i<rounds; i++) {
    latencies=[];
    const seed=tag+'-'+i;
    g.roundNumber=i;
    g.startRound(createRoundWall(seed,'match-'+seed));
    let steps=0;
    while (g.phase!=='ROUND_END') {
      if (!g.stepAI() || ++steps>500) throw Error('bad step '+seed);
    }
    checkRound(g);
    const r=g.lastRoundResult;
    if (r.deltas.reduce((a,b)=>a+b,0)!==0) throw Error('nonzero sum');
    const winner=r.winners?.find(w=>w.seat===seat);
    const kan = r.kanLogs.filter(k=>!k.label.startsWith('前烧'))
      .reduce((sum,k)=>sum+k.deltas[seat],0);
    const net=r.deltas[seat], hu=r.winDeltas?.[seat]??0;
    rows.push({net,hu,kan,burn:net-hu-kan,dealer:g.dealerSeat===seat,win:!!winner,
      tsumo:!!(winner && r.isTsumo),loss:r.loserSeat===seat,draw:r.type!=='win',
      hand:winner?.result.name,latencies:latencies.map(ms=>Math.round(1000*ms))});
  }
  if (rows.reduce((s,r)=>s+r.net,0)!==g.players[seat].score) throw Error('match score mismatch');
  return rows;
}

if (require.main===module) {
  const [file,opponent,tag,first,end,rounds,out]=process.argv.slice(2);
  const model=JSON.parse(fs.readFileSync(file,'utf8'));
  const result=[];
  for (let i=Number(first);i<Number(end);i++) {
    const groups=[];
    for (let seat=0;seat<4;seat++)
      groups.push(match(model,seat,opponent,tag+'-'+i,Number(rounds)));
    result.push(groups);
  }
  fs.writeFileSync(out,JSON.stringify(result));
}
module.exports={match};
