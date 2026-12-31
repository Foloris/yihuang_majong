(function(root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(require('../policy'), require('../../js/yihuang'));
  } else {
    root.YihuangPolicyV2 = factory(root.YihuangPolicy, root.YihuangMahjong);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function(policy, engine) {
  'use strict';

  const WIDTH = 65;
  const family = id => Math.floor(id / 9);

  function observe(v1Model, g, seat, waiter) {
    const legal = policy.candidates(g, seat, waiter);
    if (!legal.length) return { legal: [] };
    if (legal[0].type === 'ron' || legal[0].type === 'tsumo' || legal.length === 1) {
      return { legal: [legal[0]] };
    }
    const me = g.players[seat];
    const rows = policy.features(g, seat, waiter, legal);
    const raw = rows.map(r => policy.infer(v1Model, r));
    const max = Math.max(...raw);
    const unseen = new Int8Array(34).fill(4);
    const counts = new Int8Array(34);
    const suits = [0, 0, 0, 0];
    const openSuits = new Set();

    for (const t of me.hand) {
      counts[t.id]++;
      unseen[t.id]--;
      suits[family(t.id)]++;
    }
    for (const m of me.melds) {
      const f = family(m.tiles[0].id);
      openSuits.add(f);
      suits[f] += 3;
    }
    const rivals = [];
    for (let k = 0; k < 4; k++) {
      const p = g.players[(seat + k) % 4];
      for (const d of p.discards) if (!d.called) unseen[d.tile.id]--;
      for (const m of p.melds) if (m.open || !k) for (const t of m.tiles) unseen[t.id]--;
      if (k) rivals.push(p);
    }
    if (waiter && g.pendingCall && g.pendingCall.kind === 'chankan') unseen[g.pendingCall.tile.id]--;

    const x = legal.map((a, i) => {
      const r = rows[i];
      const id = waiter ? g.pendingCall.tile.id : a.tileId;
      const f = family(id);
      const discard = a.type === 'discard';
      const pon = a.type === 'pon';
      const addMeld = pon || a.type === 'kan' || a.type === 'ankan';
      const pureCounts = suits.slice();
      if (discard) pureCounts[f]--;
      if (pon) pureCounts[f]++;
      if (a.type === 'ankan' || a.type === 'kakan') pureCounts[f]--;
      const locked = addMeld ? new Set([...openSuits, f]) : openSuits;
      const maxSuit = locked.size > 1 ? 0 : locked.size ? pureCounts[[...locked][0]] : Math.max(...pureCounts);
      const distance = Math.min(Math.round(r[21] * 5), 13 - maxSuit);
      let outs = 0, points = 0, waitTypes = 0;
      if (discard && distance <= 0) {
        const rest = me.hand.filter(t => t.uid !== a.tileUid).map(t => t.id);
        for (let j = 0; j < 34; j++) {
          if (!unseen[j]) continue;
          const res = engine.evaluateWin(rest, me.melds, j);
          if (res) {
            outs += unseen[j];
            points += unseen[j] * res.unitPoints;
            waitTypes++;
          }
        }
      }
      const near = [];
      for (const gap of [1, 2]) {
        let held = 0, left = 0;
        for (const j of [id - gap, id + gap]) {
          if (f < 3 && j >= 0 && family(j) === f) {
            held += Math.min(1, counts[j]);
            left += unseen[j];
          }
        }
        near.push(held / 2, left / 8);
      }
      const history = rivals.flatMap(p => {
        let last = -1, same = 0, open = 0, recent = 0;
        for (let j = 0; j < p.discards.length; j++) {
          const d = p.discards[j];
          if (d.tile.id === id) last = j;
          if (family(d.tile.id) === f) {
            same++;
            if (j >= p.discards.length - 4) recent++;
          }
        }
        for (const m of p.melds) if (m.open && family(m.tiles[0].id) === f) open++;
        return [last < 0 ? 0 : 1 / (p.discards.length - last), same / 10, recent / 4, open / 3, p.melds.length / 4];
      });
      const prior = Math.max(-5, (raw[i] - max) * 0.55);
      return [
        prior, ...r, outs / 6, points / 24, waitTypes / 3, Number(outs > 0),
        distance / 4, maxSuit / 13, Math.max(0, maxSuit - 7) / 6, Number(locked.size > 1),
        unseen[id] / 4, suits[f] / 13, ...near, ...history,
        ...[1, 2, 3].map(k => Number(!!waiter && g.pendingCall.fromSeat === (seat + k) % 4)),
        Number(!!waiter && g.pendingCall.kind === 'chankan')
      ];
    });
    if (x[0].length !== WIDTH) throw Error('observation width ' + x[0].length);
    return { legal, x };
  }

  function logitsFor(v2Model, obs) {
    if (!obs.x) return [0];
    return obs.x.map(r => r[0] + policy.infer(v2Model, r.slice(1)));
  }

  function choose(v2Model, v1Model, g, seat, waiter) {
    const obs = observe(v1Model, g, seat, waiter);
    if (!obs.legal.length) return null;
    if (!obs.x) return obs.legal[0];
    const logits = logitsFor(v2Model, obs);
    const best = Math.max(...logits);
    if (!Number.isFinite(best)) throw Error('invalid logit');
    return obs.legal[logits.indexOf(best)];
  }

  function replayOptions(v2Model, v1Model, state, waiter = null, pendingCall = null) {
    const seat = waiter ? waiter.seat : state.currentSeat;
    const view = Object.assign(Object.create(engine.Game.prototype), {
      currentSeat: state.currentSeat,
      phase: waiter ? 'CALL_WAIT' : 'TURN',
      firstTurnOpen: false,
      dealerSeat: state.dealerSeat,
      mustDiscardAfterPon: !waiter && state.mustDiscardAfterPon,
      pendingCall: waiter ? pendingCall : null,
      liveWall: { length: state.wallRemain },
      players: state.players.map((p, i) => ({
        discards: p.discards,
        melds: p.melds.filter(m => i === seat || m.open),
        hand: i === seat ? p.hand : [],
        tempFuriten: !!p.tempFuriten
      }))
    });
    if (!view.players[seat]?.hand.length || !Number.isFinite(state.wallRemain)) return [];
    const obs = observe(v1Model, view, seat, waiter);
    if (!obs.legal.length) return [];
    if (!obs.x) {
      const only = obs.legal[0];
      const isWin = only.type === 'ron' || only.type === 'tsumo';
      const out = [{ action: only, probability: 1, shortCircuit: isWin }];
      if (isWin) out.push({ action: { type: 'skip' }, probability: 0, shortCircuit: true });
      return out;
    }
    const scores = logitsFor(v2Model, obs);
    const best = Math.max(...scores);
    const weights = scores.map(s => Math.exp(s - best));
    const total = weights.reduce((a, b) => a + b, 0);
    if (!Number.isFinite(total) || !total) return [];
    return obs.legal
      .map((action, i) => ({ action, probability: weights[i] / total }))
      .sort((a, b) => b.probability - a.probability);
  }

  return { observe, choose, replayOptions, WIDTH };
});
