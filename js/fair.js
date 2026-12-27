'use strict';

/* =========================================================================
 * 宜黄麻将 · 雀魂式可验证公平牌山校验模块（零外部依赖，同步 API）
 * 协议版本：yihuang-wall-v1
 *  1. 牌编号：uid 0..135，tileId = Math.floor(uid / 4) (0..33)
 *  2. 雀魂标准 MPSZ 牌山明文码（272 字符，136 张牌）：
 *       0..8 -> 1m..9m | 9..17 -> 1p..9p | 18..26 -> 1s..9s | 27..33 -> 1z..7z (东南西北白发中)
 *  3. 洗牌算法：逆序 Fisher-Yates（i = 135..1）+ 拒绝采样消除模偏差，
 *     伪随机流：SHA-256("yihuang-wall-v1/random/{seed}/{counter}")
 *  4. 雀魂兼容加盐承诺码：
 *       commitment = SHA-256(wallCode + salt)
 *     可直接将「牌山明文码 + 盐值」粘贴到任意第三方 SHA-256 工具交叉核验
 *  5. 摸牌规则：
 *       wall[0..51] 为起手 4×13 配牌（庄家起逆时针）
 *       普通摸牌按 wall[52++] 顺序发放，杠后岭上摸牌按 wall[135--] 倒序发放
 * ========================================================================= */

const YihuangFair = (() => {
  const PROTOCOL = 'yihuang-wall-v1';

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function utf8Bytes(str) {
    const s = String(str);
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(s);
    }
    if (typeof Buffer !== 'undefined') {
      const b = Buffer.from(s, 'utf8');
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    }
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const c2 = s.charCodeAt(++i);
        const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  /** 纯 JS 同步 FIPS 180-4 SHA-256（浏览器与 Node.js 通用） */
  function sha256Bytes(utf8Str) {
    const msg = utf8Bytes(utf8Str);
    const bitLen = msg.length * 8;
    const padLen = ((msg.length + 9 + 63) & ~63);
    const buf = new Uint8Array(padLen);
    buf.set(msg, 0);
    buf[msg.length] = 0x80;

    const view = new DataView(buf.buffer);
    const highBits = Math.floor(bitLen / 0x100000000);
    const lowBits = bitLen >>> 0;
    view.setUint32(padLen - 8, highBits, false);
    view.setUint32(padLen - 4, lowBits, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);

    for (let offset = 0; offset < padLen; offset += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = view.getUint32(offset + i * 4, false);
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, h0, false);
    outView.setUint32(4, h1, false);
    outView.setUint32(8, h2, false);
    outView.setUint32(12, h3, false);
    outView.setUint32(16, h4, false);
    outView.setUint32(20, h5, false);
    outView.setUint32(24, h6, false);
    outView.setUint32(28, h7, false);
    return out;
  }

  function bytesToHex(bytes) {
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  function sha256Hex(utf8Str) {
    return bytesToHex(sha256Bytes(utf8Str));
  }

  function randomHex(byteLen) {
    const buf = new Uint8Array(byteLen);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(buf);
    } else if (typeof require === 'function') {
      const nodeCrypto = require('crypto');
      const rb = nodeCrypto.randomBytes(byteLen);
      buf.set(rb);
    } else {
      for (let i = 0; i < byteLen; i++) buf[i] = Math.floor(Math.random() * 256);
    }
    return bytesToHex(buf);
  }

  function tileIdToMpsz(id) {
    if (id >= 0 && id < 9) return `${id + 1}m`;
    if (id >= 9 && id < 18) return `${id - 8}p`;
    if (id >= 18 && id < 27) return `${id - 17}s`;
    if (id >= 27 && id < 34) return `${id - 26}z`;
    return '??';
  }

  function mpszToTileId(pair) {
    if (!pair || pair.length !== 2) return -1;
    const n = Number(pair[0]);
    const s = pair[1].toLowerCase();
    if (!Number.isInteger(n)) return -1;
    if (s === 'm' && n >= 1 && n <= 9) return n - 1;
    if (s === 'p' && n >= 1 && n <= 9) return 9 + (n - 1);
    if (s === 's' && n >= 1 && n <= 9) return 18 + (n - 1);
    if (s === 'z' && n >= 1 && n <= 7) return 27 + (n - 1);
    return -1;
  }

  function wallToMpsz(wallUids) {
    if (!Array.isArray(wallUids)) return '';
    let out = '';
    for (let i = 0; i < wallUids.length; i++) {
      out += tileIdToMpsz(Math.floor(wallUids[i] / 4));
    }
    return out;
  }

  /** 根据 seed 确定性地生成 136 张洗牌序列（0..135） */
  function generateWallFromSeed(seed) {
    const wall = new Array(136);
    for (let i = 0; i < 136; i++) wall[i] = i;

    let counter = 0;
    let pool = [];

    function nextUint32() {
      if (pool.length === 0) {
        const digest = sha256Bytes(`${PROTOCOL}/random/${seed}/${counter++}`);
        const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
        for (let k = 0; k < 8; k++) {
          pool.push(view.getUint32(k * 4, false));
        }
      }
      return pool.shift();
    }

    for (let i = 135; i >= 1; i--) {
      const n = i + 1;
      const limit = Math.floor(0x100000000 / n) * n;
      let r;
      do {
        r = nextUint32();
      } while (r >= limit);
      const j = r % n;
      const tmp = wall[i];
      wall[i] = wall[j];
      wall[j] = tmp;
    }

    return wall;
  }

  /** 雀魂兼容直拼加盐哈希：SHA-256(wallCode + salt) */
  function computeWallHash(wallCode, salt) {
    return sha256Hex(String(wallCode || '') + String(salt || ''));
  }

  /** 同步创建新一局的可验证牌山包 */
  function createRoundWall(customSeed, customSalt) {
    const seed = customSeed || randomHex(32);
    const salt = customSalt || randomHex(16);
    const wall = generateWallFromSeed(seed);
    const wallCode = wallToMpsz(wall);
    const commitment = computeWallHash(wallCode, salt);
    return {
      protocol: PROTOCOL,
      seed,
      salt,
      wall,
      wallCode,
      commitment
    };
  }

  /** 独立校验「雀魂式」牌山明文码 + 盐值 + 开局 SHA-256 校验码 */
  function verifyWallCodeOnly(wallCode, salt, expectedCommitment) {
    const cleanCode = String(wallCode || '').trim().replace(/\s+/g, '').toLowerCase();
    const cleanSalt = String(salt || '').trim();
    const cleanExpected = String(expectedCommitment || '').trim().toLowerCase();
    const checks = [];

    // 1. 牌山明文格式与 136 张牌数量完整性
    let countOk = cleanCode.length === 272;
    let countDetail = countOk ? '长度 272 字符（136 张牌）' : `长度应为 272 字符，实际为 ${cleanCode.length}`;
    if (countOk) {
      const counts = new Int8Array(34);
      for (let i = 0; i < 272; i += 2) {
        const id = mpszToTileId(cleanCode.slice(i, i + 2));
        if (id < 0) {
          countOk = false;
          countDetail = `第 ${i / 2 + 1} 张牌编码非法：${cleanCode.slice(i, i + 2)}`;
          break;
        }
        counts[id]++;
      }
      if (countOk) {
        for (let id = 0; id < 34; id++) {
          if (counts[id] !== 4) {
            countOk = false;
            countDetail = `牌 ${tileIdToMpsz(id)} 出现 ${counts[id]} 次（应为 4 张）`;
            break;
          }
        }
      }
      if (countOk) countDetail = '34 种牌各 4 张，共 136 张合法无缺';
    }
    checks.push({ name: '牌山明文完整性（MPSZ 136 张）', ok: countOk, detail: countDetail });

    // 2. 计算 SHA-256(wallCode + salt)
    const recomputedCommit = computeWallHash(cleanCode, cleanSalt);
    const hasExpected = cleanExpected.length > 0;
    const hashOk = hasExpected ? recomputedCommit === cleanExpected : false;
    checks.push({
      name: 'SHA-256(牌山明文 + 盐值) 比对',
      ok: hasExpected ? hashOk : true,
      detail: hasExpected
        ? (hashOk ? `匹配成功：${recomputedCommit}` : `不匹配！算得 ${recomputedCommit}`)
        : `算得哈希：${recomputedCommit}（填入开局校验码即可比对）`
    });

    return {
      ok: countOk && (hasExpected ? hashOk : true),
      matched: hasExpected ? (countOk && hashOk) : false,
      recomputedCommit,
      wallCode: cleanCode,
      salt: cleanSalt,
      checks
    };
  }

  /** 完整校验牌谱对象（兼容传入 replayRecord 或裸 fair 对象） */
  function verifyRecord(record, expectedCommitment = '') {
    const checks = [];
    if (!record || typeof record !== 'object') {
      return { ok: false, error: '无效的牌谱 JSON 对象', checks };
    }
    const fair = (record.fair && typeof record.fair === 'object') ? record.fair : record;
    const { seed, salt, wall, commitment } = fair;
    const wallCode = fair.wallCode || (Array.isArray(wall) ? wallToMpsz(wall) : '');

    if (!salt || !Array.isArray(wall) || wall.length !== 136) {
      return { ok: false, error: '牌谱缺少必要字段（salt / 136 张 wall）', checks };
    }

    // 1. 牌山完整性（0..135 无重复 + wallCode 一致）
    const seen = new Set(wall);
    const permOk = seen.size === 136 && wall.every(x => Number.isInteger(x) && x >= 0 && x < 136);
    const expectedCode = permOk ? wallToMpsz(wall) : '';
    const codeMatchOk = permOk && (!wallCode || wallCode.toLowerCase() === expectedCode);
    checks.push({
      name: '牌山完整性（0~135 共 136 张无重复且编码一致）',
      ok: codeMatchOk,
      detail: codeMatchOk
        ? '136 张牌排列合法，272 字符 MPSZ 明文码一致'
        : (!permOk ? '牌山存在缺失或重复编号' : '牌山明文码与牌山序列不一致（疑似篡改）')
    });

    // 2. 雀魂式加盐 SHA-256 校验：SHA-256(wallCode + salt) === commitment
    const recomputedCommit = computeWallHash(wallCode || expectedCode, salt);
    const commitOk = !commitment || String(commitment).trim().toLowerCase() === recomputedCommit;
    checks.push({
      name: '雀魂式加盐校验 SHA-256(牌山明文 + 盐值)',
      ok: commitOk,
      detail: commitOk
        ? recomputedCommit
        : `期望 ${commitment}，实际算得 ${recomputedCommit}`
    });

    // 3. 若用户额外粘贴了开局保存的承诺码，执行交叉比对
    const trimmedExpected = String(expectedCommitment || '').trim().toLowerCase();
    if (trimmedExpected) {
      const expOk = trimmedExpected === recomputedCommit;
      checks.push({
        name: '与开局保存的校验码一致',
        ok: expOk,
        detail: expOk ? '与开局锁定校验码完全匹配，全程无篡改' : '与开局校验码不匹配！'
      });
    }

    // 4. 种子确定性洗牌复现（Fisher-Yates）
    if (seed) {
      const recomputedWall = generateWallFromSeed(seed);
      let wallMatch = true;
      let firstDiff = -1;
      for (let i = 0; i < 136; i++) {
        if (recomputedWall[i] !== wall[i]) {
          wallMatch = false;
          firstDiff = i;
          break;
        }
      }
      checks.push({
        name: '种子确定性洗牌复现（Fisher-Yates）',
        ok: wallMatch,
        detail: wallMatch ? '136 张牌山与种子完全一致' : `第 ${firstDiff} 位牌与种子复现不符`
      });
    }

    // 5. 起手配牌与全程摸牌序列核验（普通摸牌 wall[52++]，杠后岭上摸牌 wall[135--]）
    let dealDrawOk = true;
    let dealDrawDetail = '起手配牌与摸牌顺序核验通过';
    const dealerSeat = Number.isInteger(fair.dealerSeat) ? fair.dealerSeat : record.dealerSeat;
    if (Array.isArray(fair.initialHands) && fair.initialHands.length === 4 && Number.isInteger(dealerSeat)) {
      for (let i = 0; i < 4; i++) {
        const seat = (dealerSeat + i) % 4;
        const expectedHand = wall.slice(i * 13, (i + 1) * 13).slice().sort((a, b) => a - b);
        const actualHand = (fair.initialHands[seat] || []).slice().sort((a, b) => a - b);
        if (expectedHand.length !== actualHand.length || expectedHand.some((v, idx) => v !== actualHand[idx])) {
          dealDrawOk = false;
          dealDrawDetail = `座位 ${seat} 起手 13 张配牌与牌山不符`;
          break;
        }
      }
    }
    let drawCount = 0;
    if (dealDrawOk && Array.isArray(fair.events)) {
      let headPtr = 52;
      let tailPtr = 135;
      for (const ev of fair.events) {
        if (ev.type === 'draw') {
          const expectedUid = ev.fromRinshan ? wall[tailPtr--] : wall[headPtr++];
          if (ev.uid !== expectedUid) {
            dealDrawOk = false;
            dealDrawDetail = `第 ${drawCount + 1} 次摸牌（座位 ${ev.seat}）应为 #${expectedUid}，记录为 #${ev.uid}`;
            break;
          }
          drawCount++;
        }
      }
      if (dealDrawOk) {
        dealDrawDetail = `起手 52 张配牌及全程 ${drawCount} 次摸牌（含岭上倒摸）100% 一致`;
      }
    }
    checks.push({
      name: '起手配牌与全程摸牌序列核验',
      ok: dealDrawOk,
      detail: dealDrawDetail
    });

    const ok = checks.every(c => c.ok);
    return {
      ok,
      recomputedCommit,
      wallCode: wallCode || expectedCode,
      salt,
      seed: seed || '',
      checks
    };
  }

  return {
    PROTOCOL,
    sha256Hex,
    randomHex,
    tileIdToMpsz,
    mpszToTileId,
    wallToMpsz,
    generateWallFromSeed,
    computeWallHash,
    createRoundWall,
    verifyWallCodeOnly,
    verifyRecord
  };
})();

if (typeof window !== 'undefined') {
  window.YihuangFair = YihuangFair;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = YihuangFair;
}
