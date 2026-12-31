'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { simulate } = require('../training/sim');
const { candidates } = require('../training/policy');
const {
  game, observationFor, winEventsFromResult, splitForWall, splitSummary, SCHEMA_VERSION
} = require('../training/v3/collect');
const { validateRun } = require('../training/v3/validate');

const LABEL_KEYS = [
  'action_target', 'belief_counts', 'danger_pts', 'danger_ron',
  'final_return', 'opp_route', 'opp_tenpai'
];

test('P2 schema: 5 元组事件、obs/labels 物理隔离、监督标签守恒', () => {
  const rows = [];
  for (let i = 0; i < 6; i++) rows.push(game(i, { seed: 20261227, walls: 1000 }));
  for (const r of rows) {
    assert.equal(r.schema_version, SCHEMA_VERSION);
    assert.ok(r.events.length > 0);
    assert.equal(r.events[0].length, 5);
    assert.equal(r.events[0][0], 'draw');
    assert.equal(r.events[0][1], r.dealer);
    for (const e of r.events) {
      assert.equal(e.length, 5);
      assert.ok(Number.isInteger(e[1]) && e[1] >= 0 && e[1] < 4);
      if (e[0] === 'draw') assert.equal(e[2], null);
      if (e[0] === 'kan' && e[3] === 'ankan') assert.equal(e[2], null);
    }
    const winEvs = r.events.filter((e) => e[0] === 'win');
    if (r.result.type === 'win') {
      assert.equal(winEvs.length, r.result.winners.length);
      for (const w of r.result.winners) {
        const flag = r.result.isTsumo ? 'tsumo' : (r.result.isChankan ? 'chankan' : 'ron');
        const loser = r.result.isTsumo ? null : r.result.loserSeat;
        const ev = winEvs.find((e) => e[1] === w.seat && e[2] === w.tile);
        assert.ok(ev, `win event for winner ${w.seat}`);
        assert.equal(ev[3], flag);
        assert.equal(ev[4], loser);
      }
    }
    assert.equal(r.deltas.reduce((a, b) => a + b, 0), 0);
    assert.equal(r.finalScores.length, 4);

    for (const d of r.decisions) {
      const { obs, labels } = d;
      assert.deepEqual(Object.keys(labels).sort(), LABEL_KEYS);
      // 公开信息在 obs，不能出现在 labels
      for (const k of ['dealer', 'scores', 'hand', 'unseen', 'melds', 'publicMelds', 'drawnTile', 'rinshan']) {
        assert.ok(Object.prototype.hasOwnProperty.call(obs, k), `obs.${k}`);
        assert.ok(!Object.prototype.hasOwnProperty.call(labels, k), `labels must not have ${k}`);
      }
      for (const k of ['hands', 'mountain', 'blocked', 'target']) {
        assert.ok(!Object.prototype.hasOwnProperty.call(labels, k));
      }
      // 手牌计数与 unseen 合法
      const hc = new Array(34).fill(0);
      for (const id of obs.hand) hc[id]++;
      for (let id = 0; id < 34; id++) {
        assert.ok(hc[id] >= 0 && hc[id] <= 4);
        assert.ok(obs.unseen.length === 34);
        const u = obs.unseen.charCodeAt(id) - 48;
        assert.ok(u >= 0 && u <= 4);
        let sum = 0;
        for (let j = 0; j < 4; j++) {
          const v = labels.belief_counts[j][id];
          assert.ok(Number.isInteger(v) && v >= 0 && v <= 4);
          sum += v;
        }
        assert.equal(sum, u, 'sum(belief_counts) === unseen');
      }
      assert.ok(Number.isInteger(labels.action_target));
      assert.ok(labels.action_target >= 0 && labels.action_target < obs.moves.length);
      assert.equal(labels.opp_tenpai.length, 3);
      assert.equal(labels.opp_route.length, 3);
      for (const row of labels.opp_route) {
        assert.equal(row.length, 5);
        assert.ok(row.every((x) => x === 0 || x === 1));
        assert.ok(row.some((x) => x === 1));
      }
      assert.equal(labels.danger_ron.length, 3);
      assert.equal(labels.danger_pts.length, 3);
      for (let j = 0; j < 3; j++) {
        assert.equal(labels.danger_ron[j].length, 34);
        assert.equal(labels.danger_pts[j].length, 34);
        for (let id = 0; id < 34; id++) {
          assert.ok(labels.danger_ron[j][id] === 0 || labels.danger_ron[j][id] === 1);
          assert.ok(Number.isFinite(labels.danger_pts[j][id]) && labels.danger_pts[j][id] >= 0);
          if (labels.danger_ron[j][id] === 0) assert.equal(labels.danger_pts[j][id], 0);
        }
      }
      const expected = (r.finalScores[obs.seat] - obs.scores[obs.seat]) / 6;
      assert.ok(Math.abs(labels.final_return - expected) < 1e-12);
      // obs.moves 必须是合法动作键
      for (const m of obs.moves) {
        assert.match(m, /^(discard|ankan|kakan):([0-9]|[12][0-9]|3[0-3])$|^(tsumo|ron|pon|kan|skip)$/);
      }
    }
  }
});

test('P2 win 事件补全放铳者与一炮多响所有赢家', () => {
  const ron = {
    type: 'win', isTsumo: false, isChankan: false, loserSeat: 2,
    winners: [{ seat: 1, winTile: { id: 5 } }, { seat: 3, winTile: { id: 5 } }]
  };
  const evs = winEventsFromResult(ron, 1, 5);
  assert.deepEqual(evs, [
    ['win', 1, 5, 'ron', 2],
    ['win', 3, 5, 'ron', 2]
  ]);
  const tsumo = winEventsFromResult({
    type: 'win', isTsumo: true, loserSeat: null, winners: [{ seat: 0, winTile: { id: 9 } }]
  }, 0, 9);
  assert.deepEqual(tsumo, [['win', 0, 9, 'tsumo', null]]);
  const chankan = winEventsFromResult({
    type: 'win', isTsumo: false, isChankan: true, loserSeat: 3,
    winners: [{ seat: 2, winTile: { id: 12 } }]
  }, 2, 12);
  assert.deepEqual(chankan, [['win', 2, 12, 'chankan', 3]]);
});

test('P2 防泄漏：交换暗手、反转牌山顺序、改对手私有/暗杠牌种后 obs 逐字节一致', () => {
  const sentinel = new Error('STOP_LEAK_TEST');
  let compared = false;
  try {
    simulate('p2-leak-test', null, -1, null, (g, seat, waiter) => {
      const others = [0, 1, 2, 3].filter((s) => s !== seat);
      // 给对手 0 放一个暗杠（公共只看到“暗杠发生”，看不到牌种）
      g.players[others[0]].melds.push({
        kind: 'kan', open: false, kanType: 'ankan',
        tiles: [{ id: 0 }, { id: 0 }, { id: 0 }, { id: 0 }]
      });
      const events = [['draw', g.dealerSeat, null, null, null]];
      const ctx = { style: 'balanced', events, idx: 0, until: events.length };
      const o1 = observationFor(g, seat, waiter, ctx);

      // 交换三家暗手
      const saved = others.map((s) => g.players[s].hand);
      g.players[others[0]].hand = saved[1];
      g.players[others[1]].hand = saved[2];
      g.players[others[2]].hand = saved[0];
      // 反转牌山顺序
      g.liveWall.reverse();
      // 改对手同巡振听（私有状态）
      for (const s of others) g.players[s].tempFuriten = !g.players[s].tempFuriten;
      // 改对手暗杠牌种
      g.players[others[0]].melds[0].tiles = [{ id: 1 }, { id: 1 }, { id: 1 }, { id: 1 }];

      const o2 = observationFor(g, seat, waiter, ctx);
      assert.deepEqual(o2, o1);
      assert.equal(JSON.stringify(o2), JSON.stringify(o1));
      compared = true;
      throw sentinel;
    }, () => {});
  } catch (err) {
    if (err !== sentinel) throw err;
  }
  assert.equal(compared, true);
});

test('P2 split：100k 按 wallSeed 严格 85000/5000/10000 且整组牌山不跨集', () => {
  const walls = 25000;
  const summary = splitSummary(100000, walls);
  assert.deepEqual(summary.train.wall_id_range, [0, 21249]);
  assert.deepEqual(summary.val.wall_id_range, [21250, 22499]);
  assert.deepEqual(summary.test.wall_id_range, [22500, 24999]);
  assert.equal(summary.train.games, 85000);
  assert.equal(summary.val.games, 5000);
  assert.equal(summary.test.games, 10000);
  const hashes = [];
  const counts = { train: 0, val: 0, test: 0 };
  const byWall = new Map();
  for (let gid = 0; gid < 100000; gid++) {
    const wid = Math.floor(gid / 4);
    const sp = splitForWall(wid, walls);
    counts[sp]++;
    const key = `v3-p2-20261227-w${wid}`;
    if (byWall.has(key)) assert.equal(byWall.get(key), sp);
    else byWall.set(key, sp);
    if (gid < 4) {
      // 同牌山 4 席轮换同 split
      assert.equal(sp, 'train');
    }
  }
  assert.deepEqual(counts, { train: 85000, val: 5000, test: 10000 });
  assert.equal(byWall.size, 25000);
  hashes.push(summary);
});

test('P2 grow: 校验脚本可复现 smoke 数据并全部通过', () => {
  const dir = path.resolve(__dirname, '../training/.runs/p2-smoke');
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) return; // 需要先跑 smoke CLI
  const summary = validateRun(dir, {});
  assert.equal(summary.ok, true, summary.errors.join('\n'));
  assert.equal(summary.illegal_actions, 0);
  assert.equal(summary.conservation_errors, 0);
  assert.equal(summary.belief_sum_errors, 0);
});
