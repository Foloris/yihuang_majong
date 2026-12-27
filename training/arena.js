'use strict';
const fs = require('node:fs');
const {simulate} = require('./sim');
const model = JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const n = Number(process.argv[3] || 200);
if (!Number.isInteger(n) || n < 2) throw Error('need at least 2 walls');

const groups = [];
let wins = 0, ronLoss = 0, draws = 0;
for (let wall = 0; wall < n; wall++) {
  let total = 0;
  for (let s = 0; s < 4; s++) {
    const r = simulate('yh-arena-v1-' + wall, model, s);
    total += r.deltas[s];
    if (r.type !== 'win') draws++;
    else {
      if (r.winners.some(w => w.seat === s)) wins++;
      if (r.loserSeat === s) ronLoss++;
    }
  }
  groups.push(total / 4);
}
// 同一牌山的四局相关，按独立牌山计算近似置信区间。
const mean = groups.reduce((a,b) => a+b,0) / n;
const se = Math.sqrt(groups.reduce((sum,v) => sum+(v-mean)**2,0) / (n*(n-1)));
const report = {version:model.version, walls:n, rounds:4*n, wins, ronLoss, draws,
  netPerRound:mean, ci95:[mean-1.96*se,mean+1.96*se]};
console.log(report);
if (process.argv[4]) fs.writeFileSync(process.argv[4],JSON.stringify(report,null,2)+'\n');
