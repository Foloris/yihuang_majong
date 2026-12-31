'use strict';
/*
 * 校验/调试工具：按 P2 确定性流程重放指定 gameId，在每个决策点输出完整
 * encode.js (257×34) 特征字节（含真实事件序 prior），用于与 Python
 * feature_builder.py 逐字节对拍。
 *
 * 用法：node training/v3/dump_features.js --games=1,14,283 --out=FILE --meta=FILE [--seed=20261227]
 */

const fs = require('node:fs');
const path = require('node:path');
const { simulate } = require('../sim');
const { candidates } = require('../policy');
const { randomFor } = require('../rl/check');
const { visible, choose } = require('./pool');
const { baseTableForWall, DEFAULT_SEED } = require('./collect');
const { encode, CHANNELS, WIDTH } = require('./encode');

function parseArgs(argv) {
  const o = { games: [], out: null, meta: null, seed: DEFAULT_SEED };
  for (const a of argv) {
    if (a.startsWith('--games=')) o.games = a.slice(8).split(',').map(Number);
    else if (a.startsWith('--out=')) o.out = a.slice(6);
    else if (a.startsWith('--meta=')) o.meta = a.slice(7);
    else if (a.startsWith('--seed=')) o.seed = Number(a.slice(7)) >>> 0;
    else throw Error('unknown arg ' + a);
  }
  if (!o.games.length || !o.out || !o.meta) throw Error('需要 --games --out --meta');
  return o;
}

function replayGame(gameId, seed, onRow) {
  const wallId = Math.floor(gameId / 4);
  const rotation = gameId % 4;
  const wallSeed = `v3-p2-${seed}-w${wallId}`;
  const baseTable = baseTableForWall(seed, wallId);
  const table = baseTable.map((_, k) => baseTable[(k + rotation) % 4]);
  const rng = randomFor((Math.imul(seed, 100003) + wallId * 4 + rotation) >>> 0);
  const events = [];
  let hooked = false;
  simulate(wallSeed, null, -1, null, (g, seat, waiter) => {
    if (!hooked) {
      hooked = true;
      g.pushReplayStep = (kind, s, label, extra = {}) => {
        if (kind === 'discard') {
          const p = g.players[s];
          const d = p.discards[p.discards.length - 1];
          events.push(['discard', s, extra.tileId ?? (d && d.tile ? d.tile.id : null),
            d ? Number(d.tsumogiri) : null, null]);
        } else if (kind === 'pon' || kind === 'kan') {
          const p = g.players[s];
          let m = null;
          for (let i = p.melds.length - 1; i >= 0; i--) {
            const x = p.melds[i];
            if (x.tiles[0].id === extra.tileId) { m = x; break; }
          }
          if (!m) {
            events.push([kind, s, extra.tileId ?? null, null, null]);
            return;
          }
          if (!m.open) events.push(['kan', s, null, m.kanType ?? 'ankan', null]);
          else {
            events.push([kind, s, extra.tileId ?? m.tiles[0].id, m.kanType ?? null,
              m.fromSeat == null ? null : m.fromSeat]);
          }
        } else if (kind === 'burn' || kind === 'win' || kind === 'draw_end') {
          // 对特征无影响
        }
      };
    }
    const left = visible(g, seat);
    const legal = candidates(g, seat, waiter);
    const action = choose(table[seat], g, seat, waiter, rng, legal, left);
    if (!action || typeof action.type !== 'string') throw Error('invalid action');
    onRow(encode(g, seat, { events }));
    return action;
  });
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const fd = fs.openSync(path.resolve(o.out), 'w');
  const gamesMeta = [];
  let totalRows = 0;
  const ROW = CHANNELS * WIDTH;
  for (const gameId of o.games) {
    let rows = 0;
    replayGame(gameId, o.seed, (feat) => {
      if (feat.length !== ROW) throw Error('bad feature length');
      fs.writeSync(fd, Buffer.from(feat.buffer, feat.byteOffset, feat.byteLength));
      rows++;
    });
    gamesMeta.push({ gameId, rows });
    totalRows += rows;
  }
  fs.closeSync(fd);
  const meta = { channels: CHANNELS, width: WIDTH, row_bytes: ROW, total_rows: totalRows, games: gamesMeta, seed: o.seed };
  fs.writeFileSync(path.resolve(o.meta), JSON.stringify(meta, null, 2));
  console.log('dumped', JSON.stringify(meta));
}

main();
