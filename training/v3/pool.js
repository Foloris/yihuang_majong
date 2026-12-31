'use strict';
const policy = require('../policy'), v1 = require('../v1.json');
const actor = require('../rl/actor'), v2 = require('../rl/v2.json');
const { distance, analyze } = require('./routes');

// 风格池：基准（rules/v1/v2）+ 动态均衡（balanced）+ 受控极端风格。
const styles = ['rules', 'v1', 'v2', 'balanced', 'lan', 'pairs', 'speed', 'pure', 'triplets', 'attack', 'careful'];
const EXTREME_STYLES = ['lan', 'pairs', 'speed', 'pure', 'triplets', 'attack', 'careful'];

// P2 主策略示范采集配比：v2 40% + balanced 35% + rules 10% + 7 种极端风格合计 15%。
const P2_DEMO_WEIGHTS = Object.freeze({
  v2: 0.40,
  balanced: 0.35,
  rules: 0.10,
  lan: 0.15 / 7,
  pairs: 0.15 / 7,
  speed: 0.15 / 7,
  pure: 0.15 / 7,
  triplets: 0.15 / 7,
  attack: 0.15 / 7,
  careful: 0.15 / 7
});

// P4/P5 对手池配比：当前自博弈为主，辅以 V3 历史快照、V2、balanced 与少量极端风格。
// selfplay / v3Snapshot 由后续训练进程按当时模型实例解析；此处只冻结权重。
const P45_OPPONENT_WEIGHTS = Object.freeze({
  selfplay: 0.55,
  v3Snapshot: 0.15,
  v2: 0.08,
  balanced: 0.12,
  lan: 0.10 / 7,
  pairs: 0.10 / 7,
  speed: 0.10 / 7,
  pure: 0.10 / 7,
  triplets: 0.10 / 7,
  attack: 0.10 / 7,
  careful: 0.10 / 7
});

function weightedStyle(weights, rng, resolve) {
  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  let total = 0;
  for (const [, w] of entries) total += w;
  let r = rng() * total;
  for (const [key, w] of entries) {
    r -= w;
    if (r < 0) return resolve ? resolve(key) : key;
  }
  const key = entries[entries.length - 1][0];
  return resolve ? resolve(key) : key;
}

function family(id) {
  return id >= 27 ? 3 : Math.floor(id / 9);
}

function visible(g, s) {
  const left = new Array(34).fill(4);
  for (const t of g.players[s].hand) left[t.id]--;
  for (const p of g.players) {
    for (const d of p.discards) if (!d.called) left[d.tile.id]--;
    for (const m of p.melds) if (m.open || p.seat === s) for (const t of m.tiles) left[t.id]--;
  }
  if (g.pendingCall?.kind === 'chankan') left[g.pendingCall.tile.id]--;
  return left;
}

function handCounts(p) {
  const c = new Int8Array(34);
  for (const t of p.hand) c[t.id]++;
  return c;
}

function safetyScore(id, threat, ownCounts, left) {
  let score = 0;
  const seen = Math.max(0, 4 - left[id] - ownCounts[id]);
  for (const r of threat.rivals) {
    if (r.level < 1) continue;
    const lv = r.level;
    const genbutsu = r.q.discards.some((d) => d.tile.id === id);
    if (genbutsu) score += 1.2 * lv;
    else score += Math.min(3, seen) * 0.22 * lv;
    if (r.flushSuit >= 0) {
      if (family(id) === r.flushSuit) score -= 0.78 * lv;
      else if (id >= 27) score += 0.25 * lv;
    }
    if (r.toitoi && id < 27 && id % 9 >= 2 && id % 9 <= 6) score -= 0.12 * lv;
  }
  return score;
}

// 只读公开舍牌/副露与自己手牌，识别三类显大牌信号。
function analyzeThreats(g, s, ownCounts, left) {
  const rivals = [];
  let maxLevel = 0;
  for (const q of g.players) {
    if (q.seat === s) continue;
    const disc = q.discards;
    const melds = q.melds;
    const openMelds = melds.filter((m) => m.open);
    let level = 0;
    let flushSuit = -1;
    let toitoi = false;
    let seven = false;

    // 三副露（无吃规则下全部是碰/杠，天然对对或大牌信号）
    if (openMelds.length >= 3) {
      level = Math.max(level, 3);
      toitoi = true;
    } else if (openMelds.length >= 2) {
      level = Math.max(level, 2);
      toitoi = true;
    }

    // 单色弃牌清一色：副露全同花色，弃牌几乎全在门外；无副露时用弃牌花色缺失推断
    if (melds.length > 0) {
      const f = family(melds[0].tiles[0].id);
      if (f < 3 && melds.every((m) => family(m.tiles[0].id) === f)) {
        let inside = 0;
        let outside = 0;
        for (const d of disc) {
          if (family(d.tile.id) === f) inside++;
          else outside++;
        }
        if (outside >= 3 && inside <= 1) {
          level = Math.max(level, 2.5);
          flushSuit = f;
        } else if (outside >= 5 && inside <= 1) {
          level = Math.max(level, 2);
          flushSuit = f;
        }
      }
    } else if (disc.length >= 5) {
      for (let f = 0; f < 3; f++) {
        let inside = 0;
        let outside = 0;
        for (const d of disc) {
          if (family(d.tile.id) === f) inside++;
          else outside++;
        }
        if (outside >= 5 && inside === 0) {
          if (level < 1.6) level = 1.6;
          if (flushSuit < 0) flushSuit = f;
        } else if (outside >= 7 && inside <= 1) {
          if (level < 1.2) level = 1.2;
          if (flushSuit < 0) flushSuit = f;
        }
      }
    }

    // 七对信号：门清、持续手切，且出现“见二切孤”（该牌公开已见至少两张仍手切孤张）
    // 普通牌手也会手切，必须要求最近三巡连续手切 + 整体手切比例高，避免误判导致乱缩。
    if (melds.length === 0 && disc.length >= 5) {
      let tedashi = 0;
      let seenTwo = 0;
      const n = disc.length;
      for (let i = 0; i < n; i++) {
        const d = disc[i];
        if (d.tsumogiri) continue;
        tedashi++;
        const id = d.tile.id;
        const publicSeen = 4 - left[id] - ownCounts[id];
        if (publicSeen >= 3) seenTwo++; // 含本次舍牌，之前至少已公开两张
      }
      const recent = disc.slice(-3);
      const recentAllTedashi = recent.length === 3 && recent.every((d) => !d.tsumogiri);
      const ratio = tedashi / n;
      if (tedashi >= 4 && ratio >= 0.6 && recentAllTedashi && seenTwo >= 1) {
        level = Math.max(level, 2.5);
        seven = true;
      } else if (tedashi >= 4 && ratio >= 0.55 && seenTwo >= 1) {
        level = Math.max(level, 1.5);
      }
    }

    rivals.push({ q, level, flushSuit, toitoi, seven });
    if (level > maxLevel) maxLevel = level;
  }
  return { maxLevel, rivals };
}

function balancedState(c, left) {
  let honorDistinct = 0;
  for (let i = 27; i < 34; i++) if (c[i] > 0) honorDistinct++;
  let pairTypes = 0;
  for (let i = 0; i < 34; i++) if (c[i] >= 2) pairTypes++;
  let missingHonorLive = 0;
  for (let i = 27; i < 34; i++) if (c[i] === 0 && left[i] > 0) missingHonorLive++;
  return { honorDistinct, pairTypes, missingHonorLive };
}

function balancedLanLikely(c, left, meldCount) {
  if (meldCount !== 0) return false;
  const st = balancedState(c, left);
  if (st.honorDistinct < 3) return false;
  if (st.pairTypes > 1 && st.missingHonorLive > 0) {
    // 多对子/刻子通常会转向平胡/对对；接近听牌时仍允许收尾
    if (distance('lan', c, []) > 1) return false;
  }
  if (st.missingHonorLive < 2 && distance('lan', c, []) > 1) return false;
  return distance('lan', c, []) <= 3;
}

function choose(style, g, s, w, rng, legal, left) {
  if (style === 'rules') return w ? g.decideCallAction(s, w) : g.decideTurnAction(s);
  if (style === 'v1') return policy.choose(v1, g, s, w);
  if (style === 'v2') return actor.choose(v2, g, s, w);

  const p = g.players[s];
  const m = p.melds;
  const c = handCounts(p);
  if (legal[0].type === 'ron' || legal[0].type === 'tsumo') return legal[0];

  const skip = legal[legal.length - 1];
  const pairD = style === 'pairs' && m.length === 0 ? distance('pairs', c, []) : Infinity;
  const lanD = style === 'lan' && m.length === 0 ? distance('lan', c, []) : Infinity;
  // 七对：3 对以上且在标准形不会明显更优时进入七对/豪七专注
  const pairsClosed = style === 'pairs' && m.length === 0 && pairD <= 3 &&
    (pairD <= 2 || pairD <= distance('standard', c, m) + 1);
  const lanClosed = style === 'lan' && m.length === 0 && lanD <= 5;

  let pureSuit = -1;
  let pureSuitHand = 0;
  if (style === 'pure') {
    if (m.length > 0) pureSuit = family(m[0].tiles[0].id);
    else {
      let best = 0;
      let bestCnt = -1;
      for (let f = 0; f < 3; f++) {
        let cnt = 0;
        for (let k = 0; k < 9; k++) cnt += c[f * 9 + k];
        if (cnt > bestCnt) {
          bestCnt = cnt;
          best = f;
        }
      }
      pureSuit = best;
    }
    if (pureSuit >= 0 && pureSuit < 3) {
      for (let k = 0; k < 9; k++) pureSuitHand += c[pureSuit * 9 + k];
    }
  }
  const pureCommitted = style === 'pure' && pureSuit >= 0 && pureSuit < 3 &&
    (m.length > 0 || pureSuitHand >= 8);

  // ---------------- 鸣牌响应 ----------------
  if (w) {
    const id = g.pendingCall.tile.id;
    // 七对/豪七：进入七对专注后绝不碰杠，保持门清与四张潜力
    if (style === 'pairs') {
      if (pairsClosed) return skip;
      return g.decideCallAction(s, w);
    }
    if (style === 'lan') return skip;
    if (style === 'pure') {
      if (pureSuit >= 3 || family(id) !== pureSuit) return skip;
      let suitHand = 0;
      for (let k = 0; k < 9; k++) suitHand += c[pureSuit * 9 + k];
      if (suitHand + 3 * m.length < 8) return skip;
      return legal[0];
    }
    if (style === 'balanced') {
      if (balancedLanLikely(c, left, m.length)) return skip;
      return g.decideCallAction(s, w);
    }
    if (style === 'triplets') return legal[0];
    if (style === 'attack') return rng() < 0.75 ? legal[0] : g.decideCallAction(s, w);
    if (style === 'speed') return g.decideCallAction(s, w);
    if (style === 'careful') {
      // 防守：手牌接近听牌时才正常鸣牌，避免过早副露暴露
      return distance('standard', c, m) <= 2 ? g.decideCallAction(s, w) : skip;
    }
    return g.decideCallAction(s, w);
  }

  // ---------------- 自摸回合的暗杠/补杠 ----------------
  const nonDiscards = legal.filter((a) => a.type !== 'discard');
  if (nonDiscards.length > 0) {
    if (style === 'careful' || style === 'pairs' || style === 'lan') {
      // 防守/七对/已入十三烂：放弃主动杠，直接进入弃牌评估
    } else if (style === 'pure') {
      for (const a of nonDiscards) {
        // 只杠本门花色；否则会毁掉清一色，必须改为弃牌
        if (a.tileId != null && pureSuit < 3 && family(a.tileId) === pureSuit) return a;
      }
    } else if (style === 'balanced') {
      if (!balancedLanLikely(c, left, m.length)) {
        const s0 = distance('standard', c, m);
        for (const a of nonDiscards) {
          if (a.tileId == null) continue;
          if (a.type === 'ankan') {
            c[a.tileId] -= 4;
            // 暗杠后副露数 +1（distance 需要数组参数，不能传数字）
            const sh = distance('standard', c, m.concat([{ kind: 'kan', tiles: [] }]));
            c[a.tileId] += 4;
            if (sh <= s0 && g.liveWall.length >= 4) return a;
          } else if (a.type === 'kakan') {
            c[a.tileId] -= 1;
            // 补杠副露数不变
            const sh = distance('standard', c, m);
            c[a.tileId] += 1;
            if (sh <= s0 && g.liveWall.length >= 4) return a;
          }
        }
      }
    } else {
      return nonDiscards[0];
    }
  }

  const discards = legal.filter((a) => a.type === 'discard');
  if (discards.length === 0) return skip;

  // ---------------- 七对风格：保护对子/刻子/豪七，留未见枚数多的孤张 ----------------
  if (style === 'pairs' && pairsClosed) {
    // 只从孤张(count=1)或刻子多余的第三张(count=3)中切牌：
    // 对子/豪七四张绝不拆；刻子第三张按“剩余第四张枚数”当潜在对子比较，
    // 只有死刻(left=0)或孤张更活时才切，避免为保豪七而打掉更活的孤张。
    let cands = discards.filter((a) => c[a.tileId] === 1 || c[a.tileId] === 3);
    if (cands.length === 0) {
      const pairs = discards.filter((a) => c[a.tileId] === 2);
      if (pairs.length > 0) cands = pairs;
    }
    let totalPairs = 0;
    for (let i = 0; i < 34; i++) totalPairs += c[i] >> 1;
    let best = -Infinity;
    let pick = cands[0];
    for (const a of cands) {
      const id = a.tileId;
      const n = c[id];
      // 四张=2对（豪七），三张保留摸第四张成豪七的潜力
      const pairLoss = n === 2 || n === 4 ? 1 : 0;
      let value = -(6 - (totalPairs - pairLoss)) * 100;
      if (n === 4) value -= 30;
      if (n === 3) {
        // 刻子第三张：留作豪七潜力(摸第4张) vs 切掉；死刻优先切
        value -= left[id] * 3.0;
        if (left[id] > 0) value -= 1.5;
        else value += 0.8;
      }
      if (n === 1) {
        // 未见枚数越少越先打掉；保留还能摸成对的孤张
        value -= left[id] * 3.0;
        if (left[id] === 0) value += 1.5;
        if (id >= 27) value += 0.15;
      }
      value += rng() * 0.3;
      if (value > best) {
        best = value;
        pick = a;
      }
    }
    return pick;
  }

  // ---------------- 清一色风格：本门足够厚或已副露本门时，先打光门外牌 ----------------
  if (style === 'pure' && pureCommitted) {
    const off = discards.filter((a) => family(a.tileId) !== pureSuit);
    if (off.length > 0) {
      let best = -Infinity;
      let pick = off[0];
      for (const a of off) {
        const id = a.tileId;
        let value = -left[id] * 0.5;
        if (id >= 27) value += 0.25;
        if (c[id] === 1) value += 0.15;
        value += rng() * 0.3;
        if (value > best) {
          best = value;
          pick = a;
        }
      }
      return pick;
    }
    let best = -Infinity;
    let pick = discards[0];
    for (const a of discards) {
      const id = a.tileId;
      c[id]--;
      const an = analyze('standard', c, left, m);
      c[id]++;
      const value = (an ? -an.shanten * 100 + an.outs + an.improveGain * 0.015 : -1000) + rng() * 0.3;
      if (value > best) {
        best = value;
        pick = a;
      }
    }
    return pick;
  }

  // ---------------- 十三烂风格：接入 routes.analyze('lan') 的直接进张+改良增益 ----------------
  if (style === 'lan' && lanClosed) {
    let best = -Infinity;
    let pick = discards[0];
    for (const a of discards) {
      const id = a.tileId;
      c[id]--;
      const an = analyze('lan', c, left, []);
      c[id]++;
      const value = (an
        ? -an.shanten * 100 + an.outs + an.improveGain * 0.03
        : -distance('lan', c, []) * 100 - 1000) + rng() * 0.3;
      if (value > best) {
        best = value;
        pick = a;
      }
    }
    return pick;
  }

  // ---------------- 对对胡风格 ----------------
  if (style === 'triplets') {
    let best = -Infinity;
    let pick = discards[0];
    for (const a of discards) {
      const id = a.tileId;
      c[id]--;
      const td = distance('triplets', c, m);
      const std = distance('standard', c, m);
      c[id]++;
      const n = c[id];
      // 对对优先，但太远时保留标准形兜底（约 1.7 向听的差距）
      let value = Math.max(-std * 100, -td * 100 + 170) - left[id] * 0.15;
      if (n >= 3) value -= 8; // 刻子/暗杠不拆
      else if (n === 2) value -= 5; // 对子优先保留
      value += rng() * 0.4;
      if (value > best) {
        best = value;
        pick = a;
      }
    }
    return pick;
  }

  // ---------------- 均衡/动态路线风格 ----------------
  if (style === 'balanced') {
    const st = balancedState(c, left);
    const threat = analyzeThreats(g, s, c, left);
    const rows = [];
    let minLan = Infinity;
    for (const a of discards) {
      const id = a.tileId;
      c[id]--;
      const std = distance('standard', c, m);
      const lan = m.length === 0 ? distance('lan', c, []) : Infinity;
      rows.push({ a, id, std, lan });
      if (lan < minLan) minLan = lan;
      c[id]++;
    }
    const lanAllowed = m.length === 0 && st.honorDistinct >= 3 &&
      (st.pairTypes <= 1 || minLan <= 1) &&
      (st.missingHonorLive >= 2 || minLan <= 1);

    let bestStdScore = -Infinity;
    let bestLanScore = -Infinity;
    let bestStdSh = 8;
    let bestOuts = 0;
    let bestGain = 0;
    for (const row of rows) {
      const { a, id } = row;
      c[id]--;
      const ownBefore = c[id] + 1;
      const publicSeen = 4 - left[id] - ownBefore;
      const anStd = analyze('standard', c, left, m);
      let stdVal = anStd ? -anStd.shanten * 80 + anStd.outs + anStd.improveGain * 0.015 : -800;
      // 平胡路线优先处理已出现过的孤张字牌
      if (id >= 27 && ownBefore === 1 && publicSeen >= 1) stdVal += 2.0;
      let lanVal = -Infinity;
      if (lanAllowed) {
        const anLan = analyze('lan', c, left, []);
        lanVal = anLan
          ? -anLan.shanten * 80 + 1.5 * (anLan.outs + anLan.improveGain * 0.02)
          : -800;
      }
      c[id]++;
      row.stdVal = stdVal;
      row.lanVal = lanVal;
      if (stdVal > bestStdScore) {
        bestStdScore = stdVal;
        bestStdSh = anStd ? anStd.shanten : row.std;
        bestOuts = anStd ? anStd.outs : 0;
        bestGain = anStd ? anStd.improveGain : 0;
      }
      if (lanAllowed && lanVal > bestLanScore) {
        bestLanScore = lanVal;
      }
    }
    const useLan = lanAllowed && bestLanScore > bestStdScore;

    // 默认进攻；仅在推进慢 + 收益低 + 对手大牌威胁明显时增加安全权重
    let defense = 0;
    const chosenSh = useLan ? Math.max(0, minLan) : bestStdSh;
    if (!useLan && chosenSh >= 2 && bestOuts + bestGain * 0.015 < 10 && threat.maxLevel >= 2.5) {
      defense = 4.0;
    } else if (useLan && minLan >= 2 && threat.maxLevel >= 2.5) {
      defense = 3.0;
    }
    let best = -Infinity;
    let pick = discards[0];
    for (const row of rows) {
      let value = useLan ? row.lanVal : row.stdVal;
      if (defense > 0) value += safetyScore(row.id, threat, c, left) * defense;
      value += rng() * 0.35;
      if (value > best) {
        best = value;
        pick = row.a;
      }
    }
    return pick;
  }

  // ---------------- rules 之外的标准牌效风格：speed / attack / careful / lan(未入烂) ----------------
  const threat = style === 'careful' ? analyzeThreats(g, s, c, left) : null;
  let best = -Infinity;
  let pick = discards[0];
  for (const a of discards) {
    const id = a.tileId;
    const ownBefore = c[id];
    c[id]--;
    const an = analyze('standard', c, left, m);
    c[id]++;
    const sh = an ? an.shanten : 8;
    let value = an
      ? -sh * 100 + an.outs + an.improveGain * 0.015
      : -800;
    if (style === 'speed' || style === 'attack') value -= left[id] * 0.18;
    if (style === 'pairs' && ownBefore >= 2) value -= 2.0; // 兜底平胡时也尽量不拆对子
    if (style === 'careful') {
      // 平时也倾向打安全牌；只有自己慢且对手显大牌时才真正缩手
      const seenPub = Math.max(0, 4 - left[id] - ownBefore);
      const genSafety = seenPub * 0.42 + (id >= 27 ? 0.48 : (id % 9 === 0 || id % 9 === 8 ? 0.16 : -0.07));
      value += genSafety * 2.5;
      if (threat && threat.maxLevel >= 2 && sh >= 2) {
        const big = threat.maxLevel >= 2.5;
        const coeff = big ? 16 : 8;
        if (big) {
          value = -sh * 75 + (an ? an.outs + an.improveGain * 0.015 : 0) + genSafety * 2.5;
        }
        value += safetyScore(id, threat, c, left) * coeff;
      }
    }
    value += rng() * 0.4;
    if (value > best) {
      best = value;
      pick = a;
    }
  }
  return pick;
}

module.exports = {
  styles,
  EXTREME_STYLES,
  P2_DEMO_WEIGHTS,
  P45_OPPONENT_WEIGHTS,
  weightedStyle,
  visible,
  choose
};
