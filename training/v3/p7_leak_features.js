/*
 * P7 泄漏回归特征对生成：固定公开可见状态，随机交换对手暗手/私有标记/反转牌山后，
 * 用 encode.js 生成 before/after 特征，保存为二进制供 ONNX(FP32/INT8/蒸馏) 模型逐字节验证。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Game } = require('../../js/yihuang');
const enc = require('./encode');

function arg(name, def = null) {
  const p = `--${name}=`;
  for (const a of process.argv.slice(2)) if (a.startsWith(p)) return a.slice(p.length);
  return def;
}
function swapHidden(game, seat) {
  const others = [0, 1, 2, 3].filter((s) => s !== seat);
  const saved = others.map((s) => game.players[s].hand);
  for (let i = 0; i < others.length; i++) {
    game.players[others[i]].hand = saved[(i + 1) % saved.length].slice().reverse();
    game.players[others[i]].tempFuriten = !game.players[others[i]].tempFuriten;
  }
  if (Array.isArray(game.liveWall)) game.liveWall.reverse();
}
function main() {
  const outDir = path.resolve(arg('out-dir', 'training/.runs/p6-deploy/task3'));
  fs.mkdirSync(outDir, { recursive: true });
  const samples = [];
  function addStates(tag, game, events) {
    for (let seat = 0; seat < 4; seat++) {
      const before = Buffer.from(enc.encode(game, seat, { events }));
      const savedHands = [0, 1, 2, 3].map((s) => game.players[s].hand.slice());
      const savedWall = Array.isArray(game.liveWall) ? game.liveWall.slice() : null;
      const savedFuriten = [0, 1, 2, 3].map((s) => game.players[s].tempFuriten);
      swapHidden(game, seat);
      const after = Buffer.from(enc.encode(game, seat, { events }));
      game.players.forEach((p, s) => { p.hand = savedHands[s]; p.tempFuriten = savedFuriten[s]; });
      if (savedWall) game.liveWall = savedWall;
      samples.push({ tag, seat, before, after, equal: before.equals(after) });
    }
  }
  const g1 = new Game({ humanSeat: -1 });
  addStates('initial', g1, []);
  const g2 = new Game({ humanSeat: -1 });
  const ev2 = [];
  g2.pushReplayStep = (kind, s, label, extra = {}) => {
    if (kind === 'discard') {
      const p = g2.players[s];
      const d = p.discards[p.discards.length - 1];
      ev2.push(['discard', s, extra.tileId ?? (d && d.tile ? d.tile.id : null),
        d ? Number(d.tsumogiri) : null, null]);
    }
  };
  while (g2.phase !== 'END' && g2.totalDiscards < 12) g2.stepAI();
  addStates('midgame_12discards', g2, ev2);
  const before = Buffer.concat(samples.map((s) => s.before));
  const after = Buffer.concat(samples.map((s) => s.after));
  fs.writeFileSync(path.join(outDir, 'leak_feats_before.u8'), before);
  fs.writeFileSync(path.join(outDir, 'leak_feats_after.u8'), after);
  const meta = {
    samples: samples.length,
    feat_len: 257 * 34,
    shape: [samples.length, 257, 34],
    feat_equal_all: samples.every((s) => s.equal),
    per_sample: samples.map((s, i) => ({ i, tag: s.tag, seat: s.seat, equal: s.equal })),
  };
  fs.writeFileSync(path.join(outDir, 'leak_features_meta.json'), JSON.stringify(meta, null, 2));
  console.log(JSON.stringify({ samples: meta.samples, feat_equal_all: meta.feat_equal_all }));
  if (!meta.feat_equal_all) process.exit(1);
}
main();
