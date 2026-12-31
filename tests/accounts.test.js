'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccountStore } = require('../accounts');
const { createLeaderboard } = require('../leaderboard');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yh-auth-test-'));
try {
  // 1. Register + duplicate rejection + login + wrong password
  const store1 = createAccountStore(tmpDir);
  const r1 = store1.register({ username: '宜黄雀神', password: 'password123', name: '雀神小王', avatar: './img/avatars/av2.svg' });
  assert.equal(r1.ok, true);
  assert.ok(r1.token.includes('.'));
  assert.equal(r1.user.name, '雀神小王');

  const dup = store1.register({ username: '宜黄雀神', password: 'password456' });
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 409);

  const badLogin = store1.login({ username: '宜黄雀神', password: 'wrong' });
  assert.equal(badLogin.ok, false);
  assert.equal(badLogin.status, 401);

  const okLogin = store1.login({ username: '宜黄雀神', password: 'password123' });
  assert.equal(okLogin.ok, true);
  assert.equal(okLogin.user.userId, r1.user.userId);

  // 2. Save profile & cloud replay
  store1.updateProfile(r1.user.userId, { name: '宜黄冠军', avatar: './img/avatars/av5.svg' });
  const saved = store1.saveUserReplay(r1.user.userId, { id: 'm_1', names: ['a', 'b', 'c', 'd'], rounds: [{ id: 'r1', steps: [] }] });
  assert.equal(saved, true);

  // 3. Leaderboard guest merge into account userId (strictly 4 distinct humans)
  const lbFile = path.join(tmpDir, 'leaderboard.json');
  const lb1 = createLeaderboard(lbFile);
  assert.equal(lb1.recordMatch({
    matchId: 'match_local_reject',
    mode: 'local',
    rounds: 2,
    entries: [
      { clientId: 'guest_abc123', name: '游客', avatar: './img/avatars/av1.svg', score: 12 },
      { clientId: 'p_two_2', name: '南', avatar: './img/avatars/av2.svg', score: -4 },
      { clientId: 'p_three_3', name: '西', avatar: './img/avatars/av3.svg', score: -4 },
      { clientId: 'p_four_4', name: '北', avatar: './img/avatars/av4.svg', score: -4 }
    ]
  }), false);
  assert.equal(lb1.recordMatch({
    matchId: 'match_guest_1',
    mode: 'online',
    rounds: 3,
    entries: [
      { clientId: 'guest_abc123', name: '游客', avatar: './img/avatars/av1.svg', score: 12 },
      { clientId: 'p_two_2', name: '南', avatar: './img/avatars/av2.svg', score: -4 },
      { clientId: 'p_three_3', name: '西', avatar: './img/avatars/av3.svg', score: -4 },
      { clientId: 'p_four_4', name: '北', avatar: './img/avatars/av4.svg', score: -4 }
    ]
  }), true);
  const moved = lb1.mergeClientId('guest_abc123', r1.user.userId);
  assert.equal(moved, 1);

  for (let i = 2; i <= 16; i++) {
    assert.ok(store1.saveUserReplay(r1.user.userId, {id:'m_1',rounds:[{id:'r'+i,roundNumber:i,steps:[]}]}));
  }
  assert.ok(store1.saveUserReplay(r1.user.userId,{id:'m_1',rounds:[{id:'r1',roundNumber:1,steps:[]}]}));
  // 4. Simulate full server restart (reload from disk!)
  const store2 = createAccountStore(tmpDir);
  const verified = store2.verifyToken(r1.token);
  assert.ok(verified, 'Token must stay valid across server restarts');
  assert.equal(verified.name, '宜黄冠军');
  assert.equal(verified.avatar, './img/avatars/av5.svg');
  assert.equal(store2.listUserReplays(r1.user.userId).length, 1);

  assert.equal(store2.listUserReplays(r1.user.userId)[0].rounds.length,16);
  const lb2 = createLeaderboard(lbFile);
  const rankings = lb2.getRankings();
  assert.equal(rankings.players.length, 4);
  assert.equal(rankings.players[0].clientId, r1.user.userId);
  assert.equal(rankings.players[0].totalScore, 12);

  console.log('ALL_ACCOUNT_PERSISTENCE_TESTS_PASS');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
