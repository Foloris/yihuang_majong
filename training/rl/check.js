'use strict';
const {simulate} = require('../sim');
const {candidates} = require('../policy');

function randomFor(index) {
  let x = (index + 1) >>> 0;
  return () => {
    x = (x + 0x6D2B79F5) >>> 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function checkRound(g) {
  const seen = new Set();
  function add(t) {
    if (!Number.isInteger(t.uid) || t.uid < 0 || t.uid >= 136 ||
        (t.uid >> 2) !== t.id || seen.has(t.uid)) throw Error('invalid tile ' + t.uid);
    seen.add(t.uid);
  }
  g.liveWall.forEach(add);
  for (const p of g.players) {
    p.hand.forEach(add);
    p.discards.forEach(d => { if (!d.called) add(d.tile); });
    p.melds.forEach(m => m.tiles.forEach(add));
    if (p.score !== g.roundInitialScores[p.seat] + g.lastRoundResult.deltas[p.seat]) throw Error('score mismatch');
  }
  // 抢杠的第四张已移出手牌，未并入刻子，且多人胡时也只算一次。
  if (g.lastRoundResult.isChankan) add(g.lastRoundResult.winners[0].winTile);
  if (seen.size !== 136) throw Error('missing tiles: '+seen.size);
}
module.exports = {randomFor, checkRound};
if (require.main === module) {
  const rounds = Number(process.argv[2] || 10000);
  let decisions = 0;
  for (let i=0; i<rounds; i++) {
    const rng = randomFor(i);
    simulate('yh-rules-'+i,null,-1,null,(g,s,w)=>{
      decisions++;
      const acts = candidates(g,s,w);
      return acts[Math.floor(acts.length*rng())];
    }, checkRound);
  }
  console.log({rounds, decisions, failures:0});
}
