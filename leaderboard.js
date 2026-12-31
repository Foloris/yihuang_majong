'use strict';

const fs = require('fs');
const path = require('path');

const MAX_MATCHES = 2000;
const PRESET_AVATAR_RE = /^\.\/img\/avatars\/av[1-6]\.svg$/;
const AVATAR_URL_RE = /^\/api\/avatar\/[a-f0-9]{16,64}$/;

function sanitizeClientId(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length < 4 || s.length > 80) return '';
  if (!/^[a-zA-Z0-9_-]+$/.test(s)) return '';
  return s;
}

function sanitizeName(raw) {
  const s = String(raw || '').replace(/[\r\n\t]+/g, ' ').trim();
  return (s || '雀士').slice(0, 12);
}

function sanitizeAvatar(raw) {
  const s = String(raw || '').trim();
  if (PRESET_AVATAR_RE.test(s) || AVATAR_URL_RE.test(s)) return s;
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s) && s.length <= 240_000) return s;
  return './img/avatars/av1.svg';
}

function sanitizeScore(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  if (Math.abs(r) > 10000) return null;
  return r;
}

function createLeaderboard(filePath = null) {
  /** @type {Map<string, { matchId: string, mode: string, rounds: number, updatedAt: number, entries: Array<{ clientId: string, name: string, avatar: string, score: number }> }>} */
  const matches = new Map();
  let updatedAt = 0;

  function load() {
    if (!filePath) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list = Array.isArray(raw && raw.matches) ? raw.matches : [];
      for (const m of list) {
        if (!m || typeof m.matchId !== 'string' || !Array.isArray(m.entries)) continue;
        matches.set(m.matchId, m);
      }
      updatedAt = Number(raw && raw.updatedAt) || Date.now();
    } catch (_) {
      // 文件损坏或不存在时从空榜开始，不影响对局服务
    }
  }

  function persist() {
    if (!filePath) return;
    try {
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload = JSON.stringify({
        version: 'yihuang-leaderboard-v1',
        updatedAt,
        matches: Array.from(matches.values())
      });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (_) {
      // 忽略只读盘等异常，内存中仍保留最新榜单
    }
  }

  function recordMatch({ matchId, mode = 'online', rounds = 1, entries = [], roundStats } = {}) {
    const mid = String(matchId || '').trim().slice(0, 120);
    const rCount = Math.floor(Number(rounds) || 0);
    if (mode !== 'online') return false;
    if (!mid || rCount < 1 || !Array.isArray(entries)) return false;

    const cleanEntries = [];
    const seen = new Set();
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      const clientId = sanitizeClientId(item.clientId);
      const score = sanitizeScore(item.score);
      if (!clientId || score === null || seen.has(clientId)) continue;
      seen.add(clientId);
      cleanEntries.push({
        clientId,
        name: sanitizeName(item.name),
        avatar: sanitizeAvatar(item.avatar),
        score
      });
    }
    if (cleanEntries.length !== 4) return false;

    const now = Date.now();
    matches.set(mid, {
      matchId: mid,
      mode: 'online',
      rounds: rCount,
      updatedAt: now,
      roundStats: roundStats?.slice(0, rCount),
      entries: cleanEntries
    });
    if (matches.size > MAX_MATCHES) {
      const sortedKeys = Array.from(matches.values())
        .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))
        .map(m => m.matchId);
      while (matches.size > MAX_MATCHES && sortedKeys.length) {
        matches.delete(sortedKeys.shift());
      }
    }
    updatedAt = now;
    persist();
    return true;
  }

  function eligible(match) {
    return match?.mode === 'online' && Array.isArray(match.entries) && match.entries.length === 4 &&
      new Set(match.entries.map(e => e.clientId)).size === 4;
  }

  function* playerRounds(clientId, replays) {
    const legacy = new Map(replays.map(m => [m.id, m.rounds]));
    for (const match of matches.values()) {
      if (!eligible(match)) continue;
      const seat = match.entries.findIndex(e => e.clientId === clientId);
      if (seat < 0) continue;
      // Older leaderboard files contain scores only. Verify match and seat before using a synced replay.
      const rounds = match.roundStats ?? legacy.get(match.matchId);
      if (!Array.isArray(rounds)) continue;
      const seen = new Set();
      for (const r of rounds) {
        if (!r || r.matchId !== match.matchId || !Number.isInteger(r.roundNumber) ||
            r.roundNumber < 0 || r.roundNumber >= match.rounds || seen.has(r.roundNumber)) continue;
        seen.add(r.roundNumber);
        yield { r, seat };
      }
    }
  }

  function getRankings() {
    /** @type {Map<string, { clientId: string, name: string, avatar: string, totalScore: number, totalMatches: number, winMatches: number, lastAt: number }>} */
    const byPlayer = new Map();
    const validMatches = [];
    for (const match of matches.values()) {
      if (!eligible(match)) continue;
      validMatches.push(match);
      const ts = Number(match.updatedAt) || 0;
      for (const entry of match.entries) {
        let p = byPlayer.get(entry.clientId);
        if (!p) {
          p = {
            clientId: entry.clientId,
            name: entry.name,
            avatar: entry.avatar,
            totalScore: 0,
            totalMatches: 0,
            winMatches: 0,
            lastAt: -1
          };
          byPlayer.set(entry.clientId, p);
        }
        p.totalScore += entry.score;
        p.totalMatches += 1;
        if (entry.score > 0) p.winMatches += 1;
        if (ts >= p.lastAt) {
          p.lastAt = ts;
          p.name = entry.name;
          p.avatar = entry.avatar;
        }
      }
    }

    const players = Array.from(byPlayer.values())
      .map(p => ({
        clientId: p.clientId,
        name: p.name,
        avatar: p.avatar,
        totalScore: Math.round(p.totalScore),
        totalMatches: p.totalMatches,
        winMatches: p.winMatches,
        winRate: p.totalMatches > 0 ? p.winMatches / p.totalMatches : 0
      }))
      .sort((a, b) =>
        b.totalScore - a.totalScore ||
        b.winRate - a.winRate ||
        b.totalMatches - a.totalMatches ||
        a.name.localeCompare(b.name, 'zh-CN')
      )
      .map((p, idx) => Object.assign({ rank: idx + 1 }, p));

    return {
      updatedAt,
      totalMatches: validMatches.length,
      players
    };
  }

  function mergeClientId(fromId, toId) {
    const src = sanitizeClientId(fromId);
    const dst = sanitizeClientId(toId);
    if (!src || !dst || src === dst) return 0;
    let moved = 0;
    for (const match of matches.values()) {
      if (!Array.isArray(match.entries)) continue;
      const hasDst = match.entries.some(e => e.clientId === dst);
      let changed = false;
      if (hasDst) {
        const next = match.entries.filter(e => e.clientId !== src);
        if (next.length !== match.entries.length) {
          match.entries = next;
          changed = true;
        }
      } else {
        for (const e of match.entries) {
          if (e.clientId === src) {
            e.clientId = dst;
            changed = true;
          }
        }
      }
      if (changed) moved++;
    }
    if (moved > 0) {
      updatedAt = Date.now();
      persist();
    }
    return moved;
  }

  load();
  return { recordMatch, getRankings, mergeClientId, playerRounds };
}

module.exports = { createLeaderboard };
