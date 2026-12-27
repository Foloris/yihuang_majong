'use strict';

// 所有计时与托管仅适用于联机房间。牌型、选牌和结算仍走原有 Game 接口。
const TURN_MS = 20_000;
const GRACE_MS = 30_000;
const AI_NAMES = ['AI·东', 'AI·南', 'AI·西', 'AI·北'];

function isPlaying(room) {
  return !!room.game && room.game.phase !== 'ROUND_END';
}

function canStart(room) {
  return room.status === 'WAITING' && room.seats.some(Boolean) &&
    room.seats.every(s => !s || (s.connected && (s.clientId === room.hostClientId || s.ready)));
}

function updateController(room, i) {
  if (!room.game) return;
  const p = room.game.players[i];
  const seat = room.seats[i];
  p.name = seat ? seat.name : AI_NAMES[i];
  p.isHuman = !!seat && !seat.auto;
}

function removeSeat(room, i) {
  const seat = room.seats[i];
  if (!seat) return;
  if (room.game) room.returnSeats.set(seat.clientId, i);
  room.seats[i] = null;
  room.nextRoundReady.delete(i);
  room.lastInteractAt?.delete(seat.clientId);
  updateController(room, i);
  if (room.hostClientId === seat.clientId) {
    const next = room.seats.find(s => s?.connected) || room.seats.find(Boolean);
    room.hostClientId = next?.clientId ?? null;
  }
}

function markOffline(room, i) {
  const seat = room.seats[i];
  if (!seat) return;
  seat.connected = false;
  seat.offlineSince ??= Date.now();
  seat.ready = false;
  seat.micOn = false;
  room.nextRoundReady.delete(i);
}

function markOnline(room, i) {
  const seat = room.seats[i];
  if (!seat.connected) {
    seat.auto = false;
    seat.offlineSince = null;
    seat.connected = true;
    updateController(room, i);
  }
}

// 每一轮操作只设置一次截止时间。其他玩家响应、资料更新、重连均不重置时钟。
function syncDecision(room, now) {
  const g = room.game;
  const key = g && [g.roundNumber, g.phase, g.currentSeat, g.totalDiscards,
    g.liveWall.length, g.pendingCall?.kind].join('/');
  if (key !== room.decisionKey) {
    room.decisionKey = key;
    room.decisionId = (room.decisionId || 0) + 1;
    room.deadline = isPlaying(room) ? now + TURN_MS : null;
    room.aiDue = null;
  }
}

function updateMembership(room, now) {
  const playing = isPlaying(room);
  room.seats.forEach((seat, i) => {
    if (!seat) return;
    if (!playing) seat.auto = false;
    if (!seat.connected) {
      const idle = now - seat.offlineSince;
      if (!playing && idle >= GRACE_MS) return removeSeat(room, i);
      if (playing && idle >= TURN_MS) seat.auto = true;
    }
    updateController(room, i);
  });
  const g = room.game;
  if (g?.phase === 'ROUND_END' && room.seats.some(Boolean) &&
      room.seats.every((s, i) => !s || (s.connected && room.nextRoundReady.has(i)))) {
    room.nextRoundReady.clear();
    room.lastSplashEvent = null;
    g.nextRound();
  }
}

function needsAI(g) {
  if (g.phase === 'TURN') return !g.players[g.currentSeat].isHuman;
  return g.phase === 'CALL_WAIT' && g.pendingCall.waiters.some(w =>
    !g.players[w.seat].isHuman && !g.pendingCall.responses[w.seat]);
}

function timeoutHumans(g) {
  if (g.phase === 'TURN') {
    const p = g.players[g.currentSeat];
    if (p.isHuman) g.discardTile(p.seat, p.hand.at(-1).uid);
  } else if (g.phase === 'CALL_WAIT') {
    const pc = g.pendingCall;
    for (const w of pc.waiters) {
      if (g.pendingCall !== pc) break;
      if (g.players[w.seat].isHuman && !pc.responses[w.seat]) {
        g.submitCallResponse(w.seat, { type: 'skip' });
      }
    }
  }
}

function stepAutoOrAI(room) {
  const g = room.game;
  if (!g) return false;
  if (g.phase === 'CALL_WAIT' && g.pendingCall) {
    const waiters = g.pendingCall.waiters.slice();
    for (const w of waiters) {
      if (g.phase !== 'CALL_WAIT' || !g.pendingCall) break;
      if (g.pendingCall.responses[w.seat]) continue;
      if (g.players[w.seat].isHuman) continue;
      const seat = room.seats[w.seat];
      if (seat && seat.auto) {
        // 真人托管（手动或断线）：严格自动跳过，不代碰杠荣和，确保对局公平
        g.submitCallResponse(w.seat, { type: 'skip' });
      } else {
        // 空位电脑玩家：正常由 AI 决策
        const act = g.decideCallAction(w.seat, w);
        g.submitCallResponse(w.seat, act);
      }
    }
    return true;
  }
  if (g.phase === 'TURN') {
    const s = g.currentSeat;
    const p = g.players[s];
    if (p.isHuman) return false;
    const seat = room.seats[s];
    if (seat && seat.auto) {
      // 真人托管（手动或断线）：严格自动摸切末张牌，不使用 AI 代打
      const lastTile = p.hand[p.hand.length - 1];
      return lastTile ? g.discardTile(s, lastTile.uid) : false;
    }
    return g.stepAI();
  }
  return false;
}

// 每个房间最多一个游戏计时器，唤醒时重新读取当前座位，避免重连后旧 AI 继续出牌。
function createReconciler(rooms, broadcast) {
  function sync(room) {
    if (rooms.get(room.roomId) !== room) return;
    clearTimeout(room.timer);
    const now = Date.now();
    syncDecision(room, now);
    const g = room.game;
    if (room.deadline != null && room.deadline <= now) {
      timeoutHumans(g);
      room.deadline = null;
    }
    updateMembership(room, now);
    syncDecision(room, now);
    if (isPlaying(room) && room.aiDue != null && room.aiDue <= now && needsAI(g)) {
      room.aiDue = null;
      stepAutoOrAI(room);
      updateMembership(room, now);
      syncDecision(room, now);
    }
    if (!room.seats.some(Boolean)) {
      rooms.delete(room.roomId);
      return;
    }
    const due = [];
    for (const s of room.seats) {
      if (!s || s.connected) continue;
      if (!isPlaying(room)) due.push(s.offlineSince + GRACE_MS);
      else if (!s.auto) due.push(s.offlineSince + TURN_MS);
    }
    if (isPlaying(room)) {
      if (needsAI(g)) {
        room.aiDue ??= now + (g.phase === 'TURN' ? 1400 : 610);
        due.push(room.aiDue);
      } else room.aiDue = null;
      // 一次响应的其他人已超时，最后一名托管玩家此时接回仍须有时限。
      if (room.deadline == null && !needsAI(g)) room.deadline = now + TURN_MS;
      if (room.deadline != null) due.push(room.deadline);
    }
    if (due.length) room.timer = setTimeout(() => sync(room), Math.max(0, Math.min(...due) - now));
    broadcast(room);
  }
  return sync;
}

function act(room, i, body) {
  const g = room.game;
  if (!g || body.decisionId !== room.decisionId) return false;
  if (room.deadline != null && Date.now() >= room.deadline) return false;
  if (body.type === 'next_round') {
    if (g.phase !== 'ROUND_END') return false;
    if (body.ready === false) room.nextRoundReady.delete(i);
    else room.nextRoundReady.add(i);
    return true;
  }
  if (!isPlaying(room)) return false;
  if (body.type === 'auto') {
    room.seats[i].auto = !!body.enabled;
    updateController(room, i);
    return true;
  }
  if (!g.players[i].isHuman) return false;
  switch (body.type) {
    case 'discard': return g.discardTile(i, body.tileUid);
    case 'tsumo': return g.declareTsumo(i);
    case 'ankan': return g.declareAnkan(i, body.tileId);
    case 'kakan': return g.declareKakan(i, body.tileId);
    case 'call': {
      const opt = g.getCallOptionsForSeat(i);
      if (!opt || g.pendingCall.responses[i]) return false;
      const allowed = { ron: opt.canRon, pon: opt.canPon, kan: opt.canDaiminkan, skip: true };
      return allowed[body.callType] === true && g.submitCallResponse(i, { type: body.callType });
    }
    default: return false;
  }
}

module.exports = { AI_NAMES, canStart, markOnline, markOffline, removeSeat, createReconciler, act };
