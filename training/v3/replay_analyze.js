'use strict';

/**
 * 正式 V3 ONNX FP32 复盘整场/整局分析与持久化缓存模块。
 * - 只使用 encode.js 公开可见特征（257×34）与合法动作 mask（38 维），绝不读取隐藏手牌。
 * - 完整覆盖：出牌（0..33）、碰（34）、杠/暗杠/补杠（35）、荣和/抢杠/自摸（36）、跳过（37）。
 * - 不会像 V2 那样把 ron/tsumo 短路为 100%，直接输出 V3 模型真实概率。
 * - 分析结果按 cacheKey = sha256(modelVersion + seat + roundsSignature) 持久化落盘；
 *   下次再次打开同一局复盘分析直接命中缓存，零重复算力消耗。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Game, evaluateWin } = require('../../js/yihuang');
const { encode, CHANNELS, WIDTH } = require('./encode');

const ACT_DIM = 38;
const DEFAULT_SIDE_CAR_URL = process.env.AI_V3_URL || 'http://127.0.0.1:3001';
const DEFAULT_MODEL_VERSION = process.env.AI_V3_VERSION || 'v3-onnx-fp32';
const FEAT_BYTES = CHANNELS * WIDTH;
const MIN_OPT_PROB = 0.005;

function uidToTile(uid) {
  return { uid, id: Math.floor(uid / 4) };
}

function buildRoundSignature(round) {
  if (round && round.fair && round.fair.commitment) {
    return `${round.fair.commitment}|${(round.steps || []).length}`;
  }
  const h = crypto.createHash('sha256');
  const steps = Array.isArray(round && round.steps) ? round.steps : [];
  h.update(String(round && round.roundNumber || 0));
  h.update('|');
  h.update(String(round && round.dealerSeat || 0));
  h.update('|');
  for (const s of steps) {
    h.update(`${s.kind}:${s.seat}:${s.tileId ?? ''}:${s.lastDiscard ? s.lastDiscard.uid : ''};`);
  }
  return h.digest('hex').slice(0, 24);
}

function computeCacheKey(match, seat, modelVersion = DEFAULT_MODEL_VERSION) {
  const rounds = Array.isArray(match && match.rounds) ? match.rounds : [];
  const raw = [
    modelVersion,
    `seat=${seat}`,
    `id=${(match && match.id) || ''}`,
    ...rounds.map(buildRoundSignature)
  ].join('#');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

function buildGameViewFromStep(round, step, viewerSeat, callCtx = null, tempFuriten = false) {
  const view = Object.assign(Object.create(Game.prototype), {
    currentSeat: step.currentSeat,
    dealerSeat: round.dealerSeat || 0,
    phase: callCtx ? 'CALL_WAIT' : 'TURN',
    firstTurnOpen: false,
    totalDiscards: step.totalDiscards || 0,
    mustDiscardAfterPon: !callCtx && step.kind === 'pon',
    pendingCall: callCtx ? callCtx.pendingCall : null,
    liveWall: { length: Number.isFinite(step.wallRemain) ? step.wallRemain : 0 },
    players: (step.players || []).map((sp, s) => ({
      seat: s,
      score: Number(sp.s) || 0,
      hand: s === viewerSeat ? (sp.h || []).map(uidToTile) : [],
      discards: (sp.d || []).map(([u, called, tg]) => ({
        tile: uidToTile(u),
        called: !!called,
        tsumogiri: !!tg
      })),
      melds: (sp.m || [])
        .filter((m) => s === viewerSeat || !!m.o)
        .map((m) => ({
          kind: m.k,
          open: !!m.o,
          kanType: m.kt || null,
          tiles: (m.t || []).map(uidToTile),
          calledTile: m.c !== null && m.c !== undefined ? uidToTile(m.c) : null,
          fromSeat: m.f
        })),
      tempFuriten: s === viewerSeat ? !!tempFuriten : false
    }))
  });
  return view;
}

function isTempFuritenAt(steps, stepIdx, seat) {
  for (let i = stepIdx - 1; i >= 0; i--) {
    const s = steps[i];
    if (!s) continue;
    if (s.seat === seat && (s.kind === 'draw' || s.kind === 'pon' || s.kind === 'kan' || s.kind === 'discard')) {
      return false;
    }
    if (s.kind === 'discard' && s.lastDiscard && s.lastDiscard.seat !== seat) {
      const sp = s.players && s.players[seat];
      if (!sp || !Array.isArray(sp.h)) continue;
      const handIds = sp.h.map((u) => Math.floor(u / 4));
      const melds = (sp.m || []).map((m) => ({
        kind: m.k,
        open: !!m.o,
        kanType: m.kt || null,
        tiles: (m.t || []).map(uidToTile)
      }));
      const tileId = Math.floor(s.lastDiscard.uid / 4);
      if (evaluateWin(handIds, melds, tileId, { tsumo: false })) return true;
    }
  }
  return false;
}

function appendPublicEvent(events, step) {
  if (!step) return;
  if (step.kind === 'discard' && step.lastDiscard) {
    const tileId = Math.floor(step.lastDiscard.uid / 4);
    events.push(['discard', step.lastDiscard.seat, tileId, step.lastDiscard.tsumogiri ? 1 : 0, null]);
  } else if (step.kind === 'pon') {
    const sp = step.players && step.players[step.seat];
    const m = sp && Array.isArray(sp.m) ? sp.m[sp.m.length - 1] : null;
    events.push(['pon', step.seat, step.tileId ?? (m && m.t && m.t[0] !== undefined ? Math.floor(m.t[0] / 4) : null), null, m ? m.f : null]);
  } else if (step.kind === 'kan') {
    const sp = step.players && step.players[step.seat];
    const m = sp && Array.isArray(sp.m)
      ? sp.m.find((x) => x.t && x.t.length === 4 && Math.floor(x.t[0] / 4) === step.tileId)
      : null;
    if (!m || !m.o) {
      events.push(['kan', step.seat, null, (m && m.kt) || 'ankan', null]);
    } else {
      events.push(['kan', step.seat, step.tileId ?? Math.floor(m.t[0] / 4), m.kt || 'daiminkan', m.f ?? null]);
    }
  }
}

function inferActualActionId(round, steps, stepIdx, seat, mode, tileId) {
  const next = steps[stepIdx + 1];
  if (!next) return null;
  const viewName = (round.names && round.names[seat]) || '';
  if (mode === 'turn') {
    if (next.kind === 'win' && next.seat === seat) return 36;
    if (next.kind === 'kan' && next.seat === seat) return 35;
    if (next.kind === 'discard' && next.seat === seat && next.lastDiscard && next.lastDiscard.seat === seat) {
      return Math.floor(next.lastDiscard.uid / 4);
    }
    return null;
  }
  if (next.kind === 'win') {
    if (next.seat === seat) return 36;
    if (viewName && typeof next.label === 'string' && next.label.includes(viewName)) return 36;
    return null;
  }
  if (next.kind === 'pon' && next.seat === seat) return 34;
  if (next.kind === 'kan' && next.seat === seat && next.tileId === tileId) return 35;
  if (next.kind === 'draw' || next.kind === 'draw_end' || next.kind === 'burn') return 37;
  return null;
}

function extractMatchSamples(match, seat) {
  const rounds = Array.isArray(match && match.rounds) ? match.rounds : [];
  const samples = []; // { roundIndex, stepIndex, jun, kind, tileId, actualId, feat, mask }
  const roundMeta = [];

  rounds.forEach((round, roundIndex) => {
    const steps = Array.isArray(round && round.steps) ? round.steps : [];
    const events = [];
    roundMeta.push({
      roundIndex,
      roundLabel: round.roundLabel || `第 ${roundIndex + 1} 局`,
      totalSteps: steps.length
    });

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (!step) continue;
      appendPublicEvent(events, step);
      if (step.phase === 'ROUND_END' || !steps[i + 1]) continue;

      const sp = step.players && step.players[seat];
      if (!sp || !Array.isArray(sp.h) || !sp.h.length) continue;

      // 1) 自己回合（摸牌 / 碰后）：弃牌 0..33 + 暗杠/补杠 35 + 自摸 36
      if ((step.kind === 'draw' || step.kind === 'pon') && step.currentSeat === seat) {
        const view = buildGameViewFromStep(round, step, seat, null, false);
        const turnActs = view.getAvailableTurnActions(seat);
        const mask = new Uint8Array(ACT_DIM);
        for (const t of view.players[seat].hand) mask[t.id] = 1;
        if (turnActs.canTsumo) mask[36] = 1;
        if (turnActs.ankanOptions.length > 0 || turnActs.kakanOptions.length > 0) mask[35] = 1;
        const legalCount = mask.reduce((a, b) => a + b, 0);
        if (legalCount >= 2) {
          const feat = encode(view, seat, { events: events.slice() });
          samples.push({
            roundIndex,
            stepIndex: i,
            jun: step.jun || Math.floor((step.totalDiscards || 0) / 4),
            kind: 'turn',
            tileId: null,
            actualId: inferActualActionId(round, steps, i, seat, 'turn', null),
            feat,
            mask
          });
        }
        continue;
      }

      // 2) 他人弃牌：碰 34 / 直杠 35 / 荣和 36 / 跳过 37
      if (step.kind === 'discard' && step.lastDiscard && step.lastDiscard.seat !== seat) {
        const fromSeat = step.lastDiscard.seat;
        const tile = uidToTile(step.lastDiscard.uid);
        const isChiihou = step.totalDiscards === 1 && fromSeat === (round.dealerSeat || 0);
        const tempFuriten = isTempFuritenAt(steps, i, seat);
        const handIds = sp.h.map((u) => Math.floor(u / 4));
        const melds = (sp.m || []).map((m) => ({
          kind: m.k,
          open: !!m.o,
          kanType: m.kt || null,
          tiles: (m.t || []).map(uidToTile)
        }));
        const canRon = !tempFuriten && !!evaluateWin(handIds, melds, tile.id, { tsumo: false, chiihou: isChiihou });
        const canCallMeld = Number.isFinite(step.wallRemain) && step.wallRemain > 0;
        const same = handIds.filter((id) => id === tile.id).length;
        const canPon = canCallMeld && same >= 2;
        const canDaiminkan = canCallMeld && same >= 3;
        if (!canRon && !canPon && !canDaiminkan) continue;

        const callCtx = {
          pendingCall: {
            kind: 'discard',
            fromSeat,
            tile,
            waiters: [{ seat, canRon, canPon, canDaiminkan, chiOptions: [] }]
          }
        };
        const view = buildGameViewFromStep(round, step, seat, callCtx, tempFuriten);
        const mask = new Uint8Array(ACT_DIM);
        if (canPon) mask[34] = 1;
        if (canDaiminkan) mask[35] = 1;
        if (canRon) mask[36] = 1;
        mask[37] = 1;
        const feat = encode(view, seat, { events: events.slice() });
        samples.push({
          roundIndex,
          stepIndex: i,
          jun: step.jun || Math.floor((step.totalDiscards || 0) / 4),
          kind: 'call',
          tileId: tile.id,
          actualId: inferActualActionId(round, steps, i, seat, 'call', tile.id),
          feat,
          mask
        });
        continue;
      }

      // 3) 他人补杠（抢杠荣和 36 / 跳过 37）
      if (step.kind === 'kan' && step.seat !== seat && step.tileId !== null && step.tileId !== undefined) {
        const actor = step.players && step.players[step.seat];
        const addedMeld = actor && Array.isArray(actor.m)
          ? actor.m.find((m) => m.kt === 'kakan' && m.t && m.t.length >= 4 && Math.floor(m.t[0] / 4) === step.tileId)
          : null;
        if (!addedMeld) continue;
        const tempFuriten = isTempFuritenAt(steps, i, seat);
        const handIds = sp.h.map((u) => Math.floor(u / 4));
        const melds = (sp.m || []).map((m) => ({
          kind: m.k,
          open: !!m.o,
          kanType: m.kt || null,
          tiles: (m.t || []).map(uidToTile)
        }));
        const canRon = !tempFuriten && !!evaluateWin(handIds, melds, step.tileId, { tsumo: false, chankan: true });
        if (!canRon) continue;

        const callCtx = {
          pendingCall: {
            kind: 'chankan',
            fromSeat: step.seat,
            tile: uidToTile(addedMeld.t[addedMeld.t.length - 1]),
            waiters: [{ seat, canRon: true, canPon: false, canDaiminkan: false, chiOptions: [] }]
          }
        };
        const view = buildGameViewFromStep(round, step, seat, callCtx, tempFuriten);
        const mask = new Uint8Array(ACT_DIM);
        mask[36] = 1;
        mask[37] = 1;
        const feat = encode(view, seat, { events: events.slice() });
        samples.push({
          roundIndex,
          stepIndex: i,
          jun: step.jun || Math.floor((step.totalDiscards || 0) / 4),
          kind: 'chankan',
          tileId: step.tileId,
          actualId: inferActualActionId(round, steps, i, seat, 'chankan', step.tileId),
          feat,
          mask
        });
      }
    }
  });

  return { samples, roundMeta };
}

function httpJson(urlStr, method, payload, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const body = payload ? Buffer.from(JSON.stringify(payload)) : null;
    const req = http.request({
      hostname: u.hostname,
      port: Number(u.port || 80),
      path: u.pathname + u.search,
      method,
      headers: body
        ? { 'Content-Type': 'application/json', 'Content-Length': body.length }
        : {},
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          const parsed = JSON.parse(text);
          if (res.statusCode >= 400) {
            reject(new Error(parsed.error || `HTTP ${res.statusCode}`));
          } else {
            resolve(parsed);
          }
        } catch (err) {
          reject(new Error(`Invalid JSON from sidecar: ${err.message}`));
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error(`V3 sidecar timeout (${timeoutMs}ms)`));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function createReplayAnalyzer(opts = {}) {
  const dataDir = opts.dataDir || path.join(__dirname, '..', '..', 'data');
  const cacheDir = path.join(dataDir, 'ai_analyses');
  const sidecarUrl = (opts.sidecarUrl || DEFAULT_SIDE_CAR_URL).replace(/\/+$/, '');
  const modelVersion = opts.modelVersion || DEFAULT_MODEL_VERSION;
  const maxCacheFiles = opts.maxCacheFiles || 500;

  let activePromise = Promise.resolve();
  let queueDepth = 0;

  function ensureCacheDir() {
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
  }

  function cacheFilePath(key) {
    if (!/^[a-f0-9]{16,64}$/.test(String(key || ''))) return null;
    return path.join(cacheDir, `${key}.json`);
  }

  function readCache(key) {
    const fp = cacheFilePath(key);
    if (!fp || !fs.existsSync(fp)) return null;
    try {
      const obj = JSON.parse(fs.readFileSync(fp, 'utf8'));
      return Object.assign({}, obj, { cached: true });
    } catch (_) {
      return null;
    }
  }

  function writeCache(key, data) {
    ensureCacheDir();
    const fp = cacheFilePath(key);
    if (!fp) return;
    const tmp = `${fp}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, fp);
    // 简单容量控制，超过上限时清理最旧文件（默认 500 场足够长期保存）
    try {
      const files = fs.readdirSync(cacheDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => ({ f, m: fs.statSync(path.join(cacheDir, f)).mtimeMs }));
      if (files.length > maxCacheFiles) {
        files.sort((a, b) => a.m - b.m);
        const drop = files.length - maxCacheFiles;
        for (let i = 0; i < drop; i++) {
          fs.unlinkSync(path.join(cacheDir, files[i].f));
        }
      }
    } catch (_) {}
  }

  function countCached() {
    try {
      if (!fs.existsSync(cacheDir)) return 0;
      return fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json')).length;
    } catch (_) {
      return 0;
    }
  }

  async function sidecarHealth() {
    try {
      const h = await httpJson(`${sidecarUrl}/health`, 'GET', null, 1500);
      return { online: !!h.ok, modelVersion: h.modelVersion || modelVersion, rssMb: h.rssMb ?? null, requests: h.requests ?? 0 };
    } catch (err) {
      return { online: false, modelVersion, error: err.message };
    }
  }

  function enqueue(fn) {
    queueDepth++;
    const run = activePromise.then(fn, fn);
    activePromise = run.then(
      () => { queueDepth = Math.max(0, queueDepth - 1); },
      () => { queueDepth = Math.max(0, queueDepth - 1); }
    );
    return run;
  }

  async function analyzeMatch(match, seat, options = {}) {
    const viewSeat = Number(seat);
    if (!Number.isInteger(viewSeat) || viewSeat < 0 || viewSeat > 3) {
      throw new Error('无效的视角座位');
    }
    if (!match || !Array.isArray(match.rounds) || !match.rounds.length) {
      throw new Error('无效的牌谱数据');
    }
    const cacheKey = computeCacheKey(match, viewSeat, modelVersion);
    const force = !!options.force;
    if (!force) {
      const hit = readCache(cacheKey);
      if (hit) return hit;
    }

    return enqueue(async () => {
      // 排队期间可能已有相同请求完成并落盘，再查一次缓存避免重复算力
      if (!force) {
        const hit = readCache(cacheKey);
        if (hit) return hit;
      }

      const t0 = Date.now();
      const { samples, roundMeta } = extractMatchSamples(match, viewSeat);
      const includeDanger = !!options.includeDanger;
      const roundResults = roundMeta.map((rm) => ({
        roundIndex: rm.roundIndex,
        roundLabel: rm.roundLabel,
        stats: { total: 0, matched: 0, discardTotal: 0, discardMatched: 0, callTotal: 0, callMatched: 0 },
        decisions: []
      }));

      let sidecarMs = 0;
      const chunkSize = 128;
      for (let start = 0; start < samples.length; start += chunkSize) {
        const chunk = samples.slice(start, start + chunkSize);
        const fBuf = Buffer.allocUnsafe(chunk.length * FEAT_BYTES);
        const mBuf = Buffer.allocUnsafe(chunk.length * ACT_DIM);
        for (let i = 0; i < chunk.length; i++) {
          fBuf.set(chunk[i].feat, i * FEAT_BYTES);
          mBuf.set(chunk[i].mask, i * ACT_DIM);
        }
        const resp = await httpJson(`${sidecarUrl}/infer_batch`, 'POST', {
          featsB64: fBuf.toString('base64'),
          masksB64: mBuf.toString('base64'),
          includeDanger
        }, 15000);
        sidecarMs += Number(resp.elapsedMs) || 0;

        for (let i = 0; i < chunk.length; i++) {
          const sm = chunk[i];
          const probs = resp.probs[i] || [];
          const optsList = [];
          let bestId = -1;
          let bestP = -1;
          for (let id = 0; id < ACT_DIM; id++) {
            const p = Number(probs[id]) || 0;
            if (sm.mask[id] && p > bestP) {
              bestP = p;
              bestId = id;
            }
            if (sm.mask[id] && (p >= MIN_OPT_PROB || sm.kind !== 'turn')) {
              optsList.push({ id, p: Math.round(p * 10000) / 10000 });
            }
          }
          optsList.sort((a, b) => b.p - a.p);

          const matched = sm.actualId !== null && sm.actualId === bestId;
          const rOut = roundResults[sm.roundIndex];
          if (sm.actualId !== null) {
            rOut.stats.total++;
            if (matched) rOut.stats.matched++;
            if (sm.kind === 'turn') {
              rOut.stats.discardTotal++;
              if (matched) rOut.stats.discardMatched++;
            } else {
              rOut.stats.callTotal++;
              if (matched) rOut.stats.callMatched++;
            }
          }

          const entry = {
            stepIndex: sm.stepIndex,
            jun: sm.jun,
            kind: sm.kind,
            tileId: sm.tileId,
            actualId: sm.actualId,
            bestId,
            matched: sm.actualId === null ? null : matched,
            value: resp.values ? Math.round(Number(resp.values[i]) * 10000) / 10000 : null,
            oppTenpai: resp.oppTenpai ? resp.oppTenpai[i].map((v) => Math.round(Number(v) * 10000) / 10000) : null,
            options: optsList
          };
          if (includeDanger && resp.danger && resp.danger[i]) {
            entry.danger = resp.danger[i].map((v) => Math.round(Number(v) * 1000) / 1000);
          }
          rOut.decisions.push(entry);
        }
      }

      const summary = roundResults.reduce((acc, r) => {
        acc.total += r.stats.total;
        acc.matched += r.stats.matched;
        acc.discardTotal += r.stats.discardTotal;
        acc.discardMatched += r.stats.discardMatched;
        acc.callTotal += r.stats.callTotal;
        acc.callMatched += r.stats.callMatched;
        return acc;
      }, { total: 0, matched: 0, discardTotal: 0, discardMatched: 0, callTotal: 0, callMatched: 0 });
      summary.rate = summary.total ? Math.round((summary.matched / summary.total) * 10000) / 10000 : null;

      const result = {
        ok: true,
        modelVersion,
        cached: false,
        cacheKey,
        seat: viewSeat,
        analyzedAt: Date.now(),
        totalDecisions: samples.length,
        sidecarMs: Math.round(sidecarMs * 100) / 100,
        elapsedMs: Date.now() - t0,
        summary,
        rounds: roundResults
      };

      writeCache(cacheKey, result);
      return result;
    });
  }

  return {
    modelVersion,
    sidecarUrl,
    cacheDir,
    computeCacheKey,
    readCache,
    countCached,
    sidecarHealth,
    getQueueDepth: () => queueDepth,
    analyzeMatch
  };
}

module.exports = {
  createReplayAnalyzer,
  computeCacheKey,
  extractMatchSamples
};
