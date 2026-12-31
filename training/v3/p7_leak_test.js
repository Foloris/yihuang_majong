'use strict';
/*
 * P7 上线前回归证明：交换对手暗手、私有标记、反转未摸牌山顺序后，
 * 公开可见特征 encode() 与模型 policy logits 必须逐字节/逐位一致。
 */
const fs = require('node:fs');
const path = require('node:path');
const { Game } = require('../../js/yihuang');
const enc = require('./encode');
const { JSModel } = require('./model_js');

function parseArg(name, def = null) {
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

function checkState(stateName, game, modelDir) {
  const model = modelDir ? new JSModel(path.resolve(modelDir)) : null;
  const out = { state: stateName, seats: [] };
  let ok = true;
  for (let seat = 0; seat < 4; seat++) {
    const before = Buffer.from(enc.encode(game, seat, { events: [] }));
    if (model) model.policyLogits(before);
    // Clone-ish: operate on same game and restore? Easier create fresh via test helper? We mutate and
    // restore by swapping twice won't restore reversed arrays cleanly; instead snapshot fields.
    const savedHands = [0, 1, 2, 3].map((s) => game.players[s].hand.slice());
    const savedWall = Array.isArray(game.liveWall) ? game.liveWall.slice() : null;
    const savedFuriten = [0, 1, 2, 3].map((s) => game.players[s].tempFuriten);
    swapHidden(game, seat);
    const after = Buffer.from(enc.encode(game, seat, { events: [] }));
    let maxDiff = 0;
    if (model) {
      const l1 = model.policyLogits(before);
      const l2 = model.policyLogits(after);
      for (let i = 0; i < l1.length; i++) maxDiff = Math.max(maxDiff, Math.abs(l1[i] - l2[i]));
    }
    const featEqual = before.length === after.length && before.equals(after);
    if (!featEqual || maxDiff > 0) ok = false;
    out.seats.push({ seat, feat_len: before.length, feat_equal: featEqual, logits_max_abs_diff: maxDiff });
    game.players.forEach((p, s) => { p.hand = savedHands[s]; p.tempFuriten = savedFuriten[s]; });
    if (savedWall) game.liveWall = savedWall;
  }
  out.ok = ok;
  out.feat_equal = out.seats.every((s) => s.feat_equal);
  out.logits_max_abs_diff = out.seats.reduce((m, s) => Math.max(m, s.logits_max_abs_diff || 0), 0);
  return out;
}

function main() {
  const modelDir = parseArg('model');
  const outPath = parseArg('out');
  const report = { model: modelDir, checks: [] };

  const g1 = new Game({ humanSeat: -1 });
  let hooked = false;
  const ev = [];
  g1.pushReplayStep = (kind, s, label, extra = {}) => {
    if (kind === 'discard') {
      const p = g1.players[s];
      const d = p.discards[p.discards.length - 1];
      ev.push(['discard', s, extra.tileId ?? (d && d.tile ? d.tile.id : null), d ? Number(d.tsumogiri) : null, null]);
    }
  };
  report.checks.push(checkState('initial', g1, modelDir));

  const g2 = new Game({ humanSeat: -1 });
  const ev2 = [];
  g2.pushReplayStep = (kind, s, label, extra = {}) => {
    if (kind === 'discard') {
      const p = g2.players[s];
      const d = p.discards[p.discards.length - 1];
      ev2.push(['discard', s, extra.tileId ?? (d && d.tile ? d.tile.id : null), d ? Number(d.tsumogiri) : null, null]);
    }
  };
  while (g2.phase !== 'END' && g2.totalDiscards < 12) g2.stepAI();
  for (let seat = 0; seat < 4; seat++) {
    const before = Buffer.from(enc.encode(g2, seat, { events: ev2 }));
    const savedHands = [0, 1, 2, 3].map((s) => g2.players[s].hand.slice());
    const savedWall = Array.isArray(g2.liveWall) ? g2.liveWall.slice() : null;
    const savedFuriten = [0, 1, 2, 3].map((s) => g2.players[s].tempFuriten);
    swapHidden(g2, seat);
    const after = Buffer.from(enc.encode(g2, seat, { events: ev2 }));
    let maxDiff = 0;
    if (modelDir) {
      const m = new JSModel(path.resolve(modelDir));
      const l1 = m.policyLogits(before);
      const l2 = m.policyLogits(after);
      for (let i = 0; i < l1.length; i++) maxDiff = Math.max(maxDiff, Math.abs(l1[i] - l2[i]));
    }
    const featEqual = before.equals(after);
    report.checks.push({ state: `midgame_discards=${g2.totalDiscards}_seat=${seat}`, feat_equal: featEqual, logits_max_abs_diff: maxDiff });
    g2.players.forEach((p, s) => { p.hand = savedHands[s]; p.tempFuriten = savedFuriten[s]; });
    if (savedWall) g2.liveWall = savedWall;
  }
  report.ok = report.checks.every((c) => c.ok !== false && c.feat_equal && (c.logits_max_abs_diff === undefined || c.logits_max_abs_diff === 0));
  const text = JSON.stringify(report, null, 2);
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), text);
  }
  console.log(text);
  if (!report.ok) process.exit(1);
}

main();
