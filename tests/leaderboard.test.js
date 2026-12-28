'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLeaderboard } = require('../leaderboard');

test('同一场多个小局更新按场次去重，仅正分计入胜场', () => {
  const lb = createLeaderboard(null);

  // 场次 m1 第 1 局结束：A +3, B -3
  assert.equal(lb.recordMatch({
    matchId: 'm1',
    mode: 'online',
    rounds: 1,
    entries: [
      { clientId: 'user_a', name: '甲', score: 3 },
      { clientId: 'user_b', name: '乙', score: -3 }
    ]
  }), true);

  // 场次 m1 第 2 局结束：A -2, B +2（同一场覆盖，不重复计场次）
  assert.equal(lb.recordMatch({
    matchId: 'm1',
    mode: 'online',
    rounds: 2,
    entries: [
      { clientId: 'user_a', name: '甲改名', score: -2 },
      { clientId: 'user_b', name: '乙', score: 2 }
    ]
  }), true);

  // 场次 m2 结束：A +5, B 0（0 分不算胜场）
  assert.equal(lb.recordMatch({
    matchId: 'm2',
    mode: 'online',
    rounds: 3,
    entries: [
      { clientId: 'user_a', name: '甲改名', score: 5 },
      { clientId: 'user_b', name: '乙', score: 0 }
    ]
  }), true);

  const res = lb.getRankings();
  assert.equal(res.totalMatches, 2);
  assert.equal(res.players.length, 2);

  // 甲：总分 -2+5=+3，2 场 1 胜（50%）
  assert.equal(res.players[0].rank, 1);
  assert.equal(res.players[0].clientId, 'user_a');
  assert.equal(res.players[0].name, '甲改名');
  assert.equal(res.players[0].totalScore, 3);
  assert.equal(res.players[0].totalMatches, 2);
  assert.equal(res.players[0].winMatches, 1);
  assert.equal(res.players[0].winRate, 0.5);

  // 乙：总分 +2+0=+2，2 场 1 胜（50%）
  assert.equal(res.players[1].rank, 2);
  assert.equal(res.players[1].totalScore, 2);
  assert.equal(res.players[1].totalMatches, 2);
  assert.equal(res.players[1].winMatches, 1);
});

test('积分榜支持磁盘持久化与异常输入过滤', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yh-lb-'));
  const file = path.join(dir, 'leaderboard.json');
  try {
    const lb1 = createLeaderboard(file);
    assert.equal(lb1.recordMatch({ matchId: 'bad', rounds: 0, entries: [{ clientId: 'user_1', score: 5 }] }), false);
    assert.equal(lb1.recordMatch({ matchId: 'bad2', rounds: 1, entries: [{ clientId: 'x', score: 5 }] }), false);
    assert.equal(lb1.recordMatch({ matchId: 'm_persist', rounds: 4, entries: [{ clientId: 'user_p1', name: '阿明', score: 8 }] }), true);

    const lb2 = createLeaderboard(file);
    const res = lb2.getRankings();
    assert.equal(res.totalMatches, 1);
    assert.equal(res.players[0].name, '阿明');
    assert.equal(res.players[0].totalScore, 8);
    assert.equal(res.players[0].winRate, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('联机接口 GET /api/leaderboard 与 POST /api/leaderboard/record', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yh-lb-api-'));
  process.env.LEADERBOARD_FILE = path.join(dir, 'leaderboard.json');
  delete require.cache[require.resolve('../server')];
  const { server } = require('../server');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const r0 = await fetch(`${base}/api/leaderboard`);
    assert.equal(r0.status, 200);
    const d0 = await r0.json();
    assert.ok(Array.isArray(d0.players));

    const postRes = await fetch(`${base}/api/leaderboard/record`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        matchId: 'local_test_1',
        clientId: 'yh_tester_001',
        name: '测试玩家',
        avatar: './img/avatars/av2.svg',
        score: 6,
        rounds: 2
      })
    });
    assert.equal(postRes.status, 200);

    const r1 = await fetch(`${base}/api/leaderboard`);
    const d1 = await r1.json();
    const me = d1.players.find(p => p.clientId === 'yh_tester_001');
    assert.ok(me);
    assert.equal(me.totalScore, 6);
    assert.equal(me.totalMatches, 1);
    assert.equal(me.winMatches, 1);
    assert.equal(me.winRate, 1);
  } finally {
    server.close();
    delete process.env.LEADERBOARD_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
