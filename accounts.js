'use strict';

/* =========================================================================
 * 宜黄麻将账号与持久化存储模块（零第三方依赖）
 * - users.json   : 账号名、加盐 scrypt 密码哈希、昵称、头像
 * - replays.json : 按 userId 持久化的云端牌谱（每账号最近 20 场）
 * - auth_secret  : 自动生成的 32 字节 HMAC 密钥（重启不失效）
 * ========================================================================= */

const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');

const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 天有效期
const MAX_REPLAYS_PER_USER = 20;
const USERNAME_RE = /^[\u4e00-\u9fa5a-zA-Z0-9_]{2,20}$/;
const PRESET_AVATAR_RE = /^\.\/img\/avatars\/av[1-6]\.svg$/;
const AVATAR_URL_RE = /^\/api\/avatar\/[a-f0-9]{16,64}$/;

function sanitizeName(raw) {
  const s = String(raw || '').replace(/[\r\n\t]+/g, ' ').trim();
  return (s || '雀士').slice(0, 12);
}

function sanitizeAvatar(raw) {
  const s = String(raw || '').trim();
  if (PRESET_AVATAR_RE.test(s) || AVATAR_URL_RE.test(s)) return s;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= 240000) return s;
  return './img/avatars/av1.svg';
}

function atomicWriteJson(filePath, obj) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
  fs.renameSync(tmp, filePath);
}

function loadOrCreateSecret(secretFile) {
  if (process.env.AUTH_SECRET && process.env.AUTH_SECRET.length >= 16) {
    return process.env.AUTH_SECRET;
  }
  try {
    if (fs.existsSync(secretFile)) {
      const s = fs.readFileSync(secretFile, 'utf8').trim();
      if (s.length >= 32) return s;
    }
  } catch (_) {}
  const fresh = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, fresh, { encoding: 'utf8', mode: 0o600 });
  } catch (_) {}
  return fresh;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch (_) {
    return false;
  }
}

function toPublicUser(u) {
  return {
    userId: u.userId,
    username: u.username,
    name: u.name,
    avatar: u.avatar,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt
  };
}

function createAccountStore(dataDir) {
  const usersFile = path.join(dataDir, 'users.json');
  const replaysFile = path.join(dataDir, 'replays.json');
  const secretFile = path.join(dataDir, 'auth_secret');
  const secret = loadOrCreateSecret(secretFile);

  /** @type {Map<string, object>} userId -> user */
  const byId = new Map();
  /** @type {Map<string, string>} usernameLower -> userId */
  const byUsername = new Map();
  /** @type {Map<string, Array<object>>} userId -> matches[] */
  const replaysByUser = new Map();

  function load() {
    try {
      if (fs.existsSync(usersFile)) {
        const raw = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
        const list = Array.isArray(raw && raw.users) ? raw.users : [];
        for (const u of list) {
          if (!u || !u.userId || !u.username || !u.passwordHash) continue;
          byId.set(u.userId, u);
          byUsername.set(String(u.username).toLowerCase(), u.userId);
        }
      }
    } catch (_) {}
    try {
      if (fs.existsSync(replaysFile)) {
        const raw = JSON.parse(fs.readFileSync(replaysFile, 'utf8'));
        const mapObj = raw && raw.replays && typeof raw.replays === 'object' ? raw.replays : {};
        for (const [uid, arr] of Object.entries(mapObj)) {
          if (Array.isArray(arr)) replaysByUser.set(uid, arr.slice(0, MAX_REPLAYS_PER_USER));
        }
      }
    } catch (_) {}
  }

  function persistUsers() {
    try {
      atomicWriteJson(usersFile, {
        version: 'yihuang-users-v1',
        updatedAt: Date.now(),
        users: Array.from(byId.values())
      });
    } catch (_) {}
  }

  function persistReplays() {
    try {
      const obj = {};
      for (const [uid, arr] of replaysByUser.entries()) {
        obj[uid] = arr;
      }
      atomicWriteJson(replaysFile, {
        version: 'yihuang-replays-v1',
        updatedAt: Date.now(),
        replays: obj
      });
    } catch (_) {}
  }

  function signToken(userId) {
    const payload = Buffer.from(JSON.stringify({
      uid: userId,
      exp: Date.now() + TOKEN_TTL_MS
    }), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  function verifyToken(token) {
    const raw = String(token || '').trim();
    if (!raw || !raw.includes('.')) return null;
    const dot = raw.indexOf('.');
    const payload = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (!payload || !sig) return null;
    try {
      const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!data || !data.uid || Number(data.exp) < Date.now()) return null;
      const user = byId.get(data.uid);
      return user ? toPublicUser(user) : null;
    } catch (_) {
      return null;
    }
  }

  function register({ username, password, name, avatar } = {}) {
    const uname = String(username || '').trim();
    const pwd = String(password || '');
    if (!USERNAME_RE.test(uname)) {
      return { ok: false, status: 400, error: '账号名需为 2~20 位中文、字母、数字或下划线' };
    }
    if (pwd.length < 6 || pwd.length > 64) {
      return { ok: false, status: 400, error: '密码长度需为 6~64 位' };
    }
    const key = uname.toLowerCase();
    if (byUsername.has(key)) {
      return { ok: false, status: 409, error: '该账号名已被注册' };
    }
    const now = Date.now();
    const userId = `u_${crypto.randomBytes(8).toString('hex')}`;
    const user = {
      userId,
      username: uname,
      passwordHash: hashPassword(pwd),
      name: sanitizeName(name || uname),
      avatar: sanitizeAvatar(avatar),
      createdAt: now,
      updatedAt: now
    };
    byId.set(userId, user);
    byUsername.set(key, userId);
    persistUsers();
    return { ok: true, token: signToken(userId), user: toPublicUser(user) };
  }

  function login({ username, password } = {}) {
    const uname = String(username || '').trim();
    const pwd = String(password || '');
    if (!uname || !pwd) {
      return { ok: false, status: 400, error: '请输入账号名和密码' };
    }
    const userId = byUsername.get(uname.toLowerCase());
    const user = userId ? byId.get(userId) : null;
    if (!user || !verifyPassword(pwd, user.passwordHash)) {
      return { ok: false, status: 401, error: '账号名或密码错误' };
    }
    return { ok: true, token: signToken(user.userId), user: toPublicUser(user) };
  }

  function updateProfile(userId, { name, avatar } = {}) {
    const user = byId.get(userId);
    if (!user) return null;
    if (name !== undefined) user.name = sanitizeName(name);
    if (avatar !== undefined) user.avatar = sanitizeAvatar(avatar);
    user.updatedAt = Date.now();
    persistUsers();
    return toPublicUser(user);
  }

  function changePassword(userId, { oldPassword, newPassword } = {}) {
    const user = byId.get(userId);
    if (!user) return { ok: false, status: 404, error: '账号不存在' };
    const oldPwd = String(oldPassword || '');
    const newPwd = String(newPassword || '');
    if (!oldPwd || !verifyPassword(oldPwd, user.passwordHash)) {
      return { ok: false, status: 400, error: '原密码不正确' };
    }
    if (newPwd.length < 6 || newPwd.length > 64) {
      return { ok: false, status: 400, error: '新密码长度需为 6~64 位' };
    }
    if (oldPwd === newPwd) {
      return { ok: false, status: 400, error: '新密码不能与原密码相同' };
    }
    user.passwordHash = hashPassword(newPwd);
    user.updatedAt = Date.now();
    persistUsers();
    return { ok: true, token: signToken(userId), user: toPublicUser(user) };
  }

  function getUserById(userId) {
    const u = byId.get(userId);
    return u ? toPublicUser(u) : null;
  }

  function listUserReplays(userId) {
    const arr = replaysByUser.get(userId);
    return Array.isArray(arr) ? arr : [];
  }

  function saveUserReplay(userId, match) {
    if (!byId.has(userId) || !match || typeof match !== 'object') return false;
    const mid = String(match.id || '').trim().slice(0, 120);
    if (!mid || !Array.isArray(match.rounds) || !match.rounds.length) return false;
    const stored = listUserReplays(userId);
    const existing = stored.filter(m => m && m.id !== mid);
    const prior = stored.find(m => m?.id === mid);
    const rounds = new Map();
    for (const r of [...(prior?.rounds || []), ...match.rounds]) {
      if (r && (r.id || r.roundNumber != null)) rounds.set(r.id ?? r.roundNumber, r);
    }
    if (!rounds.size) return false;
    existing.unshift({
      version: match.version || 'yihuang-match-replay-v2',
      id: mid,
      timestamp: Number(match.timestamp) || Date.now(),
      names: Array.isArray(match.names) ? match.names.slice(0, 4) : ['东家', '南家', '西家', '北家'],
      rounds: [...rounds.values()].sort((a,b) => a.roundNumber - b.roundNumber).slice(-64)
    });
    replaysByUser.set(userId, existing.slice(0, MAX_REPLAYS_PER_USER));
    persistReplays();
    return true;
  }

  function countUsers() {
    return byId.size;
  }

  load();
  return {
    register,
    login,
    verifyToken,
    updateProfile,
    changePassword,
    getUserById,
    listUserReplays,
    saveUserReplay,
    countUsers
  };
}

module.exports = { createAccountStore };
