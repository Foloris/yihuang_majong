/* 宜黄红五 · 极简增量渲染前端（无说明文字、无弹窗、发牌动画与质感合成音效） */
(function () {
  'use strict';

  const H = window.Hongwu;
  if (!H) return;

  const PROFILE_KEY = 'yihuang_profile_v1';
  const AVATAR_MAP = {
    './img/avatars/av1.svg': './img/avatars/openmoji-1F43C.svg',
    './img/avatars/av2.svg': './img/avatars/openmoji-1F431.svg',
    './img/avatars/av3.svg': './img/avatars/openmoji-1F436.svg',
    './img/avatars/av4.svg': './img/avatars/openmoji-1F430.svg',
    './img/avatars/av5.svg': './img/avatars/openmoji-1F43B.svg',
    './img/avatars/av6.svg': './img/avatars/openmoji-1F98A.svg'
  };
  const AI_AVATARS = [
    './img/avatars/openmoji-1F431.svg',
    './img/avatars/openmoji-1F436.svg',
    './img/avatars/openmoji-1F430.svg'
  ];

  function loadProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        const av = AVATAR_MAP[p.avatar] || p.avatar || './img/avatars/openmoji-1F43C.svg';
        return { name: String(p.nickname || '玩家').trim() || '玩家', avatar: av };
      }
    } catch (_) {}
    return { name: '玩家', avatar: './img/avatars/openmoji-1F43C.svg' };
  }

  /* ------------------------ Web Audio 质感扑克合成音效 ------------------------ */
  let soundEnabled = true;
  let audioCtx = null;
  let noiseBuf = null;

  function ctx() {
    if (!soundEnabled) return null;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      return audioCtx;
    } catch (_) {
      return null;
    }
  }

  function unlockAudio() {
    const c = ctx();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
  }
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  window.addEventListener('keydown', unlockAudio, { passive: true });

  function getNoiseBuffer(c) {
    if (noiseBuf && noiseBuf.sampleRate === c.sampleRate) return noiseBuf;
    const len = Math.floor(c.sampleRate * 0.25);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    noiseBuf = buf;
    return buf;
  }

  function tone(freq, dur, type = 'sine', gainVal = 0.08, delay = 0, freqEnd = null) {
    const c = ctx();
    if (!c) return;
    const now = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, now);
    if (freqEnd != null) o.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + dur);
    g.gain.setValueAtTime(0.0008, now);
    g.gain.linearRampToValueAtTime(gainVal, now + Math.min(0.012, dur * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    o.connect(g);
    g.connect(c.destination);
    o.start(now);
    o.stop(now + dur + 0.02);
  }

  function noiseBurst(dur, filterFreq, q, gainVal, delay = 0, filterType = 'bandpass') {
    const c = ctx();
    if (!c) return;
    const now = c.currentTime + delay;
    const src = c.createBufferSource();
    src.buffer = getNoiseBuffer(c);
    const flt = c.createBiquadFilter();
    flt.type = filterType;
    flt.frequency.setValueAtTime(filterFreq, now);
    flt.Q.setValueAtTime(q, now);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0008, now);
    g.gain.linearRampToValueAtTime(gainVal, now + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(flt);
    flt.connect(g);
    g.connect(c.destination);
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  const sfx = {
    deal: () => {
      noiseBurst(0.028, 2300, 1.4, 0.055);
      tone(920, 0.022, 'sine', 0.022, 0, 600);
    },
    select: (up = true) => {
      noiseBurst(0.022, 2600, 1.8, 0.032);
      tone(up ? 720 : 540, 0.036, 'triangle', 0.038, 0, up ? 840 : 450);
    },
    sort: () => {
      for (let i = 0; i < 3; i++) {
        noiseBurst(0.025, 2200 + i * 220, 1.5, 0.04, i * 0.026);
      }
    },
    play: (count = 1) => {
      noiseBurst(0.055, 1100, 0.9, 0.11);
      tone(195, 0.07, 'sine', 0.085, 0, 112);
      if (count >= 2) {
        noiseBurst(0.045, 1650, 1.1, 0.08, 0.032);
        tone(390, 0.055, 'triangle', 0.045, 0.032, 460);
      }
      if (count >= 5) {
        noiseBurst(0.045, 2000, 1.2, 0.07, 0.065);
        tone(520, 0.065, 'sine', 0.045, 0.065, 640);
      }
    },
    pass: () => {
      tone(275, 0.06, 'sine', 0.042, 0, 225);
      tone(215, 0.08, 'sine', 0.036, 0.045, 175);
    },
    bomb: () => {
      noiseBurst(0.22, 420, 0.7, 0.22, 0, 'lowpass');
      tone(145, 0.34, 'sine', 0.18, 0, 42);
      tone(92, 0.28, 'triangle', 0.12, 0.02, 36);
      tone(523, 0.16, 'triangle', 0.07, 0.06);
      tone(659, 0.18, 'sine', 0.065, 0.10);
      tone(784, 0.24, 'sine', 0.065, 0.14);
    },
    capture: () => {
      tone(880, 0.11, 'sine', 0.055);
      tone(1175, 0.16, 'sine', 0.055, 0.05);
    },
    reveal: () => {
      tone(523, 0.11, 'triangle', 0.075);
      tone(659, 0.13, 'triangle', 0.075, 0.075);
      tone(784, 0.22, 'sine', 0.085, 0.15);
    },
    win: (didWin = true) => {
      if (didWin) {
        tone(523, 0.13, 'triangle', 0.085);
        tone(659, 0.13, 'triangle', 0.085, 0.09);
        tone(784, 0.15, 'triangle', 0.09, 0.18);
        tone(1046, 0.32, 'sine', 0.095, 0.27);
      } else {
        tone(392, 0.14, 'sine', 0.065);
        tone(349, 0.14, 'sine', 0.06, 0.11);
        tone(294, 0.26, 'sine', 0.06, 0.22);
      }
    }
  };

  /* ------------------------ 极简单色扑克符号 ------------------------ */
  const SUIT_PATHS = {
    0: '<path d="M50 8 L88 50 L50 92 L12 50 Z"/>',
    1: '<path d="M50 10 C38 10 29 19 29 31 C29 36 31 41 34 44 C22 42 12 51 12 63 C12 75 22 84 34 84 C40 84 44 82 47 78 C46 84 44 89 40 93 L60 93 C56 89 54 84 53 78 C56 82 60 84 66 84 C78 84 88 75 88 63 C88 51 78 42 66 44 C69 41 71 36 71 31 C71 19 62 10 50 10 Z"/>',
    2: '<path d="M50 88 C47 85 11 58 11 33 C11 19 22 10 34 10 C42 10 47 15 50 22 C53 15 58 10 66 10 C78 10 89 19 89 33 C89 58 53 85 50 88 Z"/>',
    3: '<path d="M50 8 C46 15 13 42 13 61 C13 73 23 81 34 81 C40 81 44 78 47 74 C46 82 43 88 37 93 L63 93 C57 88 54 82 53 74 C56 78 60 81 66 81 C77 81 87 73 87 61 C87 42 54 15 50 8 Z"/>'
  };
  const STAR_PATH = '<path d="M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14l-5-4.87 7.1-1.01z"/>';

  function suitSvg(suit, cls) {
    return `<svg class="${cls}" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">${SUIT_PATHS[suit] || ''}</svg>`;
  }

  function jokerStarSvg(cls) {
    return `<svg class="${cls}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${STAR_PATH}</svg>`;
  }

  function renderCardEl(card, friendKey, interactive, isMateCard) {
    const div = document.createElement('div');
    const isJoker = card.suit === H.SUIT_JOKER;
    div.className = 'hw-card';
    if (card.rank === 17) div.classList.add('is-joker-big');
    else if (card.rank === 16) div.classList.add('is-joker-small');
    else if (card.isRed) div.classList.add('is-red');

    const isFriend = isMateCard || !!(friendKey && H.cardKey(card) === friendKey);
    if (isFriend) div.classList.add('is-friend');
    if (interactive && selectedIds.has(card.id)) div.classList.add('is-selected');
    div.dataset.id = String(card.id);
    div.setAttribute('aria-label', H.cardFullName(card));

    const rail = document.createElement('div');
    rail.className = 'hw-card-rail';
    if (isJoker) {
      const jl = document.createElement('span');
      jl.className = 'hw-card-joker-label';
      jl.textContent = card.rank === 17 ? '大王' : '小王';
      rail.appendChild(jl);
      const sWrap = document.createElement('span');
      sWrap.innerHTML = jokerStarSvg('hw-card-joker-star');
      rail.appendChild(sWrap.firstChild);
    } else {
      const rSpan = document.createElement('span');
      rSpan.className = card.rank === 10 ? 'hw-card-rank is-ten' : 'hw-card-rank';
      rSpan.textContent = H.RANK_LABELS[card.rank];
      rail.appendChild(rSpan);
      const sWrap = document.createElement('span');
      sWrap.innerHTML = suitSvg(card.suit, 'hw-card-suit-sm');
      rail.appendChild(sWrap.firstChild);
    }
    div.appendChild(rail);

    const art = document.createElement('div');
    art.className = 'hw-card-art';
    art.innerHTML = isJoker ? jokerStarSvg('') : suitSvg(card.suit, '');
    div.appendChild(art);

    return div;
  }

  /* ------------------------ DOM 引用 ------------------------ */
  const el = {
    roundLabel: document.getElementById('hwRoundLabel'),
    friendChip: document.getElementById('hwFriendChip'),
    friendMini: document.getElementById('hwFriendMini'),
    dealLayer: document.getElementById('hwDealLayer'),
    potBadge: document.getElementById('hwPotBadge'),
    potVal: document.getElementById('hwPotVal'),
    badges: [0, 1, 2, 3].map(i => document.getElementById('hwBadge' + i)),
    played: [0, 1, 2, 3].map(i => document.getElementById('hwPlayed' + i)),
    hand: document.getElementById('hwHand'),
    duBar: document.getElementById('hwDuBar'),
    playBar: document.getElementById('hwPlayBar'),
    btnDuYes: document.getElementById('hwBtnDuYes'),
    btnDuNo: document.getElementById('hwBtnDuNo'),
    btnPass: document.getElementById('hwBtnPass'),
    btnPlay: document.getElementById('hwBtnPlay'),
    btnClearSel: document.getElementById('hwBtnClearSel'),
    btnSort: document.getElementById('hwBtnSort'),
    btnRules: document.getElementById('hwBtnRules'),
    btnCloseRules: document.getElementById('hwBtnCloseRules'),
    rulesDrawer: document.getElementById('hwRulesDrawer'),
    btnSound: document.getElementById('hwBtnSound'),
    btnRestart: document.getElementById('hwBtnRestart'),
    roundSummary: document.getElementById('hwRoundSummary'),
    resTitle: document.getElementById('hwResTitle'),
    resReason: document.getElementById('hwResReason'),
    resTeamBar: document.getElementById('hwResTeamBar'),
    resRows: document.getElementById('hwResRows'),
    btnNextRound: document.getElementById('hwBtnNextRound')
  };

  const profile = loadProfile();
  const names = [profile.name, '雀士·东', '雀士·北', '雀士·西'];
  const avatars = [profile.avatar, ...AI_AVATARS];

  let game = new H.HongwuGame({ names, humanSeats: [0] });
  let selectedIds = new Set();
  let sortMode = 'rank'; // 'rank' | 'count'
  let aiTimer = null;
  let lastResultRound = -1;
  let dragSelecting = false;
  let dragTargetState = true;

  // 发牌动画状态
  let isDealing = false;
  let dealToken = 0;
  let dealTimers = [];

  // 增量渲染缓存（彻底杜绝每次操作整屏重绘/闪烁）
  const badgeRefs = [];
  const lastPlayedSigs = ['', '', '', ''];
  let lastHandSig = '';
  const handCardEls = new Map();
  let lastTopbarSig = '';
  let lastPotText = '';

  function clearAiTimer() {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
  }

  function clearDealTimers() {
    for (const id of dealTimers) clearTimeout(id);
    dealTimers = [];
    if (el.dealLayer) el.dealLayer.innerHTML = '';
    el.hand.classList.remove('is-dealing');
    isDealing = false;
  }

  function fmtScore(n) {
    return n > 0 ? `+${n}` : String(n);
  }

  /* ------------------------ 持久化玩家信息区（仅创建一次） ------------------------ */
  function initBadges() {
    for (let s = 0; s < 4; s++) {
      const box = el.badges[s];
      box.innerHTML = '';

      const cardEl = document.createElement('div');
      cardEl.className = 'hw-player-card';

      const avWrap = document.createElement('div');
      avWrap.className = 'hw-av-wrap';
      const avImg = document.createElement('img');
      avImg.className = 'hw-av-img';
      avImg.src = avatars[s];
      avImg.alt = names[s];
      avImg.decoding = 'async';
      avWrap.appendChild(avImg);

      const roleEl = document.createElement('span');
      roleEl.className = 'hw-role-tag hidden';
      avWrap.appendChild(roleEl);

      const info = document.createElement('div');
      info.className = 'hw-badge-info';

      const nameEl = document.createElement('span');
      nameEl.className = 'hw-badge-name';
      nameEl.textContent = names[s];
      info.appendChild(nameEl);

      const scoreEl = document.createElement('b');
      scoreEl.className = 'hw-score-val';
      scoreEl.textContent = '0';
      info.appendChild(scoreEl);

      const finishEl = document.createElement('div');
      finishEl.className = 'hw-finish-tag hidden';
      info.appendChild(finishEl);

      cardEl.appendChild(avWrap);
      cardEl.appendChild(info);
      box.appendChild(cardEl);

      let backEl = null;
      if (s !== 0) {
        backEl = document.createElement('div');
        backEl.className = 'hw-cardback-stack';
        box.appendChild(backEl);
      }

      badgeRefs.push({ box, cardEl, avImg, roleEl, nameEl, scoreEl, finishEl, backEl });
    }
  }

  function updateBadges(st, overrideCounts) {
    for (let s = 0; s < 4; s++) {
      const ref = badgeRefs[s];
      const cnt = overrideCounts ? overrideCounts[s] : st.handCounts[s];
      const isTurn = !isDealing && (
        (st.phase === 'ASK_DU' && st.duTurn === s) ||
        (st.phase === 'PLAYING' && st.currentSeat === s)
      );
      ref.box.classList.toggle('is-turn', isTurn);
      ref.box.classList.toggle('is-finished', !isDealing && cnt === 0 && st.phase === 'PLAYING');

      let roleText = '';
      let roleCls = 'hw-role-tag hidden';
      if (st.mode === 'solo' && s === st.soloSeat) {
        roleText = '独';
        roleCls = 'hw-role-tag hw-role-solo';
      } else if (s === st.dealerSeat) {
        roleText = '庄';
        roleCls = 'hw-role-tag hw-role-dealer';
      } else if (st.mode === 'friend' && st.partnerRevealed && s === st.partnerSeat) {
        roleText = '友';
        roleCls = 'hw-role-tag hw-role-mate';
      }
      if (ref.roleEl.textContent !== roleText) ref.roleEl.textContent = roleText;
      if (ref.roleEl.className !== roleCls) ref.roleEl.className = roleCls;

      const score = st.totalScores[s] + (st.phase === 'ROUND_END' ? 0 : st.bombScores[s]);
      const scoreStr = fmtScore(score);
      if (ref.scoreEl.textContent !== scoreStr) ref.scoreEl.textContent = scoreStr;
      ref.scoreEl.classList.toggle('is-pos', score > 0);
      ref.scoreEl.classList.toggle('is-neg', score < 0);

      const finIdx = st.finishOrder.indexOf(s);
      if (finIdx >= 0) {
        const finStr = `第${finIdx + 1}名`;
        if (ref.finishEl.textContent !== finStr) ref.finishEl.textContent = finStr;
        ref.finishEl.classList.remove('hidden');
      } else {
        ref.finishEl.classList.add('hidden');
      }

      if (ref.backEl) {
        const backText = (!isDealing && cnt === 0) ? '完' : String(cnt);
        if (ref.backEl.textContent !== backText) ref.backEl.textContent = backText;
        const backCls = (!isDealing && cnt === 0)
          ? 'hw-cardback-stack is-empty'
          : (!isDealing && cnt === 1 ? 'hw-cardback-stack is-danger' : (!isDealing && cnt === 2 ? 'hw-cardback-stack is-warn' : 'hw-cardback-stack'));
        if (ref.backEl.className !== backCls) ref.backEl.className = backCls;
      }
    }
  }

  /* ------------------------ 增量更新各家出牌区 ------------------------ */
  function updatePlayed(st) {
    const mateKey = (st.mode === 'friend' && st.partnerRevealed && st.friendCard) ? H.cardKey(st.friendCard) : null;
    for (let s = 0; s < 4; s++) {
      const rec = st.lastPlayedBySeat[s];
      let sig = 'none';
      if (rec) {
        if (rec.type === 'pass') {
          sig = 'pass';
        } else if (rec.cards && rec.cards.length) {
          const mateFlag = (mateKey && s === st.partnerSeat) ? 'm' : '';
          sig = `c:${rec.cards.map(c => c.id).join(',')}:${mateFlag}`;
        }
      }
      if (lastPlayedSigs[s] === sig) continue;
      lastPlayedSigs[s] = sig;

      const box = el.played[s];
      box.innerHTML = '';
      if (sig === 'none') continue;
      if (sig === 'pass') {
        const p = document.createElement('span');
        p.className = 'hw-pass-pill';
        p.textContent = '不出';
        box.appendChild(p);
      } else {
        const fan = document.createElement('div');
        fan.className = rec.cards.length >= 8 ? 'hw-played-fan is-long' : 'hw-played-fan';
        for (const c of rec.cards) {
          const isMate = !!(mateKey && s === st.partnerSeat && H.cardKey(c) === mateKey);
          fan.appendChild(renderCardEl(c, null, false, isMate));
        }
        box.appendChild(fan);
      }
    }
  }

  /* ------------------------ 出牌按钮静默可用态 ------------------------ */
  function updatePlayButtonState() {
    if (isDealing || game.phase !== 'PLAYING' || game.currentSeat !== 0) {
      el.btnPlay.disabled = true;
      return;
    }
    if (selectedIds.size === 0) {
      el.btnPlay.disabled = true;
      return;
    }
    const chosen = game.hands[0].filter(c => selectedIds.has(c.id));
    const pat = H.identifyPattern(chosen);
    el.btnPlay.disabled = !pat || !!(game.lastPlay && !H.canBeat(pat, game.lastPlay.pattern));
  }

  /* ------------------------ 动态手牌排布（仅变化时重建） ------------------------ */
  function isCompactViewport() {
    return window.innerHeight <= 520 || window.innerWidth <= 900;
  }

  function computeRowOverlap(count, cardW, containerW, isTwoRow) {
    if (count <= 1) return 0;
    const maxW = Math.max(260, containerW - 18);
    const idealVisible = isTwoRow
      ? cardW * 0.64
      : Math.min(cardW * 0.56, Math.max(cardW * 0.42, (maxW - cardW) / (count - 1)));
    const fitVisible = (maxW - cardW) / (count - 1);
    const minVisible = isTwoRow ? Math.max(26, cardW * 0.48) : Math.max(28, cardW * 0.36);
    const visible = Math.max(minVisible, Math.min(idealVisible, fitVisible));
    return Math.round(visible - cardW);
  }

  function syncHandSelectionDOM() {
    for (const [id, node] of handCardEls.entries()) {
      node.classList.toggle('is-selected', selectedIds.has(id));
    }
  }

  function updateHand(sorted, friendKey) {
    const validIds = new Set(sorted.map(c => c.id));
    for (const id of Array.from(selectedIds)) {
      if (!validIds.has(id)) selectedIds.delete(id);
    }

    const useTwoRow = isCompactViewport() && sorted.length > 15;
    const containerW = el.hand.clientWidth || window.innerWidth;
    const sig = `${sorted.map(c => c.id).join(',')}|${friendKey || ''}|${useTwoRow ? 1 : 0}|${Math.round(containerW / 16)}`;

    if (sig === lastHandSig) {
      syncHandSelectionDOM();
      return;
    }
    lastHandSig = sig;
    handCardEls.clear();

    el.hand.classList.toggle('is-two-row', useTwoRow);
    el.hand.innerHTML = '';

    const probeCardW = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hw-card-w')) || 72;
    const dummy = document.createElement('div');
    dummy.className = 'hw-card';
    dummy.style.visibility = 'hidden';
    dummy.style.position = 'absolute';
    el.hand.appendChild(dummy);
    const realCardW = dummy.getBoundingClientRect().width || probeCardW;
    dummy.remove();

    let dealIdx = 0;
    const makeRow = (cards, twoRow) => {
      const row = document.createElement('div');
      row.className = 'hw-hand-row';
      row.style.setProperty('--hw-overlap', `${computeRowOverlap(cards.length, realCardW, containerW, twoRow)}px`);
      for (const c of cards) {
        const node = renderCardEl(c, friendKey, true, false);
        node.style.animationDelay = `${dealIdx * 18}ms`;
        dealIdx++;
        handCardEls.set(c.id, node);
        row.appendChild(node);
      }
      return row;
    };

    if (useTwoRow) {
      const split = Math.ceil(sorted.length / 2);
      el.hand.appendChild(makeRow(sorted.slice(0, split), true));
      el.hand.appendChild(makeRow(sorted.slice(split), true));
    } else {
      el.hand.appendChild(makeRow(sorted, false));
    }
  }

  /* ------------------------ 顶栏增量更新（无任何说明文字） ------------------------ */
  function updateTopbar(st) {
    let friendText = '';
    let friendCls = 'hw-friend-mini';
    let showFriend = false;

    if (st.mode === 'friend' && st.friendCard) {
      showFriend = true;
      friendText = H.cardLabel(st.friendCard);
      friendCls = 'hw-friend-mini' + (st.friendCard.isRed ? ' is-red' : '');
    }

    const sig = `${st.roundNumber}|${showFriend ? friendText : ''}|${friendCls}`;
    if (sig === lastTopbarSig) return;
    lastTopbarSig = sig;

    el.roundLabel.textContent = `第 ${st.roundNumber} 局`;
    el.friendChip.classList.toggle('hidden', !showFriend);
    if (showFriend) {
      el.friendMini.textContent = friendText;
      el.friendMini.className = friendCls;
    }
  }

  function render() {
    const st = game.getPublicState(0);
    updateTopbar(st);

    const potText = String(st.trickPoints);
    if (potText !== lastPotText) {
      lastPotText = potText;
      el.potVal.textContent = potText;
      el.potBadge.classList.toggle('hidden', st.trickPoints <= 0);
      el.potBadge.classList.toggle('is-hot', st.trickPoints >= 15);
    }

    updateBadges(st);
    updatePlayed(st);

    const friendKey = (st.mode === 'friend' && st.friendCard) ? H.cardKey(st.friendCard) : null;
    updateHand(H.sortCards(st.viewerHand, sortMode), friendKey);

    const showDu = !isDealing && st.phase === 'ASK_DU' && st.duTurn === 0;
    const showPlay = !isDealing && st.phase === 'PLAYING' && st.currentSeat === 0;
    el.duBar.classList.toggle('hidden', !showDu);
    el.playBar.classList.toggle('hidden', !showPlay);
    el.btnPass.disabled = !showPlay || !st.lastPlay;
    updatePlayButtonState();

    if (!isDealing && st.phase === 'ROUND_END' && st.resultSummary) {
      renderRoundSummary(st.resultSummary, st.roundNumber);
    } else {
      el.roundSummary.classList.add('hidden');
    }
  }

  /* ------------------------ 发牌动画（开局 / 重开） ------------------------ */
  function startDealAnimation() {
    clearAiTimer();
    clearDealTimers();
    const token = ++dealToken;
    isDealing = true;

    const st = game.getPublicState(0);
    lastHandSig = '';
    lastPotText = '';
    el.hand.classList.add('is-dealing');
    render();

    // 从牌桌中央向四家派发飞行牌背
    const tableRect = el.dealLayer.getBoundingClientRect();
    const tw = tableRect.width || window.innerWidth;
    const th = tableRect.height || window.innerHeight;
    const cy = th * 0.4;
    const targets = [
      { x: 0, y: th * 0.42, r: 0 },
      { x: tw * 0.38, y: -cy * 0.05, r: 16 },
      { x: 0, y: -cy * 0.78, r: 0 },
      { x: -tw * 0.38, y: -cy * 0.05, r: -16 }
    ];

    const deck = document.createElement('div');
    deck.className = 'hw-deal-deck';
    el.dealLayer.appendChild(deck);

    const waves = 6;
    const waveStepMs = 82;
    for (let w = 0; w < waves; w++) {
      for (let s = 0; s < 4; s++) {
        const fly = document.createElement('div');
        fly.className = 'hw-deal-fly';
        const delay = w * waveStepMs + s * 18;
        fly.style.animationDelay = `${delay}ms`;
        fly.style.setProperty('--fly-x', `${Math.round(targets[s].x)}px`);
        fly.style.setProperty('--fly-y', `${Math.round(targets[s].y)}px`);
        fly.style.setProperty('--fly-r', `${targets[s].r + (w % 2 ? 5 : -5)}deg`);
        el.dealLayer.appendChild(fly);
      }
      // 每轮发牌伴随轻脆纸牌音效与对手张数递涨
      const tId = setTimeout(() => {
        if (token !== dealToken) return;
        sfx.deal();
        const frac = (w + 1) / waves;
        const curCounts = st.handCounts.map(c => Math.min(c, Math.max(1, Math.round(c * frac))));
        updateBadges(st, curCounts);
      }, w * waveStepMs);
      dealTimers.push(tId);
    }

    // 初始对手张数从 0 开始递增
    updateBadges(st, [0, 0, 0, 0]);

    const totalMs = Math.max(760, st.viewerHand.length * 18 + 250);
    const doneId = setTimeout(() => {
      if (token !== dealToken) return;
      clearDealTimers();
      render();
      scheduleAI();
    }, totalMs);
    dealTimers.push(doneId);
  }

  function renderRoundSummary(res, roundNo) {
    el.roundSummary.classList.remove('hidden');
    if (lastResultRound === roundNo) return;
    lastResultRound = roundNo;

    const myWon = res.winners.includes(0);
    el.resTitle.textContent = myWon ? '本局胜利' : '本局惜败';
    el.resReason.textContent = res.reason;
    if (res.teamPoints) {
      el.resTeamBar.textContent = `庄 ${res.teamPoints[0]} ｜ 闲 ${res.teamPoints[1]}`;
      el.resTeamBar.classList.remove('hidden');
    } else {
      el.resTeamBar.classList.add('hidden');
    }
    el.resRows.innerHTML = '';
    res.fullOrder.forEach((s, idx) => {
      const row = document.createElement('div');
      const isWin = res.winners.includes(s);
      row.className = isWin ? 'hw-sum-row is-win' : 'hw-sum-row';
      const net = res.roundNet[s];
      const tot = game.totalScores[s];
      const netCls = net > 0 ? 'hw-sum-net hw-pos' : (net < 0 ? 'hw-sum-net hw-neg' : 'hw-sum-net');
      row.innerHTML =
        `<span class="hw-sum-player">` +
          `<span class="hw-sum-rank">${idx + 1}</span>` +
          `<span class="hw-sum-name">${names[s]}</span>` +
        `</span>` +
        `<span class="hw-sum-scores">` +
          `<span class="${netCls}">${fmtScore(net)}</span>` +
          `<span class="hw-sum-tot">(${fmtScore(tot)})</span>` +
        `</span>`;
      el.resRows.appendChild(row);
    });
    sfx.win(myWon);
  }

  function handleEvents(events) {
    if (!Array.isArray(events)) return;
    for (const ev of events) {
      if (ev.type === 'bomb') sfx.bomb();
      else if (ev.type === 'reveal_partner') sfx.reveal();
      else if (ev.type === 'capture' && ev.points > 0) sfx.capture();
    }
  }

  function scheduleAI() {
    clearAiTimer();
    if (isDealing || game.phase === 'ROUND_END') return;
    if (game.phase === 'ASK_DU' && game.duTurn !== 0) {
      aiTimer = setTimeout(() => {
        const s = game.duTurn;
        const call = H.chooseDu(game.hands[s]);
        const r = game.answerDu(s, call);
        if (r.event === 'du' || r.event === 'friend_start') sfx.reveal();
        else sfx.pass();
        render();
        scheduleAI();
      }, 600);
      return;
    }
    if (game.phase === 'PLAYING' && game.currentSeat !== 0) {
      aiTimer = setTimeout(() => {
        const s = game.currentSeat;
        const pick = H.choosePlay(game, s);
        let res;
        if (pick) {
          res = game.playCards(s, pick.map(c => c.id));
          if (res.ok && !res.events.some(e => e.type === 'bomb')) sfx.play(pick.length);
        } else {
          res = game.pass(s);
          if (res.ok) sfx.pass();
        }
        if (res && res.ok) handleEvents(res.events);
        render();
        scheduleAI();
      }, 620);
    }
  }

  /* 手牌点击 / 滑动多选（仅切换 .is-selected，绝不重建 DOM） */
  el.hand.addEventListener('pointerdown', e => {
    if (isDealing) return;
    const cardEl = e.target.closest('.hw-card');
    if (!cardEl) return;
    const id = Number(cardEl.dataset.id);
    if (!Number.isFinite(id)) return;
    dragSelecting = true;
    dragTargetState = !selectedIds.has(id);
    if (dragTargetState) selectedIds.add(id);
    else selectedIds.delete(id);
    cardEl.classList.toggle('is-selected', dragTargetState);
    sfx.select(dragTargetState);
    updatePlayButtonState();
    try { el.hand.setPointerCapture(e.pointerId); } catch (_) {}
  });
  el.hand.addEventListener('pointermove', e => {
    if (!dragSelecting || isDealing) return;
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const cardEl = target && target.closest ? target.closest('.hw-card') : null;
    if (!cardEl || !el.hand.contains(cardEl)) return;
    const id = Number(cardEl.dataset.id);
    if (dragTargetState && !selectedIds.has(id)) {
      selectedIds.add(id);
      cardEl.classList.add('is-selected');
      sfx.select(true);
      updatePlayButtonState();
    } else if (!dragTargetState && selectedIds.has(id)) {
      selectedIds.delete(id);
      cardEl.classList.remove('is-selected');
      sfx.select(false);
      updatePlayButtonState();
    }
  });
  const endDrag = () => { dragSelecting = false; };
  el.hand.addEventListener('pointerup', endDrag);
  el.hand.addEventListener('pointercancel', endDrag);

  /* 操作按钮绑定 */
  el.btnDuYes.addEventListener('click', () => {
    if (isDealing) return;
    const r = game.answerDu(0, true);
    if (r.ok) {
      sfx.reveal();
      render();
      scheduleAI();
    }
  });
  el.btnDuNo.addEventListener('click', () => {
    if (isDealing) return;
    const r = game.answerDu(0, false);
    if (r.ok) {
      if (r.event === 'friend_start') sfx.reveal();
      else sfx.pass();
      render();
      scheduleAI();
    }
  });
  el.btnPlay.addEventListener('click', () => {
    if (isDealing || game.phase !== 'PLAYING' || game.currentSeat !== 0) return;
    const count = selectedIds.size;
    const res = game.playCards(0, Array.from(selectedIds));
    if (!res.ok) return;
    selectedIds.clear();
    if (!res.events.some(e => e.type === 'bomb')) sfx.play(count);
    handleEvents(res.events);
    render();
    scheduleAI();
  });
  el.btnPass.addEventListener('click', () => {
    if (isDealing || game.phase !== 'PLAYING' || game.currentSeat !== 0) return;
    const res = game.pass(0);
    if (!res.ok) return;
    selectedIds.clear();
    sfx.pass();
    handleEvents(res.events);
    render();
    scheduleAI();
  });
  el.btnClearSel.addEventListener('click', () => {
    if (isDealing) return;
    if (selectedIds.size > 0) sfx.select(false);
    selectedIds.clear();
    syncHandSelectionDOM();
    updatePlayButtonState();
  });
  el.btnSort.addEventListener('click', () => {
    if (isDealing) return;
    sortMode = sortMode === 'rank' ? 'count' : 'rank';
    el.btnSort.textContent = sortMode === 'rank' ? '按张数' : '按大小';
    sfx.sort();
    const st = game.getPublicState(0);
    const friendKey = (st.mode === 'friend' && st.friendCard) ? H.cardKey(st.friendCard) : null;
    updateHand(H.sortCards(st.viewerHand, sortMode), friendKey);
  });

  // 非模态右侧规则抽屉开关
  function setRulesOpen(open) {
    el.rulesDrawer.classList.toggle('is-open', open);
    el.rulesDrawer.setAttribute('aria-hidden', String(!open));
    el.btnRules.setAttribute('aria-expanded', String(open));
  }
  el.btnRules.addEventListener('click', () => {
    sfx.select(true);
    setRulesOpen(!el.rulesDrawer.classList.contains('is-open'));
  });
  el.btnCloseRules.addEventListener('click', () => {
    sfx.select(false);
    setRulesOpen(false);
  });

  el.btnSound.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    el.btnSound.setAttribute('aria-pressed', String(soundEnabled));
    el.btnSound.textContent = soundEnabled ? '♪ 音效' : '🔇 静音';
    if (soundEnabled) sfx.select(true);
  });

  const restartRound = () => {
    clearAiTimer();
    clearDealTimers();
    selectedIds.clear();
    lastPlayedSigs.fill('');
    lastHandSig = '';
    lastTopbarSig = '';
    lastPotText = '';
    lastResultRound = -1;
    el.roundSummary.classList.add('hidden');
    game.resetRound(false);
    startDealAnimation();
  };
  el.btnRestart.addEventListener('click', restartRound);
  el.btnNextRound.addEventListener('click', restartRound);

  // 窗口尺寸变化时增量重算叠距/单双排
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (isDealing) return;
      const st = game.getPublicState(0);
      const friendKey = (st.mode === 'friend' && st.friendCard) ? H.cardKey(st.friendCard) : null;
      updateHand(H.sortCards(st.viewerHand, sortMode), friendKey);
    }, 80);
  });

  // 初始启动（带发牌动画）
  initBadges();
  startDealAnimation();
})();
