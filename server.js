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
let SERVER_AI_VERSION = 'rules';
try {
  const actorV2 = require('./training/rl/actor.js');
  const modelV2 = require('./training/rl/v2.json');
  if (actorV2 && typeof actorV2.choose === 'function' && modelV2) {
    SERVER_AI_POLICY = { choose: actorV2.choose, model: modelV2 };
    SERVER_AI_VERSION = 'v2';
  }
} catch (_) {
  try {
    const YihuangPolicy = require('./training/policy.js');
    const modelData = require('./training/v1.json');
    if (YihuangPolicy && typeof YihuangPolicy.choose === 'function' && modelData && modelData.version === 'yh-bc-v1') {
      SERVER_AI_POLICY = { choose: YihuangPolicy.choose, model: modelData };
      SERVER_AI_VERSION = 'v1';
    }
  } catch (__) {
    SERVER_AI_POLICY = null;
    SERVER_AI_VERSION = 'rules';
  }
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = __dirname;
const DEFAULT_ALLOWED_ORIGINS = [
  'https://121.199.173.93',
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

function getRequestProto(req) {
  const xf = String((req && req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim().toLowerCase();
  if (xf === 'https' || xf === 'http') return xf;
  return req && req.socket && req.socket.encrypted ? 'https' : 'http';
}

function getCorsHeaders(req) {
  const origin = String((req && req.headers && req.headers.origin) || '').trim().replace(/\/+$/, '');
  if (!origin) return {};
  const host = String((req && req.headers && req.headers.host) || '').trim();
  const sameHostOrigin = host ? `${getRequestProto(req)}://${host}` : '';
  if (!ALLOW_ALL_ORIGINS && !ALLOWED_ORIGIN_SET.has(origin) && !LOCAL_ORIGIN_RE.test(origin) && origin !== sameHostOrigin) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Cache-Control, Last-Event-ID',
    'Access-Control-Max-Age': '86400'
  };
}
const { randomUUID, createHmac, createHash } = require('node:crypto');
const { AI_NAMES, isHumanSeat, isMatchFinished, canStart, markOnline, markOffline, removeSeat, createReconciler, act } = require('./room');
const ALLOWED_MAX_ROUNDS = new Set([0, 4, 8, 12, 16]);
function normalizeMaxRounds(val) {
  const n = Number(val);
  return ALLOWED_MAX_ROUNDS.has(n) ? n : 8;
}
const { createLeaderboard } = require('./leaderboard');
const { createAccountStore } = require('./accounts');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const AVATARS_DIR = path.join(DATA_DIR, 'avatars');
const leaderboard = createLeaderboard(process.env.LEADERBOARD_FILE || path.join(DATA_DIR, 'leaderboard.json'));
const accounts = createAccountStore(DATA_DIR);
let v3ReplayAnalyzer = null;
try {
  const { createReplayAnalyzer } = require('./training/v3/replay_analyze');
  v3ReplayAnalyzer = createReplayAnalyzer({
    dataDir: DATA_DIR,
    sidecarUrl: process.env.AI_V3_URL || 'http://127.0.0.1:3001',
    modelVersion: process.env.AI_V3_VERSION || 'v3-onnx-fp32'
  });
} catch (err) {
  console.warn('[ai-v3] replay analyzer not loaded:', err.message);
}

const MIME_TO_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const EXT_TO_MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function loadAvatarFromDisk(hash) {
  for (const [ext, mime] of Object.entries(EXT_TO_MIME)) {
    const fp = path.join(AVATARS_DIR, `${hash}.${ext}`);
    try {
      if (fs.existsSync(fp)) {
        const buf = fs.readFileSync(fp);
        avatarStore.set(hash, { buf, mime });
        return { buf, mime };
      }
    } catch (_) {}
  }
  return null;
}

function saveAvatarToDisk(hash, buf, mime) {
  try {
    const ext = MIME_TO_EXT[mime] || 'png';
    fs.mkdirSync(AVATARS_DIR, { recursive: true });
    const fp = path.join(AVATARS_DIR, `${hash}.${ext}`);
    if (!fs.existsSync(fp)) fs.writeFileSync(fp, buf);
  } catch (_) {}
}

function getAuthUser(req) {
  const auth = String((req && req.headers && req.headers.authorization) || '').trim();
  if (!auth.toLowerCase().startsWith('bearer ')) return null;
  return accounts.verifyToken(auth.slice(7).trim());
}

function syncRoomParticipants(room) {
  if (!room || !room.matchParticipants) return;
  for (let i = 0; i < 4; i++) {
    const s = room.seats[i];
    if (isHumanSeat(s) && s.clientId) {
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
  if (!room.matchAllFourHumans) return;
  if (!room.matchParticipants || room.matchParticipants.size !== 4) return;
  const entries = [];
  const seen = new Set();
  for (const [seatIdx, meta] of room.matchParticipants.entries()) {
    const p = room.game.players[seatIdx];
    if (!p || !meta || !meta.clientId || seen.has(meta.clientId)) continue;
    seen.add(meta.clientId);
    entries.push({
      clientId: meta.clientId,
      name: meta.name || p.name,
      avatar: meta.avatar || './img/avatars/av1.svg',
      score: Number(p.score) || 0
    });
  }
  if (entries.length !== 4) return;
  leaderboard.recordMatch({
    matchId: room.game.matchId || `${room.roomId}_${room.matchStartedAt || Date.now()}`,
    mode: 'online',
    rounds: room.game.roundHistory.length,
    roundStats: room.matchRoundStats,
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
  if (urlMatch && (avatarStore.has(urlMatch[1]) || loadAvatarFromDisk(urlMatch[1]))) return s;
  const dataMatch = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(s);
  if (dataMatch && s.length <= 240000) {
    try {
      const mime = dataMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataMatch[1].toLowerCase();
      const buf = Buffer.from(dataMatch[2], 'base64');
      if (buf.length > 0 && buf.length <= 180000) {
        const hash = createHash('sha256').update(mime).update(':').update(buf).digest('hex').slice(0, 24);
        if (avatarStore.has(hash)) avatarStore.delete(hash);
        avatarStore.set(hash, { buf, mime });
        saveAvatarToDisk(hash, buf, mime);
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
    : ['stun:stun.miwifi.com:3478', 'stun:stun.qq.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'];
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
    ruleVariant: Yihuang.normalizeRuleVariant(room.ruleVariant),
    maxRounds: Number(room.maxRounds) || 0,
    status: room.status,
    canStart: canStart(room),
    spectators: Array.from(room.spectators?.values() || [], w => ({ name: w.name, avatar: w.avatar })),
    hostClientId: room.hostClientId,
    bannerEvent: room.lastBannerEvent || null,
    returnVote: room.returnVote ? {
      initiatorSeat: room.returnVote.initiatorSeat,
      initiatorName: room.seats[room.returnVote.initiatorSeat]?.name || '玩家',
      votes: room.returnVote.votes,
      requiredSeats: [0, 1, 2, 3].filter(i => isHumanSeat(room.seats[i]) && room.seats[i].connected),
      expiresAt: room.returnVote.expiresAt
    } : null,
    seats: room.seats.map(s => (s ? {
      clientId: s.clientId,
      isAI: !!s.isAI,
      name: s.name,
      avatar: s.avatar || './img/avatars/av1.svg',
      micOn: !!s.micOn,
      recvOn: s.recvOn !== false,
      ready: s.isAI ? true : (s.connected && (s.clientId === room.hostClientId || !!s.ready)),
      auto: !!s.auto,
      connected: s.isAI ? true : !!s.connected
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
        tiles: m.tiles,
        calledTile: m.calledTile,
        fromSeat: m.fromSeat
      })),
      discards: p.discards
    };
  });

  const turnActions = (g.players[viewerSeat]?.isHuman && g.phase === 'TURN' && g.currentSeat === viewerSeat)
    ? g.getAvailableTurnActions(viewerSeat)
    : null;

  let callOptions = null;
  if (g.players[viewerSeat]?.isHuman && g.phase === 'CALL_WAIT' && g.pendingCall && !g.pendingCall.responses[viewerSeat]) {
    const opt = g.getCallOptionsForSeat(viewerSeat);
    if (opt) {
      callOptions = Object.assign({}, opt, {
        isChankan: g.pendingCall.kind === 'chankan',
        tileId: g.pendingCall.tile ? g.pendingCall.tile.id : null
      });
    }
  }

  const activeHumanSeats = [0, 1, 2, 3].filter(i => isHumanSeat(room.seats[i]));
  const maxRounds = Number(room.maxRounds) || 0;
  const roundsPlayed = Array.isArray(g.roundHistory) ? g.roundHistory.length : 0;

  return {
    spectator: viewerSeat < 0,
    viewerSeat: Math.max(0, viewerSeat),
    ruleVariant: Yihuang.normalizeRuleVariant(g.ruleVariant || room.ruleVariant),
    maxRounds,
    roundsPlayed,
    matchFinished: isMatchFinished(room),
    decisionId: room.decisionId,
    turnBankMs: viewerSeat >= 0 ? room.banks?.[viewerSeat] : undefined,
    remainingMs: room.deadline == null ? null : Math.max(0, room.deadline - Date.now()),
    auto: viewerSeat < 0 || !!room.seats[viewerSeat]?.auto,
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
    lastRoundReplayId: viewerSeat >= 0 && revealAll && g.lastRoundReplay ? g.lastRoundReplay.id : null,
    roundHistory: revealAll && Array.isArray(g.roundHistory) ? g.roundHistory : [],
    activeHumanSeats,
    nextRoundReady: room.nextRoundReady ? Array.from(room.nextRoundReady) : [],
    bannerEvent: room.lastBannerEvent || null,
    splashEvent: room.lastSplashEvent || null
  };
}

function broadcastEvent(room, eventName, payload) {
  const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const [id, res] of room.clients) {
    if (room.spectators?.has(id)) continue;
    try {
      res.write(chunk);
    } catch (_) {
      res.destroy();
    }
  }
}

// One immutable timeline per room, including periods without connected viewers.
const WATCH_DELAY = 300_000;
function watchPayload(room, watcher) {
  const frame = room.watchFrame;
  if (!frame) {
    return { ...serializeRoomMeta(room), status: 'WAITING', canStart: false,
      returnVote: null, buffering: !!room.watchQueue?.length };
  }
  const { meta, state, hands } = frame;
  const seat = watcher.viewSeat ?? Math.max(0, meta.seats.findIndex(s => s?.clientId === meta.hostClientId));
  const players = state.players.slice();
  players[seat] = { ...players[seat], ...hands[seat] };
  return { ...meta, state: { ...state, players, viewerSeat: seat,
    remainingMs: state.remainingMs == null ? null : Math.max(0, state.remainingMs - (performance.now() - frame.due)) } };
}

function sendWatch(room, watcher) {
  const res = room.clients.get(watcher.clientId);
  if (!res) return;
  try { res.write(`event: room\ndata: ${JSON.stringify(watchPayload(room, watcher))}\n\n`); }
  catch { res.destroy(); }
}

function advanceWatch(room) {
  room.watchTimer = null;
  const queue = room.watchQueue;
  while (queue.length && queue[0].due <= performance.now()) {
    const frame = queue.shift();
    room.watchFrame = frame.state ? frame : null;
    for (const watcher of room.spectators.values()) sendWatch(room, watcher);
  }
  if (queue.length) {
    room.watchTimer = setTimeout(() => advanceWatch(room), Math.ceil(queue[0].due - performance.now()));
    room.watchTimer.unref();
  }
}

function captureWatch(room, meta) {
  const playing = room.status === 'PLAYING' && room.game;
  if (!playing && !room.watchPlaying) return;
  room.watchPlaying = !!playing;
  const state = playing ? serializeGameForSeat(room, -1) : null;
  const hands = playing ? room.game.players.map(p => ({ hand: p.hand, melds: p.melds.map(m => ({
    kind: m.kind, open: m.open, kanType: m.kanType, tiles: m.tiles, calledTile: m.calledTile, fromSeat: m.fromSeat
  })) })) : null;
  const frame = JSON.parse(JSON.stringify({ meta: { ...meta, returnVote: null }, state, hands }));
  frame.due = performance.now() + WATCH_DELAY;
  (room.watchQueue ??= []).push(frame);
  if (!room.watchTimer) advanceWatch(room);
}

function broadcastRoom(room) {
  const meta = serializeRoomMeta(room);
  captureWatch(room, meta);

  for (const [clientId, res] of room.clients.entries()) {
    const seatIdx = room.seats.findIndex(s => s && s.clientId === clientId);
    if (seatIdx < 0) {
      const watcher = room.spectators.get(clientId);
      if (watcher && (!room.watchFrame || watcher.initial)) sendWatch(room, watcher);
      if (watcher) watcher.initial = false;
      continue;
    }
    const payload = room.status === 'PLAYING'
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

function endMatchToWaiting(room, noticeText = '') {
  syncRoomParticipants(room);
  recordRoomMatch(room);
  if (room.returnVoteTimer) { clearTimeout(room.returnVoteTimer); room.returnVoteTimer = null; }
  if (room.watchTimer) { clearTimeout(room.watchTimer); room.watchTimer = null; }
  room.watchQueue = [];
  room.watchFrame = null;
  room.watchPlaying = false;
  room.returnVote = null;
  room.game = null;
  room.status = 'WAITING';
  room.nextRoundReady.clear();
  room.returnSeats.clear();
  room.lastSplashEvent = null;
  if (noticeText) {
    room.eventSeq = (room.eventSeq || 0) + 1;
    room.lastBannerEvent = { seq: room.eventSeq, text: noticeText };
  } else {
    room.lastBannerEvent = null;
  }
  for (const seat of room.seats) if (seat && !seat.isAI) seat.ready = seat.auto = false;
  syncRoom(room);
}

const syncRoom = createReconciler(rooms, broadcastRoom);

function disconnect(room, clientId, res) {
  if (room.clients.get(clientId) !== res) return;
  room.clients.delete(clientId);
  const index = room.seats.findIndex(s => s?.clientId === clientId);
  if (index < 0) {
    const watcher = room.spectators.get(clientId);
    if (watcher) {
      watcher.connected = false;
      expireWatcher(room, watcher);
    }
    return;
  }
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

function expireWatcher(room, watcher) {
  clearTimeout(watcher.timer);
  watcher.timer = setTimeout(() => {
    if (!watcher.connected && room.spectators.get(watcher.clientId) === watcher) {
      room.spectators.delete(watcher.clientId);
      broadcastRoom(room);
    }
  }, 15000);
  watcher.timer.unref();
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
  const parsed = new URL(req.url || '/', `${getRequestProto(req)}://${req.headers.host || 'localhost'}`);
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
      return sendJson(res, 200, { ok: true, game: 'yihuang-mahjong', rooms: rooms.size, users: accounts.countUsers(), aiVersion: SERVER_AI_VERSION });
    }

    if (pathname === '/api/auth/register' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cleanAvatar = body.avatar ? sanitizeAvatar(body.avatar) : './img/avatars/av1.svg';
      const result = accounts.register({
        username: body.username,
        password: body.password,
        name: body.name,
        avatar: cleanAvatar
      });
      if (!result.ok) return sendJson(res, result.status || 400, { error: result.error });
      const guestClientId = String(body.guestClientId || '').trim();
      if (guestClientId && guestClientId !== result.user.userId) {
        leaderboard.mergeClientId(guestClientId, result.user.userId);
      }
      return sendJson(res, 200, { ok: true, token: result.token, user: result.user });
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = accounts.login({ username: body.username, password: body.password });
      if (!result.ok) return sendJson(res, result.status || 401, { error: result.error });
      const guestClientId = String(body.guestClientId || '').trim();
      if (guestClientId && guestClientId !== result.user.userId) {
        leaderboard.mergeClientId(guestClientId, result.user.userId);
      }
      return sendJson(res, 200, { ok: true, token: result.token, user: result.user });
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
      return sendJson(res, 200, { ok: true, user });
    }

    if (pathname === '/api/auth/profile' && req.method === 'POST') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
      const body = await readJsonBody(req);
      const updated = accounts.updateProfile(user.userId, {
        name: body.name,
        avatar: body.avatar !== undefined ? sanitizeAvatar(body.avatar) : undefined
      });
      return sendJson(res, 200, { ok: true, user: updated });
    }

    if (pathname === '/api/auth/password' && req.method === 'POST') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
      const body = await readJsonBody(req);
      const result = accounts.changePassword(user.userId, {
        oldPassword: body.oldPassword,
        newPassword: body.newPassword
      });
      if (!result.ok) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, { ok: true, token: result.token, user: result.user });
    }

    if (pathname === '/api/user/stats' && req.method === 'GET') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
      const rankings = leaderboard.getRankings();
      const me = (rankings.players || []).find(p => p.clientId === user.userId);
      const totalMatches = me ? me.totalMatches : 0;
      const winMatches = me ? me.winMatches : 0;
      const winRate = me ? me.winRate : 0;
      const totalScore = me ? me.totalScore : 0;

      const replays = accounts.listUserReplays(user.userId);
      let totalRounds = 0;
      let winRounds = 0;
      let tsumoRounds = 0;
      let dealInRounds = 0;
      let bestRoundDelta = null;
      const yakuMap = new Map();

      for (const {r, seat} of leaderboard.playerRounds(user.userId, replays)) {
        totalRounds++;
        const deltas = Array.isArray(r.deltas) ? r.deltas : (r.result && Array.isArray(r.result.deltas) ? r.result.deltas : []);
        const d = Number(deltas[seat]);
        if (Number.isFinite(d) && (bestRoundDelta === null || d > bestRoundDelta)) {
          bestRoundDelta = d;
        }
        const resObj = r.result || {};
        if (resObj.type === 'win') {
          const winners = Array.isArray(resObj.winners) ? resObj.winners : [];
          const myWin = winners.find(w => w && w.seat === seat);
          if (myWin) {
            winRounds++;
            if (resObj.isTsumo) tsumoRounds++;
            const yName = myWin.result && myWin.result.name ? String(myWin.result.name) : '胡牌';
            yakuMap.set(yName, (yakuMap.get(yName) || 0) + 1);
          } else if (!resObj.isTsumo && resObj.loserSeat === seat) {
            dealInRounds++;
          }
        }
      }

      const topYakus = Array.from(yakuMap.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
        .slice(0, 3);

      return sendJson(res, 200, {
        ok: true,
        stats: {
          totalMatches,
          winMatches,
          winRate,
          totalScore,
          totalRounds,
          winRounds,
          tsumoRounds,
          dealInRounds,
          winRoundRate: totalRounds > 0 ? winRounds / totalRounds : 0,
          tsumoRate: totalRounds > 0 ? tsumoRounds / totalRounds : 0,
          bestRoundDelta: bestRoundDelta === null ? 0 : Math.round(bestRoundDelta),
          topYakus
        }
      });
    }

    if (pathname === '/api/user/replays' && req.method === 'GET') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
      return sendJson(res, 200, { ok: true, replays: accounts.listUserReplays(user.userId) });
    }

    if (pathname === '/api/user/replays' && req.method === 'POST') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
      const body = await readJsonBody(req);
      const ok = accounts.saveUserReplay(user.userId, body.match);
      if (!ok) return sendJson(res, 400, { error: '无效的牌谱数据' });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/ai/status' && req.method === 'GET') {
      if (!v3ReplayAnalyzer) {
        return sendJson(res, 200, { ok: true, defaultAi: 'v2', v3: { online: false, reason: 'not_loaded' } });
      }
      const health = await v3ReplayAnalyzer.sidecarHealth();
      return sendJson(res, 200, {
        ok: true,
        defaultAi: 'v2',
        v3: Object.assign({}, health, {
          cachedAnalyses: v3ReplayAnalyzer.countCached(),
          queueDepth: v3ReplayAnalyzer.getQueueDepth()
        })
      });
    }

    if (pathname === '/api/ai/analysis' && req.method === 'GET') {
      if (!v3ReplayAnalyzer) return sendJson(res, 503, { error: 'V3 分析模块未启用' });
      const key = String(parsed.searchParams.get('key') || '').trim();
      const hit = v3ReplayAnalyzer.readCache(key);
      if (!hit) return sendJson(res, 404, { error: '暂无缓存的分析结果' });
      return sendJson(res, 200, hit);
    }

    if (pathname === '/api/ai/analyze-replay' && req.method === 'POST') {
      if (!v3ReplayAnalyzer) return sendJson(res, 503, { error: 'V3 分析模块未启用', fallback: 'v2' });
      const body = await readJsonBody(req);
      let match = body.match;
      if (!match && body.replayId) {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
        const list = accounts.listUserReplays(user.userId) || [];
        match = list.find(r => r && r.id === body.replayId) || null;
        if (!match) return sendJson(res, 404, { error: '未找到指定牌谱' });
      }
      const seat = body.seat === undefined ? 0 : Number(body.seat);
      try {
        const result = await v3ReplayAnalyzer.analyzeMatch(match, seat, {
          force: !!body.force,
          includeDanger: !!body.includeDanger
        });
        return sendJson(res, 200, result);
      } catch (err) {
        const msg = err && err.message ? err.message : 'V3 分析失败';
        const isConnErr = /ECONNREFUSED|timeout|socket|ETIMEDOUT/i.test(msg);
        return sendJson(res, isConnErr ? 503 : 400, {
          error: isConnErr ? 'V3 推理服务暂不可用，可先使用 V2' : msg,
          fallback: isConnErr ? 'v2' : undefined
        });
      }
    }

    if (pathname === '/api/leaderboard' && req.method === 'GET') {
      return sendJson(res, 200, leaderboard.getRankings());
    }

    if (pathname.startsWith('/api/avatar/') && req.method === 'GET') {
      const m = AVATAR_URL_RE.exec(pathname);
      const entry = m ? (avatarStore.get(m[1]) || loadAvatarFromDisk(m[1])) : null;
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
      const requested = parsed.searchParams.get('replayId');
      if (requested && requested !== room.game.lastRoundReplay.id) {
        return sendJson(res, 409, { error: '本局已切换' });
      }
      const replayPayload = Object.assign({}, room.game.lastRoundReplay, {
        avatars: [0, 1, 2, 3].map(i => {
          const sm = room.seats[i];
          return sm ? (sm.avatar || './img/avatars/av1.svg') : DEFAULT_AI_AVATARS[i % DEFAULT_AI_AVATARS.length];
        }),
        clientIds: [0, 1, 2, 3].map(i => room.seats[i]?.clientId || null)
      });
      const rawBuf = Buffer.from(JSON.stringify(replayPayload), 'utf8');
      const acceptGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
      const outBuf = acceptGzip ? zlib.gzipSync(rawBuf) : rawBuf;
      const headers = Object.assign({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': outBuf.length,
        'Cache-Control': 'private, no-store'
      }, getCorsHeaders(req));
      if (acceptGzip) headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(outBuf);
      return;
    }

    if (pathname === '/api/leaderboard/record' && req.method === 'POST') {
      return sendJson(res, 403, { error: '仅四名真人联机对局计入排行榜，人机对局不计分' });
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
      const ruleVariant = Yihuang.normalizeRuleVariant(body.ruleVariant);
      const maxRounds = normalizeMaxRounds(body.maxRounds);
      const room = {
        roomId, createId: body.createId, ruleVariant, maxRounds, status: 'WAITING', hostClientId: clientId,
        seats: [null, null, null, null], returnSeats: new Map(), spectators: new Map(),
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
      const previous = room.spectators.get(clientId);
      if (body.watch === true) {
        if (index >= 0) return sendJson(res, 409, { error: '请先退出对局座位' });
        if (!previous && room.spectators.size >= 12) return sendJson(res, 409, { error: '观战席已满' });
        if (previous) {
          clearTimeout(previous.timer);
          closeStream(room, clientId, 'replaced');
        }
        const watcher = { clientId, viewSeat: previous?.viewSeat, name: sanitizeName(body.name), avatar: sanitizeAvatar(body.avatar),
          sessionId: randomUUID(), connected: false };
        room.spectators.set(clientId, watcher);
        expireWatcher(room, watcher);
        broadcastRoom(room);
        return sendJson(res, 200, { ...watchPayload(room, watcher), seat: -1, sessionId: watcher.sessionId });
      }
      if (previous) return sendJson(res, 409, { error: '请先退出观战' });
      if (index < 0) {
        if (room.status === 'WAITING') {
          index = room.seats.indexOf(null);
          if (index < 0) {
            const hasAI = room.seats.some(s => s?.isAI);
            return sendJson(res, 409, { error: hasAI ? '房间已满（房主可先移除 AI 空出座位）' : '房间已满' });
          }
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
      const watcher = room.spectators.get(clientId);
      if (watcher && watcher.sessionId === body.sessionId) {
        if (pathname === '/api/room/view' && Number.isInteger(body.seat) && body.seat >= 0 && body.seat < 4) {
          watcher.viewSeat = body.seat;
          sendWatch(room, watcher);
        } else if (pathname === '/api/room/heartbeat') watcher.lastAck = Date.now();
        else if (pathname === '/api/room/leave') {
          clearTimeout(watcher.timer);
          room.spectators.delete(clientId);
          closeStream(room, clientId);
          broadcastRoom(room);
        } else return sendJson(res, 409, { error: '观战席仅可观看' });
        return sendJson(res, 200, { ok: true });
      }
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
        const ALLOWED_PROPS = ['egg', 'flower', 'bomb', 'cheers', 'tea', 'slipper', 'tomato', 'hammer', 'ice'];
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

      if (pathname === '/api/room/end-match') {
        if (room.game?.phase !== 'ROUND_END')
          return sendJson(res, 409, { error: '仅可在本局结算时结束对局' });
        const actorName = room.seats[seatIdx]?.name || '有玩家';
        endMatchToWaiting(room, `${actorName} 已返回房间，全员已回到房间`);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/room/add-ai') {
        if (room.hostClientId !== clientId) return sendJson(res, 403, { error: '只有房主可以添加 AI' });
        if (room.status !== 'WAITING') return sendJson(res, 409, { error: '对局已开始' });
        if (body.fillAll === true) {
          let added = 0;
          for (let i = 0; i < 4; i++) {
            if (!room.seats[i]) {
              room.seats[i] = {
                clientId: `ai-seat-${i}`, isAI: true, sessionId: null,
                name: AI_NAMES[i], avatar: DEFAULT_AI_AVATARS[i % DEFAULT_AI_AVATARS.length],
                connected: true, micOn: false, recvOn: true, ready: true, auto: false
              };
              added++;
            }
          }
          if (added > 0) broadcastRoom(room);
          return sendJson(res, 200, { ok: true, added });
        }
        const idx = Number.isInteger(body.seat) && body.seat >= 0 && body.seat < 4
          ? body.seat : room.seats.indexOf(null);
        if (idx < 0 || room.seats[idx]) return sendJson(res, 409, { error: '该座位已被占用' });
        room.seats[idx] = {
          clientId: `ai-seat-${idx}`, isAI: true, sessionId: null,
          name: AI_NAMES[idx], avatar: DEFAULT_AI_AVATARS[idx % DEFAULT_AI_AVATARS.length],
          connected: true, micOn: false, recvOn: true, ready: true, auto: false
        };
        broadcastRoom(room);
        return sendJson(res, 200, { ok: true, seat: idx });
      }

      if (pathname === '/api/room/remove-ai') {
        if (room.hostClientId !== clientId) return sendJson(res, 403, { error: '只有房主可以移除 AI' });
        if (room.status !== 'WAITING') return sendJson(res, 409, { error: '对局已开始' });
        const idx = Number(body.seat);
        if (!Number.isInteger(idx) || idx < 0 || idx > 3 || !room.seats[idx]?.isAI) {
          return sendJson(res, 409, { error: '该座位不是 AI' });
        }
        room.seats[idx] = null;
        broadcastRoom(room);
        return sendJson(res, 200, { ok: true, seat: idx });
      }

      if (pathname === '/api/room/return-vote') {
        if (room.status !== 'PLAYING' || !room.game) {
          return sendJson(res, 409, { error: '当前不在对局中' });
        }
        const vote = body.vote === 'reject' ? 'reject' : 'agree';
        const requiredSeats = [0, 1, 2, 3].filter(i => isHumanSeat(room.seats[i]) && room.seats[i].connected);
        const endToWaiting = () => {
          endMatchToWaiting(room, '全员同意，已返回房间');
        };
        const cancelVote = (text) => {
          if (room.returnVoteTimer) { clearTimeout(room.returnVoteTimer); room.returnVoteTimer = null; }
          room.returnVote = null;
          room.eventSeq = (room.eventSeq || 0) + 1;
          room.lastBannerEvent = { seq: room.eventSeq, text };
          broadcastRoom(room);
        };

        // 房间内只有自己（无其他在线真人）时直接返回房间
        if (requiredSeats.length <= 1) {
          endToWaiting();
          return sendJson(res, 200, { ok: true, returned: true });
        }

        if (!room.returnVote) {
          if (vote === 'reject') return sendJson(res, 200, { ok: true, cancelled: true });
          room.returnVote = {
            initiatorSeat: seatIdx,
            votes: { [seatIdx]: 'agree' },
            startedAt: Date.now(),
            expiresAt: Date.now() + 30000
          };
          room.returnVoteTimer = setTimeout(() => {
            if (room.returnVote && room.status === 'PLAYING') {
              cancelVote('返回房间投票已超时，继续对局');
            }
          }, 30000);
          if (room.returnVoteTimer.unref) room.returnVoteTimer.unref();
          broadcastRoom(room);
          return sendJson(res, 200, { ok: true, pending: true });
        }

        if (vote === 'reject') {
          const rejectorName = room.seats[seatIdx]?.name || '有玩家';
          cancelVote(`${rejectorName} 未同意回到房间，继续对局`);
          return sendJson(res, 200, { ok: true, cancelled: true });
        }

        room.returnVote.votes[seatIdx] = 'agree';
        const allAgreed = requiredSeats.every(s => room.returnVote.votes[s] === 'agree');
        if (allAgreed) {
          endToWaiting();
          return sendJson(res, 200, { ok: true, returned: true });
        }
        broadcastRoom(room);
        return sendJson(res, 200, { ok: true, pending: true });
      }

      if (pathname === '/api/room/leave') {
        if (room.game && room.game.phase !== 'ROUND_END') {
          return sendJson(res, 409, { error: '对局中可托管，本局结算后可退出' });
        }
        const wasRoundEnd = room.game?.phase === 'ROUND_END';
        const leaverName = room.seats[seatIdx]?.name || '有玩家';
        syncRoomParticipants(room);
        recordRoomMatch(room);
        closeStream(room, clientId);
        removeSeat(room, seatIdx);
        if (wasRoundEnd) {
          endMatchToWaiting(room, `${leaverName} 已退出，其余玩家已返回房间`);
        } else {
          syncRoom(room);
        }
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/room/start') {
        if (room.hostClientId !== clientId) return sendJson(res, 403, { error: '只有房主可以开始对局' });
        if (room.status !== 'WAITING') return sendJson(res, 409, { error: '对局已开始' });
        if (!canStart(room)) return sendJson(res, 409, { error: '请确保至少有 2 个座位（好友或 AI）且所有真人在线并准备' });

        const humanSeats = [];
        const names = [];
        for (let i = 0; i < 4; i++) {
          if (isHumanSeat(room.seats[i])) {
            humanSeats.push(i);
            names.push(room.seats[i].name);
          } else {
            names.push(room.seats[i]?.name || AI_NAMES[i]);
          }
        }

        room.status = 'PLAYING';
        if (room.returnVoteTimer) { clearTimeout(room.returnVoteTimer); room.returnVoteTimer = null; }
        room.returnVote = null;
        room.matchStartedAt = Date.now();
        room.matchAllFourHumans = room.seats.every(isHumanSeat);
        room.matchParticipants = new Map();
        room.matchRoundStats = [];
        syncRoomParticipants(room);
        room.nextRoundReady.clear();
        room.lastSplashEvent = null;
        room.game = new Yihuang.Game({
          humanSeats,
          names,
          ruleVariant: room.ruleVariant || 'yihuang',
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
              if (room.matchAllFourHumans) {
                const {matchId, roundNumber, deltas, result} = room.game.lastRoundReplay;
                room.matchRoundStats.push({matchId, roundNumber, deltas, result: {
                  type: result.type, isTsumo: result.isTsumo, loserSeat: result.loserSeat,
                  winners: result.winners?.map(w => ({seat: w.seat, result: {name: w.result.name}}))
                }});
              }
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
      const member = room?.seats[seatIdx] || room?.spectators.get(clientId);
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
        if (seatIdx >= 0) markOffline(room, seatIdx);
        broadcastEvent(room, 'voice_state', { seat: seatIdx, clientId, micOn: false });
      }
      room.clients.set(clientId, res);
      if (seatIdx < 0) member.initial = true;
      if (seatIdx >= 0) markOnline(room, seatIdx);
      else {
        clearTimeout(member.timer);
        member.connected = true;
      }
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
      if (seatIdx >= 0 && room.chatHistory.length > 0) {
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
          'Cache-Control': STATIC_CACHE_EXT.has(ext) ? 'public, max-age=604800' : 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'strict-origin-when-cross-origin'
        };
        if (ext === '.html') {
          headers['Permissions-Policy'] = 'microphone=(self)';
        }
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
