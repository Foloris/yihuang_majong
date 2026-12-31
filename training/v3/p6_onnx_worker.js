/*
 * P6-deploy 路线 A：onnxruntime(Python 服务) 与 p4-final(JSModel) 同桌直接评测 worker。
 * 固定 4 风格桌 [onnx, p4, rules, v1]，每墙 4 席轮换，共 4 局/墙。
 * stdout 二进制协议：u32 B=1 + feat(257*34 u8) + mask(38 u8) -> 1 byte chosenId。
 * 结束发送 u32 B=0；日志仅 stderr。结算后把每个座位行写入 <out-dir>/rows_<start>.jsonl。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { simulate } = require('../sim');
const { candidates } = require('../policy');
const { randomFor, checkRound } = require('../rl/check');
const { visible, choose } = require('./pool');
const { encode } = require('./encode');
const { analyzeFast } = require('./route_fast');
const { JSModel } = require('./model_js');
const C = require('./p5_common');

function arg(name, def = null) {
  const p = `--${name}=`;
  for (const a of process.argv.slice(2)) if (a.startsWith(p)) return a.slice(p.length);
  return def;
}

function readExact(fd, len) {
  const buf = Buffer.allocUnsafe(len);
  let off = 0;
  while (off < len) {
    try {
      const n = fs.readSync(fd, buf, off, len - off, null);
      if (n === 0) throw Error('EOF from server');
      off += n;
    } catch (e) {
      if (e.code === 'EAGAIN') continue;
      throw e;
    }
  }
  return buf;
}

function writeAll(fd, buf) {
  let off = 0;
  while (off < buf.length) {
    try { off += fs.writeSync(fd, buf, off, buf.length - off); }
    catch (e) { if (e.code === 'EAGAIN') continue; throw e; }
  }
}

function main() {
  const start = Number(arg('start', 0));
  const end = Number(arg('end', 0));
  const seed = Number(arg('seed', 20261502)) >>> 0;
  const modelDir = path.resolve(arg('model', 'training/.runs/p4-ppo-v1/export/g300000'));
  const outDir = path.resolve(arg('out-dir', 'training/.runs/p6-deploy/task2a/eval_1000'));
  const base = (arg('table', 'onnx,p4,rules,v1')).split(',');
  fs.mkdirSync(outDir, { recursive: true });
  const jsModel = new JSModel(modelDir);
  const rows = [];
  const hdr = Buffer.allocUnsafe(4);
  hdr.writeUInt32LE(1, 0);
  const featBuf = Buffer.allocUnsafe(C.FEAT_LEN);
  const maskBuf = Buffer.allocUnsafe(C.ACT_DIM);
  const t0 = Date.now();

  for (let wid = start; wid < end; wid++) {
    for (let rotation = 0; rotation < 4; rotation++) {
      const seatStyles = base.map((_, k) => base[(k + rotation) % 4]);
      const rng = randomFor((Math.imul(seed, 100003) + wid * 4 + rotation) >>> 0);
      const wallSeed = `v3-p3-eval-${seed}-w${wid}`;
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
              if (!m) { events.push([kind, s, extra.tileId ?? null, null, null]); return; }
              if (!m.open) events.push(['kan', s, null, m.kanType ?? 'ankan', null]);
              else events.push([kind, s, extra.tileId ?? m.tiles[0].id, m.kanType ?? null,
                m.fromSeat == null ? null : m.fromSeat]);
            }
          };
        }
        const style = seatStyles[seat];
        const legal = candidates(g, seat, waiter);
        const left = visible(g, seat);
        if (style === 'onnx') {
          const feat = encode(g, seat, { events, analyzeFn: analyzeFast });
          featBuf.set(feat);
          const mask = new Uint8Array(C.ACT_DIM);
          for (const a of legal) mask[C.canonicalId(a)] = 1;
          maskBuf.set(mask);
          writeAll(1, hdr); writeAll(1, featBuf); writeAll(1, maskBuf);
          const reply = readExact(0, 1);
          return C.mapActionId(g, seat, legal, reply[0]);
        }
        if (style === 'p4') {
          const feat = encode(g, seat, { events, analyzeFn: analyzeFast });
          const logits = jsModel.policyLogits(feat);
          let bestId = -1, bestVal = -Infinity;
          const seen = new Set();
          for (const a of legal) {
            const id = C.canonicalId(a);
            if (seen.has(id)) continue;
            seen.add(id);
            if (logits[id] > bestVal) { bestVal = logits[id]; bestId = id; }
          }
          if (bestId < 0) throw Error('p4 no legal action');
          return C.mapActionId(g, seat, legal, bestId);
        }
        return choose(style, g, seat, waiter, rng, legal, left);
      }, (g) => {
        checkRound(g);
        const res = g.lastRoundResult;
        if (!res || res.deltas.reduce((a, b) => a + b, 0) !== 0) throw Error('bad result');
        const isWin = res.type === 'win';
        const isTsumo = !!(isWin && res.isTsumo);
        for (let seat = 0; seat < 4; seat++) {
          const style = seatStyles[seat];
          const winEntry = isWin && Array.isArray(res.winners)
            ? res.winners.find((x) => x.seat === seat) || null : null;
          rows.push({
            wall: wid, rotation, seat, style, net: res.deltas[seat],
            win: !!winEntry, tsumo: !!(winEntry && isTsumo),
            dealIn: !!(isWin && !isTsumo && res.loserSeat === seat),
            draw: !isWin,
          });
        }
      });
    }
  }
  hdr.writeUInt32LE(0, 0);
  writeAll(1, hdr);
  const outPath = path.join(outDir, `rows_${start}.jsonl`);
  fs.writeFileSync(outPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, `meta_${start}.json`), JSON.stringify({
    start, end, walls: end - start, rows: rows.length, seed, table: base,
    seconds: (Date.now() - t0) / 1000, model_dir: modelDir,
  }));
  console.error(`[p6-onnx-worker] done walls=${end - start} rows=${rows.length} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

try { main(); } catch (e) {
  console.error(e && e.stack ? e.stack : String(e));
  process.exit(1);
}
