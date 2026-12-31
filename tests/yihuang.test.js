'use strict';

const Yihuang = require('../js/yihuang.js');

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
}

function eq(a, b, msg) {
  if (a !== b) throw new Error(`${msg || '不相等'}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

/* 独立紧凑牌谱解析器（不依赖任何外部文件） */
function parseNotation(notation) {
  const result = [];
  let buf = [];
  const offset = { m: 0, p: 9, s: 18, z: 27 };
  for (const ch of notation) {
    if (ch >= '0' && ch <= '9') {
      buf.push(Number(ch));
    } else if (offset[ch] !== undefined) {
      for (const n of buf) {
        const val = n === 0 ? 5 : n;
        result.push(offset[ch] + val - 1);
      }
      buf = [];
    }
  }
  return result;
}

function ids(notation) {
  return parseNotation(notation);
}

function tiles(notation, startUid = 1000) {
  return parseNotation(notation).map((id, i) => ({ uid: startUid + i, id, aka: false }));
}

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
}

console.log('\n=== 江西抚州 · 宜黄麻将独立规则测试 ===');

test('基础与复合牌型分值完整校验', () => {
  const ping = Yihuang.evaluateWin(ids('123m456p789s234s1z'), [], ids('1z')[0]);
  eq(ping.name, '平胡');
  eq(ping.unitPoints, 2);

  const honorSeq = Yihuang.evaluateWin(ids('12z456p789s234m11p'), [], ids('3z')[0]);
  eq(honorSeq, null, '字牌不能凑成顺子');

  const lan = Yihuang.evaluateWin(ids('147m258p147s1234z'), [], ids('5z')[0]);
  eq(lan.name, '十三烂');
  eq(lan.unitPoints, 3);

  const notLan = Yihuang.evaluateWin(ids('137m258p147s1234z'), [], ids('5z')[0]);
  eq(notLan, null, '同花色间距不足2（差<3）不应算十三烂');

  const qixing = Yihuang.evaluateWin(ids('147m258p1s123456z'), [], ids('7z')[0]);
  eq(qixing.name, '七星十三烂');
  eq(qixing.unitPoints, 5);

  const duidui = Yihuang.evaluateWin(ids('111m444p777s222m5z'), [], ids('5z')[0]);
  eq(duidui.name, '对对');
  eq(duidui.unitPoints, 5);

  const qidu = Yihuang.evaluateWin(ids('1133m2244p5577s1z'), [], ids('1z')[0]);
  eq(qidu.name, '七对');
  eq(qidu.unitPoints, 6);

  const haogi = Yihuang.evaluateWin(ids('1111m2244p5577s1z'), [], ids('1z')[0]);
  eq(haogi.name, '豪七');
  eq(haogi.unitPoints, 10);

  const fakePure = Yihuang.evaluateWin(ids('124689m1357m'), [{ kind: 'pon', tiles: tiles('222m', 100) }], ids('9m')[0]);
  eq(fakePure.name, '清一色（假胡）');
  eq(fakePure.unitPoints, 4);

  const realPure = Yihuang.evaluateWin(ids('123456789m1122m'), [], ids('2m')[0]);
  eq(realPure.name, '清一色真胡');
  eq(realPure.unitPoints, 7);

  const pureToitoi = Yihuang.evaluateWin(ids('1113335557779m'), [], ids('9m')[0]);
  eq(pureToitoi.name, '清一色大碰碰');
  eq(pureToitoi.unitPoints, 9);

  eq(Yihuang.evaluateWin(ids('1122334455667m'), [], ids('7m')[0]).unitPoints, 10);
  eq(Yihuang.evaluateWin(ids('1111223344556m'), [], ids('6m')[0]).unitPoints, 14);

  const fakeHonor = Yihuang.evaluateWin(ids('1112345671234z'), [], ids('7z')[0]);
  eq(fakeHonor.name, '字一色');
  eq(fakeHonor.unitPoints, 11);

  eq(Yihuang.evaluateWin(ids('1112223334445z'), [], ids('5z')[0]).unitPoints, 16);
  eq(Yihuang.evaluateWin(ids('1122334455667z'), [], ids('7z')[0]).unitPoints, 17);
  eq(Yihuang.evaluateWin(ids('1111223344556z'), [], ids('6z')[0]).unitPoints, 21);

  eq(Yihuang.evaluateWin(ids('123m456p789s234s1z'), [], ids('1z')[0], { tsumo: true, tenhou: true }).unitPoints, 10);
  eq(Yihuang.evaluateWin(ids('123m456p789s234s1z'), [], ids('1z')[0], { tsumo: false, chiihou: true }).unitPoints, 10);

  eq(Yihuang.evaluateWin(ids('123m456p789s234s1z'), [], ids('1z')[0], { tsumo: true, rinshan: true }).unitPoints, 3);
  eq(Yihuang.evaluateWin(ids('147m258p147s1234z'), [], ids('5z')[0], { chankan: true }).unitPoints, 5);
  eq(Yihuang.evaluateWin(ids('111m444p777s222m5z'), [], ids('5z')[0], { tsumo: true, rinshan: true }).unitPoints, 9);
});

test('前烧（烧庄）：庄家首打后三家连续跟打同牌，庄家给每家1分，无后烧', () => {
  const g = new Yihuang.Game({ humanSeat: 0 });
  g.nextDealerSeat = 0;
  g.startRound();
  for (let s = 0; s < 4; s++) {
    g.players[s].hand = tiles('234m567p89s1234z', 100 + s * 20).filter(t => t.id !== 27);
    if (s === 0) g.players[s].hand.push({ uid: 500, id: 27, aka: false }, { uid: 510 + s, id: 33, aka: false });
    else g.players[s].hand.push({ uid: 510 + s, id: 33, aka: false });
  }
  g.liveWall.unshift(
    { uid: 501, id: 27, aka: false },
    { uid: 502, id: 27, aka: false },
    { uid: 503, id: 27, aka: false }
  );
  assert(g.discardTile(0, 500));
  assert(g.discardTile(1, 501));
  assert(g.discardTile(2, 502));
  assert(g.discardTile(3, 503));
  assert(g.burnOccurred, '应触发前烧');
  eq(g.players[0].score, -3, '庄家应付 3 分');
  eq(g.players[1].score, 1);
  eq(g.players[2].score, 1);
  eq(g.players[3].score, 1);
});

test('即时杠分（暗杠/直杠/补杠）、抢杠（被抢杠不收补杠分）与无杠上炮', () => {
  const g = new Yihuang.Game({ humanSeat: 0 });
  g.nextDealerSeat = 0;
  g.startRound();
  g.players[0].hand = tiles('1111m456p789s234s5z', 200);
  assert(g.declareAnkan(0, 0));
  eq(g.players[0].score, 6);
  eq(g.players[1].score, -2);
  eq(g.players[2].score, -2);
  eq(g.players[3].score, -2);

  const g2 = new Yihuang.Game({ humanSeat: 0 });
  g2.nextDealerSeat = 0;
  g2.startRound();
  g2.players[0].hand = tiles('123m456p789s234s55z', 300);
  g2.players[1].hand = tiles('555z1245m1245p2s', 320);
  g2.players[2].hand = tiles('1245m1245p1245s2p', 340);
  g2.players[3].hand = tiles('1245m1245p1245s3p', 360);
  assert(g2.discardTile(0, 312));
  eq(g2.phase, 'CALL_WAIT');
  assert(g2.submitCallResponse(1, { type: 'kan' }));
  eq(g2.players[1].score, 2);
  eq(g2.players[0].score, -2);
  eq(g2.players[2].score, 0);

  const g3 = new Yihuang.Game({ humanSeat: 0 });
  g3.nextDealerSeat = 0;
  g3.startRound();
  g3.players[0].melds = [{ kind: 'pon', open: true, kanType: null, tiles: tiles('555z', 400), calledTile: null, fromSeat: 1 }];
  g3.players[0].hand = tiles('5z123m456p789s1m', 410);
  g3.players[1].hand = tiles('123m456p789s234s5z', 430);
  g3.players[2].hand = tiles('1245m1245p1245s2p', 450);
  g3.players[3].hand = tiles('1245m1245p1245s3p', 470);
  assert(g3.declareKakan(0, 31));
  eq(g3.phase, 'CALL_WAIT');
  assert(g3.submitCallResponse(1, { type: 'ron' }));
  eq(g3.phase, 'ROUND_END');
  eq(g3.players[1].score, 3);
  eq(g3.players[0].score, -3);
  eq(g3.players[2].score, 0);
  eq(g3.players[3].score, 0);

  const g4 = new Yihuang.Game({ humanSeat: 0 });
  g4.nextDealerSeat = 0;
  g4.startRound();
  g4.players[0].melds = [{ kind: 'pon', open: true, kanType: null, tiles: tiles('555z', 500), calledTile: null, fromSeat: 1 }];
  g4.players[0].hand = tiles('5z123m456p789s1m', 510);
  g4.players[1].hand = tiles('1245m1245p1245s2p', 530);
  g4.players[2].hand = tiles('1245m1245p1245s3p', 550);
  g4.players[3].hand = tiles('1245m1245p1245s4p', 570);
  assert(g4.declareKakan(0, 31));
  eq(g4.players[0].score, 3);
  eq(g4.players[1].score, -1);
  eq(g4.players[2].score, -1);
  eq(g4.players[3].score, -1);
});

test('同巡振听、一炮多响（逆时针首家坐庄）与流局（无后烧，庄家下家坐庄）', () => {
  const gF = new Yihuang.Game({ humanSeat: 0 });
  gF.nextDealerSeat = 0;
  gF.startRound();
  gF.firstTurnOpen = false;
  gF.totalDiscards = 5;
  gF.players[0].hand = tiles('123m456p789s234s12z', 600);
  gF.players[1].hand = tiles('1245m1245p1245s2p', 620);
  gF.players[1].hand[9] = { uid: 699, id: 27, aka: false };
  gF.players[2].hand = tiles('123m456p789s234s1z', 640);
  gF.players[3].hand = tiles('1245m1245p1245s3p', 660);
  gF.liveWall.unshift({ uid: 698, id: 33, aka: false });
  assert(gF.discardTile(0, 612));
  assert(gF.submitCallResponse(2, { type: 'skip' }));
  eq(gF.players[2].tempFuriten, true);
  assert(gF.discardTile(1, 699));
  const opt2 = gF.getCallOptionsForSeat(2);
  assert(!opt2 || !opt2.canRon, '同巡振听期间不应允许再次荣和');
  gF.drawTile(2, false);
  eq(gF.players[2].tempFuriten, false);

  const gM = new Yihuang.Game({ humanSeat: 0 });
  gM.nextDealerSeat = 0;
  gM.startRound();
  gM.firstTurnOpen = false;
  gM.totalDiscards = 5;
  gM.players[0].hand = tiles('1245m1245p1245s23p', 700);
  gM.players[0].hand[13] = { uid: 799, id: 27, aka: false };
  gM.players[1].hand = tiles('123m456p789s234s1z', 720);
  gM.players[2].hand = tiles('1245m1245p1245s4p', 740);
  gM.players[3].hand = tiles('111m444p777s222m1z', 760);
  assert(gM.discardTile(0, 799));
  eq(gM.phase, 'CALL_WAIT');
  gM.submitCallResponse(1, { type: 'ron' });
  gM.submitCallResponse(3, { type: 'ron' });
  eq(gM.phase, 'ROUND_END');
  eq(gM.lastRoundResult.winners.length, 2);
  eq(gM.players[1].score, 2);
  eq(gM.players[3].score, 5);
  eq(gM.players[0].score, -7);
  eq(gM.nextDealerSeat, 1);

  const gD = new Yihuang.Game({ humanSeat: 0 });
  gD.nextDealerSeat = 2;
  gD.startRound();
  gD.players[2].score = 6;
  gD.players[0].score = -2;
  gD.players[1].score = -2;
  gD.players[3].score = -2;
  gD.liveWall = [];
  gD.drawTile(2, false);
  eq(gD.phase, 'ROUND_END');
  eq(gD.lastRoundResult.type, 'exhaustive_draw');
  eq(gD.nextDealerSeat, 3);
  eq(gD.players[2].score, 6);
});

function firstDiscardGame(hand) {
  const g = new Yihuang.Game({ humanSeats: [0, 1, 2, 3] });
  g.nextDealerSeat = 0;
  g.startRound();
  g.players[0].hand = tiles('456m789p456s12234z', 10);
  g.players[1].hand = tiles(hand, 100);
  g.players[2].hand = tiles('1245m1245p1245s2p', 200);
  g.players[3].hand = tiles('1245m1245p1245s3p', 300);
  return g;
}

test('天胡覆盖字一色豪七，每家付 10，不叠加', () => {
  const g = firstDiscardGame('123m123p123s4455z');
  g.players[0].hand = tiles('11112233445566z');
  assert(g.declareTsumo(0));
  eq(g.lastRoundResult.winners[0].result.name, '天胡');
  eq(g.lastRoundResult.deltas.join(), '30,-10,-10,-10');
});

test('地和限庄家首打，单响和多响按每份独立结算', () => {
  for (const multi of [false, true]) {
    const g = firstDiscardGame('123m123p123s4455z');
    if (multi) g.players[2].hand = tiles('234m456p789s123s4z', 200);
    assert(g.discardTile(0, 23));
    assert(g.submitCallResponse(1, { type: 'ron' }));
    if (multi) assert(g.submitCallResponse(2, { type: 'ron' }));
    eq(g.lastRoundResult.winners[0].result.name, '地和');
    eq(g.lastRoundResult.deltas.join(), multi ? '-20,15,15,-10' : '-10,20,-5,-5');
  }
  const g = firstDiscardGame('123m123p123s4455z');
  g.liveWall.unshift(...tiles('4z', 401));
  assert(g.discardTile(0, 19));
  assert(g.declareTsumo(1));
  eq(g.lastRoundResult.deltas.join(), '-2,6,-2,-2');
  const h = firstDiscardGame('123m123p123s4455z');
  h.firstTurnOpen = false;
  assert(h.discardTile(0, 23));
  assert(h.submitCallResponse(1, { type: 'ron' }));
  eq(h.lastRoundResult.deltas.join(), '-2,2,0,0');
});

test('过胡改碰立即解除振听，碰后不能假自摸、暗杠或补杠，手切后恢复', () => {
  for (const hand of ['123m123p123s4455z', '1111m123p123s444z']) {
    const g = firstDiscardGame(hand);
    assert(g.discardTile(0, 23));
    if (hand.startsWith('123')) assert(g.getCallOptionsForSeat(1).canRon);
    assert(g.submitCallResponse(1, {type: 'pon'}));
    assert(!g.players[1].tempFuriten && g.mustDiscardAfterPon);
    const a = g.getAvailableTurnActions(1);
    assert(!a.canTsumo && !a.ankanOptions.length && !a.kakanOptions.length);
    assert(!g.declareTsumo(1) && !g.declareAnkan(1, 0) && !g.declareKakan(1, 30));
    assert(!g.discardTile(1, -1) && g.mustDiscardAfterPon);
    assert(g.discardTile(1, g.players[1].hand.at(-1).uid));
    assert(!g.mustDiscardAfterPon && !g.players[1].discards[0].tsumogiri);
  }
});

test('模拟 25 场完整四家 AI 宜黄麻将：无死锁、总分严格等于 0', () => {
  let wins = 0;
  let draws = 0;
  for (let i = 0; i < 25; i++) {
    const g = new Yihuang.Game({ humanSeat: -1 });
    let guard = 0;
    while (g.phase !== 'ROUND_END') {
      if (++guard > 5000) throw new Error(`宜黄第 ${i + 1} 局疑似死循环 (phase=${g.phase})`);
      g.stepAI();
    }
    const sum = g.players.reduce((s, p) => s + p.score, 0);
    eq(sum, 0, `第 ${i + 1} 局结束后四家总分必须严格等于 0`);
    if (g.lastRoundResult.type === 'win') wins++;
    else draws++;
  }
  console.log(`       (已模拟 25 局宜黄 AI：和了 ${wins} 次，流局 ${draws} 次)`);
});

test('雀魂式 SHA-256 牌山校验与完整牌局回放记录（含篡改检测）', () => {
  const crypto = require('node:crypto');
  const Fair = require('../js/fair.js');

  for (const vec of ['', 'abc', 'yihuang-mahjong-宜黄麻将-2026', 'a'.repeat(300)]) {
    const expected = crypto.createHash('sha256').update(vec, 'utf8').digest('hex');
    eq(Fair.sha256Hex(vec), expected, `SHA-256 不一致: "${vec.slice(0, 16)}"`);
  }

  const g = new Yihuang.Game({ humanSeat: -1 });
  const initialCommit = g.wallBundle.commitment;
  eq(initialCommit.length, 64, '开局承诺码应为 64 位 hex');
  let guard = 0;
  while (g.phase !== 'ROUND_END') {
    if (++guard > 5000) throw new Error('模拟对局超时');
    g.stepAI();
  }

  const rep = g.lastRoundReplay;
  assert(rep && Array.isArray(rep.steps) && rep.steps.length >= 2, '应生成完整回放步骤');
  eq(rep.fair.commitment, initialCommit, '回放记录承诺码应与开局一致');
  eq(rep.fair.wallCode.length, 272, '牌山明文码应为 272 字符');

  const vFull = Fair.verifyRecord(rep, initialCommit);
  assert(vFull.ok, '完整校验应通过: ' + JSON.stringify(vFull.checks));

  const vRaw = Fair.verifyWallCodeOnly(rep.fair.wallCode, rep.fair.salt, initialCommit);
  assert(vRaw.ok && vRaw.matched, '雀魂式直拼校验 SHA-256(wallCode + salt) 应通过');

  const tampered = JSON.parse(JSON.stringify(rep));
  const tmp = tampered.fair.wall[52];
  tampered.fair.wall[52] = tampered.fair.wall[53];
  tampered.fair.wall[53] = tmp;
  const vTampered = Fair.verifyRecord(tampered, initialCommit);
  assert(!vTampered.ok, '篡改牌山顺序后校验必须失败');
});

test('抚州麻将规则：东南西北任三张与中发白可成顺，宜黄默认禁字顺', () => {
  // 1) 东南西北四种任三张顺子（[27,28,29], [27,28,30], [27,29,30], [28,29,30]）
  const baseMelds = [0, 1, 2, 9, 10, 11, 18, 19, 20, 4, 4]; // 3 组数牌顺子 + 5万将（11张）
  const windTriples = [
    [27, 28, 29],
    [27, 28, 30],
    [27, 29, 30],
    [28, 29, 30]
  ];
  for (const [a, b, c] of windTriples) {
    const hand13 = baseMelds.concat([a, b]);
    eq(Yihuang.evaluateWin(hand13, [], c, { ruleVariant: 'yihuang' }), null, `宜黄不应允许风顺 ${a},${b},${c}`);
    const fz = Yihuang.evaluateWin(hand13, [], c, { ruleVariant: 'fuzhou' });
    assert(fz && fz.name === '平胡' && fz.basePoints === 2, `抚州应允许风顺 ${a},${b},${c}`);
  }

  // 2) 中发白顺子（[31,32,33]）
  const dragonHand13 = baseMelds.concat([31, 32]);
  eq(Yihuang.evaluateWin(dragonHand13, [], 33, { ruleVariant: 'yihuang' }), null, '宜黄不应允许中发白成顺');
  const fzDragon = Yihuang.evaluateWin(dragonHand13, [], 33, { ruleVariant: 'fuzhou' });
  assert(fzDragon && fzDragon.name === '平胡' && fzDragon.basePoints === 2, '抚州应允许中发白成顺');

  // 3) 跨组混搭（如 东+南+中）不可成顺
  eq(Yihuang.evaluateWin(baseMelds.concat([27, 28]), [], 33, { ruleVariant: 'fuzhou' }), null, '风牌与三元牌不可混搭成顺');

  // 4) 重叠风顺：东东 南南 西 北（两组风顺）+ 123万 + 456筒 + 55万
  const overlap13 = [0, 1, 2, 9, 10, 11, 4, 4, 27, 27, 28, 28, 29];
  const fzOverlap = Yihuang.evaluateWin(overlap13, [], 30, { ruleVariant: 'fuzhou' });
  assert(fzOverlap && fzOverlap.name === '平胡', '抚州应支持重叠拆解两组风顺');

  // 5) 听牌计算：手持 东、南 + 3组面子 + 将，抚州应听 西(29) 与 北(30)，宜黄不听牌
  const waitsYh = Yihuang.getWaitingTiles(baseMelds.concat([27, 28]), [], { ruleVariant: 'yihuang' });
  const waitsFz = Yihuang.getWaitingTiles(baseMelds.concat([27, 28]), [], { ruleVariant: 'fuzhou' });
  eq(waitsYh.length, 0, '宜黄风搭子不听牌');
  assert(waitsFz.includes(29) && waitsFz.includes(30), '抚州东南搭子应听西北');

  // 6) 字顺不算对对胡（碰碰胡仍需全刻子）
  const toitoiCheck13 = [0, 0, 0, 9, 9, 9, 18, 18, 18, 4, 4, 31, 32];
  const fzNotToitoi = Yihuang.evaluateWin(toitoiCheck13, [], 33, { ruleVariant: 'fuzhou' });
  assert(fzNotToitoi && fzNotToitoi.name === '平胡', '含字顺手牌应判平胡而非对对');

  // 7) 模拟 10 局完整抚州麻将四家 AI 对局：无死锁、严格零和、回放记录带 ruleVariant='fuzhou'
  const g = new Yihuang.Game({ humanSeat: -1, ruleVariant: 'fuzhou' });
  for (let r = 0; r < 10; r++) {
    if (r > 0) g.nextRound();
    let guard = 0;
    while (g.phase !== 'ROUND_END') {
      if (++guard > 5000) throw new Error('抚州麻将模拟超时');
      g.stepAI();
    }
    const sum = g.players.reduce((acc, p) => acc + p.score, 0);
    eq(sum, 0, '抚州麻将总分必须严格为 0');
    eq(g.lastRoundReplay.ruleVariant, 'fuzhou', '回放记录应保存 ruleVariant=fuzhou');
  }
});

console.log(`\n测试结果：通过 ${passed} / ${passed + failed}\n`);
if (failed > 0) process.exit(1);
