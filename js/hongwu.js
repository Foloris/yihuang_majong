/* 宜黄红五 · 核心规则引擎与启发式 AI（纯 JS，兼容浏览器与 Node.js） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Hongwu = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SUIT_DIAMOND = 0; // 方块（红）
  const SUIT_CLUB = 1;    // 梅花（黑）
  const SUIT_HEART = 2;   // 红桃（红）
  const SUIT_SPADE = 3;   // 黑桃（黑）
  const SUIT_JOKER = 4;   // 王

  const SUIT_SYMBOLS = ['♦', '♣', '♥', '♠', ''];
  const SUIT_NAMES = ['方块', '梅花', '红桃', '黑桃', '王'];
  const RANK_LABELS = {
    3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
    11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2', 16: '小王', 17: '大王'
  };

  function isRedSuit(suit) {
    return suit === SUIT_DIAMOND || suit === SUIT_HEART;
  }

  function isRed5(card) {
    return card.suit === SUIT_HEART && card.rank === 5;
  }

  function cardPoints(card) {
    if (card.rank === 5) return 5;
    if (card.rank === 10 || card.rank === 13) return 10;
    return 0;
  }

  function singlePower(card) {
    return isRed5(card) ? 18 : card.rank;
  }

  function cardKey(card) {
    return `${card.suit}-${card.rank}`;
  }

  function cardLabel(card) {
    if (card.rank === 16) return '小王';
    if (card.rank === 17) return '大王';
    return `${SUIT_SYMBOLS[card.suit]}${RANK_LABELS[card.rank]}`;
  }

  function cardFullName(card) {
    if (card.rank === 16) return '小王';
    if (card.rank === 17) return '大王';
    return `${SUIT_NAMES[card.suit]}${RANK_LABELS[card.rank]}`;
  }

  function createDeck() {
    const deck = [];
    let id = 0;
    for (let copy = 0; copy < 2; copy++) {
      for (let suit = 0; suit < 4; suit++) {
        for (let rank = 3; rank <= 15; rank++) {
          deck.push({
            id: id++,
            copy,
            suit,
            rank,
            isRed: isRedSuit(suit),
            isRed5: suit === SUIT_HEART && rank === 5,
            points: rank === 5 ? 5 : (rank === 10 || rank === 13 ? 10 : 0)
          });
        }
      }
      deck.push({ id: id++, copy, suit: SUIT_JOKER, rank: 16, isRed: false, isRed5: false, points: 0 });
      deck.push({ id: id++, copy, suit: SUIT_JOKER, rank: 17, isRed: true, isRed5: false, points: 0 });
    }
    return deck;
  }

  function shuffle(arr, rng) {
    const rand = rng || Math.random;
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function sortCards(cards, mode) {
    const out = cards.slice();
    if (mode === 'count') {
      const counts = new Map();
      for (const c of out) counts.set(c.rank, (counts.get(c.rank) || 0) + 1);
      out.sort((a, b) => {
        if (a.isRed5 !== b.isRed5) return a.isRed5 ? -1 : 1;
        const ca = counts.get(a.rank) || 0;
        const cb = counts.get(b.rank) || 0;
        if (ca !== cb) return cb - ca;
        if (b.rank !== a.rank) return b.rank - a.rank;
        if (b.suit !== a.suit) return b.suit - a.suit;
        return a.id - b.id;
      });
      return out;
    }
    out.sort((a, b) => {
      const pa = singlePower(a);
      const pb = singlePower(b);
      if (pb !== pa) return pb - pa;
      if (b.suit !== a.suit) return b.suit - a.suit;
      return a.id - b.id;
    });
    return out;
  }

  function countByRank(cards) {
    const map = new Map();
    for (const c of cards) {
      map.set(c.rank, (map.get(c.rank) || 0) + 1);
    }
    return map;
  }

  function groupByRank(cards) {
    const map = new Map();
    for (const c of cards) {
      let arr = map.get(c.rank);
      if (!arr) {
        arr = [];
        map.set(c.rank, arr);
      }
      arr.push(c);
    }
    return map;
  }

  function sumPoints(cards) {
    let total = 0;
    for (const c of cards) total += cardPoints(c);
    return total;
  }

  function calcBombBonus(cards, bombKind) {
    const n = cards.length;
    if (bombKind === 'red5_pair') return { bonus: 1, label: '双红五' };
    if (bombKind === '2rj') return { bonus: 1, label: '双大王' };
    if (bombKind === '2bj') return { bonus: 1, label: '双小王' };
    if (bombKind === '3jokers') return { bonus: 2, label: '三王炸' };
    if (bombKind === '4jokers') return { bonus: 4, label: '四王炸' };

    const rank = cards[0].rank;
    let reds = 0;
    let blacks = 0;
    let h5 = 0;
    let d5 = 0;
    for (const c of cards) {
      if (c.suit === SUIT_HEART || c.suit === SUIT_DIAMOND) reds++;
      else blacks++;
      if (rank === 5) {
        if (c.suit === SUIT_HEART) h5++;
        else if (c.suit === SUIT_DIAMOND) d5++;
      }
    }

    if (rank === 5) {
      if (n === 8) return { bonus: 12, label: '八张5' };
      if (n === 7) {
        if (h5 === 2 && d5 === 2) return { bonus: 8, label: '四红5+三黑5' };
        return { bonus: 6, label: '七炸' };
      }
      if (n === 6) {
        if (h5 === 2 && d5 === 2) return { bonus: 6, label: '四红5+二黑5' };
        if (h5 === 2 && blacks === 4) return { bonus: 5, label: '双红五+四黑5' };
        if ((reds === 4 && blacks === 2) || (blacks === 4 && reds === 2)) {
          return { bonus: 4, label: reds === 4 ? '四红二黑' : '四黑二红' };
        }
        if (reds === 3 && blacks === 3) return { bonus: 3, label: '三红三黑' };
        return { bonus: 0, label: '六炸' };
      }
      if (n === 5) {
        if (h5 === 2 && d5 === 2) return { bonus: 5, label: '四红5+一黑5' };
        if (h5 === 2 && blacks === 3) return { bonus: 2, label: '双红五+三黑5' };
        if ((reds === 4 && blacks === 1) || (blacks === 4 && reds === 1)) {
          return { bonus: 2, label: reds === 4 ? '四红一黑' : '四黑一红' };
        }
        return { bonus: 1, label: '五炸' };
      }
      if (n === 4) {
        if (h5 === 2 && d5 === 2) return { bonus: 4, label: '四红5' };
        if (reds === 4) return { bonus: 1, label: '四红' };
        if (blacks === 4) return { bonus: 1, label: '四黑' };
        return { bonus: 0, label: '四炸' };
      }
    }

    if (n === 8) return { bonus: 10, label: '八炸' };
    if (n === 7) return { bonus: 6, label: '七炸' };
    if (n === 6) {
      if ((reds === 4 && blacks === 2) || (blacks === 4 && reds === 2)) {
        return { bonus: 4, label: reds === 4 ? '四红二黑' : '四黑二红' };
      }
      if (reds === 3 && blacks === 3) return { bonus: 3, label: '三红三黑' };
      return { bonus: 0, label: '六炸' };
    }
    if (n === 5) {
      if ((reds === 4 && blacks === 1) || (blacks === 4 && reds === 1)) {
        return { bonus: 2, label: reds === 4 ? '四红一黑' : '四黑一红' };
      }
      return { bonus: 1, label: '五炸' };
    }
    if (n === 4) {
      if (reds === 4) return { bonus: 1, label: '四红' };
      if (blacks === 4) return { bonus: 1, label: '四黑' };
      return { bonus: 0, label: '四炸' };
    }
    return { bonus: 0, label: '炸弹' };
  }

  function findBestPlaneRun(counts, totalLen) {
    if (totalLen < 10 || totalLen % 5 !== 0) return null;
    const seqLen = totalLen / 5;
    if (seqLen < 2) return null;
    const maxStart = 14 - seqLen + 1;
    let best = null;
    for (let start = 3; start <= maxStart; start++) {
      let ok = true;
      for (let r = start; r < start + seqLen; r++) {
        if ((counts.get(r) || 0) < 3) {
          ok = false;
          break;
        }
      }
      if (ok) best = { start, topRank: start + seqLen - 1, seqLen };
    }
    return best;
  }

  /* 识别任意一组选牌的合法牌型；非法返回 null */
  function identifyPattern(cards) {
    if (!Array.isArray(cards) || cards.length === 0) return null;
    const n = cards.length;
    const counts = countByRank(cards);
    const ranks = Array.from(counts.keys()).sort((a, b) => a - b);

    // 1. 单张
    if (n === 1) {
      const c = cards[0];
      return {
        type: 'single',
        count: 1,
        rank: singlePower(c),
        label: c.isRed5 ? '红五' : RANK_LABELS[c.rank],
        isBomb: false
      };
    }

    // 2. 双红五（全场最大炸弹）
    if (n === 2 && cards.every(isRed5)) {
      const b = calcBombBonus(cards, 'red5_pair');
      return {
        type: 'bomb',
        bombKind: 'red5_pair',
        tier: 10,
        count: 2,
        rank: 18,
        bonus: b.bonus,
        label: b.label,
        isBomb: true
      };
    }

    // 3. 王炸族（2小王 / 2大王 / 3王 / 4王；一大一小不算）
    const jokerCount = (counts.get(16) || 0) + (counts.get(17) || 0);
    if (jokerCount === n) {
      if (n === 4) {
        const b = calcBombBonus(cards, '4jokers');
        return { type: 'bomb', bombKind: '4jokers', tier: 9, count: 4, rank: 17, bonus: b.bonus, label: b.label, isBomb: true };
      }
      if (n === 3) {
        const b = calcBombBonus(cards, '3jokers');
        return { type: 'bomb', bombKind: '3jokers', tier: 4, count: 3, rank: 16, bonus: b.bonus, label: b.label, isBomb: true };
      }
      if (n === 2 && (counts.get(17) || 0) === 2) {
        const b = calcBombBonus(cards, '2rj');
        return { type: 'bomb', bombKind: '2rj', tier: 2, count: 2, rank: 17, bonus: b.bonus, label: b.label, isBomb: true };
      }
      if (n === 2 && (counts.get(16) || 0) === 2) {
        const b = calcBombBonus(cards, '2bj');
        return { type: 'bomb', bombKind: '2bj', tier: 1, count: 2, rank: 16, bonus: b.bonus, label: b.label, isBomb: true };
      }
      return null;
    }

    // 4. 普通炸弹（4~8 张同点数）
    if (ranks.length === 1 && n >= 4 && n <= 8) {
      const r = ranks[0];
      const tierMap = { 4: 3, 5: 5, 6: 6, 7: 7, 8: 8 };
      const b = calcBombBonus(cards, 'n_bomb');
      return {
        type: 'bomb',
        bombKind: 'n_bomb',
        tier: tierMap[n],
        count: n,
        rank: r,
        bonus: b.bonus,
        label: b.bonus > 0 ? `${b.label}(${RANK_LABELS[r]})` : `${n}炸(${RANK_LABELS[r]})`,
        isBomb: true
      };
    }

    // 5. 普通对子
    if (n === 2 && ranks.length === 1) {
      const r = ranks[0];
      return {
        type: 'pair',
        count: 2,
        rank: r,
        label: `对${RANK_LABELS[r]}`,
        isBomb: false
      };
    }

    // 6. 顺子（>=5 张连续单牌，3..A）
    if (n >= 5 && ranks.length === n && ranks[0] >= 3 && ranks[n - 1] <= 14) {
      let seq = true;
      for (let i = 1; i < ranks.length; i++) {
        if (ranks[i] !== ranks[i - 1] + 1) { seq = false; break; }
      }
      if (seq) {
        return {
          type: 'straight',
          count: n,
          seqLen: n,
          rank: ranks[n - 1],
          label: `顺子(${RANK_LABELS[ranks[0]]}-${RANK_LABELS[ranks[n - 1]]})`,
          isBomb: false
        };
      }
    }

    // 7. 连对（>=2 组连续对子，3..A）
    if (n >= 4 && n % 2 === 0 && ranks.length === n / 2 && ranks[0] >= 3 && ranks[ranks.length - 1] <= 14) {
      let seq = true;
      for (let i = 0; i < ranks.length; i++) {
        if ((counts.get(ranks[i]) || 0) !== 2) { seq = false; break; }
        if (i > 0 && ranks[i] !== ranks[i - 1] + 1) { seq = false; break; }
      }
      if (seq) {
        return {
          type: 'seq_pair',
          count: n,
          seqLen: ranks.length,
          rank: ranks[ranks.length - 1],
          label: `连对(${RANK_LABELS[ranks[0]]}-${RANK_LABELS[ranks[ranks.length - 1]]})`,
          isBomb: false
        };
      }
    }

    // 8. 三带二（3 张同点 + 任意 2 张；5 张同点已优先判为五炸）
    if (n === 5) {
      let bodyRank = -1;
      for (const [r, c] of counts.entries()) {
        if (c >= 3 && r <= 15 && r > bodyRank) bodyRank = r;
      }
      if (bodyRank >= 3) {
        return {
          type: 'triple2',
          count: 5,
          rank: bodyRank,
          label: `${RANK_LABELS[bodyRank]}三带二`,
          isBomb: false
        };
      }
    }

    // 9. 飞机带满（连续 k>=2 组三张，3..A，总张数 5*k）
    const plane = findBestPlaneRun(counts, n);
    if (plane) {
      return {
        type: 'plane',
        count: n,
        seqLen: plane.seqLen,
        rank: plane.topRank,
        label: `${plane.seqLen}连飞机(${RANK_LABELS[plane.start]}-${RANK_LABELS[plane.topRank]})`,
        isBomb: false
      };
    }

    return null;
  }

  function canBeat(playPat, prevPat) {
    if (!playPat) return false;
    if (!prevPat) return true;
    if (playPat.isBomb) {
      if (!prevPat.isBomb) return true;
      if (playPat.tier !== prevPat.tier) return playPat.tier > prevPat.tier;
      return playPat.rank > prevPat.rank;
    }
    if (prevPat.isBomb) return false;
    if (playPat.type !== prevPat.type) return false;
    if (playPat.count !== prevPat.count) return false;
    return playPat.rank > prevPat.rank;
  }

  /* 起手天包检测：六连飞机（18张，不含2/王） 或 十三对（A..K各一对） */
  function checkTianbao(hand) {
    const counts = countByRank(hand);
    for (let start = 3; start <= 9; start++) {
      let ok = true;
      for (let r = start; r < start + 6; r++) {
        if ((counts.get(r) || 0) < 3) { ok = false; break; }
      }
      if (ok) {
        return {
          kind: '6plane',
          label: `六连飞机(${RANK_LABELS[start]}-${RANK_LABELS[start + 5]})`
        };
      }
    }
    let allPairs = true;
    for (let r = 3; r <= 15; r++) {
      if ((counts.get(r) || 0) < 2) { allPairs = false; break; }
    }
    if (allPairs) {
      return { kind: '13pairs', label: '十三对' };
    }
    return null;
  }

  function pickFriendCard(dealerHand, rng) {
    const rand = rng || Math.random;
    const freq = new Map();
    for (const c of dealerHand) {
      const k = cardKey(c);
      freq.set(k, (freq.get(k) || 0) + 1);
    }
    const singles = dealerHand.filter(c => freq.get(cardKey(c)) === 1);
    const preferred = singles.filter(c => c.suit !== SUIT_JOKER && !c.isRed5);
    const pool = preferred.length ? preferred : singles;
    if (!pool.length) return dealerHand[0];
    return pool[Math.floor(rand() * pool.length)];
  }

  /* ------------------------ 合法候选牌型生成（提示与 AI） ------------------------ */

  function buildComboCandidates(hand, prevPat, allowBombs) {
    const results = [];
    const seen = new Set();
    const groups = groupByRank(hand);
    const sortedRanks = Array.from(groups.keys()).sort((a, b) => a - b);

    const pushCandidate = (cards) => {
      const pat = identifyPattern(cards);
      if (!pat) return;
      if (prevPat && !canBeat(pat, prevPat)) return;
      const sig = `${pat.type}:${pat.tier || 0}:${pat.rank}:${cards.map(c => c.id).sort((a, b) => a - b).join(',')}`;
      if (seen.has(sig)) return;
      seen.add(sig);
      results.push({ cards, pat });
    };

    const pickKickers = (excludeIds, need) => {
      if (need === 0) return [];
      const avail = hand
        .filter(c => !excludeIds.has(c.id))
        .sort((a, b) => {
          // 尽量先垫无分、非红五、张数少的低牌
          const ga = groups.get(a.rank).length;
          const gb = groups.get(b.rank).length;
          const protectA = (a.isRed5 ? 4 : 0) + (a.rank >= 15 ? 3 : 0) + (ga >= 4 ? 5 : 0) + (ga === 3 ? 2 : 0);
          const protectB = (b.isRed5 ? 4 : 0) + (b.rank >= 15 ? 3 : 0) + (gb >= 4 ? 5 : 0) + (gb === 3 ? 2 : 0);
          if (protectA !== protectB) return protectA - protectB;
          if (a.points !== b.points) return a.points - b.points;
          return singlePower(a) - singlePower(b);
        });
      if (avail.length < need) return null;
      return avail.slice(0, need);
    };

    const wantType = prevPat && !prevPat.isBomb ? prevPat.type : null;

    // 1. 单张
    if (!wantType || wantType === 'single') {
      const byPow = new Map();
      for (const c of hand) {
        const p = singlePower(c);
        if (!byPow.has(p)) byPow.set(p, c);
      }
      for (const c of byPow.values()) pushCandidate([c]);
    }

    // 2. 对子（非红五炸）
    if (!wantType || wantType === 'pair') {
      for (const r of sortedRanks) {
        const g = groups.get(r);
        if (g.length < 2) continue;
        // 避免误取两张红桃5当普通对子
        const nonRed5 = g.filter(c => !c.isRed5);
        const red5s = g.filter(c => c.isRed5);
        let pair = null;
        if (nonRed5.length >= 2) pair = nonRed5.slice(0, 2);
        else if (nonRed5.length >= 1 && red5s.length >= 1 && !prevPat) {
          // 领出时尽量不拆红五
          pair = null;
        } else if (nonRed5.length >= 1 && red5s.length >= 1) {
          pair = [nonRed5[0], red5s[0]];
        }
        if (pair) pushCandidate(pair);
      }
    }

    // 3. 顺子
    if (!wantType || wantType === 'straight') {
      const minLen = wantType === 'straight' ? prevPat.seqLen : 5;
      const maxLen = wantType === 'straight' ? prevPat.seqLen : 12;
      for (let len = minLen; len <= maxLen; len++) {
        for (let start = 3; start <= 14 - len + 1; start++) {
          let ok = true;
          const cards = [];
          for (let r = start; r < start + len; r++) {
            const g = groups.get(r);
            if (!g || !g.length) { ok = false; break; }
            // 优先选非红五
            const pick = g.find(c => !c.isRed5) || g[0];
            cards.push(pick);
          }
          if (ok) pushCandidate(cards);
        }
      }
    }

    // 4. 连对
    if (!wantType || wantType === 'seq_pair') {
      const minLen = wantType === 'seq_pair' ? prevPat.seqLen : 2;
      const maxLen = wantType === 'seq_pair' ? prevPat.seqLen : 6;
      for (let len = minLen; len <= maxLen; len++) {
        for (let start = 3; start <= 14 - len + 1; start++) {
          let ok = true;
          const cards = [];
          for (let r = start; r < start + len; r++) {
            const g = groups.get(r);
            if (!g || g.length < 2) { ok = false; break; }
            const ordered = g.slice().sort((a, b) => (a.isRed5 ? 1 : 0) - (b.isRed5 ? 1 : 0));
            cards.push(ordered[0], ordered[1]);
          }
          if (ok) pushCandidate(cards);
        }
      }
    }

    // 5. 三带二
    if (!wantType || wantType === 'triple2') {
      for (const r of sortedRanks) {
        if (r > 15) continue;
        const g = groups.get(r);
        if (g.length < 3) continue;
        if (prevPat && r <= prevPat.rank) continue;
        const body = g.slice().sort((a, b) => (a.isRed5 ? 1 : 0) - (b.isRed5 ? 1 : 0)).slice(0, 3);
        const ex = new Set(body.map(c => c.id));
        const kickers = pickKickers(ex, 2);
        if (kickers) pushCandidate(body.concat(kickers));
      }
    }

    // 6. 飞机
    if (!wantType || wantType === 'plane') {
      const minLen = wantType === 'plane' ? prevPat.seqLen : 2;
      const maxLen = wantType === 'plane' ? prevPat.seqLen : 5;
      for (let len = minLen; len <= maxLen; len++) {
        for (let start = 3; start <= 14 - len + 1; start++) {
          if (prevPat && start + len - 1 <= prevPat.rank) continue;
          let ok = true;
          const body = [];
          for (let r = start; r < start + len; r++) {
            const g = groups.get(r);
            if (!g || g.length < 3) { ok = false; break; }
            const ordered = g.slice().sort((a, b) => (a.isRed5 ? 1 : 0) - (b.isRed5 ? 1 : 0));
            body.push(ordered[0], ordered[1], ordered[2]);
          }
          if (!ok) continue;
          const ex = new Set(body.map(c => c.id));
          const kickers = pickKickers(ex, len * 2);
          if (kickers) pushCandidate(body.concat(kickers));
        }
      }
    }

    // 7. 炸弹
    if (allowBombs !== false) {
      const red5s = hand.filter(isRed5);
      if (red5s.length === 2) pushCandidate(red5s);
      const rjs = hand.filter(c => c.rank === 17);
      const bjs = hand.filter(c => c.rank === 16);
      if (rjs.length === 2 && bjs.length === 2) pushCandidate(rjs.concat(bjs));
      if (rjs.length >= 2 && bjs.length >= 1) pushCandidate(rjs.slice(0, 2).concat([bjs[0]]));
      if (bjs.length >= 2 && rjs.length >= 1) pushCandidate(bjs.slice(0, 2).concat([rjs[0]]));
      if (rjs.length === 2) pushCandidate(rjs);
      if (bjs.length === 2) pushCandidate(bjs);
      for (const r of sortedRanks) {
        if (r > 15) continue;
        const g = groups.get(r);
        if (g.length >= 4) {
          pushCandidate(g.slice());
        }
      }
    }

    return results;
  }

  function findHint(hand, prevPat) {
    const cands = buildComboCandidates(hand, prevPat, true);
    if (!cands.length) return null;
    const nonBombs = cands.filter(x => !x.pat.isBomb);
    const bombs = cands.filter(x => x.pat.isBomb);
    if (prevPat) {
      if (nonBombs.length) {
        nonBombs.sort((a, b) => a.pat.rank - b.pat.rank || a.cards.length - b.cards.length);
        return nonBombs[0];
      }
      bombs.sort((a, b) => a.pat.tier - b.pat.tier || a.pat.rank - b.pat.rank);
      return bombs[0];
    }
    // 领出时优先多张普通牌型
    const pool = nonBombs.length ? nonBombs : bombs;
    pool.sort((a, b) => {
      if (!a.pat.isBomb && !b.pat.isBomb) {
        if (a.pat.count !== b.pat.count) return b.pat.count - a.pat.count;
        return a.pat.rank - b.pat.rank;
      }
      return (a.pat.tier || 0) - (b.pat.tier || 0);
    });
    return pool[0];
  }

  /* ------------------------ 启发式 AI 决策 ------------------------ */

  function evalHandStrength(hand) {
    const groups = groupByRank(hand);
    let score = 0;
    const red5s = hand.filter(isRed5).length;
    if (red5s === 2) score += 4.5;
    else if (red5s === 1) score += 1.6;
    const rjs = (groups.get(17) || []).length;
    const bjs = (groups.get(16) || []).length;
    score += rjs * 1.1 + bjs * 0.85;
    if (rjs + bjs >= 3) score += 2.2;
    score += (groups.get(15) || []).length * 0.55;
    score += (groups.get(14) || []).length * 0.25;
    for (const [r, g] of groups.entries()) {
      if (r <= 15 && g.length >= 4) score += 1.4 + (g.length - 4) * 0.9;
    }
    return score;
  }

  function chooseDu(hand) {
    return evalHandStrength(hand) >= 10.2;
  }

  function isKnownTeammate(game, me, other) {
    if (me === other) return true;
    if (game.mode !== 'friend') return false;
    if (game.partnerRevealed) {
      return game.getTeam(me) === game.getTeam(other);
    }
    // 隐藏阶段：仅持有朋友牌的那位非庄家知道庄家是自己队友
    if (me === game.partnerSeat && other === game.dealerSeat) return true;
    return false;
  }

  function choosePlay(game, seat) {
    const hand = game.hands[seat];
    const isLeading = !game.lastPlay;
    const prevPat = isLeading ? null : game.lastPlay.pattern;
    const cands = buildComboCandidates(hand, prevPat, true);
    if (!cands.length) return null;

    // 能够一手出完直接出
    const winNow = cands.find(c => c.cards.length === hand.length);
    if (winNow) return winNow.cards;

    const groups = groupByRank(hand);
    const bombBreakPenalty = (cards, pat) => {
      if (pat.isBomb) return 0;
      let pen = 0;
      const used = countByRank(cards);
      for (const [r, u] of used.entries()) {
        const have = (groups.get(r) || []).length;
        if (have >= 4 && u < have) pen += 32;
      }
      if (cards.some(isRed5)) {
        const red5Count = hand.filter(isRed5).length;
        if (red5Count === 2) pen += 40;
        else if (isLeading && cards.length > 1) pen += 12;
      }
      return pen;
    };

    if (isLeading) {
      // 尽量先出低点数、少拆炸弹的组合牌
      const scored = cands.map(c => {
        const pat = c.pat;
        let s = 0;
        if (pat.isBomb) {
          s -= 40 - (pat.bonus || 0) * 1.5;
          if (hand.length <= 7) s += 30;
        } else {
          s += pat.count * 2.1;
          if (pat.type === 'plane') s += 10;
          else if (pat.type === 'seq_pair') s += 7;
          else if (pat.type === 'straight') s += 6;
          else if (pat.type === 'triple2') s += 5;
          else if (pat.type === 'pair') s += 2;
          s -= pat.rank * 0.9;
          if (pat.rank >= 15) s -= 6;
          if (pat.rank === 18) s -= 18;
        }
        s -= bombBreakPenalty(c.cards, pat);
        // 尽量不主动暴露低分牌给对手（略微偏向先出无分牌）
        if (!pat.isBomb && sumPoints(c.cards) > 0 && hand.length > 8) s -= 1.8;
        return { c, s };
      });
      scored.sort((a, b) => b.s - a.s);
      return scored[0].c.cards;
    }

    // 跟牌决策
    const leader = game.lastPlay.seat;
    const potPts = game.trickPoints;
    const isMate = isKnownTeammate(game, seat, leader);

    // 已知队友压场时通常选择过牌（除非桌上分很大或队友快走不了 / 自己能出完）
    if (isMate) {
      if (hand.length <= 2) {
        const nb = cands.find(c => !c.pat.isBomb);
        if (nb) return nb.cards;
      }
      return null;
    }

    const nonBombs = cands
      .filter(c => !c.pat.isBomb)
      .map(c => ({
        c,
        cost: c.pat.rank * 1.2 + bombBreakPenalty(c.cards, c.pat) + (c.cards.some(isRed5) ? 20 : 0)
      }))
      .sort((a, b) => a.cost - b.cost);

    if (nonBombs.length) {
      const best = nonBombs[0];
      // 若要拆大炸弹去跟一个没多少分的单/对，宁可不要
      if (best.cost >= 35 && potPts < 20 && game.hands[leader].length > 3) return null;
      return best.c.cards;
    }

    // 只剩炸弹可压
    const bombs = cands
      .filter(c => c.pat.isBomb)
      .sort((a, b) => a.pat.tier - b.pat.tier || a.pat.rank - b.pat.rank);
    if (bombs.length) {
      const b = bombs[0];
      const oppLow = game.hands[leader].length <= 5;
      const highPot = potPts >= 20;
      const bigBonus = (b.pat.bonus || 0) >= 2 && game.mode !== 'solo';
      if (oppLow || highPot || hand.length <= 8 || bigBonus) {
        return b.cards;
      }
    }
    return null;
  }

  /* ------------------------ 完整对局状态机 ------------------------ */

  class HongwuGame {
    constructor(opts) {
      const o = opts || {};
      this.names = Array.isArray(o.names) && o.names.length === 4 ? o.names.slice() : ['玩家', '下家', '对家', '上家'];
      this.humanSeats = new Set(Array.isArray(o.humanSeats) ? o.humanSeats : [0]);
      this.rng = o.rng || Math.random;
      this.roundNumber = 0;
      this.dealerSeat = Math.floor(this.rng() * 4);
      this.totalScores = [0, 0, 0, 0];
      this.resetRound(true);
    }

    resetRound(keepDealer) {
      if (!keepDealer) {
        this.dealerSeat = (this.dealerSeat + 1) % 4; // 逆时针轮庄
      }
      this.roundNumber++;
      const deck = shuffle(createDeck(), this.rng);
      this.hands = [0, 1, 2, 3].map(s => sortCards(deck.slice(s * 27, (s + 1) * 27), 'rank'));
      this.mode = null; // 'solo' | 'friend' | 'tianbao'
      this.soloSeat = -1;
      this.friendCard = null;
      this.partnerSeat = -1;
      this.partnerRevealed = false;
      this.tianbaoInfo = null;

      this.duTurn = this.dealerSeat;
      this.duAsked = 0;

      this.currentSeat = this.dealerSeat;
      this.lastPlay = null; // { seat, cards, pattern }
      this.trickCards = [];
      this.trickPoints = 0;
      this.passCount = 0;
      this.lastPlayedBySeat = [null, null, null, null]; // { type: 'play'|'pass', cards, pattern }

      this.capturedPoints = [0, 0, 0, 0];
      this.bombScores = [0, 0, 0, 0];
      this.bombHistory = [];
      this.winScores = [0, 0, 0, 0];
      this.roundNet = [0, 0, 0, 0];
      this.finishOrder = [];
      this.resultSummary = null;
      this.eventLog = [];

      // 起手检测天包（从庄家开始逆时针检查）
      for (let i = 0; i < 4; i++) {
        const s = (this.dealerSeat + i) % 4;
        const tb = checkTianbao(this.hands[s]);
        if (tb) {
          this.phase = 'ROUND_END';
          this.mode = 'tianbao';
          this.tianbaoInfo = { seat: s, kind: tb.kind, label: tb.label };
          this.winScores = [0, 1, 2, 3].map(k => (k === s ? 9 : -3));
          this._finalizeScores(`天包获胜 · ${this.names[s]} ${tb.label}`, [s]);
          return;
        }
      }

      this.phase = 'ASK_DU';
      this.eventLog.push(`第 ${this.roundNumber} 局开始，庄家：${this.names[this.dealerSeat]}`);
    }

    getTeam(seat) {
      if (this.mode === 'solo') return seat === this.soloSeat ? 0 : 1;
      if (this.mode === 'friend') {
        return (seat === this.dealerSeat || seat === this.partnerSeat) ? 0 : 1;
      }
      return -1;
    }

    isActive(seat) {
      return this.hands[seat].length > 0;
    }

    nextActiveSeat(fromSeat) {
      for (let i = 1; i <= 4; i++) {
        const s = (fromSeat + i) % 4;
        if (this.hands[s].length > 0) return s;
      }
      return -1;
    }

    answerDu(seat, callDu) {
      if (this.phase !== 'ASK_DU') return { ok: false, error: '当前不在打独询问阶段' };
      if (seat !== this.duTurn) return { ok: false, error: '未轮到该玩家选择打独' };

      if (callDu) {
        this.mode = 'solo';
        this.soloSeat = seat;
        this.phase = 'PLAYING';
        this.currentSeat = seat;
        this.eventLog.push(`${this.names[seat]} 选择打独（1V3）！`);
        return { ok: true, event: 'du', seat };
      }

      this.eventLog.push(`${this.names[seat]} 不打独`);
      this.duAsked++;
      if (this.duAsked >= 4) {
        this._enterFriendMode();
        return { ok: true, event: 'friend_start', friendCard: this.friendCard };
      }
      this.duTurn = (this.duTurn + 1) % 4;
      return { ok: true, event: 'du_pass', seat };
    }

    _enterFriendMode() {
      this.mode = 'friend';
      const chosen = pickFriendCard(this.hands[this.dealerSeat], this.rng);
      this.friendCard = chosen;
      const targetKey = cardKey(chosen);
      this.partnerSeat = -1;
      for (let s = 0; s < 4; s++) {
        if (s === this.dealerSeat) continue;
        if (this.hands[s].some(c => cardKey(c) === targetKey)) {
          this.partnerSeat = s;
          break;
        }
      }
      this.partnerRevealed = false;
      this.phase = 'PLAYING';
      this.currentSeat = this.dealerSeat;
      this.eventLog.push(`无人打独，进入找朋友模式！庄家亮牌：${cardFullName(chosen)}`);
    }

    playCards(seat, cardIds) {
      if (this.phase !== 'PLAYING') return { ok: false, error: '当前不在出牌阶段' };
      if (seat !== this.currentSeat) return { ok: false, error: '未轮到你出牌' };
      if (!Array.isArray(cardIds) || cardIds.length === 0) return { ok: false, error: '请先选择要出的牌' };

      const idSet = new Set(cardIds);
      if (idSet.size !== cardIds.length) return { ok: false, error: '包含重复卡牌' };
      const hand = this.hands[seat];
      const cards = [];
      for (const id of cardIds) {
        const found = hand.find(c => c.id === id);
        if (!found) return { ok: false, error: '手牌中不存在所选卡牌' };
        cards.push(found);
      }

      const pat = identifyPattern(cards);
      if (!pat) return { ok: false, error: '不合法的牌型' };

      if (this.lastPlay && !canBeat(pat, this.lastPlay.pattern)) {
        return { ok: false, error: '牌力不足或牌型张数不符' };
      }

      // 移出手牌
      this.hands[seat] = hand.filter(c => !idSet.has(c.id));
      const pts = sumPoints(cards);
      this.trickCards.push(...cards);
      this.trickPoints += pts;
      this.lastPlay = { seat, cards: sortCards(cards, 'rank'), pattern: pat };
      this.lastPlayedBySeat[seat] = { type: 'play', cards: sortCards(cards, 'rank'), pattern: pat };
      this.passCount = 0;

      const events = [{ type: 'play', seat, pattern: pat, cards: this.lastPlay.cards, points: pts }];

      // 找朋友模式：非庄家打出朋友牌时亮友
      if (this.mode === 'friend' && !this.partnerRevealed && seat !== this.dealerSeat && this.friendCard) {
        const fk = cardKey(this.friendCard);
        if (cards.some(c => cardKey(c) === fk)) {
          this.partnerRevealed = true;
          this.eventLog.push(`亮友！${this.names[seat]} 是庄家 ${this.names[this.dealerSeat]} 的队友`);
          events.push({ type: 'reveal_partner', seat });
        }
      }

      // 炸弹奖励实时结算（其余三家包括队友均支付；后续被压制仍保留）
      if (pat.isBomb && pat.bonus > 0) {
        const b = pat.bonus;
        for (let s = 0; s < 4; s++) {
          if (s === seat) this.bombScores[s] += b * 3;
          else this.bombScores[s] -= b;
        }
        this.bombHistory.push({ seat, label: pat.label, bonus: b });
        this.eventLog.push(`${this.names[seat]} 炸弹 ${pat.label}，奖励 +${b * 3}（各家 -${b}）`);
        events.push({ type: 'bomb', seat, label: pat.label, bonus: b });
      }

      // 检查是否出完
      if (this.hands[seat].length === 0) {
        this.finishOrder.push(seat);
        this.eventLog.push(`${this.names[seat]} 出完了！（第 ${this.finishOrder.length} 名）`);
        events.push({ type: 'finish', seat, rank: this.finishOrder.length });

        // 打独模式：任何人出完立刻结束
        if (this.mode === 'solo') {
          this._settleSolo(seat);
          return { ok: true, events, ended: true };
        }
      }

      // 若其余玩家全部出完（仅剩最后一家），立即结算本墩并结束
      const activeSeats = [0, 1, 2, 3].filter(s => this.hands[s].length > 0);
      if (activeSeats.length <= 1) {
        if (this.trickPoints > 0) {
          this._awardTrick(seat, events);
        }
        this._checkFriendEnd(true);
        return { ok: true, events, ended: this.phase === 'ROUND_END' };
      }

      this.currentSeat = this.nextActiveSeat(seat);
      return { ok: true, events, ended: false };
    }

    pass(seat) {
      if (this.phase !== 'PLAYING') return { ok: false, error: '当前不在出牌阶段' };
      if (seat !== this.currentSeat) return { ok: false, error: '未轮到你操作' };
      if (!this.lastPlay) return { ok: false, error: '首出不能跳过' };

      this.lastPlayedBySeat[seat] = { type: 'pass', cards: [], pattern: null };
      const events = [{ type: 'pass', seat }];

      const next = this.nextActiveSeat(seat);
      if (next === -1) {
        this._awardTrick(this.lastPlay.seat, events);
        this._checkFriendEnd(true);
        return { ok: true, events, ended: this.phase === 'ROUND_END' };
      }

      // 判定一墩是否结束：
      // 1) 若 lastPlay.seat 仍在手牌中，当轮次绕回到它自己时结束
      // 2) 若 lastPlay.seat 已出完，当其余所有有手牌的玩家都连续 pass 时结束
      const leader = this.lastPlay.seat;
      const leaderActive = this.hands[leader].length > 0;
      this.passCount++;
      const activeCount = [0, 1, 2, 3].filter(s => this.hands[s].length > 0).length;
      const trickOver = leaderActive
        ? (next === leader || this.passCount >= activeCount - 1)
        : (this.passCount >= activeCount);

      if (trickOver) {
        this._awardTrick(leader, events);
        if (this.mode === 'friend') {
          if (this._checkFriendEnd(false)) {
            return { ok: true, events, ended: true };
          }
        }
        this.lastPlay = null;
        this.trickCards = [];
        this.trickPoints = 0;
        this.passCount = 0;
        this.lastPlayedBySeat = [null, null, null, null];
        this.currentSeat = leaderActive ? leader : this.nextActiveSeat(leader);
        events.push({ type: 'new_trick', lead: this.currentSeat });
        return { ok: true, events, ended: false };
      }

      this.currentSeat = next;
      return { ok: true, events, ended: false };
    }

    _awardTrick(winnerSeat, events) {
      if (this.trickPoints > 0) {
        this.capturedPoints[winnerSeat] += this.trickPoints;
        this.eventLog.push(`${this.names[winnerSeat]} 抓获本轮 ${this.trickPoints} 分`);
        events.push({ type: 'capture', seat: winnerSeat, points: this.trickPoints });
      }
      this.trickCards = [];
      this.trickPoints = 0;
    }

    _settleSolo(firstOutSeat) {
      if (this.trickPoints > 0) {
        this.capturedPoints[firstOutSeat] += this.trickPoints;
        this.trickPoints = 0;
        this.trickCards = [];
      }
      const soloWon = firstOutSeat === this.soloSeat;
      this.winScores = [0, 1, 2, 3].map(s => {
        if (s === this.soloSeat) return soloWon ? 9 : -9;
        return soloWon ? -3 : 3;
      });
      const winners = soloWon
        ? [this.soloSeat]
        : [0, 1, 2, 3].filter(s => s !== this.soloSeat);
      const reason = soloWon
        ? `打独成功 · ${this.names[this.soloSeat]} 先出完`
        : `打独失败 · ${this.names[firstOutSeat]} 率先出完`;
      this._finalizeScores(reason, winners);
    }

    _checkFriendEnd(forceEnd) {
      if (this.mode !== 'friend' || this.finishOrder.length < 2) return false;
      const A = this.finishOrder[0];
      const B = this.partnerSeat === A ? this.dealerSeat
        : (this.dealerSeat === A ? this.partnerSeat : -1);
      // 重新定义队名：A 队 = {A, B}，对手队 = {C, D}
      const teamA = this.getTeam(A);
      const abSeats = [0, 1, 2, 3].filter(s => this.getTeam(s) === teamA);
      const cdSeats = [0, 1, 2, 3].filter(s => this.getTeam(s) !== teamA);
      const partnerOfA = abSeats.find(s => s !== A);
      const abPts = abSeats.reduce((sum, s) => sum + this.capturedPoints[s], 0);
      const second = this.finishOrder[1];

      // 情况 1：A第一、B第二 → AB双边胜利（±2）
      if (second === partnerOfA) {
        this.winScores = [0, 1, 2, 3].map(s => (this.getTeam(s) === teamA ? 2 : -2));
        this._finalizeScores(`双边胜利 · ${this.names[A]}、${this.names[partnerOfA]} 包揽一二`, abSeats);
        return true;
      }

      // 情况 2：C 第二名
      const C = second;
      const cPts = this.capturedPoints[C];
      if (abPts >= 105) {
        this.winScores = [0, 1, 2, 3].map(s => (this.getTeam(s) === teamA ? 1 : -1));
        this._finalizeScores(`单边胜利 · 先手队抓分达 ${abPts} 分（≥105）`, abSeats);
        return true;
      }
      if (cPts >= 105) {
        this.winScores = [0, 1, 2, 3].map(s => (this.getTeam(s) !== teamA ? 1 : -1));
        this._finalizeScores(`单边反胜 · ${this.names[C]} 个人抓分达 ${cPts} 分（≥105）`, cdSeats);
        return true;
      }

      // 尚未结束则等第三名（forceEnd 为兜底）
      if (this.finishOrder.length < 3 && !forceEnd) return false;
      const third = this.finishOrder[2];
      if (third === partnerOfA) {
        if (cPts === 0) {
          this.winScores = [0, 1, 2, 3].map(s => (this.getTeam(s) === teamA ? 2 : -2));
          this._finalizeScores(`双边胜利 · ${this.names[C]} 第二名零分，${this.names[partnerOfA]} 第三`, abSeats);
        } else {
          this.winScores = [0, 1, 2, 3].map(s => (this.getTeam(s) === teamA ? 1 : -1));
          this._finalizeScores(`单边胜利 · 先手队夺得第一、三名`, abSeats);
        }
        return true;
      }

      // D 第三名（即 B 第四名）
      if (abPts >= 105) {
        this.winScores = [0, 1, 2, 3].map(s => (this.getTeam(s) === teamA ? 1 : -1));
        this._finalizeScores(`单边胜利 · 先手队抓分达 ${abPts} 分（≥105）`, abSeats);
      } else {
        this.winScores = [0, 1, 2, 3].map(s => (this.getTeam(s) !== teamA ? 1 : -1));
        this._finalizeScores(`单边胜利 · 对手队包揽二三且压住抓分（先手 ${abPts} 分）`, cdSeats);
      }
      return true;
    }

    _finalizeScores(reason, winners) {
      this.phase = 'ROUND_END';
      this.partnerRevealed = true;
      for (let s = 0; s < 4; s++) {
        this.roundNet[s] = this.winScores[s] + this.bombScores[s];
        this.totalScores[s] += this.roundNet[s];
      }
      const order = this.finishOrder.slice();
      for (let s = 0; s < 4; s++) {
        if (!order.includes(s)) order.push(s);
      }
      this.resultSummary = {
        mode: this.mode,
        reason,
        winners: winners.slice(),
        finishOrder: this.finishOrder.slice(),
        fullOrder: order,
        winScores: this.winScores.slice(),
        bombScores: this.bombScores.slice(),
        roundNet: this.roundNet.slice(),
        capturedPoints: this.capturedPoints.slice(),
        teamPoints: this.mode === 'friend'
          ? [0, 1].map(t => [0, 1, 2, 3].reduce((acc, s) => acc + (this.getTeam(s) === t ? this.capturedPoints[s] : 0), 0))
          : null
      };
      this.eventLog.push(`本局结束：${reason}`);
    }

    getPublicState(viewerSeat) {
      const vs = viewerSeat ?? 0;
      return {
        phase: this.phase,
        roundNumber: this.roundNumber,
        dealerSeat: this.dealerSeat,
        mode: this.mode,
        soloSeat: this.soloSeat,
        friendCard: this.friendCard,
        partnerRevealed: this.partnerRevealed,
        partnerSeat: (this.partnerRevealed || vs === this.partnerSeat) ? this.partnerSeat : -1,
        duTurn: this.duTurn,
        currentSeat: this.currentSeat,
        lastPlay: this.lastPlay,
        trickPoints: this.trickPoints,
        lastPlayedBySeat: this.lastPlayedBySeat,
        capturedPoints: this.capturedPoints.slice(),
        bombScores: this.bombScores.slice(),
        totalScores: this.totalScores.slice(),
        finishOrder: this.finishOrder.slice(),
        handCounts: [0, 1, 2, 3].map(s => this.hands[s].length),
        viewerHand: this.hands[vs].slice(),
        resultSummary: this.resultSummary,
        tianbaoInfo: this.tianbaoInfo,
        names: this.names.slice()
      };
    }
  }

  return {
    SUIT_DIAMOND, SUIT_CLUB, SUIT_HEART, SUIT_SPADE, SUIT_JOKER,
    SUIT_SYMBOLS, SUIT_NAMES, RANK_LABELS,
    isRedSuit, isRed5, cardPoints, singlePower, cardKey, cardLabel, cardFullName,
    createDeck, shuffle, sortCards, sumPoints,
    calcBombBonus, identifyPattern, canBeat, checkTianbao, pickFriendCard,
    buildComboCandidates, findHint, evalHandStrength, chooseDu, choosePlay,
    HongwuGame
  };
});
