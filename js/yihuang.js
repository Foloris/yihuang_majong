'use strict';

/* =========================================================================
 * 江西抚州 · 宜黄麻将独立规则引擎（牌型判定 / 算分 / 流程 / AI）
 *
 * 规则要点：
 *  - 136 张无花牌（万筒条 0-26 + 东南西北白发中 27-33），无百搭/无精牌/无赤宝牌
 *  - 无立直、无吃牌、字牌不成顺；可碰、暗杠、明杠（直杠）、补杠（加杠）
 *  - 同巡振听（过手胡：放弃荣和后，摸牌或成功碰牌时解除）
 *  - 前烧（烧庄）：庄家首打后三家连续打出同种牌 -> 庄家给其余三家每家 1 分；无后烧
 *  - 即时杠分（流局不退）：暗杠每家 2 分、直杠放杠者 2 分、补杠每家 1 分
 *  - 牌型分（点炮放铳者付 X，自摸三家每人付 X）：
 *      平胡 2 | 十三烂 3 | 清一色(假胡) 4 | 七星十三烂 5 | 对对 5 | 七对 6
 *      清一色真胡 7 | 清一色大碰碰 9 | 豪七 10 | 地和 庄10闲5 | 天胡 10(每人)
 *      字一色(可假胡) 11（可与对对/七对/豪七复合）
 *  - 杠上开花：原点数 × 2 - 1（每家支付）；无杠上炮
 *  - 抢杠胡：被抢杠者一人支付 原点数 × 2 - 1（补杠未成立不计补杠分）
 *  - 一炮多响允许多响；胡者下局坐庄（多响取逆时针第一个胡者），流局庄家下家轮庄
 * ========================================================================= */

const YihuangMahjong = (() => {
  const Fair = (typeof YihuangFair !== 'undefined' && YihuangFair)
    ? YihuangFair
    : (typeof require === 'function' ? (() => { try { return require('./fair.js'); } catch (_) { return null; } })() : null);
  const SUIT_NAMES = ['万', '筒', '索'];
  const HONOR_NAMES = ['东', '南', '西', '北', '白', '发', '中'];
  const RULE_VARIANTS = {
    yihuang: { id: 'yihuang', label: '宜黄麻将', honorSeq: false },
    fuzhou:  { id: 'fuzhou',  label: '抚州麻将', honorSeq: true }
  };

  // 抚州麻将字牌顺子：东南西北(27-30)任三张、中发白(31-33)三张，按最小牌索引分组便于递归无重拆解
  const HONOR_SEQS_BY_START = {
    27: [[27, 28, 29], [27, 28, 30], [27, 29, 30]],
    28: [[28, 29, 30]],
    31: [[31, 32, 33]]
  };

  function normalizeRuleVariant(variant) {
    return variant === 'fuzhou' ? 'fuzhou' : 'yihuang';
  }

  function tileName(id) {
    if (id >= 0 && id < 27) return ((id % 9) + 1) + SUIT_NAMES[Math.floor(id / 9)];
    return HONOR_NAMES[id - 27] || '?';
  }

  function secureRandomInt(max) {
    if (max <= 1) return 0;
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const arr = new Uint32Array(1);
      const limit = Math.floor(0x100000000 / max) * max;
      let r;
      do {
        crypto.getRandomValues(arr);
        r = arr[0];
      } while (r >= limit);
      return r % max;
    }
    return Math.floor(Math.random() * max);
  }

  function createShuffledDeck() {
    const deck = [];
    let uid = 0;
    for (let id = 0; id < 34; id++) {
      for (let c = 0; c < 4; c++) {
        deck.push({ uid: uid++, id, aka: false });
      }
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = secureRandomInt(i + 1);
      const tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }
    return deck;
  }

  function sortTiles(tiles) {
    tiles.sort((a, b) => a.id - b.id || a.uid - b.uid);
    return tiles;
  }

  function toCounts(tileIds) {
    const c = new Int8Array(34);
    for (let i = 0; i < tileIds.length; i++) {
      const id = tileIds[i];
      if (id >= 0 && id < 34) c[id]++;
    }
    return c;
  }

  /* ------------------------ 牌型判定核心 ------------------------ */

  /** 检查 14 - 3*meldCount 张手牌能否拆成 (4 - meldCount) 组面子 + 1 对将（allowHonorSeq=true 时支持抚州字牌成顺） */
  function isStandardShape(counts, meldCount, allowHonorSeq = false) {
    const needSets = 4 - meldCount;

    function canExtractSets(c, idx, remaining) {
      if (remaining === 0) return true;
      while (idx < 34 && c[idx] === 0) idx++;
      if (idx >= 34) return false;

      if (c[idx] >= 3) {
        c[idx] -= 3;
        const ok = canExtractSets(c, idx, remaining - 1);
        c[idx] += 3;
        if (ok) return true;
      }
      // 数牌顺子 (0..26)
      if (idx < 27 && (idx % 9) <= 6 && c[idx + 1] > 0 && c[idx + 2] > 0) {
        c[idx]--;
        c[idx + 1]--;
        c[idx + 2]--;
        const ok = canExtractSets(c, idx, remaining - 1);
        c[idx]++;
        c[idx + 1]++;
        c[idx + 2]++;
        if (ok) return true;
      }
      // 抚州麻将：字牌顺子（东南西北任三张 / 中发白）
      if (allowHonorSeq && idx >= 27) {
        const seqs = HONOR_SEQS_BY_START[idx];
        if (seqs) {
          for (let s = 0; s < seqs.length; s++) {
            const [a, b, d] = seqs[s];
            if (c[a] > 0 && c[b] > 0 && c[d] > 0) {
              c[a]--; c[b]--; c[d]--;
              const ok = canExtractSets(c, idx, remaining - 1);
              c[a]++; c[b]++; c[d]++;
              if (ok) return true;
            }
          }
        }
      }
      return false;
    }

    const work = Int8Array.from(counts);
    for (let p = 0; p < 34; p++) {
      if (work[p] >= 2) {
        work[p] -= 2;
        if (canExtractSets(work, 0, needSets)) return true;
        work[p] += 2;
      }
    }
    return false;
  }

  /** 检查是否全刻子/杠 + 1 对将（碰碰胡 / 对对） */
  function isToitoiShape(counts, melds) {
    if (melds.some(m => m.kind !== 'pon' && m.kind !== 'kan')) return false;
    let pairs = 0;
    for (let i = 0; i < 34; i++) {
      if (counts[i] === 0 || counts[i] === 3) continue;
      if (counts[i] === 2) pairs++;
      else return false;
    }
    return pairs === 1;
  }

  /** 检查七对 / 豪七（仅无副露，4张同牌计为2对并标记豪七） */
  function checkSevenPairs(counts, meldCount) {
    if (meldCount !== 0) return null;
    let pairs = 0;
    let quads = 0;
    for (let i = 0; i < 34; i++) {
      if (counts[i] === 0) continue;
      if (counts[i] === 2) pairs++;
      else if (counts[i] === 4) { pairs += 2; quads++; }
      else return null;
    }
    if (pairs !== 7) return null;
    return quads > 0 ? 'haogi' : 'qidu';
  }

  /** 检查十三烂 / 七星十三烂（仅无副露：同花色任意两张间距 >= 2，即序号差 >= 3；字牌不重复） */
  function checkShisanlan(counts, meldCount) {
    if (meldCount !== 0) return null;
    let total = 0;
    let honorCount = 0;
    for (let i = 0; i < 34; i++) {
      if (counts[i] > 1) return null;
      if (counts[i] === 1) {
        total++;
        if (i >= 27) honorCount++;
      }
    }
    if (total !== 14) return null;
    for (let suit = 0; suit < 3; suit++) {
      let prev = -10;
      const base = suit * 9;
      for (let pos = 0; pos < 9; pos++) {
        if (counts[base + pos] === 1) {
          if (pos - prev < 3) return null;
          prev = pos;
        }
      }
    }
    return honorCount === 7 ? 'qixing' : 'shisanlan';
  }

  function isPureSuit(allIds) {
    if (!allIds.length) return false;
    const first = allIds[0];
    if (first >= 27) return false;
    const suit = Math.floor(first / 9);
    for (let i = 1; i < allIds.length; i++) {
      const id = allIds[i];
      if (id >= 27 || Math.floor(id / 9) !== suit) return false;
    }
    return true;
  }

  function isAllHonors(allIds) {
    if (!allIds.length) return false;
    for (let i = 0; i < allIds.length; i++) {
      if (allIds[i] < 27) return false;
    }
    return true;
  }

  /**
   * 评估宜黄麻将胡牌牌型与单家支付分值
   * @param {number[]} concealedIds - 门前手牌 id（不含 winTileId，数量 = 13 - 3 * melds.length）
   * @param {object[]} melds - 副露列表（{ kind: 'pon'|'kan', tiles: [...] }）
   * @param {number} winTileId - 和了牌 id
   * @param {object} [opts] - { tsumo, rinshan, chankan, tenhou, chiihou }
   * @returns {object|null} { name, tags, basePoints, multiplierNote, unitPoints, isBonus, totalLabel }
   */
  function evaluateWin(concealedIds, melds, winTileId, opts = {}) {
    const meldList = melds || [];
    const meldCount = meldList.length;
    const needHand = 13 - 3 * meldCount;
    if (!Array.isArray(concealedIds) || concealedIds.length !== needHand) return null;
    if (!Number.isInteger(winTileId) || winTileId < 0 || winTileId > 33) return null;

    const handIds14 = concealedIds.concat([winTileId]);
    const counts = toCounts(handIds14);

    // 收集完整牌（含副露），用于清一色 / 字一色判定
    const allIds = handIds14.slice();
    for (const m of meldList) {
      for (const t of m.tiles) allIds.push(typeof t === 'number' ? t : t.id);
    }

    const allowHonorSeq = !!(opts.allowHonorSeq || opts.ruleVariant === 'fuzhou');
    const pure = isPureSuit(allIds);
    const allHonors = isAllHonors(allIds);
    const toitoi = isToitoiShape(counts, meldList);
    const seven = checkSevenPairs(counts, meldCount);
    const lan = checkShisanlan(counts, meldCount);
    const standard = isStandardShape(counts, meldCount, allowHonorSeq);

    let name = null;
    let basePoints = 0;
    const tags = [];

    if (allHonors) {
      // 字一色（纯字牌即可，允许假胡，可与对对/七对/豪七复合）
      if (seven === 'haogi') {
        name = '字一色·豪七';
        basePoints = 21; // 11 + 10
        tags.push({ name: '字一色', pts: 11 }, { name: '豪七', pts: 10 });
      } else if (seven === 'qidu') {
        name = '字一色·七对';
        basePoints = 17; // 11 + 6
        tags.push({ name: '字一色', pts: 11 }, { name: '七对', pts: 6 });
      } else if (toitoi) {
        name = '字一色·对对';
        basePoints = 16; // 11 + 5
        tags.push({ name: '字一色', pts: 11 }, { name: '对对', pts: 5 });
      } else {
        name = '字一色';
        basePoints = 11;
        tags.push({ name: '字一色（纯字牌）', pts: 11 });
      }
    } else if (pure) {
      // 清一色（假胡允许碰/杠，真胡/大碰碰/七对/豪七）
      if (seven === 'haogi') {
        name = '清一色·豪七';
        basePoints = 14; // 4 + 10
        tags.push({ name: '清一色', pts: 4 }, { name: '豪七', pts: 10 });
      } else if (seven === 'qidu') {
        name = '清一色·七对';
        basePoints = 10; // 4 + 6
        tags.push({ name: '清一色', pts: 4 }, { name: '七对', pts: 6 });
      } else if (toitoi) {
        name = '清一色大碰碰';
        basePoints = 9;
        tags.push({ name: '清一色大碰碰', pts: 9 });
      } else if (standard) {
        name = '清一色真胡';
        basePoints = 7;
        tags.push({ name: '清一色真胡', pts: 7 });
      } else {
        name = '清一色（假胡）';
        basePoints = 4;
        tags.push({ name: '清一色（假胡）', pts: 4 });
      }
    } else if (seven === 'haogi') {
      name = '豪七';
      basePoints = 10;
      tags.push({ name: '豪七（豪华七对）', pts: 10 });
    } else if (seven === 'qidu') {
      name = '七对';
      basePoints = 6;
      tags.push({ name: '七对', pts: 6 });
    } else if (lan === 'qixing') {
      name = '七星十三烂';
      basePoints = 5;
      tags.push({ name: '七星十三烂', pts: 5 });
    } else if (toitoi) {
      name = '对对';
      basePoints = 5;
      tags.push({ name: '对对（碰碰胡）', pts: 5 });
    } else if (lan === 'shisanlan') {
      name = '十三烂';
      basePoints = 3;
      tags.push({ name: '十三烂', pts: 3 });
    } else if (standard) {
      name = '平胡';
      basePoints = 2;
      tags.push({ name: '平胡', pts: 2 });
    }

    if (!name) return null;

    if (opts.tenhou) {
      name = '天胡';
      basePoints = 10;
      tags.length = 0;
      tags.push({ name: '天胡', pts: 10 });
    } else if (opts.chiihou && !opts.tsumo && !opts.chankan) {
      name = '地和';
      basePoints = 10;
      tags.length = 0;
      tags.push({ name: '地和', pts: 10 });
    }

    let unitPoints = basePoints;
    let multiplierNote = '';
    if (opts.rinshan) {
      unitPoints = basePoints * 2 - 1;
      multiplierNote = `杠开 (${basePoints}×2-1=${unitPoints})`;
    } else if (opts.chankan) {
      unitPoints = basePoints * 2 - 1;
      multiplierNote = `抢杠 (${basePoints}×2-1=${unitPoints})`;
    }

    return {
      name,
      tags,
      basePoints,
      unitPoints,
      multiplierNote,
      isTsumo: !!opts.tsumo,
      isRinshan: !!opts.rinshan,
      isChankan: !!opts.chankan,
      isTenhou: !!opts.tenhou,
      isChiihou: name === '地和'
    };
  }

  /** 计算给定 13 - 3*meldCount 张手牌的听牌列表 */
  function getWaitingTiles(concealedIds, melds, opts = {}) {
    const meldList = melds || [];
    const needHand = 13 - 3 * meldList.length;
    if (concealedIds.length !== needHand) return [];
    const counts = toCounts(concealedIds);
    const evalOpts = Object.assign({ tsumo: false }, opts);
    const waits = [];
    for (let id = 0; id < 34; id++) {
      if (counts[id] >= 4) continue;
      if (evaluateWin(concealedIds, meldList, id, evalOpts)) {
        waits.push(id);
      }
    }
    return waits;
  }

  /* ------------------------ 宜黄 AI 简明评估器 ------------------------ */

  /** 估算某组手牌对一般形的向听数（allowHonorSeq=true 时支持抚州字牌成顺） */
  function yihuangStandardShanten(counts, meldCount, allowHonorSeq = false) {
    const maxGroups = 4 - meldCount;
    let best = 8;
    const c = Int8Array.from(counts);

    function removeTaatsu(idx, melds, taatsu, hasPair) {
      if (best <= -1) return;
      while (idx < 34 && c[idx] === 0) idx++;
      if (idx >= 34 || melds + taatsu >= maxGroups) {
        const usable = Math.min(taatsu, maxGroups - melds);
        const s = 2 * (maxGroups - melds) - usable - (hasPair ? 1 : 0);
        if (s < best) best = s;
        return;
      }
      const isSuit = idx < 27;
      const pos = idx % 9;
      if (c[idx] >= 2) {
        c[idx] -= 2;
        removeTaatsu(idx, melds, taatsu + 1, hasPair);
        c[idx] += 2;
      }
      if (isSuit && pos <= 7 && c[idx + 1] > 0) {
        c[idx]--; c[idx + 1]--;
        removeTaatsu(idx, melds, taatsu + 1, hasPair);
        c[idx]++; c[idx + 1]++;
      }
      if (isSuit && pos <= 6 && c[idx + 2] > 0) {
        c[idx]--; c[idx + 2]--;
        removeTaatsu(idx, melds, taatsu + 1, hasPair);
        c[idx]++; c[idx + 2]++;
      }
      if (allowHonorSeq && idx >= 27) {
        const groupEnd = idx <= 30 ? 30 : 33;
        for (let other = idx + 1; other <= groupEnd; other++) {
          if (c[other] > 0) {
            c[idx]--; c[other]--;
            removeTaatsu(idx, melds, taatsu + 1, hasPair);
            c[idx]++; c[other]++;
          }
        }
      }
      removeTaatsu(idx + 1, melds, taatsu, hasPair);
    }

    function removeMelds(idx, melds, hasPair) {
      if (best <= -1) return;
      while (idx < 34 && c[idx] === 0) idx++;
      if (idx >= 34) { removeTaatsu(0, melds, 0, hasPair); return; }
      const isSuit = idx < 27;
      const pos = idx % 9;
      if (c[idx] >= 3) {
        c[idx] -= 3;
        removeMelds(idx, melds + 1, hasPair);
        c[idx] += 3;
      }
      if (isSuit && pos <= 6 && c[idx + 1] > 0 && c[idx + 2] > 0) {
        c[idx]--; c[idx + 1]--; c[idx + 2]--;
        removeMelds(idx, melds + 1, hasPair);
        c[idx]++; c[idx + 1]++; c[idx + 2]++;
      }
      if (allowHonorSeq && idx >= 27) {
        const seqs = HONOR_SEQS_BY_START[idx];
        if (seqs) {
          for (let s = 0; s < seqs.length; s++) {
            const [a, b, d] = seqs[s];
            if (c[a] > 0 && c[b] > 0 && c[d] > 0) {
              c[a]--; c[b]--; c[d]--;
              removeMelds(idx, melds + 1, hasPair);
              c[a]++; c[b]++; c[d]++;
            }
          }
        }
      }
      removeMelds(idx + 1, melds, hasPair);
    }

    for (let i = 0; i < 34; i++) {
      if (c[i] >= 2) {
        c[i] -= 2;
        removeMelds(0, 0, true);
        c[i] += 2;
      }
    }
    removeMelds(0, 0, false);
    return best;
  }

  /** 估算某张牌在当前手牌中的保留价值（供 AI 切牌/碰牌判断） */
  function evalHandScore(tileIds, melds, allowHonorSeq = false) {
    const counts = toCounts(tileIds);
    const stdS = yihuangStandardShanten(counts, melds.length, allowHonorSeq);
    let score = -stdS * 1000;

    // 7对倾向
    if (melds.length === 0) {
      let pairs = 0;
      for (let i = 0; i < 34; i++) {
        if (counts[i] >= 4) pairs += 2;
        else if (counts[i] >= 2) pairs++;
      }
      const qiduS = 6 - pairs;
      if (qiduS < stdS) score = Math.max(score, -qiduS * 950 + 40);

      // 十三烂倾向（计算每门互不相邻且不重复的牌数 + 不重复字牌数）
      let lanTiles = 0;
      for (let i = 27; i < 34; i++) if (counts[i] >= 1) lanTiles++;
      for (let suit = 0; suit < 3; suit++) {
        const base = suit * 9;
        let last = -10;
        for (let p = 0; p < 9; p++) {
          if (counts[base + p] >= 1 && p - last >= 3) {
            lanTiles++;
            last = p;
          }
        }
      }
      const lanS = 13 - lanTiles;
      if (lanS <= 2) score = Math.max(score, -lanS * 900);
    }

    // 清一色 / 字一色计数奖励
    const suitCnt = [0, 0, 0, 0]; // m, p, s, z
    for (const id of tileIds) suitCnt[id >= 27 ? 3 : Math.floor(id / 9)]++;
    for (const m of melds) {
      const id = m.tiles[0].id;
      suitCnt[id >= 27 ? 3 : Math.floor(id / 9)] += 3;
    }
    const maxSuit = Math.max(suitCnt[0], suitCnt[1], suitCnt[2], suitCnt[3]);
    if (maxSuit >= 9) score += (maxSuit - 8) * 180;
    if (suitCnt[3] >= 6) score += (suitCnt[3] - 5) * 120;

    // 搭子/对子细腻度加分
    for (let i = 0; i < 34; i++) {
      if (counts[i] >= 3) score += 45;
      else if (counts[i] === 2) score += 28;
      else if (counts[i] === 1 && i < 27) {
        const pos = i % 9;
        if (pos > 0 && counts[i - 1] > 0) score += 14;
        if (pos < 8 && counts[i + 1] > 0) score += 14;
        if (pos > 1 && counts[i - 2] > 0) score += 8;
        if (pos < 7 && counts[i + 2] > 0) score += 8;
        if (pos >= 2 && pos <= 6) score += 4;
      }
    }
    return score;
  }

  /* ------------------------ 宜黄麻将对局引擎 ------------------------ */

  class Game {
    constructor(options = {}) {
      if (Array.isArray(options.humanSeats)) {
        this.humanSeats = new Set(options.humanSeats);
        this.humanSeat = options.humanSeats.length ? options.humanSeats[0] : -1;
      } else {
        this.humanSeat = options.humanSeat === undefined ? 0 : options.humanSeat;
        this.humanSeats = this.humanSeat >= 0 ? new Set([this.humanSeat]) : new Set();
      }
      this.names = options.names || ['你', '雀士·南', '雀士·西', '雀士·北'];
      this.onEvent = options.onEvent || (() => {});
      this.aiPolicy = options.aiPolicy || null;
      this.ruleVariant = normalizeRuleVariant(options.ruleVariant);

      this.players = [];
      for (let s = 0; s < 4; s++) {
        this.players.push({
          seat: s,
          name: this.names[s] || ('玩家' + (s + 1)),
          isHuman: this.humanSeats.has(s),
          score: 0,
          hand: [],
          melds: [],
          discards: [],
          tempFuriten: false
        });
      }

      this.dealerSeat = secureRandomInt(4);
      this.matchId = options.matchId || `match_${Date.now()}_${secureRandomInt(100000)}`;
      this.roundNumber = 0;
      this.liveWall = [];
      this.currentSeat = 0;
      this.phase = 'IDLE'; // 'TURN' | 'CALL_WAIT' | 'ROUND_END'
      this.firstTurnOpen = true;
      this.turnCounts = [0, 0, 0, 0];
      this.totalDiscards = 0;
      this.firstFourDiscards = [];
      this.burnOccurred = false;
      this.rinshanDrawFlag = false;
      this.mustDiscardAfterPon = false;
      this.lastDiscardInfo = null;
      this.pendingCall = null;
      this.roundKanLogs = [];
      this.roundScoreDeltas = [0, 0, 0, 0]; // 本局已即时结算的杠分/前烧变动
      this.roundHistory = []; // 每局结算后的历史战绩
      this.wallBundle = null;
      this.wallPtrHead = 52;
      this.wallPtrTail = 135;
      this.roundInitialHands = [[], [], [], []];
      this.roundInitialScores = [0, 0, 0, 0];
      this.roundEvents = [];
      this.roundSteps = [];
      this.lastRoundReplay = null;
      this.completedReplays = [];
      this.lastRoundResult = null;
      this.nextDealerSeat = this.dealerSeat;

      this.startRound();
    }

    getRoundLabel() {
      return `第 ${this.roundNumber + 1} 局`;
    }

    applyInstantDelta(deltas, eventLabel, seat = null) {
      for (let s = 0; s < 4; s++) {
        this.players[s].score += deltas[s];
        this.roundScoreDeltas[s] += deltas[s];
      }
      if (eventLabel) {
        this.roundKanLogs.push({ label: eventLabel, seat, deltas: deltas.slice() });
        this.onEvent({ type: 'toast', seat: seat === null ? this.dealerSeat : seat, label: eventLabel });
      }
    }

    pushReplayStep(kind, seat, label, extra = {}) {
      this.roundSteps.push({
        seq: this.roundSteps.length,
        kind,
        seat,
        label: label || '',
        tileId: extra.tileId === undefined ? null : extra.tileId,
        jun: Math.floor(this.totalDiscards / 4),
        totalDiscards: this.totalDiscards,
        wallPtrHead: this.wallPtrHead,
        wallPtrTail: this.wallPtrTail,
        wallRemain: this.liveWall.length,
        currentSeat: this.currentSeat,
        phase: this.phase,
        lastDiscard: this.lastDiscardInfo && this.lastDiscardInfo.tile
          ? { seat: this.lastDiscardInfo.seat, uid: this.lastDiscardInfo.tile.uid, tsumogiri: !!this.lastDiscardInfo.tsumogiri }
          : null,
        splash: extra.splash || null,
        players: this.players.map(p => ({
          s: p.score,
          h: p.hand.map(t => t.uid),
          d: p.discards.map(e => [e.tile.uid, e.called ? 1 : 0, e.tsumogiri ? 1 : 0]),
          m: p.melds.map(m => ({
            k: m.kind,
            o: m.open ? 1 : 0,
            kt: m.kanType || null,
            t: m.tiles.map(x => x.uid),
            c: m.calledTile ? m.calledTile.uid : null,
            f: m.fromSeat
          }))
        }))
      });
    }

    finalizeRoundReplay() {
      const res = this.lastRoundResult;
      if (!res) return;
      let summary = '流局';
      if (res.type === 'win' && Array.isArray(res.winners) && res.winners.length > 0) {
        const tag = res.isTsumo ? '自摸' : '胡';
        summary = res.winners.map(w => `${this.players[w.seat].name} ${tag}（${w.result.name}）`).join('、');
      }
      const wallUids = this.wallBundle ? this.wallBundle.wall.slice() : [];
      const fair = this.wallBundle ? {
        protocol: this.wallBundle.protocol,
        commitment: this.wallBundle.commitment,
        wallCode: this.wallBundle.wallCode,
        salt: this.wallBundle.salt,
        seed: this.wallBundle.seed,
        wall: wallUids,
        dealerSeat: this.dealerSeat,
        initialHands: this.roundInitialHands.map(h => h.slice()),
        events: this.roundEvents.slice()
      } : null;

      const replay = {
        version: 'yihuang-replay-v1',
        ruleVariant: this.ruleVariant,
        matchId: this.matchId,
        roundNumber: this.roundNumber,
        id: `yh_${Date.now()}_${this.roundNumber}_${(fair && fair.commitment) ? fair.commitment.slice(0, 8) : Math.floor(Math.random() * 1e6)}`,
        timestamp: Date.now(),
        roundLabel: this.getRoundLabel(),
        dealerSeat: this.dealerSeat,
        names: this.players.map(p => p.name),
        initialScores: this.roundInitialScores.slice(),
        finalScores: this.players.map(p => p.score),
        deltas: this.roundScoreDeltas.slice(),
        summary,
        result: res,
        fair,
        steps: this.roundSteps.slice()
      };
      this.lastRoundReplay = replay;
      this.completedReplays.push(replay);
      if (this.completedReplays.length > 30) {
        this.completedReplays.shift();
      }
    }

    // 正常对局始终新建牌山，离线训练可以重放同一份牌山轮换座位。
    startRound(wallBundle = Fair ? Fair.createRoundWall() : null) {
      this.dealerSeat = this.nextDealerSeat;
      this.wallBundle = wallBundle;
      if (this.wallBundle && Array.isArray(this.wallBundle.wall)) {
        this.liveWall = this.wallBundle.wall.map(uid => ({
          uid,
          id: Math.floor(uid / 4),
          aka: false
        }));
      } else {
        this.liveWall = createShuffledDeck();
      }
      this.wallPtrHead = 52;
      this.wallPtrTail = 135;
      this.roundInitialHands = [[], [], [], []];
      this.roundInitialScores = this.players.map(p => p.score);
      this.roundEvents = [];
      this.roundSteps = [];
      this.lastRoundReplay = null;
      this.firstTurnOpen = true;
      this.turnCounts = [0, 0, 0, 0];
      this.totalDiscards = 0;
      this.firstFourDiscards = [];
      this.burnOccurred = false;
      this.rinshanDrawFlag = false;
      this.mustDiscardAfterPon = false;
      this.lastDiscardInfo = null;
      this.pendingCall = null;
      this.roundKanLogs = [];
      this.roundScoreDeltas = [0, 0, 0, 0];
      this.lastRoundResult = null;

      for (let s = 0; s < 4; s++) {
        const p = this.players[s];
        p.hand = [];
        p.melds = [];
        p.discards = [];
        p.tempFuriten = false;
      }

      for (let i = 0; i < 4; i++) {
        const s = (this.dealerSeat + i) % 4;
        const dealt = this.liveWall.splice(0, 13);
        sortTiles(dealt);
        this.players[s].hand = dealt;
        this.roundInitialHands[s] = dealt.map(t => t.uid);
      }

      this.currentSeat = this.dealerSeat;
      this.phase = 'TURN';
      this.pushReplayStep('start', this.dealerSeat, '开局配牌');
      this.drawTile(this.dealerSeat, false);
      this.onEvent({ type: 'round_start', label: this.getRoundLabel() });
    }

    drawTile(seat, fromRinshan) {
      if (this.liveWall.length === 0) {
        this.finishDraw();
        return;
      }
      const tile = fromRinshan ? this.liveWall.pop() : this.liveWall.shift();
      if (fromRinshan) this.wallPtrTail--;
      else this.wallPtrHead++;
      this.rinshanDrawFlag = !!fromRinshan;
      this.mustDiscardAfterPon = false;
      const p = this.players[seat];
      p.hand.push(tile);
      p.tempFuriten = false; // 摸牌进入自己回合，解除同巡振听
      this.currentSeat = seat;
      this.phase = 'TURN';
      this.roundEvents.push({ type: 'draw', seat, uid: tile.uid, fromRinshan: !!fromRinshan });
      this.pushReplayStep('draw', seat, `${p.name} ${fromRinshan ? '岭上摸' : '摸'} ${tileName(tile.id)}`, { tileId: tile.id });
      this.onEvent({ type: 'draw', seat, tile, fromRinshan: !!fromRinshan });
    }

    evaluateSeatWin(seat, winTileId, opts = {}) {
      const p = this.players[seat];
      let handIds;
      if (opts.tsumo) {
        const idx = p.hand.length - 1;
        handIds = p.hand.slice(0, idx).map(t => t.id);
      } else {
        handIds = p.hand.map(t => t.id);
      }
      return evaluateWin(handIds, p.melds, winTileId, Object.assign({ ruleVariant: this.ruleVariant }, opts));
    }

    getAvailableTurnActions(seat) {
      if (this.phase !== 'TURN' || this.currentSeat !== seat || this.mustDiscardAfterPon) {
        return {
          canTsumo: false,
          canKyuushu: false,
          riichiDiscards: [],
          ankanOptions: [],
          kakanOptions: [],
          forbiddenDiscards: []
        };
      }
      const p = this.players[seat];
      const hasDrawn = p.hand.length % 3 === 2;
      let canTsumo = false;
      if (hasDrawn) {
        const drawn = p.hand[p.hand.length - 1];
        const tenhou = this.firstTurnOpen && seat === this.dealerSeat && this.turnCounts[seat] === 0 && p.melds.length === 0;
        canTsumo = !!this.evaluateSeatWin(seat, drawn.id, {
          tsumo: true,
          rinshan: this.rinshanDrawFlag,
          tenhou
        });
      }

      const ankanOptions = [];
      const kakanOptions = [];
      if (hasDrawn && this.liveWall.length >= 1) {
        const counts = toCounts(p.hand.map(t => t.id));
        for (let id = 0; id < 34; id++) {
          if (counts[id] === 4) ankanOptions.push(id);
        }
        for (const m of p.melds) {
          if (m.kind === 'pon' && counts[m.tiles[0].id] >= 1) {
            kakanOptions.push(m.tiles[0].id);
          }
        }
      }

      return {
        canTsumo,
        canKyuushu: false,
        riichiDiscards: [],
        ankanOptions,
        kakanOptions,
        forbiddenDiscards: []
      };
    }

    recordRoundHistory(res) {
      if (!res) return;
      let summary = '流局';
      if (res.type === 'win' && Array.isArray(res.winners) && res.winners.length > 0) {
        const tag = res.isTsumo ? '自摸' : '胡';
        summary = res.winners.map(w => `${this.players[w.seat].name} ${tag}（${w.result.name}）`).join('、');
      }
      this.roundHistory.push({
        roundLabel: res.roundLabel || this.getRoundLabel(),
        type: res.type,
        summary,
        deltas: this.roundScoreDeltas.slice(),
        totals: this.players.map(p => p.score)
      });
    }

    declareTsumo(seat) {
      if (this.phase !== 'TURN' || this.currentSeat !== seat || this.mustDiscardAfterPon) return false;
      const p = this.players[seat];
      if (p.hand.length % 3 !== 2) return false;
      const winTile = p.hand[p.hand.length - 1];
      const tenhou = this.firstTurnOpen && seat === this.dealerSeat && this.turnCounts[seat] === 0 && p.melds.length === 0;
      const res = this.evaluateSeatWin(seat, winTile.id, {
        tsumo: true,
        rinshan: this.rinshanDrawFlag,
        tenhou
      });
      if (!res) return false;

      const winDelta = [0, 0, 0, 0];
      for (let s = 0; s < 4; s++) {
        if (s === seat) continue;
        winDelta[s] -= res.unitPoints;
        winDelta[seat] += res.unitPoints;
      }
      this.applyInstantDelta(winDelta, null);

      this.nextDealerSeat = seat; // 胡牌者下局坐庄
      this.lastRoundResult = {
        type: 'win',
        roundLabel: this.getRoundLabel(),
        isTsumo: true,
        loserSeat: null,
        winners: [{ seat, winTile, result: res, delta: winDelta }],
        winDeltas: winDelta,
        deltas: this.roundScoreDeltas.slice(),
        kanLogs: this.roundKanLogs.slice(),
        nextDealerSeat: this.nextDealerSeat
      };
      this.recordRoundHistory(this.lastRoundResult);
      this.phase = 'ROUND_END';
      this.pushReplayStep('win', seat, `${p.name} 自摸（${res.name}）`, { tileId: winTile.id, splash: { label: '自摸', kind: 'win', seat } });
      this.finalizeRoundReplay();
      this.onEvent({ type: 'call', seat, callType: 'tsumo', label: '自摸' });
      this.onEvent({ type: 'round_end', result: this.lastRoundResult });
      return true;
    }

    declareAnkan(seat, tileId) {
      const actions = this.getAvailableTurnActions(seat);
      if (!actions.ankanOptions.includes(tileId)) return false;
      const p = this.players[seat];
      const kanTiles = [];
      p.hand = p.hand.filter(t => {
        if (t.id === tileId && kanTiles.length < 4) {
          kanTiles.push(t);
          return false;
        }
        return true;
      });
      sortTiles(p.hand);
      this.firstTurnOpen = false;
      p.melds.push({
        kind: 'kan',
        open: false,
        kanType: 'ankan',
        tiles: kanTiles,
        calledTile: null,
        fromSeat: null
      });
      // 暗杠即时结算：其余三家每家付 2 分
      const deltas = [0, 0, 0, 0];
      for (let s = 0; s < 4; s++) {
        if (s === seat) deltas[s] = 6;
        else deltas[s] = -2;
      }
      this.applyInstantDelta(deltas, `${p.name} 暗杠 ${tileName(tileId)}（各家 -2）`, seat);
      this.pushReplayStep('kan', seat, `${p.name} 暗杠 ${tileName(tileId)}`, { tileId, splash: { label: '杠', kind: 'call', seat } });
      this.drawTile(seat, true);
      return true;
    }

    declareKakan(seat, tileId) {
      const actions = this.getAvailableTurnActions(seat);
      if (!actions.kakanOptions.includes(tileId)) return false;
      const p = this.players[seat];
      const idx = p.hand.findIndex(t => t.id === tileId);
      if (idx < 0) return false;
      const addedTile = p.hand.splice(idx, 1)[0];
      sortTiles(p.hand);
      this.firstTurnOpen = false;

      // 抢杠检查
      const waiters = this.collectChankanWaiters(seat, addedTile);
      if (waiters.length > 0) {
        this.pendingCall = {
          kind: 'chankan',
          fromSeat: seat,
          tile: addedTile,
          waiters,
          responses: {}
        };
        this.phase = 'CALL_WAIT';
        this.onEvent({ type: 'call', seat, callType: 'kan', label: '补杠' });
        return true;
      }
      this.completeKakan(seat, addedTile);
      return true;
    }

    completeKakan(seat, addedTile) {
      const p = this.players[seat];
      const ponMeld = p.melds.find(m => m.kind === 'pon' && m.tiles[0].id === addedTile.id);
      if (ponMeld) {
        ponMeld.kind = 'kan';
        ponMeld.kanType = 'kakan';
        ponMeld.tiles.push(addedTile);
      }
      // 补杠即时结算：其余三家每家付 1 分
      const deltas = [0, 0, 0, 0];
      for (let s = 0; s < 4; s++) {
        if (s === seat) deltas[s] = 3;
        else deltas[s] = -1;
      }
      this.applyInstantDelta(deltas, `${p.name} 补杠 ${tileName(addedTile.id)}（各家 -1）`, seat);
      this.pushReplayStep('kan', seat, `${p.name} 补杠 ${tileName(addedTile.id)}`, { tileId: addedTile.id, splash: { label: '杠', kind: 'call', seat } });
      this.drawTile(seat, true);
    }

    discardTile(seat, tileUid) {
      if (this.phase !== 'TURN' || this.currentSeat !== seat) return false;
      const p = this.players[seat];
      const idx = p.hand.findIndex(t => t.uid === tileUid);
      if (idx < 0) return false;

      const tile = p.hand[idx];
      const isTsumogiri = !this.mustDiscardAfterPon && idx === p.hand.length - 1;
      this.mustDiscardAfterPon = false;
      p.hand.splice(idx, 1);
      sortTiles(p.hand);

      const entry = { tile, tsumogiri: isTsumogiri, riichi: false, called: false };
      p.discards.push(entry);
      this.turnCounts[seat]++;
      this.totalDiscards++;
      this.lastDiscardInfo = { seat, tile, index: p.discards.length - 1, tsumogiri: isTsumogiri };

      if (this.firstTurnOpen && this.totalDiscards <= 4) {
        this.firstFourDiscards.push(tile.id);
      }
      this.pushReplayStep('discard', seat, `${p.name} 切 ${tileName(tile.id)}`, { tileId: tile.id });
      this.onEvent({ type: 'discard', seat, tile, tsumogiri: isTsumogiri });

      // 收集响应（荣和 / 碰 / 明杠；无吃牌！）
      const waiters = this.collectDiscardWaiters(seat, tile);
      if (waiters.length > 0) {
        this.pendingCall = {
          kind: 'discard',
          fromSeat: seat,
          tile,
          discardEntry: entry,
          waiters,
          responses: {}
        };
        this.phase = 'CALL_WAIT';
        return true;
      }

      this.afterDiscardNoCall(seat);
      return true;
    }

    afterDiscardNoCall(fromSeat) {
      // 检查前烧（烧庄）：前 4 张舍牌同种牌且期间无人碰杠
      if (!this.burnOccurred && this.firstTurnOpen && this.totalDiscards === 4 && this.firstFourDiscards.length === 4) {
        const firstId = this.firstFourDiscards[0];
        if (this.firstFourDiscards.every(id => id === firstId)) {
          this.burnOccurred = true;
          const deltas = [1, 1, 1, 1];
          deltas[this.dealerSeat] = -3;
          this.applyInstantDelta(deltas, `前烧（烧庄）！庄家 ${this.players[this.dealerSeat].name} 给每家 1 分`, this.dealerSeat);
          this.pushReplayStep('burn', this.dealerSeat, '前烧（烧庄）', { splash: { label: '烧庄', kind: 'call', seat: this.dealerSeat } });
        }
      }
      if (this.totalDiscards >= 4) {
        this.firstTurnOpen = false;
      }
      if (this.liveWall.length === 0) {
        this.finishDraw();
        return;
      }
      this.drawTile((fromSeat + 1) % 4, false);
    }

    collectChankanWaiters(fromSeat, tile) {
      const waiters = [];
      for (let offset = 1; offset <= 3; offset++) {
        const s = (fromSeat + offset) % 4;
        const p = this.players[s];
        if (p.tempFuriten) continue;
        const res = this.evaluateSeatWin(s, tile.id, { tsumo: false, chankan: true });
        if (res) {
          waiters.push({ seat: s, canRon: true, canPon: false, canDaiminkan: false, chiOptions: [] });
        }
      }
      return waiters;
    }

    collectDiscardWaiters(fromSeat, tile) {
      const waiters = [];
      const canCallMeld = this.liveWall.length > 0;
      const isChiihou = this.firstTurnOpen && this.totalDiscards === 1 && fromSeat === this.dealerSeat;

      for (let offset = 1; offset <= 3; offset++) {
        const s = (fromSeat + offset) % 4;
        const p = this.players[s];
        let canRon = false;
        if (!p.tempFuriten) {
          const res = this.evaluateSeatWin(s, tile.id, { tsumo: false, chiihou: isChiihou });
          if (res) canRon = true;
        }

        let canPon = false;
        let canDaiminkan = false;
        if (canCallMeld) {
          const same = p.hand.filter(t => t.id === tile.id).length;
          if (same >= 2) canPon = true;
          if (same >= 3) canDaiminkan = true;
        }

        if (canRon || canPon || canDaiminkan) {
          waiters.push({ seat: s, canRon, canPon, canDaiminkan, chiOptions: [] });
        }
      }
      return waiters;
    }

    getCallOptionsForSeat(seat) {
      if (this.phase !== 'CALL_WAIT' || !this.pendingCall) return null;
      return this.pendingCall.waiters.find(w => w.seat === seat) || null;
    }

    submitCallResponse(seat, action) {
      if (this.phase !== 'CALL_WAIT' || !this.pendingCall) return false;
      const waiter = this.pendingCall.waiters.find(w => w.seat === seat);
      if (!waiter) return false;

      // 同巡振听：有荣和机会却放弃（跳过/碰/杠），成功碰牌或摸牌时解除
      if (waiter.canRon && action.type !== 'ron') {
        this.players[seat].tempFuriten = true;
      }

      this.pendingCall.responses[seat] = action;
      if (this.pendingCall.waiters.every(w => !!this.pendingCall.responses[w.seat])) {
        this.resolvePendingCall();
      }
      return true;
    }

    submitPendingAIResponses() {
      if (this.phase !== 'CALL_WAIT' || !this.pendingCall) return;
      const waiters = this.pendingCall.waiters.slice();
      for (const w of waiters) {
        if (this.phase !== 'CALL_WAIT' || !this.pendingCall) break;
        if (this.pendingCall.responses[w.seat]) continue;
        if (!this.players[w.seat].isHuman) {
          const act = this.decideCallAction(w.seat, w);
          this.submitCallResponse(w.seat, act);
        }
      }
    }

    resolvePendingCall() {
      const pc = this.pendingCall;
      this.pendingCall = null;

      // 1. 荣和优先（允许多响，按放铳者逆时针顺序）
      const ronSeats = [];
      for (const w of pc.waiters) {
        const resp = pc.responses[w.seat];
        if (resp && resp.type === 'ron' && w.canRon) ronSeats.push(w.seat);
      }

      if (ronSeats.length > 0) {
        this.executeRon(ronSeats, pc.fromSeat, pc.tile, pc.kind === 'chankan');
        return;
      }

      // 2. 抢杠无人胡 -> 完成补杠并即时结算补杠分
      if (pc.kind === 'chankan') {
        this.completeKakan(pc.fromSeat, pc.tile);
        return;
      }

      // 3. 碰 / 直杠（明杠）
      for (const w of pc.waiters) {
        const resp = pc.responses[w.seat];
        if (!resp) continue;
        if (resp.type === 'pon' && w.canPon) {
          this.executePon(w.seat, pc.fromSeat, pc.tile, pc.discardEntry);
          return;
        }
        if (resp.type === 'kan' && w.canDaiminkan) {
          this.executeDaiminkan(w.seat, pc.fromSeat, pc.tile, pc.discardEntry);
          return;
        }
      }

      // 4. 全部跳过
      this.afterDiscardNoCall(pc.fromSeat);
    }

    executePon(seat, fromSeat, tile, discardEntry) {
      this.firstTurnOpen = false;
      discardEntry.called = true;
      const p = this.players[seat];
      const used = p.hand.filter(t => t.id === tile.id).slice(0, 2);
      const usedUids = new Set(used.map(t => t.uid));
      p.hand = p.hand.filter(t => !usedUids.has(t.uid));
      p.melds.push({
        kind: 'pon',
        open: true,
        kanType: null,
        tiles: [tile, used[0], used[1]],
        calledTile: tile,
        fromSeat
      });
      p.tempFuriten = false;
      this.mustDiscardAfterPon = true;
      this.rinshanDrawFlag = false;
      this.currentSeat = seat;
      this.phase = 'TURN';
      this.pushReplayStep('pon', seat, `${p.name} 碰 ${tileName(tile.id)}`, { tileId: tile.id, splash: { label: '碰', kind: 'call', seat } });
      this.onEvent({ type: 'call', seat, fromSeat, callType: 'pon', label: '碰', tile });
    }

    executeDaiminkan(seat, fromSeat, tile, discardEntry) {
      this.firstTurnOpen = false;
      discardEntry.called = true;
      const p = this.players[seat];
      const used = p.hand.filter(t => t.id === tile.id).slice(0, 3);
      const usedUids = new Set(used.map(t => t.uid));
      p.hand = p.hand.filter(t => !usedUids.has(t.uid));
      p.melds.push({
        kind: 'kan',
        open: true,
        kanType: 'daiminkan',
        tiles: [tile, ...used],
        calledTile: tile,
        fromSeat
      });
      // 直杠即时结算：放杠者一人付 2 分
      const deltas = [0, 0, 0, 0];
      deltas[seat] = 2;
      deltas[fromSeat] = -2;
      this.applyInstantDelta(deltas, `${p.name} 直杠 ${tileName(tile.id)}（${this.players[fromSeat].name} -2）`, seat);
      this.pushReplayStep('kan', seat, `${p.name} 直杠 ${tileName(tile.id)}`, { tileId: tile.id, splash: { label: '杠', kind: 'call', seat } });
      this.onEvent({ type: 'call', seat, fromSeat, callType: 'kan', label: '直杠', tile });
      this.drawTile(seat, true);
    }

    executeRon(ronSeats, loserSeat, winTile, isChankan) {
      const isChiihou = !isChankan && this.firstTurnOpen && this.totalDiscards === 1 && loserSeat === this.dealerSeat;
      const totalWinDelta = [0, 0, 0, 0];
      const winners = [];

      for (const seat of ronSeats) {
        const res = this.evaluateSeatWin(seat, winTile.id, {
          tsumo: false,
          chankan: isChankan,
          chiihou: isChiihou
        });
        const winDelta = [0, 0, 0, 0];
        // 地和逐家结算。多响时每份独立计，胡家之间的 5 分相互抵消。
        for (let payer = 0; payer < 4; payer++) {
          if (payer === seat) continue;
          const amount = payer === loserSeat ? res.unitPoints : (res.isChiihou ? 5 : 0);
          winDelta[payer] -= amount;
          winDelta[seat] += amount;
        }
        for (let s = 0; s < 4; s++) totalWinDelta[s] += winDelta[s];
        winners.push({ seat, winTile, result: res, delta: winDelta });
        this.onEvent({ type: 'call', seat, fromSeat: loserSeat, callType: 'ron', label: isChankan ? '抢杠' : '荣和' });
      }
      this.applyInstantDelta(totalWinDelta, null);

      // 一炮多响时，按放铳者逆时针第一个胡牌者下局坐庄（ronSeats 已按逆时针排好）
      this.nextDealerSeat = ronSeats[0];
      this.lastRoundResult = {
        type: 'win',
        roundLabel: this.getRoundLabel(),
        isTsumo: false,
        isChankan,
        loserSeat,
        winners,
        winDeltas: totalWinDelta,
        deltas: this.roundScoreDeltas.slice(),
        kanLogs: this.roundKanLogs.slice(),
        nextDealerSeat: this.nextDealerSeat
      };
      this.recordRoundHistory(this.lastRoundResult);
      this.phase = 'ROUND_END';
      const ronSummary = winners.map(w => `${this.players[w.seat].name} 胡（${w.result.name}）`).join('、');
      this.pushReplayStep('win', ronSeats[0], ronSummary, { tileId: winTile.id, splash: { label: '胡', kind: 'win', seat: ronSeats[0] } });
      this.finalizeRoundReplay();
      this.onEvent({ type: 'round_end', result: this.lastRoundResult });
    }

    finishDraw() {
      this.nextDealerSeat = (this.dealerSeat + 1) % 4; // 流局无后烧，庄家下家坐庄
      this.lastRoundResult = {
        type: 'exhaustive_draw',
        roundLabel: this.getRoundLabel(),
        title: '荒牌流局',
        reason: '牌山已摸完（无后烧，杠分/前烧保留，庄家下家坐庄）',
        deltas: this.roundScoreDeltas.slice(),
        kanLogs: this.roundKanLogs.slice(),
        tenpaiSeats: [],
        nextDealerSeat: this.nextDealerSeat
      };
      this.recordRoundHistory(this.lastRoundResult);
      this.phase = 'ROUND_END';
      this.pushReplayStep('draw_end', this.dealerSeat, '荒牌流局', { splash: { label: '流局', kind: 'draw', seat: null } });
      this.finalizeRoundReplay();
      this.onEvent({ type: 'round_end', result: this.lastRoundResult });
    }

    nextRound() {
      if (this.phase !== 'ROUND_END') return;
      this.roundNumber++;
      this.startRound();
    }

    /* ------------------------ AI 决策 ------------------------ */

    chooseWithPolicy(seat, waiter) {
      if (this.ruleVariant === 'fuzhou') return null;
      const pol = this.aiPolicy;
      if (!pol || !pol.model || typeof pol.choose !== 'function') return null;
      try {
        const act = pol.choose(pol.model, this, seat, waiter || null);
        if (act && typeof act.type === 'string') return act;
      } catch (_) {}
      return null;
    }

    decideTurnAction(seat) {
      const policyAct = this.chooseWithPolicy(seat, null);
      if (policyAct) return policyAct;

      const actions = this.getAvailableTurnActions(seat);
      if (actions.canTsumo) return { type: 'tsumo' };
      const p = this.players[seat];
      const allowHonorSeq = this.ruleVariant === 'fuzhou';

      // 暗杠：手牌不处于听牌拆分或杠后仍保高分时优先暗杠（赚 6 分）
      if (actions.ankanOptions.length > 0 && this.liveWall.length >= 4) {
        const kanId = actions.ankanOptions[0];
        const before = evalHandScore(p.hand.map(t => t.id), p.melds, allowHonorSeq);
        const afterIds = p.hand.filter(t => t.id !== kanId).map(t => t.id);
        const fakeMelds = p.melds.concat([{ kind: 'kan', tiles: [{ id: kanId }] }]);
        if (evalHandScore(afterIds, fakeMelds, allowHonorSeq) >= before - 200) {
          return { type: 'ankan', tileId: kanId };
        }
      }
      if (actions.kakanOptions.length > 0 && this.liveWall.length >= 4) {
        return { type: 'kakan', tileId: actions.kakanOptions[0] };
      }

      // 选择弃牌后手牌评估最高的一张
      let bestTile = p.hand[p.hand.length - 1];
      let bestVal = -Infinity;
      const seen = new Set();
      for (const t of p.hand) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        const rem = [];
        let skipped = false;
        for (const x of p.hand) {
          if (!skipped && x.uid === t.uid) { skipped = true; continue; }
          rem.push(x.id);
        }
        const val = evalHandScore(rem, p.melds, allowHonorSeq);
        if (val > bestVal) {
          bestVal = val;
          bestTile = t;
        }
      }
      return { type: 'discard', tileUid: bestTile.uid };
    }

    decideCallAction(seat, waiter) {
      const policyAct = this.chooseWithPolicy(seat, waiter);
      if (policyAct) return policyAct;

      if (waiter.canRon) return { type: 'ron' };
      const p = this.players[seat];
      const tileId = this.pendingCall.tile.id;
      const handIds = p.hand.map(t => t.id);
      const allowHonorSeq = this.ruleVariant === 'fuzhou';

      // 直杠：赚 2 分，通常积极杠（除非原本在走无副露十三烂/七对）
      if (waiter.canDaiminkan && this.liveWall.length >= 4) {
        const before = evalHandScore(handIds, p.melds, allowHonorSeq);
        const rem = handIds.filter(id => id !== tileId);
        const fakeMelds = p.melds.concat([{ kind: 'kan', tiles: [{ id: tileId }] }]);
        if (evalHandScore(rem, fakeMelds, allowHonorSeq) >= before - 350) {
          return { type: 'kan' };
        }
      }

      if (waiter.canPon) {
        const before = evalHandScore(handIds, p.melds, allowHonorSeq);
        const rem = handIds.slice();
        let rm = 0;
        for (let i = rem.length - 1; i >= 0 && rm < 2; i--) {
          if (rem[i] === tileId) { rem.splice(i, 1); rm++; }
        }
        const fakeMelds = p.melds.concat([{ kind: 'pon', tiles: [{ id: tileId }] }]);
        const after = evalHandScore(rem, fakeMelds, allowHonorSeq);
        if (after > before + 150) {
          return { type: 'pon' };
        }
      }
      return { type: 'skip' };
    }

    stepAI() {
      if (this.phase === 'CALL_WAIT') {
        this.submitPendingAIResponses();
        return true;
      }
      if (this.phase !== 'TURN') return false;
      const p = this.players[this.currentSeat];
      if (p.isHuman) return false;
      const act = this.decideTurnAction(this.currentSeat);
      if (act.type === 'tsumo') return this.declareTsumo(this.currentSeat);
      if (act.type === 'ankan') return this.declareAnkan(this.currentSeat, act.tileId);
      if (act.type === 'kakan') return this.declareKakan(this.currentSeat, act.tileId);
      return this.discardTile(this.currentSeat, act.tileUid);
    }
  }

  return {
    Game,
    RULE_VARIANTS,
    normalizeRuleVariant,
    evaluateWin,
    getWaitingTiles,
    yihuangStandardShanten,
    tileName,
    sortTiles,
    createShuffledDeck
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = YihuangMahjong;
}
if (typeof window !== 'undefined') {
  window.YihuangMahjong = YihuangMahjong;
}
