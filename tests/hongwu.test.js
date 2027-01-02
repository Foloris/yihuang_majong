'use strict';
const assert = require('assert');
const H = require('../js/hongwu.js');

function card(suit, rank, copy = 0) {
  return {
    id: copy * 100 + suit * 20 + rank,
    copy,
    suit,
    rank,
    isRed: H.isRedSuit(suit),
    isRed5: suit === H.SUIT_HEART && rank === 5,
    points: rank === 5 ? 5 : (rank === 10 || rank === 13 ? 10 : 0)
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Running Hongwu unit tests...');

test('deck has 108 cards and 200 total points', () => {
  const deck = H.createDeck();
  assert.strictEqual(deck.length, 108);
  assert.strictEqual(H.sumPoints(deck), 200);
  assert.strictEqual(deck.filter(H.isRed5).length, 2);
  assert.strictEqual(deck.filter(c => c.rank === 17).length, 2);
  assert.strictEqual(deck.filter(c => c.rank === 16).length, 2);
});

test('single card ranking: ♥5 > RJ > BJ > 2 > A > ... > 6 > normal 5 > 4 > 3', () => {
  const h5 = H.identifyPattern([card(H.SUIT_HEART, 5)]);
  const rj = H.identifyPattern([card(H.SUIT_JOKER, 17)]);
  const bj = H.identifyPattern([card(H.SUIT_JOKER, 16)]);
  const c2 = H.identifyPattern([card(H.SUIT_SPADE, 15)]);
  const c6 = H.identifyPattern([card(H.SUIT_CLUB, 6)]);
  const s5 = H.identifyPattern([card(H.SUIT_SPADE, 5)]);
  const c4 = H.identifyPattern([card(H.SUIT_DIAMOND, 4)]);
  assert.strictEqual(H.canBeat(h5, rj), true);
  assert.strictEqual(H.canBeat(rj, bj), true);
  assert.strictEqual(H.canBeat(bj, c2), true);
  assert.strictEqual(H.canBeat(c6, s5), true);
  assert.strictEqual(H.canBeat(s5, c4), true);
});

test('♥5 acts as ordinary 5 in pair, straight, seq_pair, triple2', () => {
  const pair5 = H.identifyPattern([card(H.SUIT_HEART, 5), card(H.SUIT_SPADE, 5)]);
  const pair6 = H.identifyPattern([card(H.SUIT_CLUB, 6), card(H.SUIT_DIAMOND, 6)]);
  assert.strictEqual(pair5.type, 'pair');
  assert.strictEqual(H.canBeat(pair6, pair5), true);

  const str5 = H.identifyPattern([
    card(H.SUIT_CLUB, 3), card(H.SUIT_DIAMOND, 4), card(H.SUIT_HEART, 5),
    card(H.SUIT_SPADE, 6), card(H.SUIT_CLUB, 7)
  ]);
  const str6 = H.identifyPattern([
    card(H.SUIT_CLUB, 4), card(H.SUIT_DIAMOND, 5), card(H.SUIT_SPADE, 6),
    card(H.SUIT_CLUB, 7), card(H.SUIT_DIAMOND, 8)
  ]);
  assert.strictEqual(str5.type, 'straight');
  assert.strictEqual(H.canBeat(str6, str5), true);

  // 2 cannot be in straight
  assert.strictEqual(H.identifyPattern([
    card(0, 11), card(0, 12), card(0, 13), card(0, 14), card(0, 15)
  ]), null);
});

test('all 10 bomb tiers ordered properly & mixed jokers rejected', () => {
  const bRed5Pair = H.identifyPattern([card(H.SUIT_HEART, 5, 0), card(H.SUIT_HEART, 5, 1)]);
  const b4J = H.identifyPattern([card(4, 17, 0), card(4, 17, 1), card(4, 16, 0), card(4, 16, 1)]);
  const b8 = H.identifyPattern([0, 0, 1, 1, 2, 2, 3, 3].map((s, i) => card(s, 3, i % 2)));
  const b7 = H.identifyPattern([0, 0, 1, 1, 2, 2, 3].map((s, i) => card(s, 3, i % 2)));
  const b6 = H.identifyPattern([0, 0, 1, 1, 2, 3].map((s, i) => card(s, 3, i % 2)));
  const b5 = H.identifyPattern([0, 0, 1, 2, 3].map((s, i) => card(s, 3, i % 2)));
  const b3J = H.identifyPattern([card(4, 17, 0), card(4, 17, 1), card(4, 16, 0)]);
  const b3Jb = H.identifyPattern([card(4, 17, 0), card(4, 16, 0), card(4, 16, 1)]);
  const b4 = H.identifyPattern([0, 1, 2, 3].map(s => card(s, 8)));
  const b2RJ = H.identifyPattern([card(4, 17, 0), card(4, 17, 1)]);
  const b2BJ = H.identifyPattern([card(4, 16, 0), card(4, 16, 1)]);

  const ordered = [bRed5Pair, b4J, b8, b7, b6, b5, b3J, b4, b2RJ, b2BJ];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.strictEqual(H.canBeat(ordered[i], ordered[i + 1]), true, `tier ${ordered[i].tier} should beat ${ordered[i + 1].tier}`);
    assert.strictEqual(H.canBeat(ordered[i + 1], ordered[i]), false);
  }
  // 2RJ+1BJ and 1RJ+2BJ equal rank
  assert.strictEqual(H.canBeat(b3J, b3Jb), false);
  assert.strictEqual(H.canBeat(b3Jb, b3J), false);
  // 1 RJ + 1 BJ is NOT a bomb
  assert.strictEqual(H.identifyPattern([card(4, 17), card(4, 16)]), null);
  // 4×5 loses to 4×8
  const b4_5 = H.identifyPattern([card(2, 5, 0), card(2, 5, 1), card(0, 5, 0), card(0, 5, 1)]);
  assert.strictEqual(H.canBeat(b4, b4_5), true);
  // 2×♥5 beats 8×A
  const b8A = H.identifyPattern([0, 0, 1, 1, 2, 2, 3, 3].map((s, i) => card(s, 14, i % 2)));
  assert.strictEqual(H.canBeat(bRed5Pair, b8A), true);
});

test('bomb bonus table matches screenshots', () => {
  assert.strictEqual(H.identifyPattern([card(2, 5, 0), card(2, 5, 1)]).bonus, 1);
  assert.strictEqual(H.identifyPattern([card(4, 17, 0), card(4, 17, 1)]).bonus, 1);
  assert.strictEqual(H.identifyPattern([card(4, 16, 0), card(4, 16, 1)]).bonus, 1);
  assert.strictEqual(H.identifyPattern([card(4, 17, 0), card(4, 17, 1), card(4, 16, 0)]).bonus, 2);
  assert.strictEqual(H.identifyPattern([card(4, 17, 0), card(4, 17, 1), card(4, 16, 0), card(4, 16, 1)]).bonus, 4);
  // 4 red 8s = 1, 4 black 8s = 1, mixed 4 8s = 0
  assert.strictEqual(H.identifyPattern([card(2, 8, 0), card(2, 8, 1), card(0, 8, 0), card(0, 8, 1)]).bonus, 1);
  assert.strictEqual(H.identifyPattern([card(3, 8, 0), card(3, 8, 1), card(1, 8, 0), card(1, 8, 1)]).bonus, 1);
  assert.strictEqual(H.identifyPattern([card(0, 8), card(1, 8), card(2, 8), card(3, 8)]).bonus, 0);
  // 4 red 5s + 3 black 5s = 8, 8×5 = 12, 8×A = 10
  assert.strictEqual(H.identifyPattern([card(2, 5, 0), card(2, 5, 1), card(0, 5, 0), card(0, 5, 1), card(3, 5, 0), card(3, 5, 1), card(1, 5, 0)]).bonus, 8);
  assert.strictEqual(H.identifyPattern([0, 0, 1, 1, 2, 2, 3, 3].map((s, i) => card(s, 5, i % 2))).bonus, 12);
  assert.strictEqual(H.identifyPattern([0, 0, 1, 1, 2, 2, 3, 3].map((s, i) => card(s, 14, i % 2))).bonus, 10);
});

test('triple2 & plane rules (arbitrary kickers, must be full)', () => {
  assert.strictEqual(H.identifyPattern([card(0, 3), card(1, 3), card(2, 3), card(3, 3), card(0, 4)]).type, 'triple2');
  assert.strictEqual(H.identifyPattern([card(0, 3), card(1, 3), card(2, 3), card(4, 17, 0), card(4, 17, 1)]).type, 'triple2');
  assert.strictEqual(H.identifyPattern([card(0, 3), card(1, 3), card(2, 3)] ), null);
  assert.strictEqual(H.identifyPattern([card(0, 3), card(1, 3), card(2, 3), card(0, 4)]), null);
  assert.strictEqual(H.identifyPattern([
    card(0, 3), card(1, 3), card(2, 3),
    card(0, 4), card(1, 4), card(2, 4),
    card(0, 5), card(1, 6), card(2, 7), card(3, 8)
  ]).type, 'plane');
  assert.strictEqual(H.identifyPattern([
    card(0, 3), card(1, 3), card(2, 3),
    card(0, 4), card(1, 4), card(2, 4)
  ]), null);
});

test('tianbao detection: 6plane and 13pairs', () => {
  const hand6p = [];
  for (let r = 3; r <= 8; r++) {
    hand6p.push(card(0, r, 0), card(1, r, 0), card(2, r, 0));
  }
  while (hand6p.length < 27) hand6p.push(card(3, 14, hand6p.length));
  assert.strictEqual(H.checkTianbao(hand6p).kind, '6plane');

  const hand13 = [];
  for (let r = 3; r <= 15; r++) {
    hand13.push(card(0, r, 0), card(1, r, 0));
  }
  hand13.push(card(4, 17, 0));
  assert.strictEqual(H.checkTianbao(hand13).kind, '13pairs');
});

test('find-friend victory matrix covers all 7 outcomes & zero-sum', () => {
  const runCase = (opts) => {
    const g = new H.HongwuGame({ names: ['A', 'B', 'C', 'D'] });
    g.phase = 'PLAYING';
    g.mode = 'friend';
    g.dealerSeat = 0;
    g.partnerSeat = 1;
    g.partnerRevealed = true;
    g.finishOrder = opts.finishOrder.slice();
    g.capturedPoints = opts.capturedPoints.slice();
    g.bombScores = [0, 0, 0, 0];
    const ended = g._checkFriendEnd(false);
    assert.strictEqual(ended, opts.expectEnded);
    if (ended) {
      assert.deepStrictEqual(g.winScores, opts.expectWin);
      assert.strictEqual(g.winScores.reduce((a, b) => a + b, 0), 0);
    }
  };
  // 1. A1 B2 -> AB +2
  runCase({ finishOrder: [0, 1], capturedPoints: [20, 10, 0, 0], expectEnded: true, expectWin: [2, 2, -2, -2] });
  // 2. A1 C2, AB=105 -> AB +1 immediately
  runCase({ finishOrder: [0, 2], capturedPoints: [60, 45, 0, 0], expectEnded: true, expectWin: [1, 1, -1, -1] });
  // 3. A1 C2, C=105 -> CD +1 immediately
  runCase({ finishOrder: [0, 2], capturedPoints: [50, 40, 105, 0], expectEnded: true, expectWin: [-1, -1, 1, 1] });
  // 4. A1 C2, neither 105 -> continue
  runCase({ finishOrder: [0, 2], capturedPoints: [50, 50, 50, 0], expectEnded: false });
  // 5. A1 C2 B3, C=0 -> AB +2
  runCase({ finishOrder: [0, 2, 1], capturedPoints: [40, 40, 0, 50], expectEnded: true, expectWin: [2, 2, -2, -2] });
  // 6. A1 C2 B3, C>0 -> AB +1
  runCase({ finishOrder: [0, 2, 1], capturedPoints: [40, 40, 5, 50], expectEnded: true, expectWin: [1, 1, -1, -1] });
  // 7. A1 C2 D3, AB>=105 vs AB<105
  runCase({ finishOrder: [0, 2, 3], capturedPoints: [55, 50, 50, 45], expectEnded: true, expectWin: [1, 1, -1, -1] });
  runCase({ finishOrder: [0, 2, 3], capturedPoints: [50, 50, 50, 50], expectEnded: true, expectWin: [-1, -1, 1, 1] });
});

test('50 full simulated games reach ROUND_END with strict zero-sum invariants', () => {
  let seed = 20270101;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const g = new H.HongwuGame({ names: ['玩家', '下家', '对家', '上家'], rng });
  let soloCount = 0;
  let friendCount = 0;
  let tianbaoCount = 0;

  for (let i = 0; i < 50; i++) {
    if (i > 0) g.resetRound(false);
    let guard = 0;
    while (g.phase !== 'ROUND_END') {
      guard++;
      assert(guard < 500, `round ${i} exceeded step guard`);
      if (g.phase === 'ASK_DU') {
        const s = g.duTurn;
        const r = g.answerDu(s, H.chooseDu(g.hands[s]));
        assert.strictEqual(r.ok, true);
      } else if (g.phase === 'PLAYING') {
        const s = g.currentSeat;
        const pick = H.choosePlay(g, s);
        const r = pick ? g.playCards(s, pick.map(c => c.id)) : g.pass(s);
        assert.strictEqual(r.ok, true, `step failed: ${r.error}`);
      }
    }
    if (g.mode === 'solo') soloCount++;
    else if (g.mode === 'friend') friendCount++;
    else if (g.mode === 'tianbao') tianbaoCount++;

    // Zero-sum checks
    assert.strictEqual(g.winScores.reduce((a, b) => a + b, 0), 0);
    assert.strictEqual(g.bombScores.reduce((a, b) => a + b, 0), 0);
    assert.strictEqual(g.roundNet.reduce((a, b) => a + b, 0), 0);
    assert.strictEqual(g.totalScores.reduce((a, b) => a + b, 0), 0);
    assert(g.capturedPoints.reduce((a, b) => a + b, 0) <= 200);
  }
  console.log(`    (modes: solo=${soloCount}, friend=${friendCount}, tianbao=${tianbaoCount})`);
});

console.log(`All ${passed} Hongwu tests passed!`);
