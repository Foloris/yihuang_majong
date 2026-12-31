'use strict';
const fs=require('node:fs');
const {simulate}=require('../sim');
const base=require('../policy');
const v1=require('../v1.json');
const {observe,select,choose,WIDTH}=require('./actor');
const {randomFor,checkRound}=require('./check');
const [mode,modelFile,startStr,endStr,out,tag,opponent]=process.argv.slice(2);
const model=JSON.parse(fs.readFileSync(modelFile,'utf8'));
const first=Number(startStr), end=Number(endStr);
const MAX=18, stride=4+MAX*WIDTH;

function fixed(which,g,s,w) {
  if (which==='rules') return w?g.decideCallAction(s,w):g.decideTurnAction(s);
  if (which==='v1') return base.choose(v1,g,s,w);
  throw Error('invalid opponent');
}

if (mode==='train') {
  const fd=fs.openSync(out,'wx');
  const stats={rounds:0,samples:0,self:0,rules:0,v1:0};
  const data=new Float32Array(stride*512);
  for (let id=first;id<end;id++) {
    let n=0;
    const rng=randomFor(id+52871);
    const role=id%4, main=Math.floor(id/4)%4;
    const table=['self','self','rules','v1'][role];
    stats[table]++;
    const r=simulate(tag+'-'+id,null,-1,null,(g,s,w)=>{
      if (table!=='self' && s!==main) return fixed(table,g,s,w);
      const obs=observe(g,s,w);
      const {index,logp}=select(model,obs,rng);
      if (obs.x) {
        const off=n++*stride;
        if (obs.x.length>MAX) throw Error('action overflow');
        data[off]=obs.x.length;
        data[off+1]=index;
        data[off+2]=logp;
        // 只计本次决策之后的分差，已经即时结算的杠分/烧庄不重复奖励。
        data[off+3]=g.players[s].score*4+s;
        obs.x.forEach((row,j)=>data.set(row,off+4+j*WIDTH));
      }
      return obs.legal[index];
    },checkRound);
    for (let i=3;i<n*stride;i+=stride) {
      const seat=data[i]&3;
      data[i]=(r.deltas[seat] - Math.floor(data[i]/4))/6;
    }
    fs.writeFileSync(fd,Buffer.from(data.buffer,0,n*stride*4));
    data.fill(0,0,n*stride);
    stats.samples+=n;
    stats.rounds++;
  }
  fs.closeSync(fd);
  console.log(JSON.stringify(stats));
} else if (mode==='eval') {
  const groups=[];
  for (let id=first;id<end;id++) {
    const games=[];
    for (let seat=0;seat<4;seat++) {
      let elapsed=0, decisions=0;
      const r=simulate(tag+'-'+id,null,-1,null,(g,s,w)=>{
        if (s!==seat) return fixed(opponent,g,s,w);
        const start=performance.now();
        const a=choose(model,g,s,w);
        elapsed+=performance.now()-start;
        decisions++;
        return a;
      },checkRound);
      games.push([r.deltas[seat], Number(!!r.winners?.some(w=>w.seat===seat)),
        Number(r.loserSeat===seat),Number(r.type!=='win'),decisions,elapsed]);
    }
    groups.push(games);
  }
  fs.writeFileSync(out,JSON.stringify(groups));
} else throw Error('unknown mode');
