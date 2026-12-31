'use strict';
/*
 * 与 routes.js analyze() 结果严格等价的加速实现（仅用于特征预计算/评测加速）。
 * - standard 直接复用原 analyze('standard')；
 * - pairs/pure/honors/triplets 用闭式距离 O(1) 增量计算；
 * - lan/stars 用花色保留档案 profile 预计算表，避免组合循环。
 * 返回字段仅 {shanten, outs, improveCount, improveGain}，与 encode.js 路线平面一致。
 */

const { analyze: origAnalyze } = require('./routes');

// ----------------------------- 公共小工具 -----------------------------
function meldTileId(m) {
  if (typeof m === 'number') return m;
  if (m && typeof m.tileId === 'number') return m.tileId;
  const t = m && m.tiles && m.tiles[0];
  return typeof t === 'number' ? t : t ? t.id : -1;
}

const SCRATCH_DIRECT = new Uint8Array(34);

// ----------------------------- 对对胡表 -----------------------------
function topTriplets(g3, g2, g1, n) {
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
}

const TRIP_DIM = 15;
const TRIP = new Int8Array(5 * TRIP_DIM * TRIP_DIM * TRIP_DIM);
for (let need = 0; need <= 4; need++) {
  for (let c1 = 0; c1 < TRIP_DIM; c1++) {
    for (let c2 = 0; c2 < TRIP_DIM; c2++) {
      for (let c3 = 0; c3 < TRIP_DIM; c3++) {
        let best = topTriplets(c3, c2, c1, need);
        if (c3 > 0) best = Math.max(best, 2 + topTriplets(c3 - 1, c2, c1, need));
        if (c2 > 0) best = Math.max(best, 2 + topTriplets(c3, c2 - 1, c1, need));
        if (c1 > 0) best = Math.max(best, 1 + topTriplets(c3, c2, c1 - 1, need));
        const v = 3 * need + 1 - best;
        TRIP[((need * TRIP_DIM + c1) * TRIP_DIM + c2) * TRIP_DIM + c3] = v;
      }
    }
  }
}

function analyzeTriplets(counts, left, m) {
  const mlen = m.length;
  if (mlen > 4) return null;
  for (let i = 0; i < mlen; i++) {
    const kind = m[i] && m[i].kind;
    if (kind && kind !== 'pon' && kind !== 'kan') return null;
  }
  const need = 4 - mlen;
  if (need < 0) return null;
  let c1 = 0, c2 = 0, c3 = 0;
  for (let i = 0; i < 34; i++) {
    const n = counts[i];
    if (n === 1) c1++;
    else if (n === 2) c2++;
    else if (n >= 3) c3++;
  }
  const baseNeed = need * TRIP_DIM * TRIP_DIM * TRIP_DIM;
  const sh0 = TRIP[baseNeed + (c1 * TRIP_DIM + c2) * TRIP_DIM + c3];
  const direct = SCRATCH_DIRECT;
  direct.fill(0);
  let outs = 0;
  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0) continue;
    const n = counts[d];
    if (n >= 4) continue;
    let a1 = c1, a2 = c2, a3 = c3;
    if (n === 0) a1++;
    else if (n === 1) { a1--; a2++; }
    else if (n === 2) { a2--; a3++; }
    if (TRIP[baseNeed + (a1 * TRIP_DIM + a2) * TRIP_DIM + a3] < sh0) {
      direct[d] = 1;
      outs += pd;
    }
  }
  let improveCount = 0;
  let improveGain = 0;
  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0) continue;
    const nd = counts[d];
    if (nd >= 4 || direct[d]) continue;
    let D1 = c1, D2 = c2, D3 = c3;
    if (nd === 0) D1++;
    else if (nd === 1) { D1--; D2++; }
    else if (nd === 2) { D2--; D3++; }
    let bestOuts = outs;
    for (let j = 0; j < 34; j++) {
      if (j === d) continue;
      const nj = counts[j];
      if (nj <= 0) continue;
      let q1 = D1, q2 = D2, q3 = D3;
      if (nj === 1) q1--;
      else if (nj === 2) { q2--; q1++; }
      else if (nj === 3) { q3--; q2++; }
      if (TRIP[baseNeed + (q1 * TRIP_DIM + q2) * TRIP_DIM + q3] !== sh0) continue;
      let n = 0;
      for (let k = 0; k < 34; k++) {
        let avail = left[k];
        let ck = counts[k];
        if (k === d) { avail--; ck++; }
        if (k === j) ck--;
        if (avail <= 0 || ck >= 4) continue;
        let r1 = q1, r2 = q2, r3 = q3;
        if (ck === 0) r1++;
        else if (ck === 1) { r1--; r2++; }
        else if (ck === 2) { r2--; r3++; }
        if (TRIP[baseNeed + (r1 * TRIP_DIM + r2) * TRIP_DIM + r3] < sh0) n += avail;
      }
      if (n > bestOuts) bestOuts = n;
    }
    if (bestOuts > outs) {
      improveCount++;
      improveGain += (bestOuts - outs) * pd;
    }
  }
  return { shanten: sh0, outs, improveCount, improveGain };
}

// ----------------------------- 七对 -----------------------------
function analyzePairs(counts, left, m) {
  if (m.length !== 0) return null;
  let pairs = 0;
  for (let i = 0; i < 34; i++) pairs += counts[i] >> 1;
  const sh0 = 6 - pairs;
  const direct = SCRATCH_DIRECT;
  direct.fill(0);
  let outs = 0;
  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0) continue;
    const cd = counts[d];
    if (cd >= 4) continue;
    if ((cd & 1) === 1) {
      direct[d] = 1;
      outs += pd;
    }
  }
  let improveCount = 0;
  let improveGain = 0;
  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0) continue;
    const cdd = counts[d];
    if (cdd >= 4 || direct[d]) continue;
    let bestOuts = outs;
    for (let j = 0; j < 34; j++) {
      if (j === d) continue;
      const cj = counts[j];
      if (cj <= 0 || (cj & 1) === 0) continue;
      let n = 0;
      for (let k = 0; k < 34; k++) {
        let avail = left[k];
        let ck = counts[k];
        if (k === d) { avail--; ck++; }
        if (k === j) ck--;
        if (avail <= 0 || ck >= 4) continue;
        if ((ck & 1) === 1) n += avail;
      }
      if (n > bestOuts) bestOuts = n;
    }
    if (bestOuts > outs) {
      improveCount++;
      improveGain += (bestOuts - outs) * pd;
    }
  }
  return { shanten: sh0, outs, improveCount, improveGain };
}

// ----------------------------- 清一色 -----------------------------
function analyzePure(counts, left, m) {
  const mlen = m.length;
  if (mlen > 4) return null;
  const direct = SCRATCH_DIRECT;
  direct.fill(0);
  if (mlen > 0) {
    let f = -1;
    for (let i = 0; i < mlen; i++) {
      const id = meldTileId(m[i]);
      if (id < 0 || id >= 27) return null;
      const ff = Math.floor(id / 9);
      if (f < 0) f = ff;
      else if (ff !== f) return null;
    }
    const b = f * 9;
    let cntF = 0;
    for (let k = 0; k < 9; k++) cntF += counts[b + k];
    const sh0 = 13 - 3 * mlen - cntF;
    let outs = 0;
    for (let d = 0; d < 34; d++) {
      if (left[d] <= 0) continue;
      if (counts[d] >= 4) continue;
      if (d < 27 && Math.floor(d / 9) === f) {
        direct[d] = 1;
        outs += left[d];
      }
    }
    return { shanten: sh0, outs, improveCount: 0, improveGain: 0 };
  }
  let c0 = 0, c1 = 0, c2 = 0;
  for (let k = 0; k < 9; k++) {
    c0 += counts[k];
    c1 += counts[9 + k];
    c2 += counts[18 + k];
  }
  const maxC = c0 > c1 ? (c0 > c2 ? c0 : c2) : (c1 > c2 ? c1 : c2);
  const sh0 = 13 - maxC;
  let outs = 0;
  for (let d = 0; d < 27; d++) {
    const pd = left[d];
    if (pd <= 0 || counts[d] >= 4) continue;
    const g = d < 9 ? 0 : (d < 18 ? 1 : 2);
    const cnt = g === 0 ? c0 : (g === 1 ? c1 : c2);
    if (cnt === maxC) {
      direct[d] = 1;
      outs += pd;
    }
  }
  let improveCount = 0;
  let improveGain = 0;
  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0 || counts[d] >= 4 || direct[d]) continue;
    // 字牌（d>=27）不占任何花色，加入后花色计数不变
    const gd = d < 9 ? 0 : (d < 18 ? 1 : (d < 27 ? 2 : -1));
    let bestOuts = outs;
    for (let j = 0; j < 34; j++) {
      if (j === d || counts[j] <= 0) continue;
      const gj = j < 9 ? 0 : (j < 18 ? 1 : (j < 27 ? 2 : -1));
      const cc0 = c0 + (gd === 0 ? 1 : 0) - (gj === 0 ? 1 : 0);
      const cc1 = c1 + (gd === 1 ? 1 : 0) - (gj === 1 ? 1 : 0);
      const cc2 = c2 + (gd === 2 ? 1 : 0) - (gj === 2 ? 1 : 0);
      const maxCut = cc0 > cc1 ? (cc0 > cc2 ? cc0 : cc2) : (cc1 > cc2 ? cc1 : cc2);
      if (maxCut !== maxC) continue;
      let n = 0;
      for (let k = 0; k < 27; k++) {
        let avail = left[k];
        let ck = counts[k];
        if (k === d) { avail--; ck++; }
        if (k === j) ck--;
        if (avail <= 0 || ck >= 4) continue;
        const gk = k < 9 ? 0 : (k < 18 ? 1 : 2);
        const cntCut = gk === 0 ? cc0 : (gk === 1 ? cc1 : cc2);
        if (cntCut + 1 > maxC) n += avail;
      }
      if (n > bestOuts) bestOuts = n;
    }
    if (bestOuts > outs) {
      improveCount++;
      improveGain += (bestOuts - outs) * pd;
    }
  }
  return { shanten: sh0, outs, improveCount, improveGain };
}

// ----------------------------- 字一色 -----------------------------
function analyzeHonors(counts, left, m) {
  const mlen = m.length;
  if (mlen > 4) return null;
  for (let i = 0; i < mlen; i++) {
    const id = meldTileId(m[i]);
    if (id < 27 || id > 33) return null;
  }
  let hc = 0;
  for (let i = 27; i < 34; i++) hc += counts[i];
  const sh0 = 13 - 3 * mlen - hc;
  let outs = 0;
  for (let d = 27; d < 34; d++) {
    if (left[d] > 0 && counts[d] < 4) outs += left[d];
  }
  return { shanten: sh0, outs, improveCount: 0, improveGain: 0 };
}

// ----------------------------- 十三烂 / 七星十三烂 -----------------------------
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

const POP7 = new Uint8Array(128);
for (let i = 1; i < 128; i++) POP7[i] = POP7[i >> 1] + (i & 1);

const profileMap = new Map();
const profiles = [];
const MASK_PID = new Uint16Array(512);
for (let mask = 0; mask < 512; mask++) {
  const k = lanKeep[mask];
  const key = k[0] | (k[1] << 2) | (k[2] << 4) | (k[3] << 6);
  let pid = profileMap.get(key);
  if (pid === undefined) {
    pid = profiles.length;
    profiles.push(k);
    profileMap.set(key, pid);
  }
  MASK_PID[mask] = pid;
}
const NPROF = profiles.length;
const LAN_TABLE = new Int8Array(NPROF * NPROF * NPROF * 8);
const STAR_TABLE = new Int8Array(NPROF * NPROF * NPROF * 8);
for (let p0 = 0; p0 < NPROF; p0++) {
  for (let p1 = 0; p1 < NPROF; p1++) {
    for (let p2 = 0; p2 < NPROF; p2++) {
      for (let h = 0; h < 8; h++) {
        const k0 = profiles[p0], k1 = profiles[p1], k2 = profiles[p2];
        let best = 0;
        for (let i = 0; i < LAN_COMBOS.length; i++) {
          const cmb = LAN_COMBOS[i];
          const v = k0[cmb[0]] + k1[cmb[1]] + k2[cmb[2]] + (h < cmb[3] ? h : cmb[3]);
          if (v > best) best = v;
        }
        let bestS = 0;
        for (let i = 0; i < STAR_COMBOS.length; i++) {
          const cmb = STAR_COMBOS[i];
          const v = k0[cmb[0]] + k1[cmb[1]] + k2[cmb[2]] + (h < 7 ? h : 7);
          if (v > bestS) bestS = v;
        }
        const idx = ((p0 * NPROF + p1) * NPROF + p2) * 8 + h;
        LAN_TABLE[idx] = 13 - best;
        STAR_TABLE[idx] = 13 - bestS;
      }
    }
  }
}

function analyzeLanFast(counts, left, m, stars) {
  if (m.length !== 0) return null;
  let m0 = 0, m1 = 0, m2 = 0, hm = 0;
  for (let i = 0; i < 9; i++) {
    if (counts[i] > 0) m0 |= 1 << i;
    if (counts[9 + i] > 0) m1 |= 1 << i;
    if (counts[18 + i] > 0) m2 |= 1 << i;
  }
  for (let i = 0; i < 7; i++) if (counts[27 + i] > 0) hm |= 1 << i;

  const TABLE = stars ? STAR_TABLE : LAN_TABLE;
  const PM = MASK_PID;
  const P = NPROF;
  // 内联 shOf：table[((PM[a0]*P + PM[a1])*P + PM[a2])*8 + POP7[hb]]
  function shOf(a0, a1, a2, hb) {
    return TABLE[((PM[a0] * P + PM[a1]) * P + PM[a2]) * 8 + POP7[hb]];
  }
  const sh0 = shOf(m0, m1, m2, hm);
  const direct = SCRATCH_DIRECT;
  direct.fill(0);
  let outs = 0;
  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0 || counts[d] >= 4 || counts[d] > 0) continue;
    let a0 = m0, a1 = m1, a2 = m2, ah = hm;
    if (d < 9) a0 |= 1 << d;
    else if (d < 18) a1 |= 1 << (d - 9);
    else if (d < 27) a2 |= 1 << (d - 18);
    else ah |= 1 << (d - 27);
    if (shOf(a0, a1, a2, ah) < sh0) {
      direct[d] = 1;
      outs += pd;
    }
  }
  let improveCount = 0;
  let improveGain = 0;
  for (let d = 0; d < 34; d++) {
    const pd = left[d];
    if (pd <= 0 || counts[d] >= 4 || counts[d] > 0 || direct[d]) continue;
    let d0 = m0, d1 = m1, d2 = m2, dh = hm;
    if (d < 9) d0 |= 1 << d;
    else if (d < 18) d1 |= 1 << (d - 9);
    else if (d < 27) d2 |= 1 << (d - 18);
    else dh |= 1 << (d - 27);
    const dSh = shOf(d0, d1, d2, dh);
    let dupOuts = -1;
    let bestOuts = outs;
    for (let j = 0; j < 34; j++) {
      if (j === d) continue;
      const cj = counts[j];
      if (cj <= 0) continue;
      let c0 = d0, c1 = d1, c2 = d2, ch = dh;
      if (cj === 1) {
        if (j < 9) c0 &= ~(1 << j);
        else if (j < 18) c1 &= ~(1 << (j - 9));
        else if (j < 27) c2 &= ~(1 << (j - 18));
        else ch &= ~(1 << (j - 27));
        if (shOf(c0, c1, c2, ch) !== sh0) continue;
      } else if (dSh !== sh0) {
        continue;
      }
      let n = 0;
      if (cj >= 2) {
        if (dupOuts < 0) {
          let t = 0;
          for (let k = 0; k < 34; k++) {
            const avail = left[k] - (k === d ? 1 : 0);
            if (avail <= 0) continue;
            let s0 = d0, s1 = d1, s2 = d2, sh = dh;
            if (k < 9) { if ((d0 >> k) & 1) continue; s0 |= 1 << k; }
            else if (k < 18) { const p = k - 9; if ((d1 >> p) & 1) continue; s1 |= 1 << p; }
            else if (k < 27) { const p = k - 18; if ((d2 >> p) & 1) continue; s2 |= 1 << p; }
            else { const p = k - 27; if ((dh >> p) & 1) continue; sh |= 1 << p; }
            if (shOf(s0, s1, s2, sh) < sh0) t += avail;
          }
          dupOuts = t;
        }
        n = dupOuts;
      } else {
        let t = 0;
        for (let k = 0; k < 34; k++) {
          const avail = left[k] - (k === d ? 1 : 0);
          if (avail <= 0) continue;
          let s0 = c0, s1 = c1, s2 = c2, sh = ch;
          if (k < 9) { if ((c0 >> k) & 1) continue; s0 |= 1 << k; }
          else if (k < 18) { const p = k - 9; if ((c1 >> p) & 1) continue; s1 |= 1 << p; }
          else if (k < 27) { const p = k - 18; if ((c2 >> p) & 1) continue; s2 |= 1 << p; }
          else { const p = k - 27; if ((ch >> p) & 1) continue; sh |= 1 << p; }
          if (shOf(s0, s1, s2, sh) < sh0) t += avail;
        }
        n = t;
      }
      if (n > bestOuts) bestOuts = n;
    }
    if (bestOuts > outs) {
      improveCount++;
      improveGain += (bestOuts - outs) * pd;
    }
  }
  return { shanten: sh0, outs, improveCount, improveGain };
}

function analyzeFast(route, counts, left, m = []) {
  const melds = m || [];
  switch (route) {
    case 'standard': return origAnalyze('standard', counts, left, melds);
    case 'pairs': return analyzePairs(counts, left, melds);
    case 'pure': return analyzePure(counts, left, melds);
    case 'honors': return analyzeHonors(counts, left, melds);
    case 'triplets': return analyzeTriplets(counts, left, melds);
    case 'lan': return analyzeLanFast(counts, left, melds, false);
    case 'stars': return analyzeLanFast(counts, left, melds, true);
    default: throw new Error('unknown route ' + route);
  }
}

module.exports = { analyzeFast };
