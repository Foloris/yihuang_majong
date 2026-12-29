'use strict';

/* =========================================================================
 * 宜黄麻将独立 HTTP + SSE 联机服务器（零第三方依赖）
 * - 支持头像同步、个人中心资料更新、对话大厅（快捷语音/自定义文字）、WebRTC 语音信令
 * 默认端口：8766（可通过环境变量 PORT 覆盖）
 * ========================================================================= */

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { URL } = require('url');
const Yihuang = require('./js/yihuang.js');
let SERVER_AI_POLICY = null;
try {
  const YihuangPolicy = require('./training/policy.js');
  const modelData = require('./training/v1.json');
  if (YihuangPolicy && typeof YihuangPolicy.choose === 'function' && modelData && modelData.version === 'yh-bc-v1') {
    SERVER_AI_POLICY = { choose: YihuangPolicy.choose, model: modelData };
  }
} catch (_) {
  SERVER_AI_POLICY = null;
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = __dirname;
const DEFAULT_ALLOWED_ORIGINS = [
  'https://yihuangmajong.web.app',
  'https://yihuangmajong.firebaseapp.com',
  'https://yihuang-mahjong-play.web.app',
  'https://yihuang-mahjong-play.firebaseapp.com'
];
const ALLOWED_ORIGIN_SET = new Set(
  (process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',')
    : DEFAULT_ALLOWED_ORIGINS
  )
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)
);
const ALLOW_ALL_ORIGINS = ALLOWED_ORIGIN_SET.has('*');
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

function getCorsHeaders(req) {
  const origin = String((req && req.headers && req.headers.origin) || '').trim().replace(/\/+$/, '');
  if (!origin) return {};
  if (!ALLOW_ALL_ORIGINS && !ALLOWED_ORIGIN_SET.has(origin) && !LOCAL_ORIGIN_RE.test(origin)) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Cache-Control, Last-Event-ID',
    'Access-Control-Max-Age': '86400'
  };
}
const { randomUUID, createHmac, createHash } = require('node:crypto');
const { AI_NAMES, canStart, markOnline, markOffline, removeSeat, createReconciler, act } = require('./room');
const { createLeaderboard } = require('./leaderboard');
const leaderboard = createLeaderboard(process.env.LEADERBOARD_FILE || path.join(__dirname, 'data', 'leaderboard.json'));

function syncRoomParticipants(room) {
  if (!room || !room.matchParticipants) return;
  for (let i = 0; i < 4; i++) {
    const s = room.seats[i];
    if (s && s.clientId) {
      room.matchParticipants.set(i, {
        clientId: s.clientId,
        name: s.name,
        avatar: s.avatar || './img/avatars/av1.svg'
      });
    }
  }
}

function recordRoomMatch(room) {
  if (!room || !room.game || !Array.isArray(room.game.roundHistory) || room.game.roundHistory.length < 1) return;
  if (!room.matchParticipants || room.matchParticipants.size === 0) return;
  const entries = [];
  for (const [seatIdx, meta] of room.matchParticipants.entries()) {
    const p = room.game.players[seatIdx];
    if (!p || !meta || !meta.clientId) continue;
    entries.push({
      clientId: meta.clientId,
      name: meta.name || p.name,
      avatar: meta.avatar || './img/avatars/av1.svg',
      score: Number(p.score) || 0
    });
  }
  if (!entries.length) return;
  leaderboard.recordMatch({
    matchId: room.game.matchId || `${room.roomId}_${room.matchStartedAt || Date.now()}`,
    mode: 'online',
    rounds: room.game.roundHistory.length,
    entries
  });
}
const DEFAULT_AI_AVATARS = [
  './img/avatars/av2.svg',
  './img/avatars/av3.svg',
  './img/avatars/av4.svg',
  './img/avatars/av5.svg'
];
const PRESET_AVATAR_RE = /^\.\/img\/avatars\/av[1-6]\.svg$/;
const AVATAR_URL_RE = /^\/api\/avatar\/([a-f0-9]{24})$/;
const MAX_AVATAR_CACHE = 200;
/** @type {Map<string, { buf: Buffer, mime: string }>} */
const avatarStore = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};
const COMPRESSIBLE_EXT = new Set(['.html', '.css', '.js', '.svg', '.json']);
const STATIC_CACHE_EXT = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.ttf']);
const staticGzipCache = new Map();

/** @type {Map<string, object>} */
const rooms = new Map();

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }, res._corsHeaders || {}));
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (_) {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

function generateRoomId() {
  for (let i = 0; i < 100; i++) {
    const id = String(100000 + Math.floor(Math.random() * 900000));
    if (!rooms.has(id)) return id;
  }
  return String(Date.now()).slice(-6);
}

function sanitizeName(name) {
  const clean = String(name || '').trim().slice(0, 12);
  return clean || '雀士';
}

function sanitizeAvatar(avatar, fallback = './img/avatars/av1.svg') {
  const s = String(avatar || '').trim();
  if (PRESET_AVATAR_RE.test(s)) return s;
  const urlMatch = AVATAR_URL_RE.exec(s);
  if (urlMatch && avatarStore.has(urlMatch[1])) return s;
  const dataMatch = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(s);
  if (dataMatch && s.length <= 240000) {
    try {
      const mime = dataMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataMatch[1].toLowerCase();
      const buf = Buffer.from(dataMatch[2], 'base64');
      if (buf.length > 0 && buf.length <= 180000) {
        const hash = createHash('sha256').update(mime).update(':').update(buf).digest('hex').slice(0, 24);
        if (avatarStore.has(hash)) avatarStore.delete(hash);
        avatarStore.set(hash, { buf, mime });
        while (avatarStore.size > MAX_AVATAR_CACHE) {
          avatarStore.delete(avatarStore.keys().next().value);
        }
        return `/api/avatar/${hash}`;
      }
    } catch (_) {}
  }
  return fallback;
}

function sanitizeChatText(text) {
  return String(text || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
}

function parseUrlList(raw) {
  return String(raw || '').split(',')
    .map(s => s.trim())
    .filter(s => /^(stun|stuns|turn|turns):[^\s,]+$/i.test(s));
}

function buildVoiceIceServers(clientId = 'client') {
  const servers = [];
  const stunUrls = parseUrlList(process.env.STUN_URLS);
  const effectiveStun = process.env.STUN_URLS !== undefined
    ? stunUrls
    : ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'];
  if (effectiveStun.length) servers.push({ urls: effectiveStun.length === 1 ? effectiveStun[0] : effectiveStun });

  const turnUrls = parseUrlList(process.env.TURN_URLS);
  const turnSecret = String(process.env.TURN_SECRET || process.env.TURN_STATIC_AUTH_SECRET || '').trim();
  const ttlRaw = Number(process.env.TURN_TTL_SECONDS || 3600);
  const ttlSeconds = Number.isFinite(ttlRaw) ? Math.min(86400, Math.max(60, Math.round(ttlRaw))) : 3600;
  if (turnUrls.length && turnSecret) {
    const safeId = String(clientId || 'client').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) || 'client';
    const username = `${Math.floor(Date.now() / 1000) + ttlSeconds}:${safeId}`;
    const credential = createHmac('sha1', turnSecret).update(username).digest('base64');
    servers.push({
      urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
      username,
      credential
    });
  }
  return { servers, ttlSeconds, turnEnabled: servers.some(s => !!s.credential) };
}

function isValidVoiceSignal(signal) {
  if (!signal || typeof signal !== 'object' || Array.isArray(signal)) return false;
  const keys = Object.keys(signal);
  if (!keys.length || keys.some(k => !['sdp', 'candidate', 'restart', 'renegotiate'].includes(k))) return false;
  if (signal.restart !== undefined && typeof signal.restart !== 'boolean') return false;
  if (signal.renegotiate !== undefined && typeof signal.renegotiate !== 'boolean') return false;
  if (signal.sdp !== undefined) {
    const sdp = signal.sdp;
    if (!sdp || typeof sdp !== 'object' || Array.isArray(sdp)) return false;
    if (!['offer', 'answer', 'pranswer', 'rollback'].includes(sdp.type)) return false;
    if (sdp.type !== 'rollback' && (typeof sdp.sdp !== 'string' || !sdp.sdp.length || sdp.sdp.length > 60000)) return false;
    if (Object.keys(sdp).some(k => !['type', 'sdp'].includes(k))) return false;
  }
  if (signal.candidate !== undefined && signal.candidate !== null) {
    const c = signal.candidate;
    if (typeof c !== 'object' || Array.isArray(c)) return false;
    if (typeof c.candidate !== 'string' || c.candidate.length > 4096) return false;
    if (c.sdpMid !== undefined && c.sdpMid !== null && (typeof c.sdpMid !== 'string' || c.sdpMid.length > 256)) return false;
    if (c.sdpMLineIndex !== undefined && c.sdpMLineIndex !== null &&
      (!Number.isInteger(c.sdpMLineIndex) || c.sdpMLineIndex < 0 || c.sdpMLineIndex > 64)) return false;
    if (c.usernameFragment !== undefined && c.usernameFragment !== null && typeof c.usernameFragment !== 'string') return false;
  }
  return signal.sdp !== undefined || signal.candidate !== undefined || signal.restart || signal.renegotiate;
}

function checkVoiceSignalRate(room, clientId, now) {
  if (!room.voiceSignalTimes) room.voiceSignalTimes = new Map();
  const times = room.voiceSignalTimes.get(clientId) || [];
  while (times.length && now - times[0] > 5000) times.shift();
  if (times.length >= 300) {
    room.voiceSignalTimes.set(clientId, times);
    return false;
  }
  times.push(now);
  room.voiceSignalTimes.set(clientId, times);
  return true;
}

function serializeRoomMeta(room) {
  return {
    roomId: room.roomId,
    status: room.status,
    canStart: canStart(room),
    hostClientId: room.hostClientId,
    seats: room.seats.map(s => (s ? {
      clientId: s.clientId,
      name: s.name,
      avatar: s.avatar || './img/avatars/av1.svg',
      micOn: !!s.micOn,
      recvOn: s.recvOn !== false,
      ready: s.connected && (s.clientId === room.hostClientId || !!s.ready),
      auto: !!s.auto,
      connected: !!s.connected
    } : null))
  };
}

function serializeGameForSeat(room, viewerSeat) {
  const g = room.game;
  if (!g) return null;
  const revealAll = g.phase === 'ROUND_END';

  const players = g.players.map((p, idx) => {
    const seatMeta = room.seats[idx];
    return {
      seat: p.seat,
      name: p.name,
      avatar: seatMeta ? (seatMeta.avatar || './img/avatars/av1.svg') : DEFAULT_AI_AVATARS[idx % DEFAULT_AI_AVATARS.length],
      clientId: seatMeta ? seatMeta.clientId : null,
      micOn: seatMeta ? !!seatMeta.micOn : false,
      score: p.score,
      tempFuriten: idx === viewerSeat ? !!p.tempFuriten : false,
      isHuman: p.isHuman,
      auto: !!seatMeta?.auto,
      connected: !!seatMeta?.connected,
      hand: (idx === viewerSeat || revealAll) ? p.hand : null,
      handCount: p.hand.length,
      melds: p.melds.map(m => ({
        kind: m.kind,
        open: m.open,
        kanType: m.kanType,
        tiles: m.open ? m.tiles : (idx === viewerSeat || revealAll ? m.tiles : m.tiles.map(() => ({ uid: -1, id: -1 }))),
        calledTile: m.calledTile,
        fromSeat: m.fromSeat
      })),
      discards: p.discards
    };
  });

  const turnActions = (g.players[viewerSeat].isHuman && g.phase === 'TURN' && g.currentSeat === viewerSeat)
    ? g.getAvailableTurnActions(viewerSeat)
    : null;

  let callOptions = null;
  if (g.players[viewerSeat].isHuman && g.phase === 'CALL_WAIT' && g.pendingCall && !g.pendingCall.responses[viewerSeat]) {
    const opt = g.getCallOptionsForSeat(viewerSeat);
    if (opt) {
      callOptions = Object.assign({}, opt, { isChankan: g.pendingCall.kind === 'chankan' });
    }
  }

  const activeHumanSeats = [0, 1, 2, 3].filter(i => room.seats[i]);

  return {
    viewerSeat,
    decisionId: room.decisionId,
    remainingMs: room.deadline == null ? null : Math.max(0, room.deadline - Date.now()),
    auto: !!room.seats[viewerSeat]?.auto,
    roundLabel: g.getRoundLabel(),
    wallRemain: g.liveWall.length,
    dealerSeat: g.dealerSeat,
    currentSeat: g.currentSeat,
    mustDiscardAfterPon: g.mustDiscardAfterPon,
    phase: g.phase,
    lastDiscardInfo: g.lastDiscardInfo,
    players,
    turnActions,
    callOptions,
    lastRoundResult: g.lastRoundResult,
    wallCommitment: g.wallBundle ? g.wallBundle.commitment : null,
    lastRoundReplayId: revealAll && g.lastRoundReplay ? g.lastRoundReplay.id : null,
    roundHistory: revealAll && Array.isArray(g.roundHistory) ? g.roundHistory : [],
    activeHumanSeats,
    nextRoundReady: room.nextRoundReady ? Array.from(room.nextRoundReady) : [],
    bannerEvent: room.lastBannerEvent || null,
    splashEvent: room.lastSplashEvent || null
  };
}

function broadcastEvent(room, eventName, payload) {
  const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of room.clients.values()) {
    try {
      res.write(chunk);
    } catch (_) {
      res.destroy();
    }
  }
}

function broadcastRoom(room) {
  const meta = serializeRoomMeta(room);

  for (const [clientId, res] of room.clients.entries()) {
    const seatIdx = room.seats.findIndex(s => s && s.clientId === clientId);
    const payload = room.status === 'PLAYING' && seatIdx >= 0
      ? Object.assign({}, meta, { state: serializeGameForSeat(room, seatIdx) })
      : meta;
    try {
      res.write(`event: room\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch (_) {
      res.destroy();
    }
  }
  room.lastBannerEvent = null;
}

const syncRoom = createReconciler(rooms, broadcastRoom);

function disconnect(room, clientId, res) {
  if (room.clients.get(clientId) !== res) return;
  room.clients.delete(clientId);
  const index = room.seats.findIndex(s => s?.clientId === clientId);
  if (index < 0) return;
  markOffline(room, index);
  syncRoom(room);
}

function closeStream(room, clientId, event) {
  const stream = room.clients.get(clientId);
  if (!stream) return;
  room.clients.delete(clientId);
  if (event) stream.write('event: ' + event + '\ndata: {}\n\n');
  stream.end();
}

function assignSeat(room, index, body, clientId) {
  closeStream(room, clientId, 'replaced');
  const seat = room.seats[index] = {
    clientId, sessionId: randomUUID(), name: sanitizeName(body.name),
    avatar: sanitizeAvatar(body.avatar), connected: false, micOn: false, recvOn: true,
    ready: false, auto: false, offlineSince: Date.now()
  };
  room.nextRoundReady.delete(index);
  room.returnSeats.delete(clientId);
  syncRoom(room);
  return { ...serializeRoomMeta(room), seat: index, sessionId: seat.sessionId };
}

/* ------------------------ HTTP 路由 ------------------------ */

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = parsed.pathname;
  const corsHeaders = getCorsHeaders(req);
  res._corsHeaders = corsHeaders;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders);
    res.end();
    return;
  }

  try {
    if ((pathname === '/health' || pathname === '/api/health') && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, game: 'yihuang-mahjong', rooms: rooms.size });
    }

    if (pathname === '/api/leaderboard' && req.method === 'GET') {
      return sendJson(res, 200, leaderboard.getRankings());
    }

    if (pathname.startsWith('/api/avatar/') && req.method === 'GET') {
      const m = AVATAR_URL_RE.exec(pathname);
      const entry = m ? avatarStore.get(m[1]) : null;
      if (!entry) return sendJson(res, 404, { error: '头像不存在' });
      res.writeHead(200, Object.assign({
        'Content-Type': entry.mime,
        'Content-Length': entry.buf.length,
        'Cache-Control': 'public, max-age=604800, immutable'
      }, getCorsHeaders(req)));
      res.end(entry.buf);
      return;
    }

    if (pathname === '/api/room/replay' && req.method === 'GET') {
      const room = rooms.get(String(parsed.searchParams.get('roomId') || '').trim());
      const clientId = String(parsed.searchParams.get('clientId') || '').trim();
      const sid = String(parsed.searchParams.get('sessionId') || '').trim();
      if (!room) return sendJson(res, 404, { error: '房间不存在' });
      const seatIdx = room.seats.findIndex(s => s && s.clientId === clientId);
      const member = room.seats[seatIdx];
      if (!member || member.sessionId !== sid) return sendJson(res, 403, { error: '房间连接已失效' });
      if (!room.game || room.game.phase !== 'ROUND_END' || !room.game.lastRoundReplay) {
        return sendJson(res, 409, { error: '当前暂无可获取的本局回放' });
      }
      const rawBuf = Buffer.from(JSON.stringify(room.game.lastRoundReplay), 'utf8');
      const acceptGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
      const outBuf = acceptGzip ? zlib.gzipSync(rawBuf) : rawBuf;
      const headers = Object.assign({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': outBuf.length,
        'Cache-Control': 'private, max-age=3600'
      }, getCorsHeaders(req));
      if (acceptGzip) headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(outBuf);
      return;
    }

    if (pathname === '/api/leaderboard/record' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const ok = leaderboard.recordMatch({
        matchId: body.matchId,
        mode: 'local',
        rounds: body.rounds,
        entries: [{
          clientId: body.clientId,
          name: body.name,
          avatar: sanitizeAvatar(body.avatar),
          score: body.score
        }]
      });
      if (!ok) return sendJson(res, 400, { error: '无效的战绩数据' });
      return sendJson(res, 200, { ok: true });
    }

    if ((pathname === '/api/voice/ice-config' || pathname === '/api/room/ice-config') && req.method === 'GET') {
      const ice = buildVoiceIceServers(parsed.searchParams.get('clientId') || 'client');
      return sendJson(res, 200, {
        iceServers: ice.servers,
        ttlSeconds: ice.ttlSeconds,
        turnEnabled: ice.turnEnabled,
        generatedAt: Date.now()
      });
    }

    if (pathname === '/api/room/create' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const clientId = String(body.clientId || '').trim();
      if (!clientId) return sendJson(res, 400, { error: '缺少 clientId' });

      // 同一次创建请求重试时复用尚在等待的房间。
      const existing = [...rooms.values()].find(r => r.createId && r.createId === body.createId &&
        r.hostClientId === clientId && r.status === 'WAITING');
      if (existing) {
        const index = existing.seats.findIndex(s => s?.clientId === clientId);
        return sendJson(res, 200, { ...serializeRoomMeta(existing), seat: index, sessionId: existing.seats[index].sessionId });
      }
      const roomId = generateRoomId();
      const room = {
        roomId, createId: body.createId, status: 'WAITING', hostClientId: clientId,
        seats: [null, null, null, null], returnSeats: new Map(),
        game: null, clients: new Map(), chatHistory: [], nextRoundReady: new Set(),
        eventSeq: 0, lastSplashEvent: null, lastBannerEvent: null
      };
      rooms.set(roomId, room);
      return sendJson(res, 200, assignSeat(room, 0, body, clientId));
    }

    if (pathname === '/api/room/join' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const clientId = String(body.clientId || '').trim();
      const room = rooms.get(String(body.roomId || '').trim());
      if (!room) return sendJson(res, 404, { error: '房间不存在' });
      if (!clientId) return sendJson(res, 400, { error: '缺少 clientId' });
      let index = room.seats.findIndex(s => s?.clientId === clientId);
      if (index < 0) {
        if (room.status === 'WAITING') {
          index = room.seats.indexOf(null);
          if (index < 0) return sendJson(res, 409, { error: '房间已满' });
        } else {
          index = room.returnSeats.get(clientId);
          if (index == null || room.seats[index]) return sendJson(res, 409, { error: '对局已开始，无法加入' });
        }
      }
      return sendJson(res, 200, assignSeat(room, index, body, clientId));
    }

    if (pathname.startsWith('/api/room/') && req.method === 'POST') {
      const body = await readJsonBody(req);
      const room = rooms.get(String(body.roomId || '').trim());
      const clientId = String(body.clientId || '').trim();
      if (!room) return sendJson(res, 404, { error: '房间不存在' });
      const seatIdx = room.seats.findIndex(s => s?.clientId === clientId);
      const member = room.seats[seatIdx];
      if (!member || member.sessionId !== body.sessionId) return sendJson(res, 403, { error: '房间连接已失效' });
      if (!member.connected && pathname !== '/api/room/leave') return sendJson(res, 409, { error: '请等待重连' });

      if (pathname === '/api/room/heartbeat') {
        member.lastAck = Date.now();
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/room/profile') {
        const newName = sanitizeName(body.name);
        const newAvatar = sanitizeAvatar(body.avatar, room.seats[seatIdx].avatar);
        room.seats[seatIdx].name = newName;
        room.seats[seatIdx].avatar = newAvatar;
        if (room.game && room.game.players[seatIdx]) {
          room.game.players[seatIdx].name = newName;
        }
        syncRoomParticipants(room);
        broadcastRoom(room);
        return sendJson(res, 200, { ok: true, name: newName, avatar: newAvatar });
      }

      if (pathname === '/api/room/chat') {
        const text = sanitizeChatText(body.text);
        if (!text) return sendJson(res, 400, { error: '消息不能为空' });

        const seat = room.seats[seatIdx];
        const msg = {
          seat: seatIdx,
          name: seat.name,
          avatar: seat.avatar || './img/avatars/av1.svg',
          text,
          quickIndex: Number.isInteger(body.quickIndex) ? body.quickIndex : null,
          ts: Date.now()
        };
        room.chatHistory.push(msg);
        if (room.chatHistory.length > 50) room.chatHistory.shift();

        broadcastEvent(room, 'chat', msg);
        return sendJson(res, 200, { ok: true, message: msg });
      }

      if (pathname === '/api/room/emote') {
        const EMOTE_LABELS = {
          laugh: '大笑',
          incense: '三柱香祈祷',
          cry: '大哭',
          angry: '发怒',
          sweat: '流汗',
          smirk: '滑稽',
          cool: '稳赢',
          clap: '鼓掌'
        };
        const emoteId = String(body.emoteId || '').trim();
        if (!EMOTE_LABELS[emoteId]) return sendJson(res, 400, { error: '不支持的表情' });

        const msg = {
          seat: seatIdx,
          emoteId,
          ts: Date.now()
        };

        broadcastEvent(room, 'emote', msg);
        return sendJson(res, 200, { ok: true, message: msg });
      }

      if (pathname === '/api/room/interact') {
        const ALLOWED_PROPS = ['egg', 'flower', 'bomb', 'cheers'];
        const propId = String(body.propId || '').trim();
        const targetSeat = Number(body.targetSeat);
        if (!ALLOWED_PROPS.includes(propId) || !Number.isInteger(targetSeat) || targetSeat < 0 || targetSeat > 3 || targetSeat === seatIdx) {
          return sendJson(res, 400, { error: '无效的互动参数' });
        }

        if (!room.lastInteractAt) room.lastInteractAt = new Map();
        const now = Date.now();
        const prev = room.lastInteractAt.get(clientId) || 0;
        if (now - prev < 100) {
          return sendJson(res, 429, { error: '操作太快啦，稍后再试' });
        }
        room.lastInteractAt.set(clientId, now);

        const ev = {
          fromSeat: seatIdx,
          targetSeat,
          propId,
          ts: now
        };

        broadcastEvent(room, 'interact', ev);
        return sendJson(res, 200, { ok: true, interaction: ev });
      }

      if (pathname === '/api/room/voice-state') {
        const rev = Number(body.revision);
        if (Number.isFinite(rev) && rev <= (member.voiceRevision || 0)) {
          return sendJson(res, 200, { ok: true, micOn: !!room.seats[seatIdx].micOn, recvOn: room.seats[seatIdx].recvOn !== false });
        }
        member.voiceRevision = Number.isFinite(rev) ? rev : (member.voiceRevision || 0) + 1;
        const micOn = !!body.micOn;
        room.seats[seatIdx].micOn = micOn;
        if (typeof body.recvOn === 'boolean') room.seats[seatIdx].recvOn = body.recvOn;

        broadcastEvent(room, 'voice_state', {
          seat: seatIdx,
          clientId,
          micOn,
          recvOn: room.seats[seatIdx].recvOn !== false,
          revision: member.voiceRevision
        });
        return sendJson(res, 200, { ok: true, micOn, recvOn: room.seats[seatIdx].recvOn !== false });
      }

      if (pathname === '/api/room/voice-signal') {
        const targetClientId = String(body.targetClientId || '').trim();
        if (!targetClientId || targetClientId === clientId) {
          return sendJson(res, 400, { error: '缺少信令参数' });
        }
        const targetIdx = room.seats.findIndex(s => s && s.clientId === targetClientId);
        if (targetIdx < 0) return sendJson(res, 403, { error: '目标玩家不在房间' });
        if (!body.signal || !isValidVoiceSignal(body.signal)) return sendJson(res, 400, { error: '无效的信令参数' });
        if (JSON.stringify(body.signal).length > 65536) return sendJson(res, 413, { error: '信令过大' });
        const now = Date.now();
        if (!checkVoiceSignalRate(room, clientId, now)) return sendJson(res, 429, { error: '信令过于频繁' });

        const targetRes = room.clients.get(targetClientId);
        if (!room.seats[targetIdx].connected || !targetRes) {
          return sendJson(res, 409, { error: '目标玩家暂未连接' });
        }
        try {
          targetRes.write(`event: voice_signal\ndata: ${JSON.stringify({
            fromClientId: clientId,
            fromSeat: seatIdx,
            signal: body.signal
          })}\n\n`);
        } catch (_) {
          targetRes.destroy();
          return sendJson(res, 409, { error: '目标玩家暂未连接' });
        }
        return sendJson(res, 200, { ok: true, delivered: true });
      }

      if (pathname === '/api/room/ready') {
        if (room.status !== 'WAITING') return sendJson(res, 409, { error: '对局已开始' });
        if (clientId === room.hostClientId) return sendJson(res, 409, { error: '房主无需准备' });
        room.seats[seatIdx].ready = body.ready !== undefined ? !!body.ready : !room.seats[seatIdx].ready;

        broadcastRoom(room);
        return sendJson(res, 200, { ok: true, ready: room.seats[seatIdx].ready });
      }

      if (pathname === '/api/room/leave') {
        if (room.game && room.game.phase !== 'ROUND_END') {
          return sendJson(res, 409, { error: '对局中可托管，本局结算后可退出' });
        }
        syncRoomParticipants(room);
        recordRoomMatch(room);
        closeStream(room, clientId);
        removeSeat(room, seatIdx);
        syncRoom(room);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/room/start') {
        if (room.hostClientId !== clientId) return sendJson(res, 403, { error: '只有房主可以开始对局' });
        if (room.status !== 'WAITING') return sendJson(res, 409, { error: '对局已开始' });
        if (!canStart(room)) return sendJson(res, 409, { error: '请等待所有真人在线并准备' });

        const humanSeats = [];
        const names = [];
        for (let i = 0; i < 4; i++) {
          if (room.seats[i]) {
            humanSeats.push(i);
            names.push(room.seats[i].name);
          } else {
            names.push(AI_NAMES[i]);
          }
        }

        room.status = 'PLAYING';
        room.matchStartedAt = Date.now();
        room.matchParticipants = new Map();
        syncRoomParticipants(room);
        room.nextRoundReady.clear();
        room.lastSplashEvent = null;
        room.game = new Yihuang.Game({
          humanSeats,
          names,
          aiPolicy: SERVER_AI_POLICY,
          onEvent: ev => {
            if (ev.type === 'call') {
              let label = ev.label || '';
              if (ev.callType === 'kan') label = '杠';
              else if (ev.callType === 'ron') label = '胡';
              else if (ev.callType === 'tsumo') label = '自摸';
              const isWin = ev.callType === 'ron' || ev.callType === 'tsumo';
              room.lastSplashEvent = { seq: ++room.eventSeq, seat: ev.seat, kind: isWin ? 'win' : 'call', label };
            } else if (ev.type === 'toast' && ev.label) {
              if (ev.label.includes('暗杠') || ev.label.includes('补杠')) {
                room.lastSplashEvent = { seq: ++room.eventSeq, seat: ev.seat, kind: 'call', label: '杠' };
              } else if (ev.label.includes('前烧')) {
                room.lastSplashEvent = { seq: ++room.eventSeq, seat: ev.seat, kind: 'call', label: '烧庄' };
              }
            } else if (ev.type === 'round_end') {
              room.nextRoundReady.clear();
              syncRoomParticipants(room);
              recordRoomMatch(room);
            }
          }
        });

        syncRoom(room);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/room/action') {
        if (!act(room, seatIdx, body)) return sendJson(res, 409, { error: '操作已过期或当前不可用' });
        syncRoom(room);
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: '未知操作' });
    }

    if (pathname === '/api/room/stream' && req.method === 'GET') {
      const room = rooms.get(parsed.searchParams.get('roomId'));
      const clientId = parsed.searchParams.get('clientId');
      const seatIdx = room?.seats.findIndex(s => s && s.clientId === clientId);
      const member = room?.seats[seatIdx];
      res.writeHead(200, Object.assign({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      }, corsHeaders));
      if (!member || member.sessionId !== parsed.searchParams.get('sessionId')) {
        res.end('event: expired\ndata: {}\n\n');
        return;
      }
      res.write(': connected\n\n');
      // 网络切换时旧连接可能还未触发 close，先让对端清理旧语音连接。
      if (room.clients.has(clientId)) {
        closeStream(room, clientId);
        markOffline(room, seatIdx);
        broadcastEvent(room, 'voice_state', { seat: seatIdx, clientId, micOn: false });
      }
      room.clients.set(clientId, res);
      markOnline(room, seatIdx);
      member.lastAck = Date.now();
      // 反向代理保活注释心跳（每 22 秒）
      const ssePing = setInterval(() => {
        try { res.write(': ping\n\n'); } catch (_) {}
      }, 22_000);
      // 连接异常时 TCP 未必及时关闭，要求页面确认心跳。
      const keepAlive = setInterval(() => {
        if (Date.now() - member.lastAck >= 30_000) {
          clearInterval(keepAlive);
          clearInterval(ssePing);
          disconnect(room, clientId, res);
          res.destroy();
        }
        else res.write('event: heartbeat\ndata: {}\n\n');
      }, 10_000);
      res.on('close', () => {
        clearInterval(keepAlive);
        clearInterval(ssePing);
        disconnect(room, clientId, res);
      });
      syncRoom(room);
      if (room.chatHistory.length > 0) {
        res.write(`event: chat_history\ndata: ${JSON.stringify(room.chatHistory.slice(-20))}\n\n`);
      }
      return;
    }

    if (pathname === '/api/audio-files' && req.method === 'GET') {
      const audioDir = path.join(ROOT_DIR, 'audio');
      let files = [];
      try {
        if (fs.existsSync(audioDir)) {
          files = fs.readdirSync(audioDir).filter(name => /\.(mp3|wav|ogg|m4a)$/i.test(name));
        }
      } catch (_) {
        files = [];
      }
      return sendJson(res, 200, { files });
    }

    /* ------------------------ 静态资源托管 ------------------------ */
    const relPath = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''));
    const fullPath = path.resolve(ROOT_DIR, relPath);
    if (!fullPath.startsWith(ROOT_DIR + path.sep) && fullPath !== path.join(ROOT_DIR, 'index.html')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.stat(fullPath, (statErr, stat) => {
      if (statErr || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      fs.readFile(fullPath, (err, data) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        const headers = {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': STATIC_CACHE_EXT.has(ext) ? 'public, max-age=604800' : 'no-cache'
        };
        const acceptGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
        if (COMPRESSIBLE_EXT.has(ext) && data.length >= 512 && acceptGzip) {
          let cached = staticGzipCache.get(fullPath);
          if (!cached || cached.mtimeMs !== stat.mtimeMs) {
            const gz = zlib.gzipSync(data, { level: 6 });
            if (staticGzipCache.size >= 200) staticGzipCache.clear();
            cached = { mtimeMs: stat.mtimeMs, gz };
            staticGzipCache.set(fullPath, cached);
          }
          headers['Content-Encoding'] = 'gzip';
          headers['Vary'] = 'Accept-Encoding';
          headers['Content-Length'] = cached.gz.length;
          res.writeHead(200, headers);
          res.end(cached.gz);
          return;
        }
        headers['Content-Length'] = data.length;
        res.writeHead(200, headers);
        res.end(data);
      });
    });
  } catch (err) {
    console.error('[server error]', err);
    sendJson(res, 500, { error: err.message || '服务器内部错误' });
  }
});

module.exports = { server, rooms, syncRoom, buildVoiceIceServers, isValidVoiceSignal };

if (require.main === module) server.listen(PORT, HOST, () => {
  console.log(`宜黄麻将独立服务器已启动: http://127.0.0.1:${PORT} (监听 ${HOST}:${PORT})`);
});
