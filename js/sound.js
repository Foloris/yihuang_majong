'use strict';

/* =========================================================================
 * 宜黄麻将音频引擎（零外部依赖，支持内置合成 + 雀魂/自定义原音自动热替换）
 * - 大厅背景音乐：优先加载 audio/lobby_bgm.*，未放置时播放内置古筝/笛韵五声循环曲
 * - 对局桌内音乐：可选放置 audio/table_bgm.*（未放置时自动淡出保持清爽）
 * - 打牌/摸牌/插牌/选牌/鸣牌提示/开局洗牌：优先加载 audio/ 下对应文件，否则实时物理合成
 * - 鸣牌/胡牌配音：优先加载 audio/call_*.*，否则使用合成音效 + 中文语音合成
 * ========================================================================= */

(() => {
  const STEM_MAP = {
    lobbyBgm:    ['lobby_bgm', 'bgm_lobby', 'hall_bgm', 'bgm'],
    tableBgm:    ['table_bgm', 'bgm_table'],
    tileDiscard: ['tile_discard', 'discard', 'dahai'],
    tileDraw:    ['tile_draw', 'draw'],
    tileInsert:  ['tile_insert', 'tile_sort'],
    tileSelect:  ['tile_click', 'tile_select'],
    callPrompt:  ['call_prompt', 'prompt'],
    roundStart:  ['round_start', 'deal'],
    callPon:     ['call_pon', 'pon'],
    callKan:     ['call_kan', 'kan', 'gang'],
    callRon:     ['call_ron', 'ron', 'hu'],
    callTsumo:   ['call_tsumo', 'tsumo', 'zimo'],
    callChankan: ['call_chankan', 'chankan'],
    callBurn:    ['call_burn', 'burn']
  };

  // D 大调五声音阶频率（D4 - E4 - F#4 - A4 - B4 - D5 - E5 - F#5 - A5）
  const NOTE = {
    D3: 146.83, E3: 164.81, Fs3: 185.00, G3: 196.00, A3: 220.00, B3: 246.94,
    D4: 293.66, E4: 329.63, Fs4: 369.99, A4: 440.00, B4: 493.88,
    D5: 587.33, E5: 659.25, Fs5: 739.99, A5: 880.00
  };

  // 16 小节优雅和风五声旋律（8 分音符网格，每小节 8 拍，约 92 BPM）
  const BGM_MELODY = [
    // 1-4: 轻盈引入
    'A4', null, 'Fs4', 'E4', 'D4', null, 'E4', 'Fs4',
    'A4', null, 'B4', null, 'A4', null, null, null,
    'D5', null, 'B4', 'A4', 'Fs4', null, 'E4', null,
    'Fs4', null, 'E4', 'D4', 'E4', null, null, null,
    // 5-8: 渐入佳境
    'A4', null, 'D5', 'E5', 'Fs5', null, 'E5', 'D5',
    'B4', null, 'D5', 'B4', 'A4', null, null, null,
    'E5', null, 'D5', 'B4', 'A4', null, 'Fs4', 'A4',
    'E4', null, 'Fs4', 'A4', 'E4', null, null, null,
    // 9-12: 悠扬主句
    'Fs5', null, 'E5', 'D5', 'B4', null, 'A4', 'B4',
    'D5', null, 'E5', null, 'Fs5', null, null, null,
    'A5', null, 'Fs5', 'E5', 'D5', null, 'B4', 'A4',
    'B4', null, 'A4', 'Fs4', 'E4', null, null, null,
    // 13-16: 温柔收束
    'D5', null, 'B4', 'A4', 'Fs4', null, 'A4', 'B4',
    'A4', null, 'Fs4', 'E4', 'D4', null, 'E4', null,
    'Fs4', null, 'A4', 'B4', 'A4', null, 'Fs4', 'E4',
    'D4', null, null, null, null, null, null, null
  ];

  // 每 2 小节一组低音和弦（根音 + 五度）
  const BGM_BASS = [
    ['D3', 'A3'], ['D3', 'A3'],
    ['B3', 'Fs3'], ['B3', 'Fs3'],
    ['G3', 'D3'], ['D3', 'A3'],
    ['E3', 'B3'], ['A3', 'E3'],
    ['D3', 'A3'], ['Fs3', 'A3'],
    ['B3', 'Fs3'], ['G3', 'D3'],
    ['D3', 'A3'], ['A3', 'E3'],
    ['G3', 'D3'], ['D3', 'A3']
  ];

  const CALL_VOICE_CFG = {
    '碰':   { stemKey: 'callPon',     text: '碰！',     pitch: 1.32, rate: 1.24 },
    '直杠': { stemKey: 'callKan',     text: '杠！',     pitch: 1.35, rate: 1.22 },
    '杠':   { stemKey: 'callKan',     text: '杠！',     pitch: 1.35, rate: 1.22 },
    '暗杠': { stemKey: 'callKan',     text: '暗杠！',   pitch: 1.35, rate: 1.22 },
    '补杠': { stemKey: 'callKan',     text: '补杠！',   pitch: 1.35, rate: 1.22 },
    '自摸': { stemKey: 'callTsumo',   text: '自摸！',   pitch: 1.4,  rate: 1.16 },
    '胡':   { stemKey: 'callRon',     text: '胡啦！',   pitch: 1.4,  rate: 1.18 },
    '荣和': { stemKey: 'callRon',     text: '胡啦！',   pitch: 1.4,  rate: 1.18 },
    '抢杠': { stemKey: 'callChankan', text: '抢杠胡！', pitch: 1.38, rate: 1.2  },
    '抢杠胡': { stemKey: 'callChankan', text: '抢杠胡！', pitch: 1.38, rate: 1.2 },
    '烧庄': { stemKey: 'callBurn',    text: '烧庄啦！', pitch: 1.3,  rate: 1.2  },
    '烧庄啦': { stemKey: 'callBurn',  text: '烧庄啦！', pitch: 1.3,  rate: 1.2 }
  };

  let ctx = null;
  let masterGain = null;
  let bgmGain = null;
  let sfxGain = null;
  let noiseBuffer = null;

  let availableFiles = [];
  let bgmEnabled = true;
  let sfxEnabled = true;
  let bgmVolume = 0.7;
  let sfxVolume = 0.85;
  let muted = false;
  let currentScene = 'hall'; // 'hall' | 'waiting' | 'table'
  let unlocked = false;

  // 内置大厅 BGM 定时器状态
  let bgmTimer = null;
  let bgmStep = 0;
  let bgmNextTime = 0;
  let bgmSynthRunning = false;

  // 外置音频文件播放器
  let bgmAudioEl = null;
  let bgmAudioSrc = null;
  let bgmFadeTimer = null;
  let activeCallAudio = null;
  let cachedZhVoice = null;
  const sfxAudioCache = new Map();

  // One mono WAV, decoded once. Each row is [first offset ms, slot ms, takes].
  const tileCues = {
    discard: [0, 200, 5], draw: [1000, 150, 3], select: [1450, 80, 2],
    batch: [1610, 180, 3], sort: [2150, 320, 2], insert: [2790, 190, 2],
    settle: [3170, 110, 3]
  };
  const lastTake = new Map();
  const activeTiles = new Set();
  let tileBuffer = null;
  const tileBytes = fetch('./audio/tiles/foley-v1.wav')
    .then(res => res.ok ? res.arrayBuffer() : null).catch(() => null);

  function stopTileSounds() {
    for (const source of activeTiles) source.stop();
    activeTiles.clear();
  }

  function playTileSample(name, volume, speed = 1) {
    if (!tileBuffer) return false;
    if (!sfxEnabled || !sfxVolume || muted || document.hidden || ctx.state !== 'running') return true;
    const [offset, length, count] = tileCues[name];
    const previous = lastTake.get(name);
    let take = Math.floor(Math.random() * (previous === undefined ? count : count - 1));
    if (previous !== undefined && take >= previous) take++;
    lastTake.set(name, take);
    const source = ctx.createBufferSource();
    source.buffer = tileBuffer;
    source.playbackRate.value = speed;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(sfxGain);
    activeTiles.add(source);
    source.onended = () => activeTiles.delete(source);
    source.start(0, (offset + length * take) / 1000, length / 1000);
    return true;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopTileSounds();
  });

  function ensureCtx() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) {
      try {
        ctx = new AudioCtx();
        masterGain = ctx.createGain();
        bgmGain = ctx.createGain();
        sfxGain = ctx.createGain();
        masterGain.gain.value = muted ? 0 : 1;
        bgmGain.gain.value = 0.0001;
        sfxGain.gain.value = sfxEnabled ? sfxVolume : 0;
        bgmGain.connect(masterGain);
        sfxGain.connect(masterGain);
        masterGain.connect(ctx.destination);
        tileBytes.then(bytes => bytes && ctx.decodeAudioData(bytes))
          .then(buffer => { tileBuffer = buffer; })
          .catch(() => { /* Keep the built-in clacks if decoding fails. */ });
      } catch (_) {
        return null;
      }
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function getNoiseBuffer(ac) {
    if (noiseBuffer && noiseBuffer.sampleRate === ac.sampleRate) return noiseBuffer;
    const len = Math.floor(ac.sampleRate * 0.25);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    noiseBuffer = buf;
    return buf;
  }

  function findAudioUrl(stemKey) {
    const stems = STEM_MAP[stemKey];
    if (!stems || !availableFiles.length) return null;
    for (const file of availableFiles) {
      const stem = String(file).replace(/\.[^.]+$/, '').toLowerCase();
      if (stems.includes(stem)) {
        return `./audio/${encodeURIComponent(file)}`;
      }
    }
    return null;
  }

  function playCustomSfxFile(url, volume = 0.72) {
    if (!url) return false;
    try {
      let base = sfxAudioCache.get(url);
      if (!base) {
        base = new Audio(url);
        base.preload = 'auto';
        sfxAudioCache.set(url, base);
      }
      const el = base.cloneNode();
      el.volume = Math.max(0, Math.min(1, volume * sfxVolume));
      el.play().catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }

  function getPreferredZhVoice() {
    if (typeof window.speechSynthesis === 'undefined') return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return cachedZhVoice;
    const zh = voices.filter(v => /^zh(-|_)?/i.test(v.lang || ''));
    cachedZhVoice =
      zh.find(v => /xiaoxiao|xiaoyi|huihui|tingting|meijia|natural|neural|google/i.test(v.name || '')) ||
      zh.find(v => /zh[-_]cn/i.test(v.lang || '')) ||
      zh[0] ||
      null;
    return cachedZhVoice;
  }

  if (typeof window.speechSynthesis !== 'undefined' && typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
    window.speechSynthesis.onvoiceschanged = () => { getPreferredZhVoice(); };
  }

  /* ------------------------ 大厅背景音乐（文件优先，内置和风五声古筝） ------------------------ */

  function stopBgmFile(fade = true) {
    if (bgmFadeTimer) { clearInterval(bgmFadeTimer); bgmFadeTimer = null; }
    if (!bgmAudioEl) return;
    const el = bgmAudioEl;
    if (!fade) {
      try { el.pause(); el.currentTime = 0; } catch (_) {}
      bgmAudioEl = null;
      bgmAudioSrc = null;
      return;
    }
    const startVol = el.volume;
    const steps = 10;
    let i = 0;
    bgmFadeTimer = setInterval(() => {
      i++;
      const ratio = Math.max(0, 1 - i / steps);
      try { el.volume = startVol * ratio; } catch (_) {}
      if (i >= steps) {
        clearInterval(bgmFadeTimer);
        bgmFadeTimer = null;
        try { el.pause(); } catch (_) {}
        if (bgmAudioEl === el) {
          bgmAudioEl = null;
          bgmAudioSrc = null;
        }
      }
    }, 36);
  }

  function startBgmFile(url, targetVol) {
    if (bgmAudioEl && bgmAudioSrc === url && !bgmAudioEl.paused) {
      bgmAudioEl.volume = targetVol;
      return;
    }
    stopBgmFile(false);
    try {
      const el = new Audio(url);
      el.loop = true;
      el.preload = 'auto';
      el.volume = 0.01;
      bgmAudioEl = el;
      bgmAudioSrc = url;
      const playProm = el.play();
      if (playProm && typeof playProm.then === 'function') {
        playProm.then(() => {
          if (bgmAudioEl !== el) return;
          if (bgmFadeTimer) clearInterval(bgmFadeTimer);
          let i = 0;
          const steps = 12;
          bgmFadeTimer = setInterval(() => {
            i++;
            if (bgmAudioEl !== el) { clearInterval(bgmFadeTimer); bgmFadeTimer = null; return; }
            try { el.volume = Math.min(targetVol, (targetVol * i) / steps); } catch (_) {}
            if (i >= steps) { clearInterval(bgmFadeTimer); bgmFadeTimer = null; }
          }, 40);
        }).catch(() => {
          if (bgmAudioEl === el) {
            bgmAudioEl = null;
            bgmAudioSrc = null;
          }
        });
      }
    } catch (_) {}
  }

  function schedulePluck(ac, freq, t, dur = 0.9, vol = 0.16) {
    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    const filter = ac.createBiquadFilter();
    const g = ac.createGain();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 2, t);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(4800, freq * 5.2), t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 1.4), t + dur * 0.85);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc1.connect(filter);
    const overtoneGain = ac.createGain();
    overtoneGain.gain.value = 0.34;
    osc2.connect(overtoneGain);
    overtoneGain.connect(filter);
    filter.connect(g);
    g.connect(bgmGain);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + dur + 0.04);
    osc2.stop(t + dur + 0.04);
  }

  function schedulePad(ac, freqs, t, dur = 2.6, vol = 0.048) {
    for (const f of freqs) {
      const osc = ac.createOscillator();
      const filter = ac.createBiquadFilter();
      const g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(560, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.45);
      g.gain.setValueAtTime(vol, t + dur - 0.55);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(filter);
      filter.connect(g);
      g.connect(bgmGain);
      osc.start(t);
      osc.stop(t + dur + 0.06);
    }
  }

  function scheduleWoodPulse(ac, t, vol = 0.025) {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(640, t);
    osc.frequency.exponentialRampToValueAtTime(280, t + 0.032);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    osc.connect(g);
    g.connect(bgmGain);
    osc.start(t);
    osc.stop(t + 0.055);
  }

  function tickBgmSequencer() {
    if (!bgmSynthRunning || !ctx || ctx.state !== 'running') return;
    const eighthSec = 60 / 92 / 2; // ~0.326s per 8th note
    while (bgmNextTime < ctx.currentTime + 0.25) {
      const idx = bgmStep % BGM_MELODY.length;
      const noteName = BGM_MELODY[idx];
      if (noteName && NOTE[noteName]) {
        const isDownbeat = idx % 8 === 0;
        schedulePluck(ctx, NOTE[noteName], bgmNextTime, isDownbeat ? 1.25 : 0.85, isDownbeat ? 0.19 : 0.145);
      }
      if (idx % 8 === 0) {
        const barIdx = Math.floor(idx / 8) % BGM_BASS.length;
        const chord = BGM_BASS[barIdx];
        if (chord) {
          schedulePad(ctx, chord.map(n => NOTE[n]).filter(Boolean), bgmNextTime, eighthSec * 8.2, 0.065);
          // 轻柔拨弦低音
          if (NOTE[chord[0]]) schedulePluck(ctx, NOTE[chord[0]], bgmNextTime, 1.8, 0.085);
        }
      } else if (idx % 4 === 2) {
        scheduleWoodPulse(ctx, bgmNextTime, 0.022);
      }
      bgmStep = (bgmStep + 1) % BGM_MELODY.length;
      bgmNextTime += eighthSec;
    }
  }

  function startBgmSynth() {
    const ac = ensureCtx();
    if (!ac) return;
    const target = Math.max(0.0001, 0.48 * bgmVolume);
    if (bgmSynthRunning) {
      const now = ac.currentTime;
      bgmGain.gain.cancelScheduledValues(now);
      bgmGain.gain.setValueAtTime(Math.max(0.0001, bgmGain.gain.value), now);
      bgmGain.gain.linearRampToValueAtTime(target, now + 0.45);
      return;
    }
    bgmSynthRunning = true;
    bgmNextTime = ac.currentTime + 0.06;
    const now = ac.currentTime;
    bgmGain.gain.cancelScheduledValues(now);
    bgmGain.gain.setValueAtTime(0.0001, now);
    bgmGain.gain.linearRampToValueAtTime(target, now + 0.5);
    bgmTimer = setInterval(tickBgmSequencer, 90);
    tickBgmSequencer();
  }

  function stopBgmSynth(fade = true) {
    if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; }
    bgmSynthRunning = false;
    if (ctx && bgmGain) {
      const now = ctx.currentTime;
      bgmGain.gain.cancelScheduledValues(now);
      if (fade) {
        bgmGain.gain.setValueAtTime(Math.max(0.0001, bgmGain.gain.value), now);
        bgmGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
      } else {
        bgmGain.gain.setValueAtTime(0.0001, now);
      }
    }
  }

  function syncBgm() {
    if (!bgmEnabled || !unlocked || bgmVolume <= 0.001) {
      stopBgmFile(true);
      stopBgmSynth(true);
      return;
    }

    if (currentScene === 'table') {
      const tableUrl = findAudioUrl('tableBgm');
      stopBgmSynth(true);
      if (tableUrl) {
        startBgmFile(tableUrl, 0.32 * bgmVolume);
      } else {
        stopBgmFile(true);
      }
      return;
    }

    // 'hall' 或 'waiting' 场景播放大厅音乐
    const lobbyUrl = findAudioUrl('lobbyBgm');
    if (lobbyUrl) {
      stopBgmSynth(true);
      startBgmFile(lobbyUrl, 0.5 * bgmVolume);
    } else {
      stopBgmFile(true);
      startBgmSynth();
    }
  }

  /* ------------------------ 物理合成麻将音效 ------------------------ */

  function jitter(base, ratio = 0.04) {
    return base * (1 + (Math.random() * 2 - 1) * ratio);
  }

  function triggerTileClack(ac, t, gainScale = 1, pitchScale = 1) {
    // 1. 象牙牌面脆响（2.8kHz 带通噪声瞬态）
    const nSrc = ac.createBufferSource();
    nSrc.buffer = getNoiseBuffer(ac);
    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(2850 * pitchScale, 0.05), t);
    bp.Q.setValueAtTime(2.6, t);
    const ng = ac.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(0.24 * gainScale, t + 0.002);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
    nSrc.connect(bp);
    bp.connect(ng);
    ng.connect(sfxGain);
    nSrc.start(t);
    nSrc.stop(t + 0.032);

    // 2. 牌桌低沉木质回响（185Hz -> 82Hz）
    const thump = ac.createOscillator();
    const tg = ac.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(jitter(185 * pitchScale, 0.04), t);
    thump.frequency.exponentialRampToValueAtTime(82 * pitchScale, t + 0.052);
    tg.gain.setValueAtTime(0.0001, t);
    tg.gain.linearRampToValueAtTime(0.26 * gainScale, t + 0.003);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.062);
    thump.connect(tg);
    tg.connect(sfxGain);
    thump.start(t);
    thump.stop(t + 0.072);

    // 3. 高频瓷感敲击（3.3kHz 短促泛音）
    const click = ac.createOscillator();
    const cg = ac.createGain();
    click.type = 'triangle';
    click.frequency.setValueAtTime(jitter(3320 * pitchScale, 0.04), t);
    click.frequency.exponentialRampToValueAtTime(1600 * pitchScale, t + 0.014);
    cg.gain.setValueAtTime(0.0001, t);
    cg.gain.linearRampToValueAtTime(0.095 * gainScale, t + 0.0015);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
    click.connect(cg);
    cg.connect(sfxGain);
    click.start(t);
    click.stop(t + 0.025);
  }

  function playTileDiscard() {
    if (!sfxEnabled || muted) return;
    if (playCustomSfxFile(findAudioUrl('tileDiscard'), 0.72)) return;
    if (playTileSample('discard', 0.68)) return;
    const ac = ensureCtx();
    if (!ac) return;
    triggerTileClack(ac, ac.currentTime, 1.0, jitter(1, 0.04));
  }

  function playTileDraw(isOpponent = false) {
    if (!sfxEnabled || muted) return;
    if (playCustomSfxFile(findAudioUrl('tileDraw'), isOpponent ? 0.34 : 0.6)) return;
    if (playTileSample('draw', isOpponent ? 0.27 : 0.45, isOpponent ? 0.94 : 1)) return;
    const ac = ensureCtx();
    if (!ac) return;
    const t = ac.currentTime;
    const sc = isOpponent ? 0.52 : 0.85;

    const nSrc = ac.createBufferSource();
    nSrc.buffer = getNoiseBuffer(ac);
    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(1750, 0.05), t);
    bp.Q.setValueAtTime(2.0, t);
    const ng = ac.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(0.08 * sc, t + 0.003);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.026);
    nSrc.connect(bp);
    bp.connect(ng);
    ng.connect(sfxGain);
    nSrc.start(t);
    nSrc.stop(t + 0.036);

    const tap = ac.createOscillator();
    const tg = ac.createGain();
    tap.type = 'sine';
    tap.frequency.setValueAtTime(jitter(660, 0.04), t);
    tap.frequency.exponentialRampToValueAtTime(490, t + 0.022);
    tg.gain.setValueAtTime(0.0001, t);
    tg.gain.linearRampToValueAtTime(0.06 * sc, t + 0.002);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);
    tap.connect(tg);
    tg.connect(sfxGain);
    tap.start(t);
    tap.stop(t + 0.04);
  }

  function playDealBatch() {
    if (!playTileSample('batch', 0.55)) playTileDraw();
  }

  function playTileInsert(sorting = false, opponent = false) {
    if (!sfxEnabled || muted) return;
    if (playCustomSfxFile(findAudioUrl('tileInsert'), 0.55)) return;
    if (playTileSample(sorting ? 'sort' : 'insert', sorting ? 0.44 : opponent ? 0.13 : 0.22)) return;
    const ac = ensureCtx();
    if (!ac) return;
    const t = ac.currentTime;

    // 轻拂滑牌声
    const nSrc = ac.createBufferSource();
    nSrc.buffer = getNoiseBuffer(ac);
    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1180, t);
    bp.frequency.linearRampToValueAtTime(1620, t + 0.055);
    bp.Q.setValueAtTime(1.8, t);
    const ng = ac.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(0.045, t + 0.015);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.062);
    nSrc.connect(bp);
    bp.connect(ng);
    ng.connect(sfxGain);
    nSrc.start(t);
    nSrc.stop(t + 0.075);

  }

  function playTileSettle(opponent = false) {
    if (!sfxEnabled || muted || findAudioUrl('tileInsert')) return;
    if (playTileSample('settle', opponent ? 0.18 : 0.34)) return;
    const ac = ensureCtx();
    if (ac) triggerTileClack(ac, ac.currentTime, 0.36, 1.18);
  }

  function playTileSelect() {
    if (!sfxEnabled || muted) return;
    if (playCustomSfxFile(findAudioUrl('tileSelect'), 0.48)) return;
    if (playTileSample('select', 0.24)) return;
    const ac = ensureCtx();
    if (!ac) return;
    const t = ac.currentTime;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(jitter(2400, 0.03), t);
    osc.frequency.exponentialRampToValueAtTime(1500, t + 0.014);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.055, t + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
    osc.connect(g);
    g.connect(sfxGain);
    osc.start(t);
    osc.stop(t + 0.025);
  }

  function playCallPrompt() {
    if (!sfxEnabled || muted) return;
    if (playCustomSfxFile(findAudioUrl('callPrompt'), 0.65)) return;
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    [880, 1318.5].forEach((freq, i) => {
      const osc = ac.createOscillator();
      const g = ac.createGain();
      const t = now + i * 0.075;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(g);
      g.connect(sfxGain);
      osc.start(t);
      osc.stop(t + 0.18);
    });
  }

  function playRoundStart(animated = false) {
    if (!sfxEnabled || muted) return;
    if (playCustomSfxFile(findAudioUrl('roundStart'), 0.68)) return;
    if (animated || playTileSample('batch', 0.55)) return;
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    [0, 0.055, 0.11, 0.165].forEach((off, idx) => {
      triggerTileClack(ac, now + off, 0.55 + idx * 0.06, 0.94 + idx * 0.035);
    });
  }

  function playCallVoice(label, kind) {
    if (!sfxEnabled || muted || label === '流局') return;
    const rawLabel = String(label || '');
    const voiceKey = rawLabel.includes('抢杠') ? '抢杠胡'
      : (rawLabel.includes('烧庄') ? '烧庄' : rawLabel);
    const cfg = CALL_VOICE_CFG[voiceKey];
    if (!cfg) return;

    if (activeCallAudio) {
      try { activeCallAudio.pause(); activeCallAudio.currentTime = 0; } catch (_) {}
      activeCallAudio = null;
    }
    if (typeof window.speechSynthesis !== 'undefined') {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }

    const bundled = {callPon:'pon', callKan:'kan', callRon:'ron', callTsumo:'tsumo'};
    const customUrl = findAudioUrl(cfg.stemKey) ||
      (bundled[cfg.stemKey] ? './audio/call_' + bundled[cfg.stemKey] + '.wav' : null);
    if (customUrl) {
      try {
        const audio = new Audio(customUrl);
        audio.volume = Math.max(0, Math.min(1, 0.95 * sfxVolume));
        activeCallAudio = audio;
        audio.addEventListener('ended', () => {
          if (activeCallAudio === audio) activeCallAudio = null;
        });
        audio.play().catch(() => {});
        return;
      } catch (_) {}
    }

    if (typeof window.speechSynthesis === 'undefined') return;
    try {
      const utter = new SpeechSynthesisUtterance(cfg.text);
      utter.lang = 'zh-CN';
      utter.pitch = cfg.pitch;
      utter.rate = cfg.rate;
      utter.volume = Math.max(0.05, Math.min(1, sfxVolume));
      const v = getPreferredZhVoice();
      if (v) utter.voice = v;
      window.speechSynthesis.speak(utter);
    } catch (_) {}
  }

  /* ------------------------ 生命周期与控制 ------------------------ */

  function unlock() {
    if (!unlocked) {
      unlocked = true;
      ensureCtx();
      syncBgm();
    } else if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  document.addEventListener('pointerdown', unlock, { passive: true });
  document.addEventListener('keydown', unlock, { passive: true });

  window.YihuangAudio = {
    unlock,
    setAvailableFiles(files) {
      availableFiles = Array.isArray(files) ? files.slice() : [];
      syncBgm();
    },
    setScene(scene) {
      if (scene !== 'table') stopTileSounds();
      currentScene = (scene === 'table' || scene === 'waiting') ? scene : 'hall';
      syncBgm();
    },
    setBgmEnabled(enabled) {
      bgmEnabled = !!enabled;
      syncBgm();
    },
    setBgmVolume(vol) {
      const v = Number(vol);
      bgmVolume = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.7;
      if (ctx && bgmGain && bgmSynthRunning && bgmEnabled) {
        const now = ctx.currentTime;
        bgmGain.gain.cancelScheduledValues(now);
        bgmGain.gain.linearRampToValueAtTime(Math.max(0.0001, 0.48 * bgmVolume), now + 0.08);
      }
      if (bgmAudioEl && !bgmAudioEl.paused && bgmEnabled) {
        const baseVol = currentScene === 'table' ? 0.32 : 0.5;
        try { bgmAudioEl.volume = Math.max(0, Math.min(1, baseVol * bgmVolume)); } catch (_) {}
      }
      syncBgm();
    },
    setSfxEnabled(enabled) {
      sfxEnabled = !!enabled;
      if (!sfxEnabled) stopTileSounds();
      if (sfxGain && ctx) {
        sfxGain.gain.setValueAtTime(sfxEnabled ? sfxVolume : 0, ctx.currentTime);
      }
      if (!sfxEnabled && activeCallAudio) {
        try { activeCallAudio.pause(); activeCallAudio.currentTime = 0; } catch (_) {}
        activeCallAudio = null;
      }
    },
    setSfxVolume(vol) {
      const v = Number(vol);
      sfxVolume = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.85;
      if (sfxGain && ctx) {
        sfxGain.gain.setValueAtTime(sfxEnabled ? sfxVolume : 0, ctx.currentTime);
      }
      if (activeCallAudio) {
        try { activeCallAudio.volume = Math.max(0, Math.min(1, 0.95 * sfxVolume)); } catch (_) {}
      }
    },
    setMuted(isMuted) {
      muted = !!isMuted;
      if (muted) stopTileSounds();
      if (muted && activeCallAudio) {
        try { activeCallAudio.pause(); activeCallAudio.currentTime = 0; } catch (_) {}
        activeCallAudio = null;
      }
    },
    playTileDiscard,
    playTileDraw,
    playDealBatch,
    playTileInsert,
    playTileSettle,
    stopTileSounds,
    playTileSelect,
    playCallPrompt,
    playRoundStart,
    playCallVoice
  };
})();
