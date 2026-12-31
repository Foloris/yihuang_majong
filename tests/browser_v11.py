import os
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

os.chdir(Path(__file__).resolve().parents[1])

SERVER = "const {server}=require('./server');server.listen(0,'127.0.0.1',()=>console.log(server.address().port));"

LIVE_VIEWPORTS = [
    (568, 320), (740, 360), (844, 390), (915, 412), (960, 432),
    (360, 800), (393, 873), (430, 932),
    (1366, 768), (1920, 1080), (2560, 1440),
    (768, 1024),
]

LIVE_INJECT = r"""
(scenario) => {
  const app = window.__YIHUANG_APP__;
  if (!window.__v11Init) {
    app.startLocalGame();
    window.__v11Init = true;
  }
  const g = app.getLocalGame();
  let uid = 1000 + (window.__uidBase || 0);
  window.__uidBase = (window.__uidBase || 0) + 5000;
  const tile = (id) => ({ id, uid: uid++, aka: false });
  const river = (n) => {
    const arr = [];
    for (let i = 0; i < n; i++) {
      arr.push({ tile: tile((i * 7 + 3) % 34), tsumogiri: false, riichi: false, called: false });
    }
    return arr;
  };
  const makeMeld = (kind, open, kanType, ids, fromSeat, calledIdx = 0) => {
    const tiles = ids.map(tile);
    return {
      kind, open, kanType: kanType || null, tiles,
      calledTile: open ? tiles[calledIdx] : null,
      fromSeat: open ? fromSeat : null
    };
  };
  if (scenario === 'early') {
    g.roundNumber = 0;
    g.phase = 'TURN';
    g.currentSeat = 1;
    g.mustDiscardAfterPon = false;
    g.lastDiscardInfo = null;
    g.pendingCall = null;
    const hands = [
      [0,1,2,3,4,5,6,7,8,9,10,18,19,20],
      [0,1,2,3,4,5,6,7,8,9,10,18,19],
      [0,1,2,3,4,5,6,7,8,9,10,18,19],
      [0,1,2,3,4,5,6,7,8,9,10,18,19]
    ];
    g.players.forEach((p, i) => {
      p.hand = hands[i].map(tile);
      p.melds = [];
      p.discards = [];
    });
  } else if (scenario === 'mid') {
    g.roundNumber = 1;
    g.phase = 'TURN';
    g.currentSeat = 1;
    g.mustDiscardAfterPon = false;
    g.pendingCall = null;
    g.players.forEach((p, i) => {
      p.hand = (i === 0 ? [0,1,2,3,4,5,6,7,8,9,10,18,19,20] : [0,1,2,3,4,5,6,7,8,9,10]).map(tile);
      p.melds = [];
      p.discards = river(10);
    });
    g.lastDiscardInfo = { seat: 0, tile: g.players[3].discards[9].tile, index: 9 };
  } else {
    g.roundNumber = 2;
    g.players[0].hand = [9, 9, 19, 20].map(tile);
    g.players[0].melds = [
      makeMeld('chi', true, null, [0, 1, 2], 3, 0),
      makeMeld('pon', true, null, [4, 4, 4], 2, 0),
      makeMeld('kan', false, 'ankan', [6, 6, 6, 6], null)
    ];
    g.players[1].hand = [0,1,2,3,4,5,6].map(tile);
    g.players[1].melds = [
      makeMeld('pon', true, null, [10, 10, 10], 0, 0),
      makeMeld('kan', true, 'daiminkan', [12, 12, 12, 12], 2, 0)
    ];
    g.players[2].hand = [0,1,2,3].map(tile);
    g.players[2].melds = [
      makeMeld('pon', true, null, [14, 14, 14], 3, 0),
      makeMeld('kan', true, 'kakan', [16, 16, 16, 16], 1, 0),
      makeMeld('chi', true, null, [20, 21, 22], 3, 0)
    ];
    g.players[3].hand = [0,1,2,3,4,5,6].map(tile);
    g.players[3].melds = [
      makeMeld('chi', true, null, [24, 25, 26], 0, 0),
      makeMeld('kan', true, 'kakan', [28, 28, 28, 28], 2, 0)
    ];
    g.players.forEach(p => { p.discards = river(18); });
    g.phase = 'CALL_WAIT';
    g.currentSeat = 0;
    g.mustDiscardAfterPon = false;
    g.lastDiscardInfo = { seat: 3, tile: g.players[3].discards[17].tile, index: 17 };
    g.pendingCall = {
      kind: 'discard', tile: g.lastDiscardInfo.tile, fromSeat: 3, responses: {},
      waiters: [{ seat: 0, canRon: true, canPon: true, canDaiminkan: true }]
    };
  }
  g.players.forEach(p => { p.isHuman = true; });
  app.renderFromLocal();
  return true;
}
"""

LIVE_CHECK = r"""
() => {
  const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const visible = el => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };
  const overlap = (a, b) => {
    const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return dx > 0.6 && dy > 0.6 ? { dx: +dx.toFixed(1), dy: +dy.toFixed(1) } : null;
  };
  const tableEl = document.getElementById('mahjongTable');
  const table = rect(tableEl);
  const dial = rect(document.getElementById('machineConsole'));
  const rotated = window.__YIHUANG_APP__.isAutoLandscapeRotated();
  const logicalCenter = rotated ? (1 - (dial.left + dial.width / 2) / table.width) : ((dial.top + dial.height / 2) / table.height);
  const logicalW = rotated ? table.height : table.width;
  const logicalH = rotated ? table.width : table.height;
  const out = {
    viewport: [innerWidth, innerHeight],
    rotated,
    table: { w: +table.width.toFixed(1), h: +table.height.toFixed(1) },
    logicalTable: [+logicalW.toFixed(1), +logicalH.toFixed(1)],
    centerRatio: +(logicalCenter * 100).toFixed(3),
    consoleTransform: getComputedStyle(document.getElementById('machineConsole')).transform,
    dial: { w: +dial.width.toFixed(2), h: +dial.height.toFixed(2), ratio: +(dial.width / dial.height).toFixed(4) },
  };

  const ownTiles = [...document.querySelectorAll('#hand0 .hand-tile')].filter(visible);
  out.ownHand = {
    count: ownTiles.length,
    tiles: ownTiles.map(e => { const r = rect(e); return { w: +r.width.toFixed(2), h: +r.height.toFixed(2), area: +(r.width * r.height).toFixed(2) }; }),
    melds: [0, 1, 2, 3].map(s => document.querySelectorAll('#melds' + s + ' .meld-cell, #melds' + s + ' .meld-kakan-stack .meld-cell').length),
    meldGroups: [0, 1, 2, 3].map(s => document.querySelectorAll('#melds' + s + ' .meld-group').length),
  };
  out.actionBar = {
    visible: visible(document.getElementById('actionBar')),
    buttons: [...document.querySelectorAll('#actionBar button')].filter(visible).length,
  };
  out.tenpaiInfo = visible(document.getElementById('btnTenpaiInfo'));

  const wallInfo = {};
  for (const rel of [1, 2, 3]) {
    const svg = document.querySelector('#hand' + rel + ' .opp-wall-svg');
    if (svg) {
      const vb = svg.viewBox.baseVal;
      const r = rect(svg);
      const lw = rotated ? r.height : r.width;
      const lh = rotated ? r.width : r.height;
      const scale = Math.min(lw / vb.width, lh / vb.height);
      const isTop = rel === 2;
      const tileW = (isTop ? 26 : 39) * scale;
      const tileH = (isTop ? 50 : 26) * scale;
      wallInfo[rel] = {
        type: 'wall', rel, count: Number((svg.getAttribute('data-count') || 0)),
        viewBox: [vb.width, vb.height],
        rect: [+lw.toFixed(2), +lh.toFixed(2)],
        scale: +scale.toFixed(4),
        tileW: +tileW.toFixed(2), tileH: +tileH.toFixed(2),
        area: +(tileW * tileH).toFixed(2),
        heightLogical: +lh.toFixed(2),
        inTable: r.left >= table.left - 1 && r.right <= table.right + 1 && r.top >= table.top - 1 && r.bottom <= table.bottom + 1,
      };
    }
  }
  out.walls = wallInfo;
  // 顶部牌墙相对旧版 min(5.3cqw, 7.5cqh) 的放大比例。
  if (wallInfo[2]) {
    const baselineTop = Math.min(0.053 * logicalW, 0.075 * logicalH);
    out.topWallBaseline = +baselineTop.toFixed(2);
    out.topWallGrowRatio = +(wallInfo[2].heightLogical / baselineTop).toFixed(4);
  }

  out.rivers = [0, 1, 2, 3].map(rel => {
    const riverEl = document.getElementById('river' + rel);
    const cells = [...riverEl.querySelectorAll('.rv-cell')];
    const lines = [...riverEl.querySelectorAll('.river-line')].filter(visible);
    const lineRects = lines.map(line => {
      const rs = [...line.children].map(rect);
      return rs.length ? {
        left: Math.min(...rs.map(r => r.left)), right: Math.max(...rs.map(r => r.right)),
        top: Math.min(...rs.map(r => r.top)), bottom: Math.max(...rs.map(r => r.bottom)),
        sizes: rs.map(r => ({ w: +r.width.toFixed(2), h: +r.height.toFixed(2) }))
      } : null;
    }).filter(Boolean);
    let maxGap = 0;
    const checkGap = (a, b) => {
      const dx = Math.max(a.left - b.right, b.left - a.right);
      const dy = Math.max(a.top - b.bottom, b.top - a.bottom);
      const gap = Math.abs(Math.max(dx, dy));
      if (gap > maxGap) maxGap = gap;
    };
    for (const line of lines) {
      const cs = [...line.children].map(rect);
      for (let i = 1; i < cs.length; i++) checkGap(cs[i - 1], cs[i]);
    }
    for (let i = 1; i < lineRects.length; i++) checkGap(lineRects[i - 1], lineRects[i]);
    const firstCell = cells[0] ? rect(cells[0]) : null;
    const short = firstCell ? Math.min(firstCell.width, firstCell.height) : null;
    return {
      rel,
      lines: lines.length,
      lineCounts: lines.map(l => l.children.length),
      cells: cells.length,
      short: short ? +short.toFixed(2) : null,
      maxGap: +maxGap.toFixed(2),
      dial6Short: short ? +(dial.width - 6 * short).toFixed(2) : null,
    };
  });

  const riverCells = [...document.querySelectorAll('.rv-cell')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0.5 && r.height > 0.5; });
  const targets = new Map();
  const addTargets = (selector, label) => {
    document.querySelectorAll(selector).forEach((e, i) => {
      if (!visible(e)) return;
      targets.set(label + '#' + i, { r: rect(e), node: e });
    });
  };
  addTargets('#hand0 .hand-tile, #melds0 .meld-cell, #melds1 .meld-cell, #melds2 .meld-cell, #melds3 .meld-cell', 'ownOrMeld');
  addTargets('#actionBar, #waitBar, #btnTenpaiInfo, #furitenBadge', 'controls');
  addTargets('.seat-badge, .badge-tenpai-box', 'badge');
  addTargets('.opp-wall-svg, .opp-open-tile', 'opponentArea');
  addTargets('#commDock .dock-btn', 'dock');
  addTargets('#machineConsole', 'console');
  const riverIssues = [];
  for (const cell of riverCells) {
    const cr = rect(cell);
    for (const [key, t] of targets) {
      const ov = overlap(cr, t.r);
      if (ov) riverIssues.push({ river: cell.closest('.river-zone')?.id, target: key, ov });
    }
  }
  out.riverOverlaps = { count: riverIssues.length, items: riverIssues.slice(0, 12) };

  const badgeIssues = [];
  const badges = [...document.querySelectorAll('.seat-badge, .badge-tenpai-box')].filter(visible);
  const handNodes = [...document.querySelectorAll('#hand0 .hand-tile, .opp-wall-svg, .opp-open-tile, .meld-cell')].filter(visible);
  for (const b of badges) {
    const br = rect(b);
    for (const h of handNodes) {
      const ov = overlap(br, rect(h));
      if (ov) badgeIssues.push({ badge: b.id || b.className, hand: h.closest('[id]')?.id || h.className, ov });
    }
  }
  out.badgeHandOverlaps = { count: badgeIssues.length, items: badgeIssues.slice(0, 12) };

  const outOfTable = [...document.querySelectorAll('#hand0 .hand-tile, .opp-wall-svg, .opp-open-tile, .meld-cell, .rv-cell')].filter(visible).filter(e => {
    const r = rect(e);
    return r.left < table.left - 1 || r.right > table.right + 1 || r.top < table.top - 1 || r.bottom > table.bottom + 1;
  }).map(e => e.id || e.className);
  out.outOfTable = outOfTable.slice(0, 10);
  out.tenpaiBoxes = [...document.querySelectorAll('.badge-tenpai-box')].filter(visible).length;

  const gapFor = sel => {
    const els = [...document.querySelectorAll(sel)].filter(visible);
    let min = Infinity;
    for (const el of els) {
      const rs = [...el.children].filter(visible).map(rect);
      for (let i = 1; i < rs.length; i++) {
        const a = rs[i - 1], b = rs[i];
        const dx = Math.max(a.left - b.right, b.left - a.right);
        const dy = Math.max(a.top - b.bottom, b.top - a.bottom);
        const gap = Math.max(dx, dy);
        if (gap < min) min = gap;
      }
    }
    return Number.isFinite(min) ? +min.toFixed(2) : null;
  };
  out.gaps = {
    topRow: gapFor('#seat2 .seat-top-row'),
    seat1: gapFor('#hand1'),
    seat3: gapFor('#hand3'),
    bottomRow: gapFor('#seat0 .seat-bottom-row'),
    melds0: gapFor('#melds0'),
    melds1: gapFor('#melds1'),
    melds2: gapFor('#melds2'),
    melds3: gapFor('#melds3'),
  };
  const meldInternal = [];
  for (const group of document.querySelectorAll('.meld-group')) {
    const rs = [...group.children].filter(visible).map(rect);
    for (let i = 1; i < rs.length; i++) {
      const a = rs[i - 1], b = rs[i];
      const dx = Math.max(a.left - b.right, b.left - a.right);
      const dy = Math.max(a.top - b.bottom, b.top - a.bottom);
      meldInternal.push(Math.abs(Math.max(dx, dy)));
    }
  }
  out.meldInternalMaxGap = meldInternal.length ? +Math.max(...meldInternal).toFixed(2) : 0;
  return out;
}
"""

SYNTH_REPLAY = r"""
() => {
  const used = new Array(34).fill(0);
  const alloc = id => {
    if (id < 0 || id > 33 || used[id] >= 4) throw new Error('tile copy overflow id=' + id + ' used=' + used[id]);
    return id * 4 + used[id]++;
  };
  const players = [0, 1, 2, 3].map((_, i) => ({ s: 25000, h: [], d: [], m: [] }));
  const hands = [
    [9, 10, 11, 12],
    [0, 1, 2, 12, 13, 14, 33],
    [23, 24, 25, 26],
    [3, 4, 5, 13, 14, 15, 33],
  ];
  for (let s = 0; s < 4; s++) players[s].h = hands[s].map(alloc);
  const addMeld = (s, k, o, kt, ids, f) => {
    const t = ids.map(alloc);
    players[s].m.push({ k, o, kt: kt || null, t, c: o ? t[0] : null, f: o ? f : null });
  };
  addMeld(0, 'chi', 1, null, [0, 1, 2], 3);
  addMeld(0, 'pon', 1, null, [4, 4, 4], 2);
  addMeld(0, 'kan', 0, 'ankan', [6, 6, 6, 6], null);
  addMeld(1, 'pon', 1, null, [7, 7, 7], 0);
  addMeld(1, 'kan', 1, 'daiminkan', [8, 8, 8, 8], 2);
  addMeld(2, 'pon', 1, null, [27, 27, 27], 3);
  addMeld(2, 'kan', 1, 'kakan', [28, 28, 28, 28], 1);
  addMeld(2, 'chi', 1, null, [20, 21, 22], 3);
  addMeld(3, 'chi', 1, null, [24, 25, 26], 0);
  addMeld(3, 'kan', 1, 'kakan', [29, 29, 29, 29], 2);

  // 18 张/家三排牌河，并给四家各自保留至少一张听牌余张。
  const waitIds = new Set([9, 12, 23, 26, 33]);
  const discardIds = [];
  for (let id = 0; id < 34; id++) {
    const avail = 4 - used[id] - (waitIds.has(id) ? 1 : 0);
    for (let k = 0; k < avail && discardIds.length < 72; k++) discardIds.push(id);
  }
  if (discardIds.length !== 72) throw new Error('not enough tiles for rivers: ' + discardIds.length);
  discardIds.forEach((id, i) => {
    players[i % 4].d.push([alloc(id), 0]);
  });

  const snap = () => players.map(p => ({
    s: p.s,
    h: p.h.slice(),
    d: p.d.map(e => [e[0], e[1]]),
    m: p.m.map(m => ({ k: m.k, o: m.o, kt: m.kt, t: m.t.slice(), c: m.c, f: m.f })),
  }));
  const own = players[0].h;
  const steps = [];
  for (let d = 0; d < 3; d++) {
    const base = {
      seq: steps.length, label: '', tileId: null, jun: 18, totalDiscards: 72,
      wallPtrHead: 0, wallPtrTail: 0, wallRemain: 20 - d, currentSeat: 0, phase: 'TURN',
      splash: null, players: snap(),
    };
    steps.push(Object.assign({}, base, { kind: 'draw', seat: 0, lastDiscard: null }));
    steps.push(Object.assign({}, base, {
      seq: steps.length, kind: 'discard', seat: 0,
      lastDiscard: { seat: 0, uid: own[d] },
    }));
  }
  const names = ['东家', '南家', '西家', '北家'];
  const now = Date.now();
  const round = {
    version: 'yihuang-replay-v1',
    matchId: 'v11_synth_match',
    roundNumber: 0,
    id: 'v11_synth_round',
    timestamp: now,
    roundLabel: '第 1 局',
    dealerSeat: 0,
    names,
    initialScores: [25000, 25000, 25000, 25000],
    finalScores: [25000, 25000, 25000, 25000],
    deltas: [0, 0, 0, 0],
    summary: '',
    result: null,
    fair: null,
    steps,
  };
  const match = {
    version: 'yihuang-match-replay-v2',
    id: 'v11_synth_match',
    timestamp: now,
    names,
    rounds: [round],
  };
  localStorage.setItem('yihuang_match_replays_v2', JSON.stringify([match]));
  return { steps: steps.length, rivers: players.map(p => p.d.length), hands: players.map(p => p.h.length) };
}
"""

REPLAY_CHECK = r"""
() => {
  const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const visible = el => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };
  const overlap = (a, b) => {
    const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return dx > 0.6 && dy > 0.6 ? { dx: +dx.toFixed(1), dy: +dy.toFixed(1) } : null;
  };
  const tableEl = document.getElementById('mahjongTable');
  const table = rect(tableEl);
  const dial = rect(document.getElementById('machineConsole'));
  const rotated = window.__YIHUANG_APP__.isAutoLandscapeRotated();
  const logicalCenter = rotated ? (1 - (dial.left + dial.width / 2) / table.width) : ((dial.top + dial.height / 2) / table.height);
  const out = {
    viewport: [innerWidth, innerHeight],
    rotated,
    table: { w: +table.width.toFixed(1), h: +table.height.toFixed(1) },
    centerRatio: +(logicalCenter * 100).toFixed(3),
    consoleTransform: getComputedStyle(document.getElementById('machineConsole')).transform,
    dial: { w: +dial.width.toFixed(2), h: +dial.height.toFixed(2), ratio: +(dial.width / dial.height).toFixed(4) },
  };
  out.ownHandCount = [...document.querySelectorAll('#hand0 .hand-tile')].filter(visible).length;
  out.meldGroups = [0, 1, 2, 3].map(s => document.querySelectorAll('#melds' + s + ' .meld-group').length);
  out.openHands = [1, 2, 3].map(rel => {
    const tiles = [...document.querySelectorAll('#hand' + rel + ' .opp-open-tile')].filter(visible);
    const sizes = tiles.map(e => { const r = rect(e); return { w: +r.width.toFixed(2), h: +r.height.toFixed(2), area: +(r.width * r.height).toFixed(2) }; });
    return {
      rel,
      count: tiles.length,
      wrapper: !!document.querySelector('#hand' + rel + ' .opp-open-top, #hand' + rel + ' .opp-open-left, #hand' + rel + ' .opp-open-right'),
      areaMin: sizes.length ? Math.min(...sizes.map(s => s.area)) : 0,
      areaMax: sizes.length ? Math.max(...sizes.map(s => s.area)) : 0,
      sizes,
    };
  });
  out.hiddenWalls = [1, 2, 3].map(rel => {
    const svg = document.querySelector('#hand' + rel + ' .opp-wall-svg');
    if (!svg) return null;
    const vb = svg.viewBox.baseVal;
    const r = rect(svg);
    const lw = rotated ? r.height : r.width;
    const lh = rotated ? r.width : r.height;
    const scale = Math.min(lw / vb.width, lh / vb.height);
    const isTop = rel === 2;
    const tileW = (isTop ? 26 : 39) * scale;
    const tileH = (isTop ? 50 : 26) * scale;
    return { rel, area: +(tileW * tileH).toFixed(2) };
  }).filter(Boolean);

  out.rivers = [0, 1, 2, 3].map(rel => {
    const riverEl = document.getElementById('river' + rel);
    const cells = [...riverEl.querySelectorAll('.rv-cell')];
    const lines = [...riverEl.querySelectorAll('.river-line')].filter(visible);
    const lineRects = lines.map(line => {
      const rs = [...line.children].map(rect);
      return rs.length ? {
        left: Math.min(...rs.map(r => r.left)), right: Math.max(...rs.map(r => r.right)),
        top: Math.min(...rs.map(r => r.top)), bottom: Math.max(...rs.map(r => r.bottom)),
      } : null;
    }).filter(Boolean);
    let maxGap = 0;
    const checkGap = (a, b) => {
      const dx = Math.max(a.left - b.right, b.left - a.right);
      const dy = Math.max(a.top - b.bottom, b.top - a.bottom);
      const gap = Math.abs(Math.max(dx, dy));
      if (gap > maxGap) maxGap = gap;
    };
    for (const line of lines) {
      const cs = [...line.children].map(rect);
      for (let i = 1; i < cs.length; i++) checkGap(cs[i - 1], cs[i]);
    }
    for (let i = 1; i < lineRects.length; i++) checkGap(lineRects[i - 1], lineRects[i]);
    const firstCell = cells[0] ? rect(cells[0]) : null;
    const short = firstCell ? Math.min(firstCell.width, firstCell.height) : null;
    return {
      rel,
      lines: lines.length,
      lineCounts: lines.map(l => l.children.length),
      cells: cells.length,
      short: short ? +short.toFixed(2) : null,
      maxGap: +maxGap.toFixed(2),
      dial6Short: short ? +(dial.width - 6 * short).toFixed(2) : null,
    };
  });

  const riverCells = [...document.querySelectorAll('.rv-cell')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0.5 && r.height > 0.5; });
  const overlays = new Map();
  const addOverlays = (selector, label) => {
    document.querySelectorAll(selector).forEach((e, i) => {
      if (!visible(e)) return;
      overlays.set(label + '#' + i, { r: rect(e), node: e, label: e.id || e.className });
    });
  };
  addOverlays('#replayBar, #repRatings, #repDiffNav, #btnRepToolbarToggle, #btnRepWrenchTab, #btnRepExit, #btnRepMaka, #btnRepTenpaiToggle, #btnRepPlay, #btnRepPrev, #btnRepNext, #btnRepPrevRound, #btnRepNextRound, #btnRepPrevJun, #btnRepNextJun, #btnRepPrevDiff, #btnRepNextDiff, #repRoundSelect, #replayScrub, #btnRepWall, #btnRepSpeed', 'overlay');
  const uiTargets = new Map();
  const addUi = (selector, label) => {
    document.querySelectorAll(selector).forEach((e, i) => {
      if (!visible(e)) return;
      uiTargets.set(label + '#' + i, { r: rect(e), node: e });
    });
  };
  addUi('#hand0 .hand-tile, #melds0 .meld-cell, #melds1 .meld-cell, #melds2 .meld-cell, #melds3 .meld-cell', 'ownOrMeld');
  addUi('.opp-open-tile, .opp-wall-svg', 'opponentHand');
  addUi('.seat-badge, .badge-tenpai-box', 'badge');
  addUi('#machineConsole', 'console');

  const riverIssues = [];
  for (const cell of riverCells) {
    const cr = rect(cell);
    for (const [key, t] of uiTargets) {
      const ov = overlap(cr, t.r);
      if (ov) riverIssues.push({ river: cell.closest('.river-zone')?.id, target: key, ov });
    }
    for (const [key, t] of overlays) {
      const ov = overlap(cr, t.r);
      if (ov) riverIssues.push({ river: cell.closest('.river-zone')?.id, target: key, ov });
    }
  }
  out.riverOverlaps = { count: riverIssues.length, items: riverIssues.slice(0, 12) };

  const contentSelectors = '.hand-tile, .opp-open-tile, .meld-cell, .rv-cell, .seat-badge, .badge-tenpai-box, .rep-pick, .rep-played';
  const contents = [...document.querySelectorAll(contentSelectors)].filter(visible);
  const overlayIssues = [];
  for (const [key, o] of overlays) {
    for (const c of contents) {
      const ov = overlap(o.r, rect(c));
      if (ov) overlayIssues.push({ overlay: key, content: c.closest('[id]')?.id || c.className, ov });
    }
  }
  out.overlayOverlaps = { count: overlayIssues.length, items: overlayIssues.slice(0, 16) };

  const badgeIssues = [];
  const badges = [...document.querySelectorAll('.seat-badge, .badge-tenpai-box')].filter(visible);
  const handNodes = [...document.querySelectorAll('.hand-tile, .opp-open-tile, .meld-cell, .rv-cell')].filter(visible);
  for (const b of badges) {
    const br = rect(b);
    for (const h of handNodes) {
      const ov = overlap(br, rect(h));
      if (ov) badgeIssues.push({ badge: b.id || b.className, hand: h.closest('[id]')?.id || h.className, ov });
    }
  }
  out.badgeOverlaps = { count: badgeIssues.length, items: badgeIssues.slice(0, 12) };

  out.outOfTable = [...document.querySelectorAll('.hand-tile, .opp-open-tile, .meld-cell, .rv-cell, .rep-pick, .rep-played')].filter(visible).filter(e => {
    const r = rect(e);
    return r.left < table.left - 1 || r.right > table.right + 1 || r.top < table.top - 1 || r.bottom > table.bottom + 1;
  }).map(e => e.id || e.className).slice(0, 10);
  out.tenpaiBoxes = [...document.querySelectorAll('.badge-tenpai-box')].filter(visible).map(e => e.textContent.trim());
  out.aiTags = [...document.querySelectorAll('#hand0 .rep-pick')].filter(visible).map(e => e.textContent.trim());
  out.playedTags = [...document.querySelectorAll('#hand0 .rep-played')].filter(visible).map(e => e.textContent.trim());
  out.tagOverflow = [...document.querySelectorAll('.rep-pick')].filter(e => e.scrollWidth > e.clientWidth + 1).length;
  out.ratingsOverflow = document.getElementById('repRatings').scrollWidth > document.getElementById('repRatings').clientWidth + 1;

  const controlsBad = [...document.querySelectorAll('#replayBar button, #repRoundSelect, #replayScrub, .rep-diamond-btn, #btnRepExit, #btnRepWrenchTab, #btnRepMaka, #repRatings, #repDiffNav button')].filter(visible).filter(e => {
    const r = e.getBoundingClientRect();
    if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) return true;
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return !e.contains(hit);
  }).map(e => e.id || e.className);
  out.controlsBlocked = controlsBad.slice(0, 12);

  const gapFor = sel => {
    const els = [...document.querySelectorAll(sel)].filter(visible);
    let min = Infinity;
    for (const el of els) {
      const rs = [...el.children].filter(visible).map(rect);
      for (let i = 1; i < rs.length; i++) {
        const a = rs[i - 1], b = rs[i];
        const dx = Math.max(a.left - b.right, b.left - a.right);
        const dy = Math.max(a.top - b.bottom, b.top - a.bottom);
        const gap = Math.max(dx, dy);
        if (gap < min) min = gap;
      }
    }
    return Number.isFinite(min) ? +min.toFixed(2) : null;
  };
  out.gaps = {
    topRow: gapFor('#seat2 .seat-top-row'),
    seat1: gapFor('#hand1'),
    seat3: gapFor('#hand3'),
    bottomRow: gapFor('#seat0 .seat-bottom-row'),
    melds0: gapFor('#melds0'),
    melds1: gapFor('#melds1'),
    melds2: gapFor('#melds2'),
    melds3: gapFor('#melds3'),
  };
  return out;
}
"""


def assert_live_common(r, w, h, tag):
    assert abs(r['table']['w'] - w) <= 1 and abs(r['table']['h'] - h) <= 1, (tag, w, h, 'table', r['table'])
    assert r['rotated'] == (w < h and w <= 760), (tag, w, h, 'rotated', r['rotated'])
    assert 45.0 <= r['centerRatio'] <= 46.0, (tag, w, h, 'center', r['centerRatio'])
    assert r['consoleTransform'] in ('none', 'matrix(1, 0, 0, 1, 0, 0)'), (tag, w, h, 'console transform', r['consoleTransform'])
    assert abs(r['dial']['ratio'] - 1) <= 0.002, (tag, w, h, 'dial square', r['dial'])
    assert r['riverOverlaps']['count'] == 0, (tag, w, h, 'river overlaps', r['riverOverlaps'])
    assert r['badgeHandOverlaps']['count'] == 0, (tag, w, h, 'badge overlaps', r['badgeHandOverlaps'])
    assert not r['outOfTable'], (tag, w, h, 'out of table', r['outOfTable'])
    for river in r['rivers']:
        if river['cells'] == 0:
            continue
        assert abs(river['maxGap']) <= 0.35, (tag, w, h, 'river gap', river)
        assert abs(river['dial6Short']) <= 0.5, (tag, w, h, 'dial vs river', river)
        assert river['lines'] <= 3, (tag, w, h, 'river lines', river)
    if r['walls']:
        top = r['walls'].get('2')
        sides = [r['walls'].get('1'), r['walls'].get('3')]
        assert top and all(sides), (tag, w, h, 'walls', r['walls'])
        areas = [top['area']] + [s['area'] for s in sides]
        diff = max(areas) / min(areas)
        assert diff <= 1.15, (tag, w, h, 'top/side hidden visual area diff', diff, r['walls'])
        assert 1.20 <= r['topWallGrowRatio'] <= 1.30, (tag, w, h, 'top wall enlargement', r['topWallGrowRatio'])
        for wall in [top] + sides:
            assert wall['inTable'], (tag, w, h, 'wall out of table', wall)
        # 摸/碰/杠后剩余暗手不缩小明显：在下方按分辨率对比 early/late 的单张牌面积。
        assert abs(sides[0]['area'] - sides[1]['area']) / max(sides[0]['area'], sides[1]['area']) <= 0.02, (tag, w, h, 'left/right hidden symmetry', sides)


def run():
    proc = subprocess.Popen(['node', '-e', SERVER], stdout=subprocess.PIPE, text=True)
    base_url = 'http://127.0.0.1:' + proc.stdout.readline().strip()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel='msedge', headless=True)
            page = browser.new_page(viewport={'width': 844, 'height': 390})
            page.set_default_timeout(6000)
            page_errors = []
            page.on('pageerror', lambda e: page_errors.append(str(e)))
            page.goto(base_url)
            page.wait_for_function('window.__YIHUANG_APP__ && typeof window.__YIHUANG_APP__.startLocalGame === "function"')

            # ---------- 实战：开局完整手牌 / 中盘两排牌河 / 后期三排牌河+四家多副露 ----------
            states = {}
            for scenario in ('early', 'mid', 'late'):
                page.evaluate(LIVE_INJECT, scenario)
                page.wait_for_timeout(360)
                states[scenario] = {}
                for w, h in LIVE_VIEWPORTS:
                    page.set_viewport_size({'width': w, 'height': h})
                    page.wait_for_timeout(140)
                    r = page.evaluate(LIVE_CHECK)
                    states[scenario][(w, h)] = r
                    tag = f'live/{scenario}'
                    assert_live_common(r, w, h, tag)
                    if scenario == 'early':
                        assert r['ownHand']['count'] == 14, (tag, w, h, 'own hand', r['ownHand']['count'])
                        assert r['ownHand']['melds'] == [0, 0, 0, 0], (tag, w, h, 'early melds', r['ownHand']['melds'])
                        assert all(x['cells'] == 0 for x in r['rivers']), (tag, w, h, 'early rivers', r['rivers'])
                    elif scenario == 'mid':
                        assert r['ownHand']['count'] == 14, (tag, w, h, 'mid own hand', r['ownHand']['count'])
                        assert all(x['lines'] == 2 and x['cells'] == 10 for x in r['rivers']), (tag, w, h, 'mid rivers', r['rivers'])
                    else:
                        assert r['ownHand']['count'] == 4, (tag, w, h, 'late own hand', r['ownHand']['count'])
                        assert r['ownHand']['meldGroups'] == [3, 2, 3, 2], (tag, w, h, 'late meld groups', r['ownHand']['meldGroups'])
                        assert all(x['lines'] == 3 and x['cells'] == 18 for x in r['rivers']), (tag, w, h, 'late rivers', r['rivers'])
                        assert r['actionBar']['visible'] and r['actionBar']['buttons'] == 4, (tag, w, h, 'action bar', r['actionBar'])
                        assert r['tenpaiInfo'], (tag, w, h, 'tenpai info', r['tenpaiInfo'])
                        for k, v in r['gaps'].items():
                            if v is not None:
                                assert v >= 1.5, (tag, w, h, 'row spacing', k, v)
                        assert r['meldInternalMaxGap'] <= 0.35, (tag, w, h, 'meld internal gap', r['meldInternalMaxGap'])

            # 同一个分辨率下，表盘中心不因牌河/副露变化而漂移；自己的手牌尺寸跨阶段不变。
            for w, h in LIVE_VIEWPORTS:
                centers = [states[s][(w, h)]['centerRatio'] for s in ('early', 'mid', 'late')]
                assert max(centers) - min(centers) <= 0.08, (w, h, 'center drift', centers)
                early_hand = states['early'][(w, h)]['ownHand']
                mid_hand = states['mid'][(w, h)]['ownHand']
                late_hand = states['late'][(w, h)]['ownHand']
                assert early_hand['tiles'] and mid_hand['tiles'] and late_hand['tiles']
                for field in ('w', 'h', 'area'):
                    vals = [early_hand['tiles'][0][field], mid_hand['tiles'][0][field], late_hand['tiles'][0][field]]
                    assert max(vals) - min(vals) <= 0.8, (w, h, 'own hand size drift', field, vals)
                # 碰/杠后对手剩余暗手不缩小：对比 early(13张) 与 late(7/4张) 单张牌视觉面积。
                early_walls = states['early'][(w, h)]['walls']
                late_walls = states['late'][(w, h)]['walls']
                for rel in (1, 2, 3):
                    ratio = late_walls[str(rel)]['area'] / early_walls[str(rel)]['area']
                    assert 0.97 <= ratio <= 1.03, (w, h, 'hidden wall shrink after meld', rel, ratio, early_walls[str(rel)], late_walls[str(rel)])
            print('live layout OK:', len(LIVE_VIEWPORTS), 'viewports x 3 states')
            print('center ratios:', {f'{w}x{h}': states['late'][(w, h)]['centerRatio'] for w, h in LIVE_VIEWPORTS})
            print('top wall grow:', {f'{w}x{h}': states['late'][(w, h)]['topWallGrowRatio'] for w, h in LIVE_VIEWPORTS})

            # ---------- 回放：四家明牌 + 多副露/杠 + 三排牌河 + AI 概率/差异 + 听牌提示 ----------
            page2 = browser.new_page(viewport={'width': 844, 'height': 390})
            page2.set_default_timeout(8000)
            page2.on('pageerror', lambda e: page_errors.append(str(e)))
            page2.goto(base_url)
            page2.wait_for_function('window.__YIHUANG_APP__')
            info = page2.evaluate(SYNTH_REPLAY)
            assert info['steps'] == 6 and info['rivers'] == [18, 18, 18, 18], info
            page2.click('#btnHallReplays')
            page2.get_by_text('全场回放', exact=True).first.click()
            page2.wait_for_selector('#replayBar')
            page2.click('#btnRepMaka')
            page2.wait_for_function("""() => {
                const nav = document.getElementById('repDiffNav');
                const ratings = document.getElementById('repRatings');
                const advice = document.getElementById('replayAdvice');
                return nav && !nav.classList.contains('hidden') && ratings && !ratings.classList.contains('hidden') &&
                    advice && advice.textContent.startsWith('AI · ') && !advice.textContent.includes('等待') && !advice.textContent.includes('加载');
            }""")
            initial_ui = page2.evaluate("""() => ({
                aiTags: [...document.querySelectorAll('#hand0 .rep-pick')].map(e => e.textContent.trim()),
                played: [...document.querySelectorAll('#hand0 .rep-played')].map(e => e.textContent.trim()),
                tenpai: [...document.querySelectorAll('.badge-tenpai-box:not(.hidden)')].map(e => e.textContent.trim()),
                nextDiffDisabled: document.getElementById('btnRepNextDiff').disabled,
                openCounts: [1,2,3].map(r => document.querySelectorAll('#hand'+r+' .opp-open-tile').length),
                melds: [0,1,2,3].map(s => document.querySelectorAll('#melds'+s+' .meld-group').length),
            })""")
            assert len(initial_ui['aiTags']) >= 1, initial_ui
            assert all(int(t.rstrip('%')) >= 5 for t in initial_ui['aiTags']), initial_ui
            assert initial_ui['played'] == ['我打'], initial_ui
            assert len(initial_ui['tenpai']) == 4, initial_ui
            assert not initial_ui['nextDiffDisabled'], initial_ui
            assert initial_ui['openCounts'] == [7, 4, 7], initial_ui
            assert initial_ui['melds'] == [3, 2, 3, 2], initial_ui

            # 差异按钮可前后跳转并停止播放：0 -> 2 -> 4 -> 2。
            start_pos = page2.evaluate('Number(document.getElementById("replayScrub").value)')
            page2.click('#btnRepPlay')
            page2.click('#btnRepNextDiff')
            jumped_pos = page2.evaluate('Number(document.getElementById("replayScrub").value)')
            assert jumped_pos > start_pos and jumped_pos % 2 == 0, (start_pos, jumped_pos)
            assert page2.get_attribute('#btnRepPlay', 'aria-pressed') == 'false'
            page2.click('#btnRepNextDiff')
            jumped_pos2 = page2.evaluate('Number(document.getElementById("replayScrub").value)')
            assert jumped_pos2 > jumped_pos, (jumped_pos, jumped_pos2)
            assert page2.evaluate('document.getElementById("btnRepNextDiff").disabled')
            page2.click('#btnRepPrevDiff')
            back_pos = page2.evaluate('Number(document.getElementById("replayScrub").value)')
            assert back_pos == jumped_pos, (jumped_pos, back_pos)
            assert page2.evaluate('document.getElementById("btnRepPrevDiff").disabled')
            page2.click('#btnRepNextDiff')
            assert page2.evaluate('Number(document.getElementById("replayScrub").value)') == jumped_pos2
            print('replay AI/diff/tenpai/controls initial OK', {k: initial_ui[k] for k in ('aiTags', 'played', 'nextDiffDisabled', 'openCounts', 'melds')}, 'tenpai', len(initial_ui['tenpai']))

            replay_results = {}
            for w, h in LIVE_VIEWPORTS:
                page2.set_viewport_size({'width': w, 'height': h})
                page2.wait_for_timeout(180)
                r = page2.evaluate(REPLAY_CHECK)
                replay_results[(w, h)] = r
                tag = 'replay'
                assert abs(r['table']['w'] - w) <= 1 and abs(r['table']['h'] - h) <= 1, (tag, w, h, 'table', r['table'])
                assert r['rotated'] == (w < h and w <= 760), (tag, w, h, 'rotated')
                assert 45.0 <= r['centerRatio'] <= 46.0, (tag, w, h, 'center', r['centerRatio'])
                assert r['consoleTransform'] in ('none', 'matrix(1, 0, 0, 1, 0, 0)'), (tag, w, h, 'transform')
                assert abs(r['dial']['ratio'] - 1) <= 0.002, (tag, w, h, 'dial square')
                assert r['ownHandCount'] == 4, (tag, w, h, 'own hand', r['ownHandCount'])
                assert r['meldGroups'] == [3, 2, 3, 2], (tag, w, h, 'melds', r['meldGroups'])
                for op in r['openHands']:
                    assert op['wrapper'], (tag, w, h, 'open wrapper', op)
                areas = []
                for op in r['openHands']:
                    areas += [op['areaMin'], op['areaMax']]
                assert min(areas) > 0
                assert max(areas) / min(areas) <= 1.15, (tag, w, h, 'open tile visual area diff', max(areas) / min(areas), r['openHands'])
                assert all(x['lines'] == 3 and x['cells'] == 18 for x in r['rivers']), (tag, w, h, 'rivers', r['rivers'])
                for river in r['rivers']:
                    assert abs(river['maxGap']) <= 0.35, (tag, w, h, 'river gap', river)
                    assert abs(river['dial6Short']) <= 0.5, (tag, w, h, 'dial river', river)
                assert r['riverOverlaps']['count'] == 0, (tag, w, h, 'river overlaps', r['riverOverlaps'])
                assert r['overlayOverlaps']['count'] == 0, (tag, w, h, 'overlay overlaps', r['overlayOverlaps'])
                assert r['badgeOverlaps']['count'] == 0, (tag, w, h, 'badge overlaps', r['badgeOverlaps'])
                assert not r['outOfTable'], (tag, w, h, 'out of table', r['outOfTable'])
                assert len(r['tenpaiBoxes']) == 4, (tag, w, h, 'tenpai', r['tenpaiBoxes'])
                assert len(r['aiTags']) >= 1 and all(int(t.rstrip('%')) >= 5 for t in r['aiTags']), (tag, w, h, 'ai tags', r['aiTags'])
                assert r['playedTags'] == ['我打'], (tag, w, h, 'played', r['playedTags'])
                assert r['tagOverflow'] == 0, (tag, w, h, 'tag overflow')
                assert not r['ratingsOverflow'], (tag, w, h, 'ratings overflow')
                assert not r['controlsBlocked'], (tag, w, h, 'controls blocked', r['controlsBlocked'])
                for k, v in r['gaps'].items():
                    if v is not None:
                        assert v >= 1.2, (tag, w, h, 'row spacing', k, v)
            print('replay layout OK:', len(LIVE_VIEWPORTS), 'viewports')
            print('replay center ratios:', {f'{w}x{h}': replay_results[(w, h)]['centerRatio'] for w, h in LIVE_VIEWPORTS})

            # 四家视角切换：每个视角的主视角手牌都是明牌/副露/牌河无遮挡。
            for seat in (1, 2, 3):
                page2.set_viewport_size({'width': 844, 'height': 390})
                page2.click(f'#seatBadge{seat}')
                page2.wait_for_timeout(160)
                r = page2.evaluate(REPLAY_CHECK)
                assert r['centerRatio'] >= 45 and r['centerRatio'] <= 46, (seat, 'center')
                assert r['riverOverlaps']['count'] == 0, (seat, 'river overlaps', r['riverOverlaps'])
                assert r['overlayOverlaps']['count'] == 0, (seat, 'overlay overlaps', r['overlayOverlaps'])
                assert r['badgeOverlaps']['count'] == 0, (seat, 'badge overlaps', r['badgeOverlaps'])
                assert not r['outOfTable'], (seat, 'out of table', r['outOfTable'])
                assert not r['controlsBlocked'], (seat, 'controls blocked', r['controlsBlocked'])
                page2.click(f'#seatBadge{seat}')

            # 回放关闭明牌后，暗牌牌墙与明牌单张视觉面积仍在 15% 内。
            page2.set_viewport_size({'width': 844, 'height': 390})
            page2.click('#btnRepWrenchTab')
            page2.click('#btnRepOptOpenHands')
            page2.wait_for_timeout(120)
            hidden_r = page2.evaluate(REPLAY_CHECK)
            assert hidden_r['openHands'] and all(op['count'] == 0 for op in hidden_r['openHands']), hidden_r['openHands']
            assert len(hidden_r['hiddenWalls']) == 3, hidden_r['hiddenWalls']
            hidden_areas = [x['area'] for x in hidden_r['hiddenWalls']]
            assert max(hidden_areas) / min(hidden_areas) <= 1.15, hidden_areas
            page2.click('#btnRepOptOpenHands')
            page2.click('#btnRepWrenchTab')

            assert not page_errors, page_errors
            browser.close()
    finally:
        proc.terminate()


if __name__ == '__main__':
    run()
