'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const crypto = require('node:crypto');
const { server, rooms, buildVoiceIceServers } = require('../server');

function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('ICE 配置：默认 STUN、可配 STUN/TURN、短期 HMAC 凭证且不泄露密钥', () => {
  withEnv({
    STUN_URLS: undefined, TURN_URLS: undefined, TURN_SECRET: undefined,
    TURN_STATIC_AUTH_SECRET: undefined, TURN_TTL_SECONDS: undefined
  }, () => {
    const ice = buildVoiceIceServers('user-1');
    assert.equal(ice.turnEnabled, false);
    assert.equal(ice.ttlSeconds, 3600);
    assert.deepEqual(ice.servers, [{ urls: ['stun:stun.miwifi.com:3478', 'stun:stun.qq.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }]);
  });

  withEnv({
    STUN_URLS: 'stun:stun.example.com:3478, stun:stun2.example.com:3478',
    TURN_URLS: 'turn:turn.example.com:3478?transport=udp, turns:turn.example.com:5349?transport=tcp',
    TURN_SECRET: 'very-secret-value',
    TURN_STATIC_AUTH_SECRET: '',
    TURN_TTL_SECONDS: '1800'
  }, () => {
    const ice = buildVoiceIceServers('weird id!@#*');
    assert.equal(ice.turnEnabled, true);
    assert.equal(ice.ttlSeconds, 1800);
    assert.equal(ice.servers.length, 2);
    assert.deepEqual(ice.servers[0].urls, ['stun:stun.example.com:3478', 'stun:stun2.example.com:3478']);
    const turn = ice.servers[1];
    assert.deepEqual(turn.urls, [
      'turn:turn.example.com:3478?transport=udp',
      'turns:turn.example.com:5349?transport=tcp'
    ]);
    const username = turn.username;
    assert.match(username, /^\d{10}:weirdid$/);
    const expire = Number(username.split(':')[0]);
    assert.ok(expire >= Math.floor(Date.now() / 1000) + 1790 && expire <= Math.floor(Date.now() / 1000) + 1810);
    const expected = crypto.createHmac('sha1', 'very-secret-value').update(username).digest('base64');
    assert.equal(turn.credential, expected);
    assert.ok(!JSON.stringify(ice).includes('very-secret-value'));
  });

  withEnv({
    STUN_URLS: '', TURN_URLS: 'turn:turn.example.com:3478', TURN_SECRET: '', TURN_TTL_SECONDS: '5'
  }, () => {
    const noTurn = buildVoiceIceServers('c1');
    assert.equal(noTurn.turnEnabled, false);
    assert.equal(noTurn.servers.length, 0, 'STUN_URLS 显式置空且缺少 TURN 密钥时不回退公网 STUN');
    assert.equal(noTurn.ttlSeconds, 60);
  });

  withEnv({
    STUN_URLS: undefined, TURN_URLS: 'turn:turn.example.com:3478',
    TURN_SECRET: undefined, TURN_STATIC_AUTH_SECRET: 'legacy-secret', TURN_TTL_SECONDS: '999999'
  }, () => {
    const legacy = buildVoiceIceServers('c2');
    assert.equal(legacy.ttlSeconds, 86400);
    assert.equal(legacy.turnEnabled, true);
    assert.ok(legacy.servers[1].username.startsWith(String(Math.floor(Date.now() / 1000) + 86400)));
    assert.ok(!JSON.stringify(legacy).includes('legacy-secret'));
  });
});

test('HTTP 房间语音：无麦可交换信令、recvOn 广播、成员/目标/格式校验与限流', { timeout: 20000 }, async t => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const roomBase = base + 'room/';
  const users = [0, 1].map(i => ({ name: '玩家' + i, clientId: 'voice-user-' + i }));
  const streams = [];
  let roomId;
  const savedEnv = {
    STUN_URLS: process.env.STUN_URLS, TURN_URLS: process.env.TURN_URLS,
    TURN_SECRET: process.env.TURN_SECRET, TURN_TTL_SECONDS: process.env.TURN_TTL_SECONDS
  };
  process.env.STUN_URLS = 'stun:stun.test:3478';
  process.env.TURN_URLS = 'turn:turn.test:3478?transport=udp';
  process.env.TURN_SECRET = 'server-side-secret';
  process.env.TURN_TTL_SECONDS = '900';
  t.after(() => {
    for (const s of streams) s.abort();
    for (const room of rooms.values()) clearTimeout(room.timer);
    rooms.clear();
    server.closeAllConnections();
    server.close();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function post(i, path, opts = {}, status = 200) {
    const res = await fetch(roomBase + path, {
      method: 'POST', body: JSON.stringify({ ...users[i], roomId, ...opts }),
      headers: { 'content-type': 'application/json' }, signal: t.signal
    });
    const data = await res.json();
    assert.equal(res.status, status, path + ' ' + JSON.stringify(data));
    return data;
  }
  async function open(i) {
    const ctrl = new AbortController();
    const query = new URLSearchParams({
      roomId, clientId: users[i].clientId, sessionId: users[i].sessionId
    });
    const res = await fetch(base + 'room/stream?' + query, { signal: ctrl.signal });
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    async function next(type, match = () => true, timeoutMs = 4000) {
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('SSE timeout: ' + type)), timeoutMs);
        });
        return await Promise.race([timeout, (async () => {
          while (true) {
            while (!buf.includes('\n\n')) {
              const chunk = await reader.read();
              assert.ok(!chunk.done, 'SSE closed');
              buf += chunk.value;
            }
            const end = buf.indexOf('\n\n');
            const [event, data] = buf.slice(0, end).split('\n');
            buf = buf.slice(end + 2);
            if (event !== 'event: ' + type) continue;
            const msg = JSON.parse(data.slice(6));
            if (match(msg)) return msg;
          }
        })()]);
      } finally {
        clearTimeout(timer);
      }
    }
    const s = { next, abort: () => ctrl.abort() };
    streams.push(s);
    await s.next('room', msg => msg.seats[i] && msg.seats[i].connected);
    return s;
  }

  const created = await post(0, 'create', { createId: 'voice-ice-config' });
  roomId = created.roomId;
  users[0].sessionId = created.sessionId;
  users[1].sessionId = (await post(1, 'join')).sessionId;
  const clients = [await open(0), await open(1)];
  const room = rooms.get(roomId);

  // ICE 配置接口（两个别名）不泄露密钥
  for (const path of ['voice/ice-config?clientId=abc', 'room/ice-config?clientId=abc']) {
    const res = await fetch(base + path, { signal: t.signal });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes('server-side-secret'), '响应不得包含 TURN 密钥');
    const data = JSON.parse(text);
    assert.equal(data.turnEnabled, true);
    assert.equal(data.ttlSeconds, 900);
    assert.equal(data.iceServers.length, 2);
    assert.ok(data.iceServers[1].username.endsWith(':abc'));
    assert.ok(data.iceServers[1].credential);
  }

  // 初始双方均未开麦，仍允许交换 SDP / candidate（不要求双方 micOn）
  assert.equal(!!room.seats[0].micOn, false);
  assert.equal(!!room.seats[1].micOn, false);
  const offer = { sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' } };
  await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: offer });
  const gotOffer = await clients[1].next('voice_signal', m => m.signal?.sdp?.type === 'offer');
  assert.equal(gotOffer.fromClientId, users[0].clientId);
  assert.equal(gotOffer.fromSeat, 0);
  assert.deepEqual(gotOffer.signal, offer);
  const candidate = {
    candidate: {
      candidate: 'candidate:1 1 udp 2122260223 192.168.1.2 50000 typ host',
      sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'abcd'
    }
  };
  await post(1, 'voice-signal', { targetClientId: users[0].clientId, signal: candidate });
  const gotCandidate = await clients[0].next('voice_signal', m => !!m.signal?.candidate);
  assert.equal(gotCandidate.fromClientId, users[1].clientId);
  assert.deepEqual(gotCandidate.signal, candidate);

  // recvOn 独立上报与 revision 单调；旧 revision 被忽略
  const v1 = await post(0, 'voice-state', { micOn: false, recvOn: false, revision: 1 });
  assert.deepEqual(v1, { ok: true, micOn: false, recvOn: false });
  const ev1 = await clients[1].next('voice_state', m => m.clientId === users[0].clientId);
  assert.equal(ev1.recvOn, false);
  assert.equal(ev1.micOn, false);
  assert.equal(ev1.revision, 1);
  const stale = await post(0, 'voice-state', { micOn: true, recvOn: true, revision: 1 });
  assert.deepEqual(stale, { ok: true, micOn: false, recvOn: false });
  const v2 = await post(0, 'voice-state', { micOn: true, recvOn: false, revision: 2 });
  assert.deepEqual(v2, { ok: true, micOn: true, recvOn: false });
  const ev2 = await clients[1].next('voice_state', m => m.clientId === users[0].clientId && m.revision === 2);
  assert.equal(ev2.micOn, true);
  assert.equal(ev2.recvOn, false);
  // 另一名玩家仍可开麦并发送信令，即使目标 recvOn=false / 自己 micOn=true
  await post(1, 'voice-state', { micOn: false, recvOn: true, revision: 1 });
  await clients[0].next('voice_state', m => m.clientId === users[1].clientId);

  // 身份与目标校验
  await post(0, 'voice-signal', { targetClientId: users[0].clientId, signal: offer }, 400);
  await post(0, 'voice-signal', { targetClientId: 'not-in-room', signal: offer }, 403);
  await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: {} }, 400);
  await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: { sdp: { type: 'oops', sdp: 'v=0' } } }, 400);
  await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: { restart: 'yes' } }, 400);
  await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: { unknown: true } }, 400);
  await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: { sdp: { type: 'offer', sdp: 'x'.repeat(60001) } } }, 400);
  await post(0, 'voice-signal', {
    targetClientId: users[1].clientId, signal: { candidate: { candidate: 'c'.repeat(4097) } }
  }, 400);
  await post(0, 'voice-signal', {
    targetClientId: users[1].clientId, signal: { candidate: { candidate: 'ok', sdpMLineIndex: -1 } }
  }, 400);
  // 错误 sessionId
  await post(0, 'voice-signal', { sessionId: 'wrong', targetClientId: users[1].clientId, signal: offer }, 403);
  // 非房间成员无法上报状态
  const outsider = await fetch(roomBase + 'voice-state', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ roomId, clientId: 'outsider', sessionId: 'x', micOn: true, revision: 1 }),
    signal: t.signal
  });
  assert.equal(outsider.status, 403);

  // 目标断线时返回 409
  clients[1].abort();
  for (let i = 0; i < 50 && room.seats[1].connected; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(room.seats[1].connected, false);
  await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: offer }, 409);

  // 重连目标后可继续信令，然后验证频率限制
  {
    const ctrl = new AbortController();
    const query = new URLSearchParams({ roomId, clientId: users[1].clientId, sessionId: users[1].sessionId });
    const res = await fetch(base + 'room/stream?' + query, { signal: ctrl.signal });
    streams.push({ abort: () => ctrl.abort() });
    // 让服务端完成 markOnline，无需消费全部事件
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    await reader.read();
  }
  for (let i = 0; i < 50 && !room.seats[1].connected; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(room.seats[1].connected, true);
  const lastOk = await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: { restart: true } });
  assert.equal(lastOk.ok, true);
  let limited = false;
  for (let i = 0; i < 310; i++) {
    const res = await fetch(roomBase + 'voice-signal', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...users[0], roomId, targetClientId: users[1].clientId, signal: { restart: true }
      }), signal: t.signal
    });
    if (res.status === 429) {
      limited = true;
      break;
    }
    assert.equal(res.status, 200, await res.text());
  }
  assert.ok(limited, '超过 5 秒 300 条信令后应触发限流');
});
