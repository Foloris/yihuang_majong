'use strict';

/*
 * 宜黄麻将路线向听 / 进张 / 改良计算。
 *
 * 标准形（平胡）采用单花色查表 + 四门档案合并：
 *   - 换三花色（万/筒/索）只差一个进制权重，9 张数牌按 5 进制编码；
 *   - 字牌 7 种按 5 进制编码，只允许刻子/对子；
 *   - 每个花色档案记录 (面子数 s, 对子将标记 p) -> 最大搭子数 t；
 *   - 四门档案两两合并后查向听表，O(1) 得到标准形向听。
 *
 * 其余路线：
 *   - pure   清一色（假胡，任意 14 张同花色即可和，允许副露）
 *   - honors 字一色（任意 14 张纯字牌即可和，允许副露）
 *   - pairs  七对 / 豪七（4 张同牌计 2 对，门清）
 *   - triplets 对对胡（刻子/杠 + 1 对将，4 张同牌按刻子计、多出 1 张为弃牌）
 *   - lan    十三烂（门清，14 张全不同，同花色间距 >= 3，字牌不重复）
 *   - stars  七星十三烂（十三烂且恰好 7 种字牌）
 *
 * 向听约定：14 张和牌形为 -1；13 张听牌（或 14 张打一张可听）为 0。
 */

const MAXP = 2048; // 花色档案总数（含两两合并闭包）实测 < 1000，留足余量
const POW5 = [1, 5, 25, 125, 625, 3125, 15625, 78125, 390625];
const SUIT_PATTERNS = 1953125; // 5^9
const HONOR_PATTERNS = 78125; // 5^7

const suitLookup = new Uint16Array(SUIT_PATTERNS); // 存 profileId + 1，0 表示未计算
const honorLookup = new Uint16Array(HONOR_PATTERNS);

const profiles = []; // Int8Array(10): idx = s*2+p -> 最大 t，-1 表示不可达
const profileIds = new Map();
const shFlat = new Int8Array(MAXP * 5); // 每档案按副露数 m=0..4 预存向听
const comb = new Uint16Array(MAXP * MAXP); // 两档案合并表，存合并后 id + 1

function internProfile(arr) {
  const sig = arr.join(',');
  let id = profileIds.get(sig);
  if (id !== undefined) return id;
  id = profiles.length;
  if (id >= MAXP) throw new Error('profile table overflow');
  profileIds.set(sig, id);
  profiles.push(Int8Array.from(arr));
  for (let m = 0; m <= 4; m++) {
    let best = 8;
    for (let s = 0; s <= 4; s++) {
      for (let p = 0; p < 2; p++) {
        const t = arr[s * 2 + p];
        if (t < 0) continue;
        const ns = s + m;
        if (ns > 4) continue;
        const nt = Math.min(t, 4 - ns);
        const v = 8 - 2 * ns - nt - p;
        if (v < best) best = v;
      }
    }
    shFlat[id * 5 + m] = best;
  }
  return id;
}

{
  const zero = new Array(10).fill(-1);
  zero[0] = 0;
  const id = internProfile(zero);
  suitLookup[0] = id + 1;
  honorLookup[0] = id + 1;
}

// 递归计算一个花色（或字牌）档案；每次至少去掉 1 张牌，递归深度有限。
function calcProfile(code, lookup, len, allowSeq) {
  const cached = lookup[code];
  if (cached) return cached - 1;
  const c = new Array(len);
  let x = code;
  let pos = -1;
  for (let i = 0; i < len; i++) {
    c[i] = x % 5;
    x = (x - c[i]) / 5;
    if (c[i] > 0 && pos < 0) pos = i;
  }
  if (pos < 0) return 0;

  const best = new Int8Array(10).fill(-1);
  const merge = (subCode, addS, addT, addP) => {
    const sub = profiles[calcProfile(subCode, lookup, len, allowSeq)];
    for (let s = 0; s <= 4; s++) {
      for (let p = 0; p < 2; p++) {
        const t = sub[s * 2 + p];
        if (t < 0) continue;
        const ns = s + addS;
        if (ns > 4) continue;
        const np = p | addP;
        const nt = Math.min(t + addT, 4 - ns);
        const idx = ns * 2 + np;
        if (nt > best[idx]) best[idx] = nt;
      }
    }
  };
  const subCode = (drop) => {
    let v = code;
    const list = drop === 1 ? [[pos, 1]] : drop;
    for (let i = 0; i < list.length; i++) v -= list[i][1] * POW5[list[i][0]];
    return v;
  };

  // 此位所有牌都不使用
  merge(subCode([[pos, c[pos]]]), 0, 0, 0);
  if (c[pos] >= 3) merge(subCode([[pos, 3]]), 1, 0, 0);
  if (c[pos] >= 2) {
    merge(subCode([[pos, 2]]), 0, 0, 1); // 对子作将
    merge(subCode([[pos, 2]]), 0, 1, 0); // 对子作搭子
  }
  if (allowSeq) {
    if (pos <= len - 3 && c[pos + 1] > 0 && c[pos + 2] > 0) {
      merge(subCode([[pos, 1], [pos + 1, 1], [pos + 2, 1]]), 1, 0, 0);
    }
    if (pos <= len - 2 && c[pos + 1] > 0) {
      merge(subCode([[pos, 1], [pos + 1, 1]]), 0, 1, 0);
    }
    if (pos <= len - 3 && c[pos + 2] > 0) {
      merge(subCode([[pos, 1], [pos + 2, 1]]), 0, 1, 0);
    }
  }
  const id = internProfile(best);
  lookup[code] = id + 1;
  return id;
}

function suitPid(code) {
  const v = suitLookup[code];
  if (v) return v - 1;
  return calcProfile(code, suitLookup, 9, true);
}

function honorPid(code) {
  const v = honorLookup[code];
  if (v) return v - 1;
  return calcProfile(code, honorLookup, 7, false);
}

function combine(a, b) {
  if (a > b) {
    const t = a;
    a = b;
    b = t;
  }
  const idx = a * MAXP + b;
  const cached = comb[idx];
  if (cached) return cached - 1;
  const A = profiles[a];
  const B = profiles[b];
  const best = new Int8Array(10).fill(-1);
  for (let sa = 0; sa <= 4; sa++) {
    for (let pa = 0; pa < 2; pa++) {
      const ta = A[sa * 2 + pa];
      if (ta < 0) continue;
      for (let sb = 0; sb <= 4; sb++) {
        for (let pb = 0; pb < 2; pb++) {
          const tb = B[sb * 2 + pb];
          if (tb < 0) continue;
          const ns = sa + sb;
          if (ns > 4) continue;
          const np = pa | pb;
          const nt = Math.min(ta + tb, 4 - ns);
          const i = ns * 2 + np;
          if (nt > best[i]) best[i] = nt;
        }
      }
    }
  }
  const id = internProfile(best);
  comb[idx] = id + 1;
  return id;
}

// 标准形单次距离：四门编码 -> 档案 -> 合并 -> 查表
function standardShanten(counts, meldCount) {
  if (meldCount > 4) return Infinity;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let ch = 0;
  for (let i = 0; i < 9; i++) {
    c0 += counts[i] * POW5[i];
    c1 += counts[9 + i] * POW5[i];
    c2 += counts[18 + i] * POW5[i];
  }
  for (let i = 0; i < 7; i++) ch += counts[27 + i] * POW5[i];
  const ab = combine(suitPid(c0), suitPid(c1));
  const cd = combine(suitPid(c2), honorPid(ch));
  return shFlat[combine(ab, cd) * 5 + meldCount];
}

/* ----------------------------- 各路线向听 ----------------------------- */

const suitCount = (c, f) => {
  let n = 0;
  const base = f * 9;
  for (let i = 0; i < 9; i++) n += c[base + i];
  return n;
};
const honorCount = (c) => {
  let n = 0;
  for (let i = 27; i < 34; i++) n += c[i];
  return n;
};
function meldTileId(m) {
  if (typeof m === 'number') return m;
  if (m && typeof m.tileId === 'number') return m.tileId;
  const t = m && m.tiles && m.tiles[0];
  return typeof t === 'number' ? t : t ? t.id : -1;
}

function pureDistance(c, m) {
  if (m.length > 4) return Infinity;
  if (m.length) {
    const f = Math.floor(meldTileId(m[0]) / 9);
    if (!(f >= 0 && f < 3)) return Infinity;
    for (let i = 1; i < m.length; i++) {
      const id = meldTileId(m[i]);
      if (id < 0 || id >= 27 || Math.floor(id / 9) !== f) return Infinity;
    }
    return 13 - 3 * m.length - suitCount(c, f);
  }
  let best = Infinity;
  for (let f = 0; f < 3; f++) {
    const d = 13 - suitCount(c, f);
    if (d < best) best = d;
  }
  return best;
}

function honorsDistance(c, m) {
  if (m.length > 4) return Infinity;
  for (let i = 0; i < m.length; i++) {
    const id = meldTileId(m[i]);
    if (id < 27 || id > 33) return Infinity;
  }
  return 13 - 3 * m.length - honorCount(c);
}

function pairsDistance(c, m) {
  if (m.length !== 0) return Infinity;
  let pairs = 0;
  for (let i = 0; i < 34; i++) pairs += c[i] >> 1;
  return 6 - pairs;
}

// 对对胡：对副露后的暗手，选 need 个刻子槽 + 1 个对子槽，
// 每个牌种只能占一个槽；4 张同牌占刻子槽得 3 张，余 1 张不能与第 5 张配对。
function tripletsDistance(c, m) {
  if (m.length > 4) return Infinity;
  for (let i = 0; i < m.length; i++) {
    const kind = m[i] && m[i].kind;
    if (kind && kind !== 'pon' && kind !== 'kan') return Infinity;
  }
  const need = 4 - m.length;
  if (need < 0) return Infinity;
  let c1 = 0;
  let c2 = 0;
  let c3 = 0; // count >= 3
  for (let i = 0; i < 34; i++) {
    const n = c[i];
    if (n === 1) c1++;
    else if (n === 2) c2++;
    else if (n >= 3) c3++;
  }
  const topTriplets = (g3, g2, g1, n) => {
    if (n <= 0) return 0;
    let res = 0;
    let take = Math.min(n, g3);
    res += take * 3;
    n -= take;
    take = Math.min(n, g2);
    res += take * 2;
    n -= take;
    res += Math.min(n, g1);
    return res;
  };
  let best = 0;
  // 对子槽不用现有牌 / 用 1/2/3+ 张牌种
  best = Math.max(best, topTriplets(c3, c2, c1, need));
  if (c3 > 0) best = Math.max(best, 2 + topTriplets(c3 - 1, c2, c1, need));
  if (c2 > 0) best = Math.max(best, 2 + topTriplets(c3, c2 - 1, c1, need));
  if (c1 > 0) best = Math.max(best, 1 + topTriplets(c3, c2, c1 - 1, need));
  return 3 * need + 1 - best;
}

// 每门花色合法终型（0..3 张，间距 >= 3）与现有牌的保留重叠表
const lanKeep = Array.from({ length: 512 }, (_, held) => {
  const best = [0, 0, 0, 0];
  for (let m = 1; m < 512; m++) {
    if (m & ((m << 1) | (m << 2))) continue;
    let n = 0;
    for (let x = m; x; x &= x - 1) n++;
    let overlap = 0;
    for (let x = m & held; x; x &= x - 1) overlap++;
    if (overlap > best[n]) best[n] = overlap;
  }
  return best;
});

function lanDistance(c, m, stars) {
  if (m.length !== 0) return Infinity;
  let honors = 0;
  for (let i = 27; i < 34; i++) if (c[i] > 0) honors++;
  const keep = [];
  for (let s = 0; s < 3; s++) {
    let mask = 0;
    for (let k = 0; k < 9; k++) if (c[s * 9 + k] > 0) mask |= 1 << k;
    keep.push(lanKeep[mask]);
  }
  let best = 0;
  for (let a = 0; a <= 3; a++) {
    for (let b = 0; b <= 3; b++) {
      for (let d = 0; d <= 3; d++) {
        const nums = a + b + d;
        const h = 14 - nums;
        if (h < 0 || h > 7) continue;
        if (stars && h !== 7) continue;
        if (nums < 7) continue; // 字牌最多 7 种，因此至少 7 张数牌
        const v = keep[0][a] + keep[1][b] + keep[2][d] + Math.min(honors, h);
        if (v > best) best = v;
      }
    }
  }
  return 13 - best;
}

function distance(route, counts, m = []) {
  const melds = m || [];
  const c = counts;
  switch (route) {
    case 'standard':
      return standardShanten(c, melds.length);
    case 'pure':
      return pureDistance(c, melds);
    case 'honors':
      return honorsDistance(c, melds);
    case 'triplets':
      return tripletsDistance(c, melds);
    case 'pairs':
      return pairsDistance(c, melds);
    case 'lan':
      return lanDistance(c, melds, false);
    case 'stars':
      return lanDistance(c, melds, true);
    default:
      throw new Error('unknown route ' + route);
  }
}

function lan(c, stars = false) {
  return lanDistance(c, [], stars);
}

/* ----------------------------- analyze ----------------------------- */

const W_SUIT = POW5.slice();
const W_HONOR = POW5.slice(0, 7);
const G_OF = new Int8Array(34);
for (let i = 0; i < 27; i++) G_OF[i] = Math.floor(i / 9);
for (let i = 27; i < 34; i++) G_OF[i] = 3;
const W_ID = new Array(34);
for (let i = 0; i < 27; i++) W_ID[i] = W_SUIT[i % 9];
for (let i = 27; i < 34; i++) W_ID[i] = W_HONOR[i - 27];

function fastProfile(group, code) {
  if (group === 3) {
    const v = honorLookup[code];
    return v ? v - 1 : calcProfile(code, honorLookup, 7, false);
  }
  const v = suitLookup[code];
  return v ? v - 1 : calcProfile(code, suitLookup, 9, true);
}

function analyzeStandard(c, pool, meldCount) {
  const codes = [0, 0, 0, 0];
  for (let i = 0; i < 27; i++) codes[G_OF[i]] += c[i] * W_ID[i];
  for (let i = 27; i < 34; i++) codes[3] += c[i] * W_ID[i];
  const p0 = fastProfile(0, codes[0]);
  const p1 = fastProfile(1, codes[1]);
  const p2 = fastProfile(2, codes[2]);
  const pH = fastProfile(3, codes[3]);
  const ab = combine(p0, p1);
  const cd = combine(p2, pH);
  const sh0 = shFlat[combine(ab, cd) * 5 + meldCount];

  const directList = [];
  let outs = 0;
  const improvements = [];
  let improveCount = 0;
  let improveGain = 0;

  // 第一遍：先确定全部直接有效牌与直接进张枚数
  const directFlag = new Uint8Array(34);
  for (let d = 0; d < 34; d++) {
    const pd = pool[d];
    if (pd <= 0 || c[d] >= 4) continue;
    const gd = G_OF[d];
    const wd = W_ID[d];
    const dCodes = codes.slice();
    dCodes[gd] += wd;
    let dsh;
    if (gd === 0) {
      dsh = shFlat[combine(combine(fastProfile(0, dCodes[0]), p1), cd) * 5 + meldCount];
    } else if (gd === 1) {
      dsh = shFlat[combine(combine(p0, fastProfile(1, dCodes[1])), cd) * 5 + meldCount];
    } else if (gd === 2) {
      dsh = shFlat[combine(ab, combine(fastProfile(2, dCodes[2]), pH)) * 5 + meldCount];
    } else {
      dsh = shFlat[combine(ab, combine(p2, fastProfile(3, dCodes[3]))) * 5 + meldCount];
    }
    if (dsh < sh0) {
      directList.push(d);
      directFlag[d] = 1;
      outs += pd;
    }
  }

  // 第二遍：只对非直接进张做“摸一打一”的同向听改良搜索
  for (let d = 0; d < 34; d++) {
    if (directFlag[d]) continue;
    const pd = pool[d];
    if (pd <= 0 || c[d] >= 4) continue;
    const gd = G_OF[d];
    const wd = W_ID[d];
    const dCodes = codes.slice();
    dCodes[gd] += wd;
    const dp0 = gd === 0 ? fastProfile(0, dCodes[0]) : p0;
    const dp1 = gd === 1 ? fastProfile(1, dCodes[1]) : p1;
    const dp2 = gd === 2 ? fastProfile(2, dCodes[2]) : p2;
    const dpH = gd === 3 ? fastProfile(3, dCodes[3]) : pH;
    let dab;
    let dcd;
    if (gd === 0) {
      dab = combine(dp0, p1);
      dcd = cd;
    } else if (gd === 1) {
      dab = combine(p0, dp1);
      dcd = cd;
    } else if (gd === 2) {
      dab = ab;
      dcd = combine(dp2, pH);
    } else {
      dab = ab;
      dcd = combine(p2, dpH);
    }

    let bestOuts = outs;
    let bestCut = -1;
    for (let j = 0; j < 34; j++) {
      if (j === d || c[j] <= 0) continue;
      const gj = G_OF[j];
      const wj = W_ID[j];
      const cCut = dCodes.slice();
      cCut[gj] -= wj;
      let q0 = dp0;
      let q1 = dp1;
      let q2 = dp2;
      let qH = dpH;
      let qab = dab;
      let qcd = dcd;
      if (gj === 0) {
        q0 = fastProfile(0, cCut[0]);
        qab = combine(q0, dp1);
        qcd = dcd;
      } else if (gj === 1) {
        q1 = fastProfile(1, cCut[1]);
        qab = combine(dp0, q1);
        qcd = dcd;
      } else if (gj === 2) {
        q2 = fastProfile(2, cCut[2]);
        qcd = combine(q2, dpH);
      } else {
        qH = fastProfile(3, cCut[3]);
        qcd = combine(dp2, qH);
      }
      const shCut = shFlat[combine(qab, qcd) * 5 + meldCount];
      if (shCut !== sh0) continue;

      // 对切后手牌计算直接进张枚数（摸牌池已扣掉刚摸的 d）
      let n = 0;
      // 花色 0..2
      for (let g = 0; g < 3; g++) {
        const base = g * 9;
        const codeG = cCut[g];
        for (let pos = 0; pos < 9; pos++) {
          const k = base + pos;
          const avail = pool[k] - (k === d ? 1 : 0);
          if (avail <= 0) continue;
          const cnt = c[k] + (k === d ? 1 : 0) - (k === j ? 1 : 0);
          if (cnt >= 4) continue;
          const pk = fastProfile(g, codeG + POW5[pos]);
          let tab;
          let tcd;
          if (g === 0) {
            tab = combine(pk, q1);
            tcd = qcd;
          } else if (g === 1) {
            tab = combine(q0, pk);
            tcd = qcd;
          } else {
            tab = qab;
            tcd = combine(pk, qH);
          }
          if (shFlat[combine(tab, tcd) * 5 + meldCount] < sh0) n += avail;
        }
      }
      // 字牌
      for (let pos = 0; pos < 7; pos++) {
        const k = 27 + pos;
        const avail = pool[k] - (k === d ? 1 : 0);
        if (avail <= 0) continue;
        const cnt = c[k] + (k === d ? 1 : 0) - (k === j ? 1 : 0);
        if (cnt >= 4) continue;
        const pk = fastProfile(3, cCut[3] + POW5[pos]);
        const tcd2 = combine(q2, pk);
        if (shFlat[combine(qab, tcd2) * 5 + meldCount] < sh0) n += avail;
      }
      if (n > bestOuts) {
        bestOuts = n;
        bestCut = j;
      }
    }
    if (bestCut >= 0) {
      improvements.push({ draw: d, cut: bestCut, outs: bestOuts });
      improveCount++;
      improveGain += (bestOuts - outs) * pd;
    }
  }

  return {
    shanten: sh0,
    direct: directList,
    outs,
    improvements,
    improveCount,
    improveGain,
    gain: improveGain
  };
}

function analyzeGeneric(route, counts, left, m) {
  const c = Int8Array.from(counts);
  const pool = Int8Array.from(left);
  const sh0 = distance(route, c, m);
  if (!Number.isFinite(sh0)) return null;
  const directList = [];
  let outs = 0;
  for (let d = 0; d < 34; d++) {
    if (pool[d] <= 0 || c[d] >= 4) continue;
    c[d]++;
    if (distance(route, c, m) < sh0) {
      directList.push(d);
      outs += pool[d];
    }
    c[d]--;
  }
  const improvements = [];
  let improveCount = 0;
  let improveGain = 0;
  for (let d = 0; d < 34; d++) {
    const pd = pool[d];
    if (pd <= 0 || c[d] >= 4 || directList.includes(d)) continue;
    c[d]++;
    pool[d]--;
    let bestOuts = outs;
    let bestCut = -1;
    for (let j = 0; j < 34; j++) {
      if (j === d || c[j] <= 0) continue;
      c[j]--;
      if (distance(route, c, m) === sh0) {
        let n = 0;
        for (let k = 0; k < 34; k++) {
          if (pool[k] <= 0 || c[k] >= 4) continue;
          c[k]++;
          if (distance(route, c, m) < sh0) n += pool[k];
          c[k]--;
        }
        if (n > bestOuts) {
          bestOuts = n;
          bestCut = j;
        }
      }
      c[j]++;
    }
    pool[d]++;
    c[d]--;
    if (bestCut >= 0) {
      improvements.push({ draw: d, cut: bestCut, outs: bestOuts });
      improveCount++;
      improveGain += (bestOuts - outs) * pd;
    }
  }
  return {
    shanten: sh0,
    direct: directList,
    outs,
    improvements,
    improveCount,
    improveGain,
    gain: improveGain
  };
}

/* ------------------- 十三烂/七星快速 analyze（仅门清） ------------------- */

const LAN_COMBOS = [];
const STAR_COMBOS = [];
for (let a = 0; a <= 3; a++) {
  for (let b = 0; b <= 3; b++) {
    for (let d = 0; d <= 3; d++) {
      const nums = a + b + d;
      if (nums >= 7) LAN_COMBOS.push([a, b, d, 14 - nums]);
      if (nums === 7) STAR_COMBOS.push([a, b, d]);
    }
  }
}

const POP7 = new Uint8Array(128);
for (let i = 1; i < 128; i++) POP7[i] = POP7[i >> 1] + (i & 1);

function analyzeLanFast(counts, left, stars) {
  let m0 = 0, m1 = 0, m2 = 0, hm = 0;
  for (let i = 0; i < 9; i++) {
    if (counts[i] > 0) m0 |= 1 << i;
    if (counts[9 + i] > 0) m1 |= 1 << i;
    if (counts[18 + i] > 0) m2 |= 1 << i;
  }
  for (let i = 0; i < 7; i++) if (counts[27 + i] > 0) hm |= 1 << i;

  const memo = new Map();
  const shOf = (a0, a1, a2, hbits) => {
    const h = POP7[hbits];
    const key = a0 + a1 * 512 + a2 * 262144 + hbits * 134217728;
    let v = memo.get(key);
    if (v !== undefined) return v;
    const k0 = lanKeep[a0], k1 = lanKeep[a1], k2 = lanKeep[a2];
    let best = 0;
    if (stars) {
      for (let i = 0; i < STAR_COMBOS.length; i++) {
        const cmb = STAR_COMBOS[i];
        const v2 = k0[cmb[0]] + k1[cmb[1]] + k2[cmb[2]] + (h < 7 ? h : 7);
        if (v2 > best) best = v2;
      }
    } else {
      for (let i = 0; i < LAN_COMBOS.length; i++) {
        const cmb = LAN_COMBOS[i];
        const v2 = k0[cmb[0]] + k1[cmb[1]] + k2[cmb[2]] + (h < cmb[3] ? h : cmb[3]);
        if (v2 > best) best = v2;
      }
    }
    v = 13 - best;
    memo.set(key, v);
    return v;
  };

  const sh0 = shOf(m0, m1, m2, hm);
  const directList = [];
  const directFlag = new Uint8Array(34);
  let outs = 0;

  const addTileState = (id, a0, a1, a2, hb) => {
    if (id < 9) return [a0 | (1 << id), a1, a2, hb];
    if (id < 18) return [a0, a1 | (1 << (id - 9)), a2, hb];
    if (id < 27) return [a0, a1, a2 | (1 << (id - 18)), hb];
    return [a0, a1, a2, hb | (1 << (id - 27))];
  };
  const hasTile = (id, a0, a1, a2, hb) => {
    if (id < 9) return (a0 >> id) & 1;
    if (id < 18) return (a1 >> (id - 9)) & 1;
    if (id < 27) return (a2 >> (id - 18)) & 1;
    return (hb >> (id - 27)) & 1;
  };

  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0 || counts[d] >= 4) continue;
    if (counts[d] > 0) continue; // 已有该牌，摸入不改变出现集合
    const st = addTileState(d, m0, m1, m2, hm);
    if (shOf(st[0], st[1], st[2], st[3]) < sh0) {
      directList.push(d);
      directFlag[d] = 1;
      outs += pd;
    }
  }

  const improvements = [];
  let improveCount = 0;
  let improveGain = 0;

  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0 || counts[d] >= 4 || counts[d] > 0 || directFlag[d]) continue;
    const stD = addTileState(d, m0, m1, m2, hm);
    const [d0, d1, d2, dh] = stD;
    let bestOuts = outs;
    let bestCut = -1;

    let dupOuts = -1;
    for (let j = 0; j < 34; j++) {
      if (j === d || counts[j] <= 0) continue;
      let c0 = d0, c1 = d1, c2 = d2, ch = dh;
      if (counts[j] === 1) {
        if (j < 9) c0 &= ~(1 << j);
        else if (j < 18) c1 &= ~(1 << (j - 9));
        else if (j < 27) c2 &= ~(1 << (j - 18));
        else ch &= ~(1 << (j - 27));
        if (shOf(c0, c1, c2, ch) !== sh0) continue;
      } else if (shOf(d0, d1, d2, dh) !== sh0) {
        continue;
      }
      let n = 0;
      if (counts[j] >= 2) {
        if (dupOuts < 0) {
          dupOuts = 0;
          for (let k = 0; k < 34; k++) {
            const avail = left[k] - (k === d ? 1 : 0);
            if (avail <= 0 || hasTile(k, d0, d1, d2, dh)) continue;
            const ks = addTileState(k, d0, d1, d2, dh);
            if (shOf(ks[0], ks[1], ks[2], ks[3]) < sh0) dupOuts += avail;
          }
        }
        n = dupOuts;
      } else {
        for (let k = 0; k < 34; k++) {
          const avail = left[k] - (k === d ? 1 : 0);
          if (avail <= 0 || hasTile(k, c0, c1, c2, ch)) continue;
          const ks = addTileState(k, c0, c1, c2, ch);
          if (shOf(ks[0], ks[1], ks[2], ks[3]) < sh0) n += avail;
        }
      }
      if (n > bestOuts) {
        bestOuts = n;
        bestCut = j;
      }
    }
    if (bestCut >= 0) {
      improvements.push({ draw: d, cut: bestCut, outs: bestOuts });
      improveCount++;
      improveGain += (bestOuts - outs) * pd;
    }
  }

  return {
    shanten: sh0,
    direct: directList,
    outs,
    improvements,
    improveCount,
    improveGain,
    gain: improveGain
  };
}

function analyze(route, counts, left, m = []) {
  const melds = m || [];
  if (route === 'standard') {
    if (melds.length > 4) return null;
    return analyzeStandard(counts, left, melds.length);
  }
  if (route === 'lan' || route === 'stars') {
    if (melds.length !== 0) return null;
    return analyzeLanFast(counts, left, route === 'stars');
  }
  return analyzeGeneric(route, counts, left, melds);
}

module.exports = { lan, distance, analyze };
