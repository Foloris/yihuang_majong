'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Game } = require('../js/yihuang');
const { server, rooms, syncRoom } = require('../server');
const { createReconciler, markOnline, markOffline, removeSeat, act, canStart, isMatchFinished } = require('../room');

function fixture(t, waiting = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 123456 });
  const room = {
    roomId: 'test', hostClientId: 'p0', status: waiting ? 'WAITING' : 'PLAYING',
    seats: [0, 1, 2, 3].map(i => ({ clientId: 'p' + i, name: '玩家' + i, ready: true, connected: true })),
    game: waiting ? null : new Game({ humanSeats: [0, 1, 2, 3] }),
    nextRoundReady: new Set(), returnSeats: new Map()
  };
  const registry = new Map([[room.roomId, room]]);
  const sync = createReconciler(registry, () => {});
  const run = () => sync(room);
  const send = (i, type, args = {}) => {
    const ok = act(room, i, { type, decisionId: room.decisionId, ...args });
    if (ok) run();
    return ok;
  };
  const offline = i => { markOffline(room, i); run(); };
  const online = i => { markOnline(room, i); run(); };
  run();
  return { room, g: room.game, registry, run, send, offline, online, tick: ms => t.mock.timers.tick(ms) };
}

test('等待室离线立即取消准备，重连需重新准备，30 秒转移房主并清理空房', t => {
  const { room, offline, online, registry, tick } = fixture(t, true);
  assert.ok(canStart(room));
  offline(1);
  assert.ok(!canStart(room));
  online(1);
  assert.ok(!canStart(room));
  room.seats[1].ready = true;
  offline(0);
  tick(29999);
  assert.equal(room.hostClientId, 'p0');
  tick(1);
  assert.equal(room.hostClientId, 'p1');
  // 2-4 个已占座位（无论真人或 AI）即可开局
  assert.ok(canStart(room));
  [1, 2, 3].forEach(offline);
  tick(30000);
  assert.equal(registry.size, 0);
});

test('手动添加 AI、2-4 座开局与局数上限判定', t => {
  const { room } = fixture(t, true);
  room.seats[1] = null;
  room.seats[2] = null;
  room.seats[3] = null;
  assert.equal(canStart(room), false); // 仅 1 座不可开局
  room.seats[1] = { clientId: 'ai-seat-1', isAI: true, name: 'AI·南', ready: true, connected: true };
  assert.equal(canStart(room), true); // 2 座（1 真人 + 1 AI）可开局
  room.seats[2] = { clientId: 'ai-seat-2', isAI: true, name: 'AI·西', ready: true, connected: true };
  assert.equal(canStart(room), true); // 3 座可开局
  room.seats[3] = { clientId: 'ai-seat-3', isAI: true, name: 'AI·北', ready: true, connected: true };
  assert.equal(canStart(room), true); // 4 座可开局

  room.status = 'PLAYING';
  room.maxRounds = 4;
  room.game = new Game({ humanSeats: [0] });
  room.game.phase = 'ROUND_END';
  room.game.roundHistory = [1, 2, 3];
  assert.equal(isMatchFinished(room), false);
  room.game.roundHistory = [1, 2, 3, 4];
  assert.equal(isMatchFinished(room), true);
  room.maxRounds = 0;
  assert.equal(isMatchFinished(room), false);
});

test('每巡先用五秒，仅扣本人超时部分，换局重置', t => {
  const {room, g, run, send, tick} = fixture(t);
  const i = g.currentSeat;
  tick(8200);
  assert.ok(send(i, 'discard', {tileUid:g.players[i].hand.at(-1).uid}));
  assert.equal(room.banks[i],116800);
  assert.equal(room.banks[(i+1)%4],120000);
  g.phase = 'TURN';
  g.currentSeat = i;
  g.pendingCall = null;
  run();
  assert.equal(room.deadline - Date.now(),121800);
  tick(4000);
  g.finishDraw();
  run();
  assert.equal(room.banks[i],116800);
  g.nextRound();
  run();
  assert.deepEqual(room.banks,Array(4).fill(120000));
});

test('125 秒超时打出末张牌，重连与无关更新不延长时限，旧操作失效', t => {
  const { room, g, offline, online, tick, send, run } = fixture(t);
  const i = g.currentSeat;
  const tileUid = g.players[i].hand.at(-1).uid;
  const decisionId = room.decisionId;
  tick(10000);
  offline(i);
  tick(9000);
  online(i);
  run();
  tick(105999);
  assert.equal(g.totalDiscards, 0);
  tick(1);
  assert.equal(g.totalDiscards, 1);
  assert.equal(g.lastDiscardInfo.tile.uid, tileUid);
  assert.ok(!send(i, 'discard', { decisionId, tileUid }));
});

test('碰胡响应有独立时限，不能重复响应，未响应者自动过，保留其他人的胡牌', t => {
  const { room, g, send, run, tick } = fixture(t);
  let uid = 0;
  const tiles = ids => ids.map(id => ({ id, uid: uid++ }));
  g.currentSeat = 0;
  g.firstTurnOpen = false;
  g.players[0].hand = tiles([1,2,4,6,7,10,11,12,15,16,19,21,22,27]);
  g.players[1].hand = tiles([0,1,2,4,5,6,12,13,14,24,25,26,27]);
  g.players[2].hand = tiles([0,1,2,4,5,6,12,13,14,24,25,26,27]);
  g.players[3].hand = tiles([0,0,4,5,7,8,9,11,13,14,18,19,30]);
  run();
  assert.ok(send(0, 'discard', { tileUid: 13 }));
  assert.equal(g.phase, 'CALL_WAIT');
  const deadline = room.deadline;
  tick(11000);
  assert.ok(!send(1, 'call', { callType: 'pon' }));
  assert.ok(send(1, 'call', { callType: 'ron' }));
  assert.ok(!send(1, 'call', { callType: 'skip' }));
  assert.equal(room.deadline, deadline);
  tick(9000);
  assert.equal(g.phase, 'ROUND_END');
  assert.equal(g.players[2].tempFuriten, true);
  assert.deepEqual(g.players.map(p => p.score), [-2, 2, 0, 0]);
});

test('断线托管与手动托管均可接回，旧定时器不得代打', t => {
  const { room, g, offline, online, send, tick, run } = fixture(t);
  const i = g.currentSeat;
  assert.ok(send(i, 'auto', { enabled: true }));
  assert.ok(!send(i, 'discard', { tileUid: g.players[i].hand[0].uid }));
  tick(500);
  assert.ok(send(i, 'auto', { enabled: false }));
  tick(500);
  assert.equal(g.totalDiscards, 0);
  offline(i);
  tick(20000);
  assert.equal(g.players[i].isHuman, false);
  const score = g.players[i].score;
  const hand = g.players[i].hand.slice();
  online(i);
  assert.equal(g.players[i].isHuman, true);
  assert.deepEqual(g.players[i].hand, hand);
  assert.equal(g.players[i].score, score);
  send(i, 'auto', { enabled: true });
  g.finishDraw();
  run();
  assert.equal(room.seats[i].auto, false);
  assert.equal(g.players[i].isHuman, true);
});

test('结算支持取消准备，离线清除准备，保留期满后剩余真人续局并保留积分', t => {
  const { room, g, offline, tick, send, run } = fixture(t);
  g.applyInstantDelta([-3, 1, 1, 1], null);
  g.finishDraw();
  run();
  for (const i of [0, 1, 2]) assert.ok(send(i, 'next_round'));
  assert.ok(send(1, 'next_round', { ready: false }));
  offline(0);
  assert.deepEqual([...room.nextRoundReady], [2]);
  for (const i of [1, 3]) assert.ok(send(i, 'next_round'));
  tick(29999);
  assert.equal(g.phase, 'ROUND_END');
  tick(1);
  assert.equal(room.hostClientId, 'p1');
  assert.equal(g.roundNumber, 1);
  assert.equal(g.players[0].isHuman, false);
  assert.equal(g.players[0].name, 'AI·东');
  assert.deepEqual(g.players.map(p => p.score), [-3, 1, 1, 1]);
  assert.equal(room.nextRoundReady.size, 0);
});

test('真人托管严格执行自动摸切且不鸣牌/不代胡，空位电脑仍使用 AI 决策', t => {
  const { room, g, send, tick, run } = fixture(t);
  let uid = 0;
  const tiles = ids => ids.map(id => ({ id, uid: uid++ }));
  // 1. 自己回合托管：即便已自摸和牌形，仍严格摸切末张（不代自摸、不代手切）
  g.currentSeat = 0;
  g.firstTurnOpen = false;
  g.players[0].hand = tiles([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 27, 27]);
  const drawnUid = g.players[0].hand.at(-1).uid;
  run();
  assert.ok(send(0, 'auto', { enabled: true }));
  tick(1400);
  assert.equal(g.phase !== 'ROUND_END', true);
  assert.equal(g.lastDiscardInfo.seat, 0);
  assert.equal(g.lastDiscardInfo.tile.uid, drawnUid);

  // 2. 响应阶段托管：即便可荣和/可碰，仍严格跳过；而空位电脑玩家会正常荣和
  g.phase = 'TURN';
  g.pendingCall = null;
  g.currentSeat = 0;
  room.seats[0].auto = false;
  room.seats[1].auto = true;
  removeSeat(room, 2); // 2 号位改为空位电脑 AI
  g.players[0].hand = tiles([1, 2, 4, 6, 7, 10, 11, 12, 15, 16, 19, 21, 22, 28]);
  g.players[1].hand = tiles([0, 1, 2, 4, 5, 6, 12, 13, 14, 24, 25, 26, 28]);
  g.players[2].hand = tiles([0, 1, 2, 4, 5, 6, 12, 13, 14, 24, 25, 26, 28]);
  g.players[3].hand = tiles([0, 0, 4, 5, 7, 8, 9, 11, 13, 14, 18, 19, 30]);
  run();
  assert.ok(send(0, 'discard', { tileUid: g.players[0].hand.at(-1).uid }));
  assert.equal(g.phase, 'CALL_WAIT');
  tick(610);
  assert.equal(g.phase, 'ROUND_END');
  assert.deepEqual(g.lastRoundResult.winners.map(w => w.seat), [2]);
});

test('四人托管连续完成 25 局，零和且无卡局', t => {
  const { g, send, tick } = fixture(t);
  for (let n = 0; n < 25; n++) {
    for (let i = 0; i < 4; i++) assert.ok(send(i, 'auto', { enabled: true }));
    for (let j = 0; j < 400 && g.phase !== 'ROUND_END'; j++) tick(1000);
    assert.equal(g.phase, 'ROUND_END');
    assert.equal(g.players.reduce((sum, p) => sum + p.score, 0), 0);
    for (let i = 0; i < 4; i++) assert.ok(send(i, 'next_round'));
    assert.equal(g.roundNumber, n + 1);
  }
});

test('全员掉线后 AI 完成本局，保留期过后自动释放房间', t => {
  const { registry, g, offline, tick } = fixture(t);
  for (const i of [0, 1, 2, 3]) offline(i);
  for (let j = 0; j < 400 && registry.size; j++) tick(1000);
  assert.equal(g.phase, 'ROUND_END');
  assert.equal(g.players.reduce((sum, p) => sum + p.score, 0), 0);
  assert.equal(registry.size, 0);
});

test('玩家挂机期间连续超时能完成整局，结算后在线玩家仍需主动准备', t => {
  const { room, g, tick } = fixture(t);
  for (let j = 0; j < 400 && g.phase !== 'ROUND_END'; j++) tick(20000);
  assert.equal(g.phase, 'ROUND_END');
  assert.equal(g.players.reduce((sum, p) => sum + p.score, 0), 0);
  tick(120000);
  assert.equal(g.roundNumber, 0);
  assert.equal(room.nextRoundReady.size, 0);
  assert.ok(g.players.every(p => p.isHuman));
});

// 真实 HTTP + SSE，在本机随机端口跑四个客户端，不依赖固定庄家或牌序。
test('建房、准备、重复开局、跨局语音、重连、退房与座位恢复', { timeout: 15000 }, async t => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/room/';
  const users = [0, 1, 2, 3].map(i => ({ name: '玩家' + i, clientId: 'user-' + i }));
  const streams = [];
  let roomId;
  t.after(() => {
    for (const s of streams) s.abort();
    for (const room of rooms.values()) clearTimeout(room.timer);
    rooms.clear();
    server.closeAllConnections();
    server.close();
  });
  async function post(i, path, opts = {}, status = 200) {
    const res = await fetch(base + path, {
      method: 'POST', body: JSON.stringify({ ...users[i], roomId, ...opts }),
      headers: { 'content-type': 'application/json' }, signal: t.signal
    });
    const data = await res.json();
    assert.equal(res.status, status, path + ' ' + JSON.stringify(data));
    return data;
  }
  async function open(i) {
    const ctrl = new AbortController();
    const query = new URLSearchParams({ roomId, clientId: users[i].clientId, sessionId: users[i].sessionId });
    const res = await fetch(base + 'stream?' + query, { signal: ctrl.signal });
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    async function until(type, match = () => true) {
      while (true) {
        while (!buf.includes('\n\n')) {
          const next = await reader.read();
          assert.ok(!next.done, 'SSE 意外关闭');
          buf += next.value;
        }
        const end = buf.indexOf('\n\n');
        const [event, data] = buf.slice(0, end).split('\n');
        buf = buf.slice(end + 2);
        if (event !== 'event: ' + type) continue;
        const msg = JSON.parse(data.slice(6));
        if (match(msg)) return msg;
      }
    }
    const s = { until, abort: () => ctrl.abort() };
    streams.push(s);
    await until('room', msg => msg.seats[i].connected);
    return s;
  }
  const created = await post(0, 'create', { createId: 'test-1' });
  roomId = created.roomId;
  users[0].sessionId = created.sessionId;
  assert.equal((await post(0, 'create', { createId: 'test-1' })).roomId, roomId);
  const room = rooms.get(roomId);
  const clients = [await open(0)];
  for (let i = 1; i <= 3; i++) {
    users[i].sessionId = (await post(i, 'join')).sessionId;
    clients.push(await open(i));
  }
  await post(1, 'start', {}, 403);
  await post(0, 'start', {}, 409);
  for (let i = 1; i < 4; i++) await post(i, 'ready', { ready: true });
  await post(2, 'ready', { ready: false });
  await post(0, 'start', {}, 409);
  await post(2, 'ready', { ready: true });
  clients[1].abort();
  await clients[0].until('room', m => m.seats[1] && !m.seats[1].connected && m.seats[3]?.ready);
  await post(0, 'start', {}, 409);
  clients[1] = await open(1);
  await post(0, 'start', {}, 409);
  await post(1, 'ready', { ready: true });
  await post(0, 'chat', { text: '测试' });
  assert.equal((await clients[1].until('chat')).text, '测试');
  await post(1, 'emote', { emoteId: 'laugh' });
  assert.equal((await clients[0].until('emote')).emoteId, 'laugh');
  await post(1, 'interact', { targetSeat: 0, propId: 'flower' });
  assert.equal((await clients[0].until('interact')).targetSeat, 0);
  for (const i of [0, 1]) await post(i, 'voice-state', { micOn: true, revision: 1 });
  await post(0, 'voice-signal', { targetClientId: users[1].clientId, signal: { restart: true } });
  assert.equal((await clients[1].until('voice_signal')).fromSeat, 0);
  await post(0, 'start');
  const g = room.game;
  await post(0, 'start', {}, 409);
  assert.equal(room.game, g);
  await post(0, 'leave', {}, 409);
  const action = (i, type, opts = {}) => post(i, 'action', { type, decisionId: room.decisionId, ...opts });
  for (let n = 0; g.phase !== 'ROUND_END'; n++) {
    assert.ok(n < 400);
    const i = g.phase === 'TURN' ? g.currentSeat : g.pendingCall.waiters.find(w => !g.pendingCall.responses[w.seat]).seat;
    const { state } = await clients[i].until('room', m => m.state?.decisionId === room.decisionId);
    assert.equal(state.viewerSeat, i);
    state.players.forEach((p, index) => assert.equal(Array.isArray(p.hand), index === i));
    if (state.phase === 'CALL_WAIT') await action(i, 'call', { callType: state.callOptions.canRon ? 'ron' : 'skip' });
    else if (state.turnActions.canTsumo) await action(i, 'tsumo');
    else await action(i, 'discard', { tileUid: state.players[i].hand.at(-1).uid });
  }
  assert.equal(g.players.reduce((sum, p) => sum + p.score, 0), 0);
  await post(0, 'start', {}, 409);
  const replay = id => fetch(base + 'replay?' + new URLSearchParams({
    roomId, clientId:users[0].clientId, sessionId:users[0].sessionId, replayId:id
  }));
  const first = g.lastRoundReplay.id;
  const res = await replay(first);
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.equal((await res.json()).id,first);
  for (const i of [0, 1, 2]) await action(i, 'next_round');
  await action(2, 'next_round', { ready: false });
  assert.equal(room.nextRoundReady.size, 2);
  await action(2, 'next_round');
  await action(3, 'next_round');
  assert.equal(g.roundNumber, 1);
  assert.ok(room.seats[0].micOn && room.seats[1].micOn);
  g.finishDraw();
  syncRoom(room);
  assert.equal((await replay(first)).status,409);
  assert.equal((await (await replay(g.lastRoundReplay.id)).json()).roundNumber,1);
  await post(0, 'leave');
  assert.equal(room.hostClientId, users[1].clientId);
  assert.equal(g.players[0].name, 'AI·东');
  users[0].sessionId = (await post(0, 'join')).sessionId;
  clients[0] = await open(0);
  assert.equal(g.players[0].isHuman, true);
  assert.equal(g.players[0].name, users[0].name);
  await action(0, 'next_round');
  assert.ok(room.nextRoundReady.has(0));
  const old = users[1].sessionId;
  users[1].sessionId = (await post(1, 'join')).sessionId;
  await clients[1].until('replaced');
  clients[1] = await open(1);
  await post(1, 'leave', { sessionId: old }, 403);
  for (const i of [0, 1, 2, 3]) await post(i, 'leave');
  assert.equal(rooms.size, 0);
});
