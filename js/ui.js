'use strict';

/* =========================================================================
 * 宜黄麻将独立前端控制器
 *  - 个人中心（昵称 / 6 款 Q 版头像 + 自定义上传 / 桌布配色 / 快捷语音播报）
 *  - 雀魂风格 3D 立体三方暗手摆放 + 四方位精确交换宽高碰/杠副露 + 牌河牌头朝中
 *  - 正方形自动麻将机计分表盘（大号高对比 LED 分数）
 *  - 右下角统一对话大厅（8 条预制快捷语音 + 自定义对话）+ 实时麦克风（WebRTC 语音）
 * ========================================================================= */

(() => {
  const YH = (typeof YihuangMahjong !== 'undefined' ? YihuangMahjong : window.YihuangMahjong);
  if (!YH) {
    throw new Error('未加载 YihuangMahjong 引擎 (js/yihuang.js)');
  }
  const AudioAPI = window.YihuangAudio || null;
  const FairAPI = (typeof YihuangFair !== 'undefined' ? YihuangFair : window.YihuangFair) || null;
  const LEGACY_REPLAY_STORAGE_KEY = 'yihuang_replays_v1';
  const MATCH_REPLAY_STORAGE_KEY = 'yihuang_match_replays_v2';
  const MAX_MATCH_REPLAYS = 15;

  function resolveApiBaseUrl() {
    try {
      const isLocalHost = /^(localhost|127\.0\.0\.1)$/i.test(location.hostname);
      if (isLocalHost) {
        const override = new URLSearchParams(location.search).get('api');
        if (override && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(override.trim())) {
          return override.trim().replace(/\/+$/, '');
        }
      }
    } catch (_) {}
    const cfg = (window.YIHUANG_CONFIG && typeof window.YIHUANG_CONFIG.API_BASE_URL === 'string')
      ? window.YIHUANG_CONFIG.API_BASE_URL.trim()
      : '';
    return cfg.replace(/\/+$/, '');
  }

  const API_BASE_URL = resolveApiBaseUrl();
  function apiUrl(path) {
    return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
  }
  function resolveAvatarUrl(src) {
    const s = String(src || '').trim();
    if (!s) return './img/avatars/av1.svg';
    return s.startsWith('/api/') ? apiUrl(s) : s;
  }

  const SUIT_PREFIX = ['Man', 'Pin', 'Sou'];
  const HONOR_FILES = ['Ton', 'Nan', 'Shaa', 'Pei', 'Haku', 'Hatsu', 'Chun'];
  const WINDS = ['东', '南', '西', '北'];
  const AI_AFTER_DRAW_MS = 650;
  const AI_CALL_MS = 610;
  const PROFILE_STORAGE_KEY = 'yihuang_profile_v1';
  const CUSTOM_MAT_STORAGE_KEY = 'yihuang_custom_mat_v1';
  const CLIENT_ID_KEY = 'yihuang_client_id_v1';
  const ACTIVE_ROOM_KEY = 'yihuang_active_room_v1';
  const VALID_MATS = ['indigo', 'jade', 'crimson', 'bamboo', 'gilded', 'seigaiha', 'custom'];
  const VALID_MAT_FITS = ['cover', 'contain', 'tile'];
  const VALID_MAT_POS = ['center', 'top', 'bottom'];

  const PRESET_AVATARS = [
    { src: './img/avatars/av1.svg', label: '招财猫' },
    { src: './img/avatars/av2.svg', label: '发财雀' },
    { src: './img/avatars/av3.svg', label: '红中崽' },
    { src: './img/avatars/av4.svg', label: '锦鲤娘' },
    { src: './img/avatars/av5.svg', label: '白团子' },
    { src: './img/avatars/av6.svg', label: '玉狐' }
  ];

  const AI_DEFAULT_AVATARS = [
    './img/avatars/av2.svg',
    './img/avatars/av3.svg',
    './img/avatars/av4.svg',
    './img/avatars/av5.svg'
  ];

  const QUICK_PHRASES = [
    { id: 'hurry',      text: '快点吧，我等的花儿都谢了。', speakText: '快点吧，我等的花儿都谢了！', audioBases: ['quick_1', 'hurry'],             role: 'female', pitch: 1.24, rate: 1.18, sfx: 'hurry' },
    { id: 'nice',       text: '你的牌打的也忒好了。',       speakText: '你的牌打的也忒好了！',       audioBases: ['quick_2', 'nice'],              role: 'female', pitch: 1.28, rate: 1.12, sfx: 'nice' },
    { id: 'battle',     text: '不要走，决战到天亮！',       speakText: '不要走，决战到天亮！',       audioBases: ['quick_3', 'battle'],            role: 'male',   pitch: 1.04, rate: 1.16, sfx: 'battle' },
    { id: 'badhand',    text: '这什么牌啊，这么烂。',       speakText: '这什么牌啊，这么烂！',       audioBases: ['quick_4', 'badhand'],           role: 'male',   pitch: 0.88, rate: 1.02, sfx: 'badhand' },
    { id: 'cappuccino',  text: '给阿姨倒一杯卡布奇诺',       speakText: '给阿姨倒一杯卡布奇诺！',     audioBases: ['cappuccino', 'lbw', 'quick_5'],           role: 'male',   pitch: 1.12, rate: 1.18, sfx: 'cappuccino' },
    { id: 'instantkill', text: '十三张牌你能秒我？',         speakText: '十三张牌，你能秒我？',       audioBases: ['miaowo', 'lbw2', 'quick_6', '13tiles'],   role: 'male',   pitch: 1.18, rate: 1.2,  sfx: 'battle' }
  ];

  const AI_REPLIES = [
    '别催别催，在思考啦！',
    '这把看我逆转！',
    '手气一般，慢慢打~',
    '好牌还在后头呢！'
  ];

  const EMOTES = [
    { id: 'laugh',   label: '大笑' },
    { id: 'incense', label: '三柱香' },
    { id: 'cry',     label: '大哭' },
    { id: 'angry',   label: '发怒' },
    { id: 'sweat',   label: '流汗' },
    { id: 'smirk',   label: '滑稽' },
    { id: 'cool',    label: '稳赢' },
    { id: 'clap',    label: '鼓掌' }
  ];

  const PROP_SVGS = {
    egg: `<svg viewBox="0 0 48 48"><ellipse cx="24" cy="26" rx="14" ry="18" fill="#fff3d1" stroke="#b45309" stroke-width="2.5"/><ellipse cx="19" cy="18" rx="4" ry="7" fill="#fff" opacity="0.7" transform="rotate(-14 19 18)"/></svg>`,
    flower: `<svg viewBox="0 0 48 48"><path d="M24 27 L24 44" stroke="#16a34a" stroke-width="4" stroke-linecap="round"/><path d="M24 36 Q15 32 13 27 Q19 29 24 33 Z" fill="#22c55e"/><path d="M24 34 Q33 30 35 25 Q29 27 24 31 Z" fill="#16a34a"/><circle cx="24" cy="14" r="7" fill="#f43f5e"/><circle cx="15" cy="20" r="6.5" fill="#fb7185"/><circle cx="33" cy="20" r="6.5" fill="#fb7185"/><circle cx="18" cy="27" r="6" fill="#e11d48"/><circle cx="30" cy="27" r="6" fill="#e11d48"/><circle cx="24" cy="20" r="5.5" fill="#fde047"/></svg>`,
    bomb: `<svg viewBox="0 0 48 48"><path d="M29 14 Q34 8 40 10" fill="none" stroke="#92400e" stroke-width="3" stroke-linecap="round"/><path d="M40 5 L42 9 L46 10 L42 12 L40 16 L38 12 L34 10 L38 9 Z" fill="#fde047"/><circle cx="22" cy="28" r="15" fill="#1e293b" stroke="#0f172a" stroke-width="2.5"/><rect x="19" y="10" width="9" height="6" rx="2" fill="#475569" transform="rotate(24 23 13)"/><ellipse cx="16" cy="22" rx="4.5" ry="3" fill="#94a3b8" opacity="0.6" transform="rotate(-32 16 22)"/></svg>`,
    cheers: `<svg viewBox="0 0 48 48"><rect x="10" y="17" width="24" height="22" rx="5" fill="#fef3c7" stroke="#92400e" stroke-width="2.5"/><path d="M34 21 Q42 21 42 28 Q42 35 34 35" fill="none" stroke="#92400e" stroke-width="3" stroke-linecap="round"/><rect x="13" y="21" width="18" height="15" rx="3" fill="#10b981" opacity="0.8"/><path d="M18 12 Q16 8 19 5 M25 12 Q23 8 26 5" fill="none" stroke="#fde68a" stroke-width="2" stroke-linecap="round"/></svg>`
  };

  const PROPS = [
    { id: 'egg',    label: '扔鸡蛋' },
    { id: 'flower', label: '赠鲜花' },
    { id: 'bomb',   label: '丢炸弹' },
    { id: 'cheers', label: '敬好茶' }
  ];

  const ORIENT = {
    0: { normalBox: 'box-upright', normalRot: 'rot-0',   sideBox: 'box-flat',    sideRot: 'rot-270' },
    1: { normalBox: 'box-flat',    normalRot: 'rot-270', sideBox: 'box-upright', sideRot: 'rot-180' },
    2: { normalBox: 'box-upright', normalRot: 'rot-180', sideBox: 'box-flat',    sideRot: 'rot-90'  },
    3: { normalBox: 'box-flat',    normalRot: 'rot-90',  sideBox: 'box-upright', sideRot: 'rot-0'   }
  };

  function tileSvgSrc(id) {
    if (id >= 0 && id < 27) {
      return `./img/tiles/${SUIT_PREFIX[Math.floor(id / 9)]}${(id % 9) + 1}.svg`;
    }
    return `./img/tiles/${HONOR_FILES[id - 27] || 'Front'}.svg`;
  }

  const preloadedTileImages = [];
  function preloadAllTiles() {
    if (preloadedTileImages.length) return;
    for (let id = 0; id < 34; id++) {
      const img = new Image();
      img.decoding = 'async';
      img.src = tileSvgSrc(id);
      if (typeof img.decode === 'function') img.decode().catch(() => {});
      preloadedTileImages.push(img);
    }
  }

  function getOrCreateClientId() {
    try {
      let cid = localStorage.getItem(CLIENT_ID_KEY);
      if (!cid || cid.length < 8) {
        cid = 'yh_' + Math.random().toString(36).slice(2) + '_' + Date.now().toString(36);
        localStorage.setItem(CLIENT_ID_KEY, cid);
      }
      return cid;
    } catch (_) {
      return 'yh_' + Math.random().toString(36).slice(2);
    }
  }

  function isFinePointerDesktop() {
    return typeof window.matchMedia === 'function' &&
      window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  }

  /* ------------------------ DOM 引用 ------------------------ */

  const el = {
    modeBadge: document.getElementById('modeBadge'),
    btnProfile: document.getElementById('btnProfile'),
    topAvatar: document.getElementById('topAvatar'),
    topNickname: document.getElementById('topNickname'),
    btnBgmToggle: document.getElementById('btnBgmToggle'),
    btnRules: document.getElementById('btnRules'),
    btnFullscreen: document.getElementById('btnFullscreen'),
    btnBackHall: document.getElementById('btnBackHall'),
    rotateHint: document.getElementById('rotateHint'),
    btnRotateLandscape: document.getElementById('btnRotateLandscape'),
    btnDismissRotate: document.getElementById('btnDismissRotate'),

    hallView: document.getElementById('hallView'),
    waitingView: document.getElementById('waitingView'),
    replayView: document.getElementById('replayView'),
    leaderboardView: document.getElementById('leaderboardView'),
    tableView: document.getElementById('tableView'),
    btnReplayBackHall: document.getElementById('btnReplayBackHall'),
    btnHallLeaderboard: document.getElementById('btnHallLeaderboard'),
    btnLeaderboardBackHall: document.getElementById('btnLeaderboardBackHall'),
    btnRefreshLeaderboard: document.getElementById('btnRefreshLeaderboard'),
    leaderboardList: document.getElementById('leaderboardList'),

    hallProfileBar: document.getElementById('hallProfileBar'),
    hallAvatar: document.getElementById('hallAvatar'),
    hallNickname: document.getElementById('hallNickname'),
    btnPlayAI: document.getElementById('btnPlayAI'),
    btnCreateRoom: document.getElementById('btnCreateRoom'),
    btnOpenJoin: document.getElementById('btnOpenJoin'),
    serverWakeBanner: document.getElementById('serverWakeBanner'),
    serverWakeText: document.getElementById('serverWakeText'),
    btnHallReplays: document.getElementById('btnHallReplays'),

    waitRoomCode: document.getElementById('waitRoomCode'),
    btnCopyCode: document.getElementById('btnCopyCode'),
    btnCopyLink: document.getElementById('btnCopyLink'),
    waitingStatus: document.getElementById('waitingStatus'),
    btnReadyRoom: document.getElementById('btnReadyRoom'),
    btnStartRoom: document.getElementById('btnStartRoom'),
    btnLeaveRoom: document.getElementById('btnLeaveRoom'),
    waitSeats: [0, 1, 2, 3].map(i => document.getElementById('waitSeat' + i)),

    mahjongTable: document.getElementById('mahjongTable'),
    tableMatBg: document.getElementById('tableMatBg'),
    tableMatAmbient: document.getElementById('tableMatAmbient'),
    tableMatLayer: document.getElementById('tableMatLayer'),
    tableMatVeil: document.getElementById('tableMatVeil'),
    hands: [0, 1, 2, 3].map(i => document.getElementById('hand' + i)),
    melds: [0, 1, 2, 3].map(i => document.getElementById('melds' + i)),
    rivers: [0, 1, 2, 3].map(i => document.getElementById('river' + i)),
    leds: [0, 1, 2, 3].map(i => document.getElementById('led' + i)),
    winds: [0, 1, 2, 3].map(i => document.getElementById('wind' + i)),
    names: [0, 1, 2, 3].map(i => document.getElementById('name' + i)),
    scores: [0, 1, 2, 3].map(i => document.getElementById('score' + i)),
    seatBadges: [0, 1, 2, 3].map(i => document.getElementById('seatBadge' + i)),
    seatAvatars: [0, 1, 2, 3].map(i => document.getElementById('seatAvatar' + i)),
    seatEmotes: [0, 1, 2, 3].map(i => document.getElementById('seatEmote' + i)),
    seatBadgeNames: [0, 1, 2, 3].map(i => document.getElementById('seatBadgeName' + i)),
    seatBadgeTenpais: [0, 1, 2, 3].map(i => document.getElementById('seatBadgeTenpai' + i)),
    seatBadgeScores: [0, 1, 2, 3].map(i => document.getElementById('seatBadgeScore' + i)),
    seatBadgeDeltaHosts: [0, 1, 2, 3].map(i => document.getElementById('seatBadgeDeltaHost' + i)),
    seatBubbles: [0, 1, 2, 3].map(i => document.getElementById('seatBubble' + i)),
    assistDrawer: document.getElementById('assistDrawer'),
    btnAssistHandle: document.getElementById('btnAssistHandle'),
    assistActiveDot: document.getElementById('assistActiveDot'),
    chkAutoWin: document.getElementById('chkAutoWin'),
    chkNoCall: document.getElementById('chkNoCall'),
    chkAutoTsumogiri: document.getElementById('chkAutoTsumogiri'),
    furitenBadge: document.getElementById('furitenBadge'),
    propMenu: document.getElementById('propMenu'),
    fxLayer: document.getElementById('fxLayer'),
    roundLabel: document.getElementById('roundLabel'),
    wallRemain: document.getElementById('wallRemain'),
    waitBar: document.getElementById('waitBar'),
    btnTenpaiInfo: document.getElementById('btnTenpaiInfo'),
    actionBar: document.getElementById('actionBar'),
    callSplash: document.getElementById('callSplash'),
    callSplashText: document.getElementById('callSplashText'),
    turnClock: document.getElementById('turnClock'),
    turnClockNum: document.getElementById('turnClockNum'),
    tableBanner: document.getElementById('tableBanner'),

    btnMic: document.getElementById('btnMic'),
    btnSpeaker: document.getElementById('btnSpeaker'),
    btnVoiceResume: document.getElementById('btnVoiceResume'),
    btnVoiceDebug: document.getElementById('btnVoiceDebug'),
    voiceDebugModal: document.getElementById('voiceDebugModal'),
    btnCloseVoiceDebug: document.getElementById('btnCloseVoiceDebug'),
    voiceDebugBody: document.getElementById('voiceDebugBody'),
    btnCopyVoiceDebug: document.getElementById('btnCopyVoiceDebug'),
    btnRefreshVoiceDebug: document.getElementById('btnRefreshVoiceDebug'),
    btnChatToggle: document.getElementById('btnChatToggle'),
    chatUnreadBadge: document.getElementById('chatUnreadBadge'),
    chatPanel: document.getElementById('chatPanel'),
    btnVoiceAudioToggle: document.getElementById('btnVoiceAudioToggle'),
    btnCloseChat: document.getElementById('btnCloseChat'),
    tabEmote: document.getElementById('tabEmote'),
    tabQuick: document.getElementById('tabQuick'),
    tabChat: document.getElementById('tabChat'),
    paneEmote: document.getElementById('paneEmote'),
    paneQuick: document.getElementById('paneQuick'),
    paneChat: document.getElementById('paneChat'),
    chatMessages: document.getElementById('chatMessages'),
    chatForm: document.getElementById('chatForm'),
    chatInput: document.getElementById('chatInput'),
    remoteAudioContainer: document.getElementById('remoteAudioContainer'),

    profileModal: document.getElementById('profileModal'),
    btnCloseProfile: document.getElementById('btnCloseProfile'),
    btnCancelProfile: document.getElementById('btnCancelProfile'),
    btnSaveProfile: document.getElementById('btnSaveProfile'),
    profilePreviewTrigger: document.getElementById('profilePreviewTrigger'),
    profilePreviewImg: document.getElementById('profilePreviewImg'),
    btnUploadAvatar: document.getElementById('btnUploadAvatar'),
    avatarFileInput: document.getElementById('avatarFileInput'),
    profileNickInput: document.getElementById('profileNickInput'),
    profileTtsToggle: document.getElementById('profileTtsToggle'),
    profileVoiceToggle: document.getElementById('profileVoiceToggle'),
    profileBgmToggle: document.getElementById('profileBgmToggle'),
    profileSfxToggle: document.getElementById('profileSfxToggle'),
    profileBgmVolRange: document.getElementById('profileBgmVolRange'),
    profileBgmVolVal: document.getElementById('profileBgmVolVal'),
    profileSfxVolRange: document.getElementById('profileSfxVolRange'),
    profileSfxVolVal: document.getElementById('profileSfxVolVal'),
    discardModeGroup: document.getElementById('discardModeGroup'),
    avatarPresetGrid: document.getElementById('avatarPresetGrid'),
    matStyleGrid: document.getElementById('matStyleGrid'),
    swatchCustomPreview: document.getElementById('swatchCustomPreview'),
    customMatControls: document.getElementById('customMatControls'),
    matPreviewBox: document.getElementById('matPreviewBox'),
    matPreviewAmbient: document.getElementById('matPreviewAmbient'),
    matPreviewImg: document.getElementById('matPreviewImg'),
    matPreviewVeil: document.getElementById('matPreviewVeil'),
    btnUploadMat: document.getElementById('btnUploadMat'),
    btnClearCustomMat: document.getElementById('btnClearCustomMat'),
    matFileInput: document.getElementById('matFileInput'),
    matFitGroup: document.getElementById('matFitGroup'),
    matPosGroup: document.getElementById('matPosGroup'),
    matDimRange: document.getElementById('matDimRange'),
    matDimVal: document.getElementById('matDimVal'),
    matBlurRange: document.getElementById('matBlurRange'),
    matBlurVal: document.getElementById('matBlurVal'),

    joinModal: document.getElementById('joinModal'),
    joinCodeInput: document.getElementById('joinCodeInput'),
    joinError: document.getElementById('joinError'),
    btnCancelJoin: document.getElementById('btnCancelJoin'),
    btnConfirmJoin: document.getElementById('btnConfirmJoin'),

    roundModal: document.getElementById('roundModal'),
    roundModalTitle: document.getElementById('roundModalTitle'),
    roundModalSub: document.getElementById('roundModalSub'),
    roundModalBody: document.getElementById('roundModalBody'),
    btnModalHall: document.getElementById('btnModalHall'),
    roundVoice: document.getElementById('roundVoice'),
    roundMic: document.getElementById('roundMic'),
    roundMute: document.getElementById('roundMute'),
    btnNextRound: document.getElementById('btnNextRound'),

    matchSummaryModal: document.getElementById('matchSummaryModal'),
    matchSummarySub: document.getElementById('matchSummarySub'),
    matchSummaryBody: document.getElementById('matchSummaryBody'),
    btnCopySummary: document.getElementById('btnCopySummary'),
    btnCloseSummary: document.getElementById('btnCloseSummary'),

    rulesModal: document.getElementById('rulesModal'),
    btnCloseRules: document.getElementById('btnCloseRules'),

    commDock: document.getElementById('commDock'),
    btnRepExit: document.getElementById('btnRepExit'),
    repWrenchDrawer: document.getElementById('repWrenchDrawer'),
    btnRepWrenchTab: document.getElementById('btnRepWrenchTab'),
    btnRepOptOpenHands: document.getElementById('btnRepOptOpenHands'),
    btnRepOptRonHint: document.getElementById('btnRepOptRonHint'),
    btnRepOptAnim: document.getElementById('btnRepOptAnim'),
    btnRepOptNames: document.getElementById('btnRepOptNames'),
    btnRepToolbarToggle: document.getElementById('btnRepToolbarToggle'),
    repRightStack: document.getElementById('repRightStack'),
    repDiffNav: document.getElementById('repDiffNav'),
    repRatings: document.getElementById('repRatings'),
    repMatchRate: document.getElementById('repMatchRate'),
    repRoundRate: document.getElementById('repRoundRate'),
    btnRepPrevDiff: document.getElementById('btnRepPrevDiff'),
    btnRepNextDiff: document.getElementById('btnRepNextDiff'),
    btnRepTenpaiToggle: document.getElementById('btnRepTenpaiToggle'),
    replayAdvice: document.getElementById('replayAdvice'),
    btnRepMaka: document.getElementById('btnRepMaka'),
    replayBar: document.getElementById('replayBar'),
    btnRepWall: document.getElementById('btnRepWall'),
    btnRepPrevRound: document.getElementById('btnRepPrevRound'),
    repRoundPicker: document.getElementById('repRoundPicker'),
    btnRepRoundSelect: document.getElementById('btnRepRoundSelect'),
    repRoundLabel: document.getElementById('repRoundLabel'),
    repRoundMenu: document.getElementById('repRoundMenu'),
    btnRepNextRound: document.getElementById('btnRepNextRound'),
    btnRepPrevJun: document.getElementById('btnRepPrevJun'),
    repJunPicker: document.getElementById('repJunPicker'),
    btnRepJunSelect: document.getElementById('btnRepJunSelect'),
    repJunMenu: document.getElementById('repJunMenu'),
    replayJunBadge: document.getElementById('replayJunBadge'),
    btnRepNextJun: document.getElementById('btnRepNextJun'),
    btnRepPrev: document.getElementById('btnRepPrev'),
    btnRepPlay: document.getElementById('btnRepPlay'),
    btnRepNext: document.getElementById('btnRepNext'),

    wallOverlay: document.getElementById('wallOverlay'),
    btnCloseWallOverlay: document.getElementById('btnCloseWallOverlay'),
    wallDealGrid: document.getElementById('wallDealGrid'),
    wallLiveGrid: document.getElementById('wallLiveGrid'),
    wvWallCodeVal: document.getElementById('wvWallCodeVal'),
    wvSaltVal: document.getElementById('wvSaltVal'),

    btnImportReplayFile: document.getElementById('btnImportReplayFile'),
    btnTogglePasteImport: document.getElementById('btnTogglePasteImport'),
    replayFileInput: document.getElementById('replayFileInput'),
    pasteImportBox: document.getElementById('pasteImportBox'),
    pasteImportInput: document.getElementById('pasteImportInput'),
    btnConfirmPasteImport: document.getElementById('btnConfirmPasteImport'),
    replayListContainer: document.getElementById('replayListContainer'),

    toastTip: document.getElementById('toastTip')
  };

  /* ------------------------ 全局状态 ------------------------ */

  let appMode = 'hall'; // 'hall' | 'local' | 'online'
  let localGame = null;
  let localAiTimer = null;
  let bannerTimer = null;
  let splashTimer = null;
  let roundModalDelayTimer = null;
  let pendingRoundModalKey = null;
  let lastSeenSplashSeq = 0;
  let lastSplashMeta = { text: '', ts: 0 };
  let matchHistoryPushed = false;
  let turnClockTimer = null;
  let turnClockKey = null;
  let turnClockRemain = 20;
  let cachedZhVoice = null;
  let toastTimer = null;
  const bubbleTimers = [null, null, null, null];
  const emoteTimers = [null, null, null, null];
  let lastInteractLocalTs = 0;

  let onlineRoomId = null;
  let sessionId = null;
  let streamReady = false;
  let entering = false;
  let leaving = false;
  let micRequest = 0;
  let micPending = false;
  let voiceRevision = 0;
  let onlineClientId = getOrCreateClientId();
  let onlineSeat = 0;
  let onlineIsHost = false;
  let onlineEventSource = null;
  let onlineLastState = null;
  let onlineLastMeta = null;

  let selectedTileUid = null;
  let hoveredTileId = null;
  let lastShownRoundKey = null;
  let lastMatchSnapshot = null;
  let pendingDiscardOrigin = null;
  let lastAnimatedDiscardUid = null;
  const activeDiscardAnims = new Map();
  let latestRawState = null;
  let gatedDrawDiscardUid = null;
  let lastSettledDiscardUid = null;
  let lastOwnHandSig = null;
  let prevOwnHandSnapshot = null;
  let lastOppHandSigs = [null, null, null, null];
  let prevOppHandCounts = [null, null, null, null];
  let lastRenderedRoundLabel = null;
  let lastCallPromptKey = null;
  let prevBadgeScores = [null, null, null, null];
  const scoreMergeTimers = [null, null, null, null];
  let lastMeldSigs = [null, null, null, null];
  let prevMeldSnap = [null, null, null, null];
  const assistState = { autoWin: false, noCall: false, autoTsumogiri: false };
  let autoAssistTimer = null;
  let lastAutoAssistKey = null;
  let assistSwipeStartX = null;

  // 回放与校验状态
  let inReplayMode = false;
  let replayMatch = null;
  let replayRoundIdx = 0;
  let replayRecord = null;
  let replayStepIdx = 0;
  let replayPlaying = false;
  let replayTimer = null;
  let replaySpeed = 1;
  let replayModel = null;
  let replayModelPromise = null;
  let replayAdviceOn = false;

  function loadPolicyModel() {
    if (replayModel) return Promise.resolve(replayModel);
    if (replayModelPromise) return replayModelPromise;
    replayModelPromise = (async () => {
      try {
        const res = await fetch('./training/v1.json');
        if (!res.ok) throw Error('weights unavailable');
        const data = await res.json();
        if (data && data.version === 'yh-bc-v1' && window.YihuangPolicy && typeof window.YihuangPolicy.choose === 'function') {
          replayModel = data;
          if (localGame && !localGame.aiPolicy) {
            localGame.aiPolicy = { choose: window.YihuangPolicy.choose, model: replayModel };
          }
          return replayModel;
        }
      } catch (_) {}
      return null;
    })().finally(() => {
      replayModelPromise = null;
    });
    return replayModelPromise;
  }

  function getActiveAiPolicy() {
    if (replayModel && window.YihuangPolicy && typeof window.YihuangPolicy.choose === 'function') {
      return { choose: window.YihuangPolicy.choose, model: replayModel };
    }
    return null;
  }
  let replayViewSeat = 0;
  let replayOpenHands = true;
  let replayRonHint = true;
  let replayAnim = true;
  let replayShowNames = true;
  let replayToolbarOn = true;
  let replayTenpaiOn = true;
  let replayReturnCtx = null;
  let lastSavedReplayId = null;
  const fetchingReplayIds = new Set();
  const expandedMatchIds = new Set();

  // 听牌提示状态
  let latestTableState = null;
  let currentTenpaiWaits = [];
  let tenpaiPinned = false;
  let tenpaiHovering = false;

  // 对话大厅状态
  let chatHistory = [];
  let chatUnread = 0;
  let chatComposing = false;
  let lastChatCompositionEndAt = 0;
  let chatFocused = false;
  let chatBaseline = null;
  let chatLayoutRaf = 0;
  let chatKeyboardActive = false;
  let availableAudioFiles = [];
  let activeQuickAudio = null;

  // 麦克风 & WebRTC 语音状态（发送与接收分离，每个远端成员复用一个 transceiver）
  let micStream = null;
  let micActive = false;
  let voiceAudioCtx = null;
  let voiceLocalSource = null;
  let voiceLocalAnalyser = null;
  let voiceLocalBuf = null;
  let voiceLocalVolume = 0;
  let voiceMeterTimer = null;
  let voiceWatchdogTimer = null;
  let voiceWatchdogSoonTimer = null;
  let voiceDebugRefreshTimer = null;
  let voiceSessionEpoch = 0;
  let voiceIceConfig = null;
  let voiceIceConfigPromise = null;
  const voicePeers = new Map(); // remoteClientId -> VoicePeer
  const remoteAudioEls = new Map(); // remoteClientId -> HTMLAudioElement
  const voicePlayFailures = new Map(); // remoteClientId -> { name, message, ts, reason }
  const incomingSignalChains = new Map();
  const peerCreatePromises = new Map();
  const DEFAULT_ICE_SERVERS = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }
  ];
  const voiceDiag = {
    permissionState: 'unknown',
    lastMicError: null,
    lastSignalError: null,
    lastOfferError: null,
    lastReplaceTrackError: null,
    iceConfigError: null,
    iceErrors: [],
    audioPlayFailures: []
  };

  // 个人资料与自定义桌布
  let customMatDataUrl = loadCustomMat();
  let draftCustomMat = customMatDataUrl;
  const profile = loadProfile();
  let draftProfile = Object.assign({}, profile);

  function loadCustomMat() {
    try {
      const raw = localStorage.getItem(CUSTOM_MAT_STORAGE_KEY);
      return raw && raw.startsWith('data:image/') ? raw : null;
    } catch (_) {
      return null;
    }
  }

  function loadProfile() {
    const defDiscardMode = isFinePointerDesktop() ? 'single' : 'double';
    const def = {
      nickname: '雀士',
      avatar: './img/avatars/av1.svg',
      matStyle: 'indigo',
      matFit: 'cover',
      matPos: 'center',
      matDim: 18,
      matBlur: 0,
      ttsEnabled: true,
      bgmEnabled: true,
      sfxEnabled: true,
      voicePlaybackEnabled: true,
      bgmVolume: 70,
      sfxVolume: 85,
      discardMode: defDiscardMode
    };
    try {
      const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        let matStyle = VALID_MATS.includes(parsed.matStyle) ? parsed.matStyle : 'indigo';
        if (matStyle === 'custom' && !customMatDataUrl) matStyle = 'indigo';
        const matFit = VALID_MAT_FITS.includes(parsed.matFit) ? parsed.matFit : 'cover';
        const matPos = VALID_MAT_POS.includes(parsed.matPos) ? parsed.matPos : 'center';
        const matDim = Number.isFinite(Number(parsed.matDim)) ? Math.min(75, Math.max(0, Number(parsed.matDim))) : 18;
        const matBlur = Number.isFinite(Number(parsed.matBlur)) ? Math.min(8, Math.max(0, Number(parsed.matBlur))) : 0;
        const bgmVolume = Number.isFinite(Number(parsed.bgmVolume)) ? Math.min(100, Math.max(0, Math.round(Number(parsed.bgmVolume)))) : 70;
        const sfxVolume = Number.isFinite(Number(parsed.sfxVolume)) ? Math.min(100, Math.max(0, Math.round(Number(parsed.sfxVolume)))) : 85;
        const discardMode = (parsed.discardMode === 'single' || parsed.discardMode === 'double') ? parsed.discardMode : defDiscardMode;
        return {
          nickname: String(parsed.nickname || '雀士').trim().slice(0, 12) || '雀士',
          avatar: String(parsed.avatar || def.avatar),
          matStyle,
          matFit,
          matPos,
          matDim,
          matBlur,
          ttsEnabled: parsed.ttsEnabled !== false,
          bgmEnabled: parsed.bgmEnabled !== false,
          sfxEnabled: parsed.sfxEnabled !== false,
          voicePlaybackEnabled: parsed.voicePlaybackEnabled !== false,
          bgmVolume,
          sfxVolume,
          discardMode
        };
      }
    } catch (_) {}
    return def;
  }

  function saveProfileToStorage() {
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch (_) {}
  }

  function getMatPosCss(pos) {
    if (pos === 'top') return 'center top';
    if (pos === 'bottom') return 'center bottom';
    return 'center center';
  }

  function applyTableMat(cfg, customUrl) {
    const effective = (cfg.matStyle === 'custom' && customUrl) ? 'custom' : (VALID_MATS.includes(cfg.matStyle) && cfg.matStyle !== 'custom' ? cfg.matStyle : 'indigo');
    el.mahjongTable.dataset.mat = effective;
    el.mahjongTable.dataset.matFit = cfg.matFit || 'cover';
    el.mahjongTable.dataset.matBlur = (effective === 'custom' && Number(cfg.matBlur) > 0) ? '1' : '0';

    if (effective === 'custom' && customUrl) {
      const bgCss = `url("${customUrl}")`;
      el.tableMatLayer.style.backgroundImage = bgCss;
      el.tableMatAmbient.style.backgroundImage = bgCss;
      el.tableMatLayer.style.setProperty('--mat-size', cfg.matFit === 'tile' ? '320px auto' : cfg.matFit);
      el.tableMatLayer.style.setProperty('--mat-repeat', cfg.matFit === 'tile' ? 'repeat' : 'no-repeat');
      el.tableMatLayer.style.setProperty('--mat-pos', getMatPosCss(cfg.matPos));
      el.tableMatLayer.style.setProperty('--mat-blur', `${cfg.matBlur || 0}px`);
      el.tableMatVeil.style.setProperty('--mat-dim', ((cfg.matDim || 0) / 100).toFixed(2));
    } else {
      el.tableMatLayer.style.backgroundImage = '';
      el.tableMatAmbient.style.backgroundImage = '';
      el.tableMatLayer.style.removeProperty('--mat-size');
      el.tableMatLayer.style.removeProperty('--mat-repeat');
      el.tableMatLayer.style.removeProperty('--mat-pos');
      el.tableMatLayer.style.removeProperty('--mat-blur');
      el.tableMatVeil.style.setProperty('--mat-dim', '0.02');
    }
  }

  function syncBgmButton() {
    if (!el.btnBgmToggle) return;
    const on = !!profile.bgmEnabled;
    el.btnBgmToggle.textContent = on ? '♪ 音乐' : '♪ 已关';
    el.btnBgmToggle.setAttribute('aria-pressed', String(on));
    el.btnBgmToggle.classList.toggle('is-off', !on);
  }

  function applyProfileToUI() {
    el.topAvatar.src = profile.avatar;
    el.topNickname.textContent = profile.nickname;
    el.hallAvatar.src = profile.avatar;
    el.hallNickname.textContent = profile.nickname;
    applyTableMat(profile, customMatDataUrl);
    if (AudioAPI) {
      AudioAPI.setBgmEnabled(profile.bgmEnabled);
      AudioAPI.setSfxEnabled(profile.sfxEnabled);
      if (typeof AudioAPI.setBgmVolume === 'function') AudioAPI.setBgmVolume(profile.bgmVolume / 100);
      if (typeof AudioAPI.setSfxVolume === 'function') AudioAPI.setSfxVolume(profile.sfxVolume / 100);
    }
    syncBgmButton();
    if (typeof syncVoiceButtons === 'function') syncVoiceButtons();
    if (typeof syncAllRemoteAudio === 'function' && remoteAudioEls.size) syncAllRemoteAudio('profile');

    if (appMode === 'local' && localGame) {
      localGame.players[0].name = profile.nickname;
      renderLocalState();
    }
  }

  /* ------------------------ 通用提示与视图切换 ------------------------ */

  function showToast(msg, duration = 2200) {
    el.toastTip.textContent = msg;
    el.toastTip.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toastTip.classList.add('hidden'), duration);
  }

  function showBanner(msg, duration = 1300) {
    if (!msg) return;
    el.tableBanner.textContent = msg;
    el.tableBanner.classList.remove('hidden');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => el.tableBanner.classList.add('hidden'), duration);
  }

  function isMatchInProgress() {
    if (appMode === 'local' && localGame && localGame.phase !== 'ROUND_END') return true;
    if (appMode === 'online' && onlineRoomId && onlineLastState && onlineLastState.phase !== 'ROUND_END') return true;
    return false;
  }

  function syncBackHallButton() {
    if (!el.btnBackHall) return;
    if (appMode === 'online' && isMatchInProgress()) {
      const auto = onlineLastState.auto;
      el.btnBackHall.classList.remove('is-locked');
      el.btnBackHall.setAttribute('aria-disabled', 'false');
      el.btnBackHall.textContent = auto ? '接管' : '托管';
      el.btnBackHall.title = auto ? '恢复自己操作' : '开启自动摸切托管，可随时接管';
      return;
    }
    const locked = isMatchInProgress();
    el.btnBackHall.classList.toggle('is-locked', locked);
    el.btnBackHall.setAttribute('aria-disabled', locked ? 'true' : 'false');
    el.btnBackHall.textContent = locked ? '对局中' : '返回大厅';
    el.btnBackHall.title = locked ? '对局进行中，本局结算后可退出' : '返回大厅';
  }

  function pushMatchHistoryGuard() {
    if (matchHistoryPushed) return;
    try {
      history.pushState({ yihuangMatch: true }, '');
      matchHistoryPushed = true;
    } catch (_) {}
  }

  let nativeLandscapeLocked = false;
  const rootElement = document.documentElement;

  function isAutoLandscapeRotated() {
    if (nativeLandscapeLocked || rootElement.classList.contains('native-landscape-active')) return false;
    return typeof window.matchMedia === 'function'
      && window.matchMedia('(orientation: portrait) and (max-width: 760px)').matches;
  }

  function rectInStage(elRect, containerRect) {
    if (!isAutoLandscapeRotated()) {
      return {
        left: elRect.left - containerRect.left,
        top: elRect.top - containerRect.top,
        right: elRect.right - containerRect.left,
        bottom: elRect.bottom - containerRect.top,
        width: elRect.width,
        height: elRect.height,
        stageW: containerRect.width,
        stageH: containerRect.height
      };
    }
    const left = elRect.top - containerRect.top;
    const top = containerRect.right - elRect.right;
    const width = elRect.height;
    const height = elRect.width;
    return {
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      stageW: containerRect.height,
      stageH: containerRect.width
    };
  }

  const appShellElement = document.getElementById('appShell');

  function isChatPanelOpen() {
    return !!(el.chatPanel && !el.chatPanel.classList.contains('hidden'));
  }

  function submitChatInput() {
    if (chatComposing || Date.now() - lastChatCompositionEndAt < 80) return false;
    const val = el.chatInput.value;
    if (!val.trim()) return false;
    el.chatInput.value = '';
    sendChatMessage(val, null);
    switchChatTab('chat');
    return true;
  }

  function clearChatKeyboardLayoutStyles() {
    if (appShellElement) {
      appShellElement.classList.remove('chat-keyboard-open');
      appShellElement.style.width = '';
      appShellElement.style.height = '';
      appShellElement.style.top = '';
      appShellElement.style.left = '';
    }
    if (el.chatPanel) {
      el.chatPanel.classList.remove('chat-keyboard-open', 'chat-keyboard-compact');
      el.chatPanel.style.right = '';
      el.chatPanel.style.bottom = '';
      el.chatPanel.style.left = '';
      el.chatPanel.style.top = '';
      el.chatPanel.style.width = '';
      el.chatPanel.style.height = '';
      el.chatPanel.style.maxHeight = '';
    }
  }

  function captureChatBaseline() {
    if (!appShellElement || chatBaseline) return;
    chatBaseline = {
      width: appShellElement.offsetWidth,
      height: appShellElement.offsetHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      rotated: isAutoLandscapeRotated()
    };
  }

  function resetChatKeyboardBaseline() {
    chatKeyboardActive = false;
    chatBaseline = null;
    clearChatKeyboardLayoutStyles();
    if (chatFocused && isChatPanelOpen()) captureChatBaseline();
  }

  function endChatKeyboardState(options = {}) {
    if (options.blur && el.chatInput && document.activeElement === el.chatInput) {
      try { el.chatInput.blur(); } catch (_) {}
    }
    chatFocused = false;
    chatKeyboardActive = false;
    if (chatLayoutRaf) {
      clearTimeout(chatLayoutRaf);
      chatLayoutRaf = 0;
    }
    chatBaseline = null;
    clearChatKeyboardLayoutStyles();
  }

  function prepareChatKeyboard() {
    chatFocused = true;
    if (!chatBaseline) captureChatBaseline();
    scheduleChatKeyboardLayout();
  }

  function updateChatKeyboardLayout() {
    if (!el.chatPanel || !el.chatInput || !appShellElement) return;
    if (!chatFocused || !isChatPanelOpen()) {
      if (chatKeyboardActive || appShellElement.classList.contains('chat-keyboard-open')) clearChatKeyboardLayoutStyles();
      chatKeyboardActive = false;
      return;
    }
    const vv = window.visualViewport;
    if (!vv) return;
    if (!chatBaseline) captureChatBaseline();
    if (!chatBaseline) return;
    const shrinkW = chatBaseline.innerWidth - vv.width;
    const shrinkH = chatBaseline.innerHeight - vv.height;
    const offset = Math.abs(vv.offsetTop || 0) + Math.abs(vv.offsetLeft || 0);
    const keyboardActive = shrinkW > 60 || shrinkH > 60 || offset > 2;
    if (!keyboardActive) {
      if (chatKeyboardActive || appShellElement.classList.contains('chat-keyboard-open')) {
        clearChatKeyboardLayoutStyles();
      }
      chatKeyboardActive = false;
      return;
    }
    chatKeyboardActive = true;
    appShellElement.classList.add('chat-keyboard-open');
    appShellElement.style.width = chatBaseline.width + 'px';
    appShellElement.style.height = chatBaseline.height + 'px';
    if (chatBaseline.rotated) {
      appShellElement.style.top = (chatBaseline.innerHeight / 2) + 'px';
      appShellElement.style.left = (chatBaseline.innerWidth / 2) + 'px';
    }
    const shellRect = appShellElement.getBoundingClientRect();
    const vvLeft = vv.offsetLeft || 0;
    const vvTop = vv.offsetTop || 0;
    const visible = rectInStage({
      left: vvLeft,
      top: vvTop,
      right: vvLeft + vv.width,
      bottom: vvTop + vv.height,
      width: vv.width,
      height: vv.height
    }, shellRect);
    const margin = 6;
    const maxW = Math.max(180, Math.min(312, visible.width - margin * 2));
    const maxH = Math.max(96, visible.height - margin * 2);
    const targetH = Math.min(368, maxH);
    const rightOffset = Math.max(margin, visible.stageW - visible.right + margin);
    const bottomOffset = Math.max(margin, visible.stageH - visible.bottom + margin);
    el.chatPanel.classList.add('chat-keyboard-open');
    el.chatPanel.classList.toggle('chat-keyboard-compact', targetH < 210);
    el.chatPanel.style.left = 'auto';
    el.chatPanel.style.top = 'auto';
    el.chatPanel.style.right = rightOffset + 'px';
    el.chatPanel.style.bottom = bottomOffset + 'px';
    el.chatPanel.style.width = maxW + 'px';
    el.chatPanel.style.height = targetH + 'px';
    el.chatPanel.style.maxHeight = targetH + 'px';
  }

  function scheduleChatKeyboardLayout() {
    if (chatLayoutRaf) return;
    chatLayoutRaf = setTimeout(() => {
      chatLayoutRaf = 0;
      updateChatKeyboardLayout();
    }, 16);
  }

  function isMobileLandscapeCandidate() {
    try {
      return (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
        || (navigator.maxTouchPoints || 0) > 0;
    } catch (_) {
      return false;
    }
  }

  function isWeChatBrowser() {
    return /MicroMessenger/i.test((typeof navigator !== 'undefined' && navigator.userAgent) || '');
  }

  function isPortraitNow() {
    try {
      if (screen.orientation && typeof screen.orientation.type === 'string') {
        return screen.orientation.type.startsWith('portrait');
      }
    } catch (_) {}
    return window.innerHeight > window.innerWidth;
  }

  function canAttemptNativeLandscapeLock() {
    if (!isMobileLandscapeCandidate() || isWeChatBrowser()) return false;
    const canFs = !!(rootElement.requestFullscreen || rootElement.webkitRequestFullscreen);
    const canLock = !!(screen.orientation && typeof screen.orientation.lock === 'function');
    return canFs && canLock;
  }

  function syncNativeLandscapeState() {
    rootElement.classList.toggle('native-landscape-active', !!nativeLandscapeLocked);
  }

  function unlockLandscapeOrientation() {
    if (!screen.orientation || typeof screen.orientation.unlock !== 'function') return;
    try { screen.orientation.unlock(); } catch (_) {}
  }

  async function lockLandscapeOrientation() {
    if (!screen.orientation || typeof screen.orientation.lock !== 'function') {
      return { ok: false, reason: 'unsupported' };
    }
    try {
      await screen.orientation.lock('landscape');
      nativeLandscapeLocked = true;
      syncNativeLandscapeState();
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err && (err.name || err.message) || 'lock-failed' };
    }
  }

  const fullscreenButton = document.getElementById('btnQuickFullscreen');
  const fullscreenHelp = document.getElementById('fullscreenHelp');
  const fullscreenUrl = document.getElementById('fullscreenUrl');
  const dismissHelp = document.getElementById('dismissFullscreenHelp');
  const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  const installed = () => navigator.standalone || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;

  function syncFullscreen() {
    const on = isFullscreen();
    if (!on && nativeLandscapeLocked && !installed()) {
      nativeLandscapeLocked = false;
      unlockLandscapeOrientation();
    }
    syncNativeLandscapeState();
    fullscreenButton.classList.toggle('hidden', on || installed());
    el.btnFullscreen.textContent = on ? '退出全屏' : '全屏';
    if (!on || nativeLandscapeLocked) fullscreenHelp.classList.add('hidden');
    scheduleChatKeyboardLayout();
  }

  function explainFullscreen(force = false) {
    if (isFullscreen() && !force) return;
    fullscreenUrl.value = location.href;
    fullscreenHelp.classList.remove('hidden');
    try { dismissHelp.focus({ preventScroll: true }); } catch (_) { dismissHelp.focus(); }
  }

  async function enterLandscapeFullscreen(options = {}) {
    const silent = options.silent === true;
    const auto = options.auto === true;
    let requested = false;
    try {
      // 必须先在用户手势同步调用栈内发起 requestFullscreen，再等待任何异步结果。
      if (!isFullscreen()) {
        if (rootElement.requestFullscreen) {
          requested = true;
          const result = rootElement.requestFullscreen({ navigationUI: 'hide' });
          if (result && typeof result.then === 'function') await result;
        } else if (rootElement.webkitRequestFullscreen) {
          requested = true;
          rootElement.webkitRequestFullscreen();
        } else if (!silent) {
          explainFullscreen();
          return { ok: false, reason: 'fullscreen-unsupported' };
        }
      }
      if (!isFullscreen()) {
        if (requested) await new Promise(resolve => setTimeout(resolve, 60));
        const lock = await lockLandscapeOrientation();
        syncFullscreen();
        if (lock.ok) return { ok: true, fullscreen: false, orientation: true };
        if (!silent && !installed()) explainFullscreen();
        return { ok: false, fullscreen: false, orientation: false, reason: lock.reason };
      }
      syncFullscreen();
      const lock = await lockLandscapeOrientation();
      syncFullscreen();
      const lockBlockedPortrait = !lock.ok && !silent && !installed()
        && isMobileLandscapeCandidate()
        && screen.orientation && typeof screen.orientation.type === 'string'
        && screen.orientation.type.startsWith('portrait');
      if (lockBlockedPortrait) explainFullscreen(true);
      return { ok: true, fullscreen: true, orientation: lock.ok, reason: lock.reason || null };
    } catch (err) {
      const reason = err && (err.name || err.message) || 'fullscreen-failed';
      if (!silent && !isFullscreen()) explainFullscreen();
      return { ok: false, reason };
    }
  }

  function tryNativeLandscapeFromGesture(options = {}) {
    if (!isMobileLandscapeCandidate() || isWeChatBrowser()) return;
    try {
      if (navigator.userActivation && !navigator.userActivation.isActive) return;
    } catch (_) {}
    enterLandscapeFullscreen({ silent: options.silent !== false, auto: true });
  }

  // 首次点击自动尝试进入系统级真横屏（仅支持全屏+锁方向的安卓浏览器；iOS Safari 与微信静默跳过）
  let autoLandscapeTriedOnClick = false;
  let inputLandscapeBusy = false;
  let inputLandscapeDenied = false;

  document.addEventListener('click', event => {
    if (autoLandscapeTriedOnClick) return;
    if (!canAttemptNativeLandscapeLock() || !isPortraitNow() || isFullscreen() || nativeLandscapeLocked) return;
    const target = event.target;
    if (target && typeof target.closest === 'function') {
      if (target.closest('#fullscreenHelp, #btnDismissRotate, #btnQuickFullscreen, #btnFullscreen, input, textarea')) return;
    }
    autoLandscapeTriedOnClick = true;
    enterLandscapeFullscreen({ silent: true, auto: true });
  }, true);

  function attachLandscapeBeforeFocus(inputEl) {
    if (!inputEl) return;
    inputEl.addEventListener('click', () => {
      if (inputLandscapeBusy || inputLandscapeDenied) return;
      if (!canAttemptNativeLandscapeLock() || !isPortraitNow() || (isFullscreen() && nativeLandscapeLocked)) return;
      inputLandscapeBusy = true;
      try { if (document.activeElement === inputEl) inputEl.blur(); } catch (_) {}
      enterLandscapeFullscreen({ silent: true, auto: true })
        .then(res => {
          const locked = !!(res && res.orientation);
          if (!locked) inputLandscapeDenied = true;
          setTimeout(() => {
            inputLandscapeBusy = false;
            try { inputEl.focus({ preventScroll: true }); } catch (_) { try { inputEl.focus(); } catch (__) {} }
          }, locked ? 70 : 0);
        })
        .catch(() => {
          inputLandscapeDenied = true;
          inputLandscapeBusy = false;
          try { inputEl.focus({ preventScroll: true }); } catch (_) {}
        });
    });
  }

  function handleViewportOrientationChange() {
    if (nativeLandscapeLocked && screen.orientation && typeof screen.orientation.type === 'string'
      && screen.orientation.type.startsWith('portrait') && !isFullscreen() && !installed()) {
      nativeLandscapeLocked = false;
      syncNativeLandscapeState();
    }
    resetChatKeyboardBaseline();
    scheduleChatKeyboardLayout();
  }

  document.addEventListener('fullscreenchange', syncFullscreen);
  document.addEventListener('webkitfullscreenchange', syncFullscreen);
  if (screen.orientation && typeof screen.orientation.addEventListener === 'function') {
    screen.orientation.addEventListener('change', handleViewportOrientationChange);
  }
  window.addEventListener('orientationchange', handleViewportOrientationChange);
  window.addEventListener('resize', () => {
    scheduleChatKeyboardLayout();
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => scheduleChatKeyboardLayout());
    window.visualViewport.addEventListener('scroll', () => scheduleChatKeyboardLayout());
  }
  fullscreenButton.addEventListener('click', () => enterLandscapeFullscreen());
  function closeFullscreenHelp() {
    fullscreenHelp.classList.add('hidden');
    if (fullscreenButton.offsetWidth) fullscreenButton.focus();
  }
  dismissHelp.addEventListener('click', closeFullscreenHelp);
  fullscreenHelp.addEventListener('click', event => {
    if (event.target === fullscreenHelp) closeFullscreenHelp();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !fullscreenHelp.classList.contains('hidden')) closeFullscreenHelp();
  });
  document.getElementById('copyFullscreenUrl').addEventListener('click', async () => {
    fullscreenUrl.select();
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(fullscreenUrl.value);
      else if (!document.execCommand('copy')) throw Error('copy unavailable');
      showToast('链接已复制');
    } catch {
      showToast('请长按链接手动复制');
    }
  });
  syncFullscreen();

  const settingsMenu = document.getElementById('settingsMenu');
  document.addEventListener('click', event => {
    if (!settingsMenu.open) return;
    if (!settingsMenu.contains(event.target) || event.target.closest('button')) {
      settingsMenu.open = false;
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && settingsMenu.open) {
      settingsMenu.open = false;
      settingsMenu.querySelector('summary').focus();
    }
  });

  function setActiveView(viewName) {
    settingsMenu.open = false;
    el.hallView.classList.toggle('hidden', viewName !== 'hall');
    el.waitingView.classList.toggle('hidden', viewName !== 'waiting');
    if (el.replayView) el.replayView.classList.toggle('hidden', viewName !== 'replay');
    if (el.leaderboardView) el.leaderboardView.classList.toggle('hidden', viewName !== 'leaderboard');
    el.tableView.classList.toggle('hidden', viewName !== 'table');
    el.btnBackHall.classList.toggle('hidden', viewName === 'hall' || viewName === 'replay' || viewName === 'leaderboard');

    if (viewName === 'hall') {
      stopTurnClock();
      el.modeBadge.classList.add('hidden');
      endChatKeyboardState({ blur: true });
      el.chatPanel.classList.add('hidden');
    } else if (viewName === 'replay') {
      stopTurnClock();
      el.modeBadge.textContent = '牌谱回放';
      el.modeBadge.classList.remove('hidden');
      endChatKeyboardState({ blur: true });
      el.chatPanel.classList.add('hidden');
    } else if (viewName === 'leaderboard') {
      stopTurnClock();
      el.modeBadge.textContent = '积分榜';
      el.modeBadge.classList.remove('hidden');
      endChatKeyboardState({ blur: true });
      el.chatPanel.classList.add('hidden');
    } else if (viewName === 'table' && inReplayMode) {
      el.modeBadge.textContent = '牌局回放';
      el.modeBadge.classList.remove('hidden');
    } else if (viewName === 'table' && appMode === 'local') {
      el.modeBadge.textContent = '人机对战';
      el.modeBadge.classList.remove('hidden');
    } else if (onlineRoomId) {
      el.modeBadge.textContent = `房间 ${onlineRoomId}`;
      el.modeBadge.classList.remove('hidden');
    }
    if (AudioAPI) AudioAPI.setScene(viewName === 'replay' || viewName === 'leaderboard' ? 'hall' : viewName);
    syncBackHallButton();
  }

  function clearLocalTimer() {
    if (localAiTimer) {
      clearTimeout(localAiTimer);
      localAiTimer = null;
    }
  }

  function closeOnlineStream() {
    if (onlineEventSource) {
      onlineEventSource.close();
      onlineEventSource = null;
    }
  }

  /* ------------------------ 个人中心弹窗 ------------------------ */

  function renderPresetAvatars() {
    el.avatarPresetGrid.innerHTML = '';
    for (const item of PRESET_AVATARS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'avatar-choice' + (draftProfile.avatar === item.src ? ' active' : '');
      btn.title = item.label;
      const img = document.createElement('img');
      img.src = item.src;
      img.alt = item.label;
      btn.appendChild(img);
      btn.addEventListener('click', () => {
        draftProfile.avatar = item.src;
        el.profilePreviewImg.src = item.src;
        el.avatarPresetGrid.querySelectorAll('.avatar-choice').forEach(node => {
          node.classList.toggle('active', node === btn);
        });
      });
      el.avatarPresetGrid.appendChild(btn);
    }
  }

  function syncCustomMatPanel() {
    const hasImg = !!draftCustomMat;
    if (el.swatchCustomPreview) {
      el.swatchCustomPreview.classList.toggle('has-image', hasImg);
      el.swatchCustomPreview.style.backgroundImage = hasImg ? `url("${draftCustomMat}")` : '';
      el.swatchCustomPreview.textContent = hasImg ? '' : '＋';
    }
    const showControls = draftProfile.matStyle === 'custom';
    if (el.customMatControls) {
      el.customMatControls.classList.toggle('hidden', !showControls);
    }
    if (el.btnClearCustomMat) {
      el.btnClearCustomMat.classList.toggle('hidden', !hasImg);
    }
    if (el.matPreviewBox) {
      el.matPreviewBox.classList.toggle('has-image', hasImg);
      el.matPreviewBox.dataset.fit = draftProfile.matFit || 'cover';
    }
    if (el.matPreviewImg && el.matPreviewAmbient && el.matPreviewVeil) {
      if (hasImg) {
        const bgCss = `url("${draftCustomMat}")`;
        el.matPreviewImg.style.backgroundImage = bgCss;
        el.matPreviewAmbient.style.backgroundImage = bgCss;
        el.matPreviewImg.style.backgroundSize = draftProfile.matFit === 'tile' ? '92px auto' : draftProfile.matFit;
        el.matPreviewImg.style.backgroundRepeat = draftProfile.matFit === 'tile' ? 'repeat' : 'no-repeat';
        el.matPreviewImg.style.backgroundPosition = getMatPosCss(draftProfile.matPos);
        el.matPreviewImg.style.filter = `blur(${(draftProfile.matBlur || 0) * 0.65}px)`;
        el.matPreviewVeil.style.background = `rgba(4, 12, 22, ${((draftProfile.matDim || 0) / 100).toFixed(2)})`;
      } else {
        el.matPreviewImg.style.backgroundImage = '';
        el.matPreviewAmbient.style.backgroundImage = '';
        el.matPreviewVeil.style.background = 'rgba(4, 12, 22, 0.2)';
      }
    }
    if (el.matFitGroup) {
      el.matFitGroup.querySelectorAll('.mat-pill').forEach(b => {
        b.classList.toggle('active', b.dataset.fit === draftProfile.matFit);
      });
    }
    if (el.matPosGroup) {
      el.matPosGroup.querySelectorAll('.mat-pill').forEach(b => {
        b.classList.toggle('active', b.dataset.pos === draftProfile.matPos);
      });
    }
    if (el.matDimRange && el.matDimVal) {
      el.matDimRange.value = String(draftProfile.matDim);
      el.matDimVal.textContent = `${draftProfile.matDim}%`;
    }
    if (el.matBlurRange && el.matBlurVal) {
      el.matBlurRange.value = String(draftProfile.matBlur);
      el.matBlurVal.textContent = `${draftProfile.matBlur}px`;
    }
  }

  function syncMatSwatches() {
    el.matStyleGrid.querySelectorAll('.mat-swatch').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mat === draftProfile.matStyle);
    });
    syncCustomMatPanel();
  }

  function syncDiscardModePills() {
    if (!el.discardModeGroup) return;
    el.discardModeGroup.querySelectorAll('.mat-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === draftProfile.discardMode);
    });
  }

  function openProfileModal() {
    draftProfile = Object.assign({}, profile);
    draftCustomMat = customMatDataUrl;
    el.profilePreviewImg.src = draftProfile.avatar;
    el.profileNickInput.value = draftProfile.nickname;
    el.profileTtsToggle.checked = !!draftProfile.ttsEnabled;
    if (el.profileVoiceToggle) el.profileVoiceToggle.checked = draftProfile.voicePlaybackEnabled !== false;
    if (el.profileBgmToggle) el.profileBgmToggle.checked = !!draftProfile.bgmEnabled;
    if (el.profileSfxToggle) el.profileSfxToggle.checked = !!draftProfile.sfxEnabled;
    if (el.profileBgmVolRange && el.profileBgmVolVal) {
      el.profileBgmVolRange.value = String(draftProfile.bgmVolume);
      el.profileBgmVolVal.textContent = `${draftProfile.bgmVolume}%`;
    }
    if (el.profileSfxVolRange && el.profileSfxVolVal) {
      el.profileSfxVolRange.value = String(draftProfile.sfxVolume);
      el.profileSfxVolVal.textContent = `${draftProfile.sfxVolume}%`;
    }
    syncDiscardModePills();
    renderPresetAvatars();
    syncMatSwatches();
    el.profileModal.classList.remove('hidden');
  }

  function closeProfileModalCancel() {
    if (AudioAPI) {
      if (typeof AudioAPI.setBgmVolume === 'function') AudioAPI.setBgmVolume(profile.bgmVolume / 100);
      if (typeof AudioAPI.setSfxVolume === 'function') AudioAPI.setSfxVolume(profile.sfxVolume / 100);
    }
    el.profileModal.classList.add('hidden');
  }

  function compressMatImage(img, maxEdge, quality) {
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    const scale = Math.min(1, maxEdge / Math.max(w, h));
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  }

  function handleMatUpload(file) {
    if (!file || !file.type.startsWith('image/')) {
      showToast('请选择图片文件');
      return;
    }
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        let dataUrl = compressMatImage(img, 1600, 0.84);
        if (dataUrl.length > 1500000) {
          dataUrl = compressMatImage(img, 1200, 0.72);
        }
        draftCustomMat = dataUrl;
        draftProfile.matStyle = 'custom';
        syncMatSwatches();
        showToast('桌布图片已加载，点击保存设置生效');
      };
      img.onerror = () => showToast('桌布图片读取失败');
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function handleAvatarUpload(file) {
    if (!file || !file.type.startsWith('image/')) {
      showToast('请选择图片文件');
      return;
    }
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        const size = 128;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        draftProfile.avatar = dataUrl;
        el.profilePreviewImg.src = dataUrl;
        el.avatarPresetGrid.querySelectorAll('.avatar-choice').forEach(n => n.classList.remove('active'));
      };
      img.onerror = () => showToast('图片读取失败');
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  async function saveProfileModal() {
    const nick = (el.profileNickInput.value || '').trim().slice(0, 12) || '雀士';
    let saveStorageWarn = false;
    try {
      if (draftCustomMat) {
        localStorage.setItem(CUSTOM_MAT_STORAGE_KEY, draftCustomMat);
      } else {
        localStorage.removeItem(CUSTOM_MAT_STORAGE_KEY);
      }
      customMatDataUrl = draftCustomMat;
    } catch (_) {
      saveStorageWarn = true;
      showToast('图片过大，浏览器存储空间不足，已仅在本次生效', 3000);
      customMatDataUrl = draftCustomMat;
    }
    profile.nickname = nick;
    profile.avatar = draftProfile.avatar;
    profile.matStyle = (draftProfile.matStyle === 'custom' && !customMatDataUrl) ? 'indigo' : draftProfile.matStyle;
    profile.matFit = draftProfile.matFit;
    profile.matPos = draftProfile.matPos;
    profile.matDim = draftProfile.matDim;
    profile.matBlur = draftProfile.matBlur;
    profile.ttsEnabled = !!el.profileTtsToggle.checked;
    if (el.profileVoiceToggle) profile.voicePlaybackEnabled = !!el.profileVoiceToggle.checked;
    if (el.profileBgmToggle) profile.bgmEnabled = !!el.profileBgmToggle.checked;
    if (el.profileSfxToggle) profile.sfxEnabled = !!el.profileSfxToggle.checked;
    profile.bgmVolume = Number.isFinite(Number(draftProfile.bgmVolume)) ? draftProfile.bgmVolume : profile.bgmVolume;
    profile.sfxVolume = Number.isFinite(Number(draftProfile.sfxVolume)) ? draftProfile.sfxVolume : profile.sfxVolume;
    profile.discardMode = (draftProfile.discardMode === 'double' || draftProfile.discardMode === 'single') ? draftProfile.discardMode : profile.discardMode;
    saveProfileToStorage();
    applyProfileToUI();
    el.profileModal.classList.add('hidden');
    if (!saveStorageWarn) showToast('个人资料已保存');

    if (appMode === 'online' && onlineRoomId) {
      try {
        await apiPost('/api/room/profile', {
          roomId: onlineRoomId,
          clientId: onlineClientId,
          name: profile.nickname,
          avatar: profile.avatar
        });
      } catch (err) {
        showToast(err.message || '同步资料失败');
      }
    }
  }

  /* ------------------------ 对话大厅 & 快捷语音 & 气泡 ------------------------ */

  function findQuickAudioUrl(item) {
    if (!item || !Array.isArray(item.audioBases) || !availableAudioFiles.length) return null;
    for (const file of availableAudioFiles) {
      const stem = String(file).replace(/\.[^.]+$/, '').toLowerCase();
      if (item.audioBases.includes(stem)) {
        return `./audio/${encodeURIComponent(file)}`;
      }
    }
    return null;
  }

  async function loadAvailableAudioFiles() {
    try {
      const resp = await fetch(apiUrl('/api/audio-files'), { cache: 'no-store' });
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && Array.isArray(data.files)) {
        availableAudioFiles = data.files;
        if (AudioAPI) AudioAPI.setAvailableFiles(availableAudioFiles);
        renderQuickPhrases();
      }
    } catch (_) {}
  }

  function renderQuickPhrases() {
    el.paneQuick.innerHTML = '';
    QUICK_PHRASES.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-phrase-btn';
      btn.textContent = item.text;
      btn.addEventListener('click', () => sendChatMessage(item.text, idx));
      el.paneQuick.appendChild(btn);
    });
  }

  /* ------------------------ 动态表情（替换头像）与互动特效 ------------------------ */

  function renderEmoteGrid() {
    el.paneEmote.innerHTML = '';
    for (const em of EMOTES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'emote-pick-btn';
      btn.dataset.emoteId = em.id;
      const img = document.createElement('img');
      img.src = `./img/emotes/${em.id}.svg`;
      img.alt = em.label;
      img.draggable = false;
      btn.title = em.label;
      btn.setAttribute('aria-label', em.label);
      btn.appendChild(img);
      btn.addEventListener('click', () => sendEmote(em.id));
      el.paneEmote.appendChild(btn);
    }
  }

  function playSeatEmote(absSeat, emoteId) {
    const viewerSeat = appMode === 'online' ? onlineSeat : 0;
    const rel = (absSeat - viewerSeat + 4) % 4;
    const badge = el.seatBadges[rel];
    const emImg = el.seatEmotes[rel];
    if (!badge || !emImg) return;

    emImg.src = `./img/emotes/${emoteId}.svg?t=${Date.now()}`;
    emImg.classList.remove('hidden');
    badge.classList.add('showing-emote');
    clearTimeout(emoteTimers[rel]);
    emoteTimers[rel] = setTimeout(() => {
      badge.classList.remove('showing-emote');
      emImg.classList.add('hidden');
      emImg.removeAttribute('src');
    }, 4200);
  }

  function receiveEmoteMessage(msg) {
    // 表情直接替换头像播放，不弹出名字提示、不刷屏对话记录
    if (msg && msg.emoteId) {
      playSeatEmote(msg.seat, msg.emoteId);
    }
  }

  async function sendEmote(emoteId) {
    const em = EMOTES.find(x => x.id === emoteId);
    if (!em) return;

    if (appMode === 'online' && onlineRoomId) {
      try {
        await apiPost('/api/room/emote', { roomId: onlineRoomId, clientId: onlineClientId, emoteId });
        closeChatPanel();
      } catch (err) {
        showToast(err.message || '发送表情失败');
      }
      return;
    }

    closeChatPanel();
    receiveEmoteMessage({
      seat: 0,
      name: profile.nickname,
      avatar: profile.avatar,
      emoteId,
      text: `[${em.label}]`,
      ts: Date.now()
    });

    if (appMode === 'local' && localGame && Math.random() < 0.35) {
      const replySeat = 1 + Math.floor(Math.random() * 3);
      const replyEm = EMOTES[Math.floor(Math.random() * EMOTES.length)];
      setTimeout(() => {
        if (appMode !== 'local' || !localGame) return;
        receiveEmoteMessage({
          seat: replySeat,
          name: localGame.players[replySeat].name,
          avatar: AI_DEFAULT_AVATARS[(replySeat - 1) % AI_DEFAULT_AVATARS.length],
          emoteId: replyEm.id,
          text: `[${replyEm.label}]`,
          ts: Date.now()
        });
      }, 1100);
    }
  }

  function playPropSfx(propId) {
    if (!profile.sfxEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      if (propId === 'bomb') {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(160, now);
        osc.frequency.exponentialRampToValueAtTime(34, now + 0.32);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
        osc.start(now); osc.stop(now + 0.36);
      } else if (propId === 'egg') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(320, now);
        osc.frequency.exponentialRampToValueAtTime(110, now + 0.14);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.start(now); osc.stop(now + 0.18);
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(propId === 'flower' ? 660 : 520, now);
        osc.frequency.exponentialRampToValueAtTime(propId === 'flower' ? 990 : 780, now + 0.22);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
        osc.start(now); osc.stop(now + 0.28);
      }
      setTimeout(() => ctx.close().catch(() => {}), 500);
    } catch (_) {}
  }

  function spawnImpactFx(x, y, propId, targetBadge) {
    const impact = document.createElement('div');
    impact.className = 'fx-impact';
    impact.style.left = `${x}px`;
    impact.style.top = `${y}px`;
    el.fxLayer.appendChild(impact);

    playPropSfx(propId);

    if (targetBadge) {
      const cls = (propId === 'egg' || propId === 'bomb') ? 'hit-shake' : 'hit-glow';
      targetBadge.classList.remove('hit-shake', 'hit-glow');
      void targetBadge.offsetWidth;
      targetBadge.classList.add(cls);
      setTimeout(() => targetBadge.classList.remove(cls), 950);
    }

    if (propId === 'egg') {
      const splat = document.createElement('div');
      splat.className = 'fx-egg-splat';
      splat.innerHTML = `<svg viewBox="0 0 80 80"><path d="M40 12 C52 10 64 20 62 32 C72 38 70 54 58 56 C54 68 42 74 36 62 C22 66 12 52 18 40 C10 28 22 14 34 18 Z" fill="#fffdf7" stroke="#d6d3d1" stroke-width="1.5"/><circle cx="40" cy="40" r="15" fill="#fbbf24" stroke="#d97706" stroke-width="2"/><ellipse cx="35" cy="34" rx="5" ry="3.5" fill="#fef08a" opacity="0.85"/></svg>`;
      impact.appendChild(splat);
    } else if (propId === 'bomb') {
      const ring = document.createElement('div');
      ring.className = 'fx-blast-ring';
      const flash = document.createElement('div');
      flash.className = 'fx-blast-flash';
      flash.innerHTML = `<svg viewBox="0 0 80 80"><polygon points="40,4 49,26 73,20 57,38 76,56 51,54 44,76 34,55 10,64 24,42 6,24 30,28" fill="#fb923c" stroke="#ef4444" stroke-width="3"/><polygon points="40,18 46,32 61,28 51,40 62,52 46,49 41,63 34,50 19,55 28,42 18,30 33,33" fill="#fef08a"/></svg>`;
      impact.appendChild(ring);
      impact.appendChild(flash);
      for (let i = 0; i < 8; i++) {
        const ang = (Math.PI * 2 * i) / 8;
        const dist = 36 + Math.random() * 24;
        const p = document.createElement('div');
        p.className = 'fx-particle';
        p.style.setProperty('--dx', `${Math.round(Math.cos(ang) * dist)}px`);
        p.style.setProperty('--dy', `${Math.round(Math.sin(ang) * dist - 14)}px`);
        p.style.setProperty('--rot', `${Math.round(Math.random() * 220)}deg`);
        p.style.setProperty('--dur', '0.85s');
        p.innerHTML = `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="${i % 2 === 0 ? '#64748b' : '#475569'}" opacity="0.82"/></svg>`;
        impact.appendChild(p);
      }
    } else if (propId === 'flower') {
      for (let i = 0; i < 10; i++) {
        const ang = (Math.PI * 2 * i) / 10 + Math.random() * 0.2;
        const dist = 34 + Math.random() * 32;
        const p = document.createElement('div');
        p.className = 'fx-particle';
        p.style.setProperty('--dx', `${Math.round(Math.cos(ang) * dist)}px`);
        p.style.setProperty('--dy', `${Math.round(Math.sin(ang) * dist - 10)}px`);
        p.style.setProperty('--rot', `${Math.round(Math.random() * 300)}deg`);
        p.style.setProperty('--dur', '1.15s');
        p.innerHTML = i % 3 === 0
          ? `<svg viewBox="0 0 24 24"><path d="M12 20 C12 20 4 14.5 4 9 C4 6.2 6.2 4 8.8 4 C10.4 4 11.5 4.8 12 6 C12.5 4.8 13.6 4 15.2 4 C17.8 4 20 6.2 20 9 C20 14.5 12 20 12 20 Z" fill="#fb7185"/></svg>`
          : `<svg viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="7" ry="4.5" fill="${i % 2 === 0 ? '#f43f5e' : '#fda4af'}"/></svg>`;
        impact.appendChild(p);
      }
    } else {
      const ring = document.createElement('div');
      ring.className = 'fx-blast-ring';
      ring.style.borderColor = '#fde047';
      ring.style.boxShadow = '0 0 20px #f59e0b';
      impact.appendChild(ring);
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI * 2 * i) / 6;
        const p = document.createElement('div');
        p.className = 'fx-particle';
        p.style.setProperty('--dx', `${Math.round(Math.cos(ang) * 40)}px`);
        p.style.setProperty('--dy', `${Math.round(Math.sin(ang) * 40 - 18)}px`);
        p.style.setProperty('--dur', '0.95s');
        p.innerHTML = `<svg viewBox="0 0 24 24"><path d="M12 2 L14.5 9 L22 12 L14.5 15 L12 22 L9.5 15 L2 12 L9.5 9 Z" fill="#fde047"/></svg>`;
        impact.appendChild(p);
      }
    }

    setTimeout(() => impact.remove(), 1700);
  }

  function playInteractionFx(fromAbsSeat, targetAbsSeat, propId) {
    const viewerSeat = appMode === 'online' ? onlineSeat : 0;
    const fromRel = (fromAbsSeat - viewerSeat + 4) % 4;
    const targetRel = (targetAbsSeat - viewerSeat + 4) % 4;
    const tableRect = el.mahjongTable.getBoundingClientRect();
    const fromEl = el.seatAvatars[fromRel];
    const targetEl = el.seatAvatars[targetRel];
    if (!fromEl || !targetEl || !tableRect.width) return;

    const fr = rectInStage(fromEl.getBoundingClientRect(), tableRect);
    const tr = rectInStage(targetEl.getBoundingClientRect(), tableRect);
    const x1 = fr.left + fr.width / 2;
    const y1 = fr.top + fr.height / 2;
    const x2 = tr.left + tr.width / 2;
    const y2 = tr.top + tr.height / 2;

    const proj = document.createElement('div');
    proj.className = 'fx-projectile';
    proj.innerHTML = PROP_SVGS[propId] || PROP_SVGS.flower;
    el.fxLayer.appendChild(proj);

    const startTs = performance.now();
    const dur = 480;
    const arcHeight = Math.min(110, Math.max(50, Math.hypot(x2 - x1, y2 - y1) * 0.22));

    function step(now) {
      const t = Math.min(1, (now - startTs) / dur);
      const ease = 1 - Math.pow(1 - t, 1.35);
      const x = x1 + (x2 - x1) * ease;
      const y = y1 + (y2 - y1) * ease - Math.sin(Math.PI * t) * arcHeight;
      const rot = (propId === 'flower' || propId === 'cheers') ? t * 360 : t * 720;
      proj.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) rotate(${rot}deg)`;
      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        proj.remove();
        spawnImpactFx(x2, y2, propId, el.seatBadges[targetRel]);
      }
    }
    requestAnimationFrame(step);
  }

  function closePropMenu() {
    el.propMenu.classList.add('hidden');
  }

  function openPropMenu(relSeat) {
    const viewerSeat = appMode === 'online' ? onlineSeat : 0;
    const targetAbsSeat = (viewerSeat + relSeat) % 4;
    const badge = el.seatBadges[relSeat];
    if (!badge) return;

    const state = appMode === 'online' ? onlineLastState : buildLocalState();
    const targetPlayer = state && state.players ? state.players[targetAbsSeat] : null;

    el.propMenu.innerHTML = '';
    const grid = document.createElement('div');
    grid.className = 'prop-grid';
    for (const pr of PROPS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prop-btn';
      btn.title = pr.label;
      btn.setAttribute('aria-label', pr.label);
      btn.innerHTML = PROP_SVGS[pr.id];
      btn.addEventListener('click', e => {
        e.stopPropagation();
        sendInteraction(targetAbsSeat, pr.id);
      });
      grid.appendChild(btn);
    }
    el.propMenu.appendChild(grid);
    el.propMenu.classList.remove('hidden');

    // 智能定位到头像旁且不超出牌桌边界
    const tableRect = el.mahjongTable.getBoundingClientRect();
    const bRect = rectInStage(badge.getBoundingClientRect(), tableRect);
    const mw = el.propMenu.offsetWidth || 200;
    const mh = el.propMenu.offsetHeight || 56;
    let left = bRect.left;
    let top = (relSeat === 2 || relSeat === 3)
      ? (bRect.bottom + 8)
      : (bRect.top - mh - 8);
    if (left + mw > bRect.stageW - 10) left = bRect.stageW - mw - 10;
    if (left < 10) left = 10;
    if (top < 10) top = bRect.bottom + 8;
    if (top + mh > bRect.stageH - 10) top = bRect.stageH - mh - 10;
    el.propMenu.style.left = `${Math.round(left)}px`;
    el.propMenu.style.top = `${Math.round(top)}px`;
  }

  async function sendInteraction(targetAbsSeat, propId) {
    const now = Date.now();
    if (now - lastInteractLocalTs < 150) return;
    lastInteractLocalTs = now;

    if (appMode === 'online' && onlineRoomId) {
      try {
        await apiPost('/api/room/interact', {
          roomId: onlineRoomId,
          clientId: onlineClientId,
          targetSeat: targetAbsSeat,
          propId
        });
      } catch (err) {
        showToast(err.message || '互动失败');
      }
      return;
    }

    playInteractionFx(0, targetAbsSeat, propId);

    // 本地人机趣味回礼 / 回敬
    if (appMode === 'local' && localGame && Math.random() < 0.42) {
      setTimeout(() => {
        if (appMode !== 'local' || !localGame) return;
        const replyEm = (propId === 'flower' || propId === 'cheers') ? 'clap' : (propId === 'bomb' ? 'angry' : 'cry');
        receiveEmoteMessage({
          seat: targetAbsSeat,
          name: localGame.players[targetAbsSeat].name,
          avatar: AI_DEFAULT_AVATARS[(targetAbsSeat - 1) % AI_DEFAULT_AVATARS.length],
          emoteId: replyEm,
          text: `[${EMOTES.find(x => x.id === replyEm).label}]`,
          ts: Date.now()
        });
      }, 1050);
    }
  }

  function renderChatMessages() {
    el.chatMessages.innerHTML = '';
    if (!chatHistory.length) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty';
      empty.textContent = '暂无对话记录';
      el.chatMessages.appendChild(empty);
      return;
    }
    for (const msg of chatHistory) {
      const row = document.createElement('div');
      row.className = 'chat-msg';
      const av = document.createElement('img');
      av.className = 'chat-msg-avatar';
      av.src = resolveAvatarUrl(msg.avatar);
      av.alt = '';
      const body = document.createElement('div');
      body.className = 'chat-msg-body';
      const nm = document.createElement('div');
      nm.className = 'chat-msg-name';
      nm.textContent = msg.name || '雀士';
      const txt = document.createElement('div');
      txt.className = 'chat-msg-text';
      if (msg.emoteId) {
        const em = document.createElement('img');
        em.className = 'chat-msg-emote';
        em.src = `./img/emotes/${msg.emoteId}.svg`;
        em.alt = msg.text;
        txt.appendChild(em);
        const sp = document.createElement('span');
        sp.textContent = msg.text;
        txt.appendChild(sp);
      } else {
        txt.textContent = msg.text;
      }
      body.appendChild(nm);
      body.appendChild(txt);
      row.appendChild(av);
      row.appendChild(body);
      el.chatMessages.appendChild(row);
    }
    el.paneChat.scrollTop = el.paneChat.scrollHeight;
  }

  function getZhVoiceByRole(role) {
    if (typeof window.speechSynthesis === 'undefined') return null;
    const voices = window.speechSynthesis.getVoices() || [];
    const zhVoices = voices.filter(v => /^zh(-|_)?/i.test(v.lang || ''));
    if (!zhVoices.length) return getPreferredZhVoice();
    const re = role === 'male'
      ? /yunxi|yunyang|yunjian|kangkang|male|男/i
      : /xiaoxiao|xiaoyi|huihui|tingting|meijia|female|女/i;
    return zhVoices.find(v => re.test(v.name || '')) || getPreferredZhVoice();
  }

  function playQuickPhraseSfx(sfxKind) {
    if (!profile.sfxEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      const playTone = (freq, startOffset, dur, type = 'triangle', vol = 0.09, endFreq = null) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        const t = now + startOffset;
        osc.frequency.setValueAtTime(freq, t);
        if (endFreq !== null) osc.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(vol, t + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + dur + 0.02);
      };

      if (sfxKind === 'hurry') {
        playTone(880, 0, 0.11, 'triangle', 0.1);
        playTone(1174.66, 0.09, 0.14, 'triangle', 0.1);
      } else if (sfxKind === 'nice') {
        playTone(659.25, 0, 0.14, 'sine', 0.09);
        playTone(880, 0.07, 0.14, 'sine', 0.09);
        playTone(1046.5, 0.14, 0.22, 'sine', 0.1);
      } else if (sfxKind === 'battle') {
        playTone(220, 0, 0.18, 'sawtooth', 0.08, 130);
        playTone(440, 0.04, 0.16, 'triangle', 0.1);
        playTone(659.25, 0.11, 0.24, 'triangle', 0.1);
      } else if (sfxKind === 'badhand') {
        playTone(392, 0, 0.16, 'triangle', 0.09, 311.13);
        playTone(311.13, 0.15, 0.22, 'triangle', 0.09, 233.08);
      } else {
        // cappuccino hype chord
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
          playTone(f, i * 0.035, 0.3, 'triangle', 0.09);
        });
      }

      setTimeout(() => ctx.close().catch(() => {}), 800);
    } catch (_) {}
  }

  function speakQuickPhrase(quickIndex, fallbackText) {
    if (!profile.ttsEnabled) return;
    const item = (Number.isInteger(quickIndex) && QUICK_PHRASES[quickIndex])
      ? QUICK_PHRASES[quickIndex]
      : QUICK_PHRASES.find(p => p.text === fallbackText) || null;

    const audioUrl = findQuickAudioUrl(item);
    if (audioUrl) {
      if (activeQuickAudio) {
        try { activeQuickAudio.pause(); activeQuickAudio.currentTime = 0; } catch (_) {}
        activeQuickAudio = null;
      }
      if (typeof window.speechSynthesis !== 'undefined') {
        try { window.speechSynthesis.cancel(); } catch (_) {}
      }
      const audio = new Audio(audioUrl);
      activeQuickAudio = audio;
      audio.addEventListener('ended', () => {
        if (activeQuickAudio === audio) activeQuickAudio = null;
      });
      audio.play().catch(() => {});
      return;
    }

    if (!profile.ttsEnabled) return;
    if (activeQuickAudio) {
      try { activeQuickAudio.pause(); activeQuickAudio.currentTime = 0; } catch (_) {}
      activeQuickAudio = null;
    }
    playQuickPhraseSfx(item ? item.sfx : 'nice');
    if (typeof window.speechSynthesis === 'undefined') return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(item ? item.speakText : fallbackText);
      utter.lang = 'zh-CN';
      utter.pitch = item ? item.pitch : 1.08;
      utter.rate = item ? item.rate : 1.1;
      utter.volume = 1;
      const v = item ? getZhVoiceByRole(item.role) : getPreferredZhVoice();
      if (v) utter.voice = v;
      window.speechSynthesis.speak(utter);
    } catch (_) {}
  }

  function showSeatBubble(absSeat, text) {
    const viewerSeat = appMode === 'online' ? onlineSeat : 0;
    const rel = (absSeat - viewerSeat + 4) % 4;
    const bubble = el.seatBubbles[rel];
    if (!bubble) return;
    bubble.textContent = text;
    bubble.classList.remove('hidden');
    clearTimeout(bubbleTimers[rel]);
    bubbleTimers[rel] = setTimeout(() => bubble.classList.add('hidden'), 3800);
  }

  function receiveChatMessage(msg, shouldSpeak = true) {
    chatHistory.push(msg);
    if (chatHistory.length > 50) chatHistory.shift();
    renderChatMessages();
    showSeatBubble(msg.seat, msg.text);

    if (shouldSpeak && msg.quickIndex !== null && msg.quickIndex !== undefined) {
      speakQuickPhrase(msg.quickIndex, msg.text);
    }

    if (el.chatPanel.classList.contains('hidden')) {
      chatUnread++;
      el.chatUnreadBadge.textContent = chatUnread > 9 ? '9+' : String(chatUnread);
      el.chatUnreadBadge.classList.remove('hidden');
    }
  }

  async function sendChatMessage(rawText, quickIndex = null) {
    const text = String(rawText || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
    if (!text) return;

    if (appMode === 'online' && onlineRoomId) {
      try {
        await apiPost('/api/room/chat', {
          roomId: onlineRoomId,
          clientId: onlineClientId,
          text,
          quickIndex
        });
        if (quickIndex !== null) closeChatPanel();
      } catch (err) {
        showToast(err.message || '发送失败');
      }
      return;
    }

    // 本地人机模式：立即展示气泡 + 记录 + 偶尔 AI 回话
    if (quickIndex !== null) closeChatPanel();
    receiveChatMessage({
      seat: 0,
      name: profile.nickname,
      avatar: profile.avatar,
      text,
      quickIndex,
      ts: Date.now()
    }, true);

    if (appMode === 'local' && localGame && Math.random() < 0.45) {
      const replySeat = 1 + Math.floor(Math.random() * 3);
      const replyText = AI_REPLIES[Math.floor(Math.random() * AI_REPLIES.length)];
      setTimeout(() => {
        if (appMode !== 'local' || !localGame) return;
        receiveChatMessage({
          seat: replySeat,
          name: localGame.players[replySeat].name,
          avatar: AI_DEFAULT_AVATARS[(replySeat - 1) % AI_DEFAULT_AVATARS.length],
          text: replyText,
          quickIndex: null,
          ts: Date.now()
        }, false);
      }, 1200);
    }
  }

  function switchChatTab(tab) {
    el.tabEmote.classList.toggle('active', tab === 'emote');
    el.tabQuick.classList.toggle('active', tab === 'quick');
    el.tabChat.classList.toggle('active', tab === 'chat');
    el.paneEmote.classList.toggle('hidden', tab !== 'emote');
    el.paneQuick.classList.toggle('hidden', tab !== 'quick');
    el.paneChat.classList.toggle('hidden', tab !== 'chat');
    if (tab === 'chat') {
      el.paneChat.scrollTop = el.paneChat.scrollHeight;
    }
  }

  /* ------------------------ 局内麦克风 & WebRTC 语音 ------------------------ */

  function getStreamAudioTracks(stream) {
    if (!stream) return [];
    try {
      if (typeof stream.getAudioTracks === 'function') return stream.getAudioTracks();
    } catch (_) {}
    try {
      return typeof stream.getTracks === 'function' ? stream.getTracks() : [];
    } catch (_) {
      return [];
    }
  }

  function getLocalAudioTrack() {
    if (!micActive || !micStream) return null;
    const tracks = getStreamAudioTracks(micStream);
    return tracks[0] || null;
  }

  function voiceSeatInfoForClient(id) {
    if (!id || !onlineLastMeta || !Array.isArray(onlineLastMeta.seats)) return null;
    for (let i = 0; i < onlineLastMeta.seats.length; i++) {
      const s = onlineLastMeta.seats[i];
      if (s && s.clientId === id) return { seatIndex: i, meta: s };
    }
    return null;
  }

  function isRemoteMicOn(id) {
    if (!streamReady || !onlineRoomId || appMode !== 'online') return false;
    if (!id || id === onlineClientId) return false;
    const info = voiceSeatInfoForClient(id);
    if (!info) return false;
    return !!info.meta.micOn && info.meta.connected !== false;
  }

  function isVoicePeerAllowed(id) {
    if (!streamReady || !onlineRoomId || appMode !== 'online') return false;
    if (!id || id === onlineClientId) return false;
    const info = voiceSeatInfoForClient(id);
    return !!(info && info.meta.connected !== false);
  }

  function getActiveVoicePeerIds() {
    const ids = [];
    if (!onlineLastMeta || !Array.isArray(onlineLastMeta.seats)) return ids;
    for (const s of onlineLastMeta.seats) {
      if (s && s.clientId && s.clientId !== onlineClientId && s.connected !== false) {
        if (!ids.includes(s.clientId)) ids.push(s.clientId);
      }
    }
    return ids;
  }

  function voicePlaybackOn() {
    return profile.voicePlaybackEnabled !== false;
  }

  function syncVoiceButtons() {
    if (el.roundMic) {
      el.roundMic.textContent = micPending ? '取消开麦' : micActive ? '关闭麦克风' : '开启麦克风';
      el.roundMic.setAttribute('aria-pressed', String(micActive));
    }
    const playbackOn = voicePlaybackOn();
    if (el.roundMute) {
      el.roundMute.textContent = playbackOn ? '静音' : '恢复声音';
      el.roundMute.setAttribute('aria-pressed', String(!playbackOn));
    }
    if (el.btnMic) {
      el.btnMic.classList.toggle('active', micActive);
      el.btnMic.classList.toggle('pending', micPending);
      el.btnMic.title = micActive ? '关闭麦克风' : (micPending ? '正在获取麦克风…' : '开启麦克风');
      el.btnMic.setAttribute('aria-pressed', String(micActive));
    }
    if (el.seatBadges[0]) el.seatBadges[0].classList.toggle('mic-on', micActive);
    if (el.btnSpeaker) {
      el.btnSpeaker.classList.toggle('active', playbackOn);
      el.btnSpeaker.classList.toggle('muted', !playbackOn);
      el.btnSpeaker.setAttribute('aria-pressed', String(playbackOn));
      el.btnSpeaker.title = playbackOn ? '接收玩家语音（开启）' : '接收玩家语音（已关闭）';
    }
    if (el.btnVoiceAudioToggle) {
      el.btnVoiceAudioToggle.classList.toggle('muted', !playbackOn);
      el.btnVoiceAudioToggle.textContent = playbackOn ? '🔊' : '🔇';
      el.btnVoiceAudioToggle.setAttribute('aria-pressed', String(playbackOn));
      el.btnVoiceAudioToggle.title = playbackOn ? '关闭接收玩家语音' : '开启接收玩家语音';
    }
  }

  function clearSpeakingForClient(id) {
    if (id === onlineClientId) {
      if (!micActive && el.btnMic) el.btnMic.classList.remove('speaking');
      if (el.seatBadges[0]) el.seatBadges[0].classList.remove('speaking');
      return;
    }
    const info = voiceSeatInfoForClient(id);
    if (!info) return;
    const rel = (info.seatIndex - onlineSeat + 4) % 4;
    if (rel !== 0 && el.seatBadges[rel]) el.seatBadges[rel].classList.remove('speaking');
  }

  function setSpeakingForClient(id, speaking) {
    if (id === onlineClientId) {
      if (el.btnMic) el.btnMic.classList.toggle('speaking', !!speaking && micActive);
      if (el.seatBadges[0]) el.seatBadges[0].classList.toggle('speaking', !!speaking && micActive);
      return;
    }
    const info = voiceSeatInfoForClient(id);
    if (!info) return;
    const rel = (info.seatIndex - onlineSeat + 4) % 4;
    if (rel !== 0 && el.seatBadges[rel]) el.seatBadges[rel].classList.toggle('speaking', !!speaking);
  }

  function teardownLocalLevel() {
    if (voiceLocalSource) {
      try { voiceLocalSource.disconnect(); } catch (_) {}
      voiceLocalSource = null;
    }
    if (voiceLocalAnalyser) {
      try { voiceLocalAnalyser.disconnect(); } catch (_) {}
      voiceLocalAnalyser = null;
    }
    voiceLocalBuf = null;
    voiceLocalVolume = 0;
    if (el.btnMic) el.btnMic.classList.remove('speaking');
    if (el.seatBadges[0]) el.seatBadges[0].classList.remove('speaking');
  }

  function teardownPeerLevel(peer) {
    if (!peer) return;
    if (peer.levelSource) {
      try { peer.levelSource.disconnect(); } catch (_) {}
      peer.levelSource = null;
    }
    if (peer.levelAnalyser) {
      try { peer.levelAnalyser.disconnect(); } catch (_) {}
      peer.levelAnalyser = null;
    }
    peer.levelBuf = null;
    peer.volume = 0;
    clearSpeakingForClient(peer.id);
  }

  function ensureVoiceAudioCtx() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      if (!voiceAudioCtx) voiceAudioCtx = new AudioCtx();
      if (voiceAudioCtx.state === 'suspended') voiceAudioCtx.resume().catch(() => {});
      return voiceAudioCtx;
    } catch (_) {
      return null;
    }
  }

  function teardownVoiceAudioContext() {
    teardownLocalLevel();
    if (voiceAudioCtx) {
      try { voiceAudioCtx.close().catch(() => {}); } catch (_) {}
      voiceAudioCtx = null;
    }
  }

  function readAnalyserLevel(analyser, buf) {
    if (!analyser || !buf) return 0;
    try {
      analyser.getByteFrequencyData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i];
      return sum / buf.length;
    } catch (_) {
      return 0;
    }
  }

  function updateVoiceMeters() {
    if (micActive && voiceLocalAnalyser && voiceLocalBuf) {
      const vol = readAnalyserLevel(voiceLocalAnalyser, voiceLocalBuf);
      voiceLocalVolume = vol;
      const speaking = vol > 18;
      if (el.btnMic) el.btnMic.classList.toggle('speaking', speaking);
      if (el.seatBadges[0]) el.seatBadges[0].classList.toggle('speaking', speaking);
    } else {
      voiceLocalVolume = 0;
      if (el.btnMic) el.btnMic.classList.remove('speaking');
      if (el.seatBadges[0]) el.seatBadges[0].classList.remove('speaking');
    }

    let anyRemoteAnalyser = false;
    for (const peer of voicePeers.values()) {
      if (!peer || peer.closed) continue;
      if (peer.levelAnalyser) anyRemoteAnalyser = true;
      const active = isRemoteMicOn(peer.id) && voicePlaybackOn() && peer.levelAnalyser && peer.levelBuf;
      const vol = active ? readAnalyserLevel(peer.levelAnalyser, peer.levelBuf) : 0;
      peer.volume = vol;
      setSpeakingForClient(peer.id, active && vol > 18);
    }

    if (!micActive && !anyRemoteAnalyser) stopVoiceMeter();
  }

  function startVoiceMeter() {
    if (voiceMeterTimer) return;
    voiceMeterTimer = setInterval(updateVoiceMeters, 110);
  }

  function stopVoiceMeter() {
    if (voiceMeterTimer) {
      clearInterval(voiceMeterTimer);
      voiceMeterTimer = null;
    }
  }

  function setupLocalLevelMonitor(stream) {
    teardownLocalLevel();
    try {
      const ctx = ensureVoiceAudioCtx();
      if (!ctx || !stream) return;
      const track = getLocalAudioTrack();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.55;
      src.connect(analyser);
      voiceLocalSource = src;
      voiceLocalAnalyser = analyser;
      voiceLocalBuf = new Uint8Array(analyser.frequencyBinCount);
      startVoiceMeter();
      if (!track) voiceLocalVolume = 0;
    } catch (_) {
      voiceLocalSource = null;
      voiceLocalAnalyser = null;
      voiceLocalBuf = null;
    }
  }

  function setupRemoteLevelMonitor(peer) {
    if (!peer || peer.closed || peer.levelAnalyser) return;
    if (!peer.remoteStream || !peer.remoteStream.getAudioTracks().length) return;
    try {
      const ctx = ensureVoiceAudioCtx();
      if (!ctx) return;
      const src = ctx.createMediaStreamSource(peer.remoteStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.55;
      src.connect(analyser);
      peer.levelSource = src;
      peer.levelAnalyser = analyser;
      peer.levelBuf = new Uint8Array(analyser.frequencyBinCount);
      startVoiceMeter();
    } catch (_) {
      peer.levelSource = null;
      peer.levelAnalyser = null;
      peer.levelBuf = null;
    }
  }

  function syncVoiceResumeButton() {
    if (!el.btnVoiceResume) return;
    const show = voicePlaybackOn() && !!onlineRoomId && streamReady && voicePlayFailures.size > 0;
    el.btnVoiceResume.classList.toggle('hidden', !show);
  }

  function recordPlayFailure(peer, err, reason) {
    const info = {
      name: err && err.name ? err.name : 'PlayError',
      message: err && err.message ? err.message : String(err || 'unknown'),
      reason: reason || 'attach',
      ts: Date.now()
    };
    if (peer) {
      peer.audioPlayError = info;
      voicePlayFailures.set(peer.id, info);
    }
    voiceDiag.audioPlayFailures.push(Object.assign({ clientId: peer ? peer.id : null }, info));
    if (voiceDiag.audioPlayFailures.length > 20) voiceDiag.audioPlayFailures.shift();
    syncVoiceResumeButton();
  }

  function clearPlayFailure(id) {
    if (voicePlayFailures.delete(id)) syncVoiceResumeButton();
    const peer = voicePeers.get(id);
    if (peer) peer.audioPlayError = null;
  }

  function attemptPlayRemoteAudio(peer, audio, reason) {
    if (!peer || !audio || !voicePlaybackOn()) {
      if (audio) audio.muted = true;
      return;
    }
    audio.muted = false;
    let playResult;
    try {
      playResult = audio.play();
    } catch (err) {
      recordPlayFailure(peer, err, reason);
      return;
    }
    if (playResult && typeof playResult.then === 'function') {
      playResult.then(() => {
        if (remoteAudioEls.get(peer.id) === audio) clearPlayFailure(peer.id);
      }).catch(err => {
        if (remoteAudioEls.get(peer.id) === audio) {
          recordPlayFailure(peer, err, reason);
        }
      });
    } else {
      clearPlayFailure(peer.id);
    }
  }

  function teardownRemoteAudio(id) {
    const audio = remoteAudioEls.get(id);
    if (audio) {
      try { audio.pause(); } catch (_) {}
      audio.srcObject = null;
      audio.remove();
      remoteAudioEls.delete(id);
    }
    const peer = voicePeers.get(id);
    if (peer) teardownPeerLevel(peer);
    clearSpeakingForClient(id);
    if (voicePlayFailures.delete(id)) syncVoiceResumeButton();
  }

  function syncRemoteAudio(id, reason = 'sync') {
    const peer = voicePeers.get(id);
    if (!peer || peer.closed || !isRemoteMicOn(id)) {
      teardownRemoteAudio(id);
      return;
    }
    if (!peer.remoteStream || !peer.remoteStream.getAudioTracks().length) {
      teardownRemoteAudio(id);
      return;
    }
    let audio = remoteAudioEls.get(id);
    if (!audio) {
      audio = document.createElement('audio');
      audio.autoplay = true;
      audio.playsInline = true;
      audio.setAttribute('playsinline', '');
      audio.dataset.clientId = id;
      audio.addEventListener('loadedmetadata', () => {
        const currentPeer = voicePeers.get(id);
        if (currentPeer && remoteAudioEls.get(id) === audio && voicePlaybackOn() && isRemoteMicOn(id)) {
          attemptPlayRemoteAudio(currentPeer, audio, 'loadedmetadata');
        }
      });
      audio.addEventListener('canplay', () => {
        const currentPeer = voicePeers.get(id);
        if (currentPeer && remoteAudioEls.get(id) === audio && voicePlaybackOn() && isRemoteMicOn(id)) {
          attemptPlayRemoteAudio(currentPeer, audio, 'canplay');
        }
      });
      audio.addEventListener('error', () => {
        const currentPeer = voicePeers.get(id);
        if (currentPeer && remoteAudioEls.get(id) === audio) {
          recordPlayFailure(currentPeer, audio.error || new Error('audio element error'), 'element-error');
        }
      });
      el.remoteAudioContainer.appendChild(audio);
      remoteAudioEls.set(id, audio);
    }
    if (audio.srcObject !== peer.remoteStream) audio.srcObject = peer.remoteStream;
    setupRemoteLevelMonitor(peer);
    startVoiceMeter();
    if (!voicePlaybackOn()) {
      audio.muted = true;
      return;
    }
    attemptPlayRemoteAudio(peer, audio, reason);
  }

  function syncAllRemoteAudio(reason = 'all') {
    const ids = new Set([...voicePeers.keys(), ...remoteAudioEls.keys(), ...voicePlayFailures.keys()]);
    for (const id of ids) syncRemoteAudio(id, reason);
  }

  async function resumeVoicePlayback(reason = 'resume') {
    if (!voicePlaybackOn()) return false;
    ensureVoiceAudioCtx();
    let any = false;
    for (const [id, audio] of [...remoteAudioEls.entries()]) {
      const peer = voicePeers.get(id);
      if (!peer || peer.closed) continue;
      audio.muted = false;
      try {
        await audio.play();
        clearPlayFailure(id);
        any = true;
      } catch (err) {
        recordPlayFailure(peer, err, reason);
      }
    }
    if (AudioAPI && typeof AudioAPI.unlock === 'function') {
      try { AudioAPI.unlock(); } catch (_) {}
    }
    syncVoiceResumeButton();
    return any;
  }

  function setVoicePlaybackEnabled(on, opts = {}) {
    const next = !!on;
    const changed = voicePlaybackOn() !== next;
    profile.voicePlaybackEnabled = next;
    saveProfileToStorage();
    if (el.profileVoiceToggle) el.profileVoiceToggle.checked = next;
    syncVoiceButtons();
    syncAllRemoteAudio('speaker-toggle');
    if (next) {
      ensureVoiceAudioCtx();
      resumeVoicePlayback('speaker-on');
    } else if (el.btnVoiceResume) {
      el.btnVoiceResume.classList.add('hidden');
    }
    publishMic();
    if (opts.announce !== false && changed) {
      showToast(next ? '已开启接收玩家语音' : '已关闭接收玩家语音');
    }
    return next;
  }

  function toggleVoicePlayback() {
    return setVoicePlaybackEnabled(!voicePlaybackOn());
  }

  function attachLocalTrackToPeer(peer) {
    if (!peer || peer.closed || !peer.transceiver || !peer.transceiver.sender) return Promise.resolve();
    const track = getLocalAudioTrack();
    try {
      const result = peer.transceiver.sender.replaceTrack(track);
      if (result && typeof result.catch === 'function') {
        return result.catch(err => {
          if (peer.closed) return;
          voiceDiag.lastReplaceTrackError = { message: String(err && err.message || err), ts: Date.now() };
        });
      }
    } catch (err) {
      voiceDiag.lastReplaceTrackError = { message: String(err && err.message || err), ts: Date.now() };
    }
    return Promise.resolve();
  }

  function syncLocalTrackToAllPeers() {
    for (const peer of voicePeers.values()) {
      if (peer && !peer.closed) attachLocalTrackToPeer(peer);
    }
  }

  function flushPeerPendingOutgoingIce(peer) {
    if (!peer || peer.closed || !streamReady || !onlineRoomId || !peer.pendingOutgoingIce.length) return;
    const pending = peer.pendingOutgoingIce.splice(0, 64);
    for (const signal of pending) {
      apiPost('/api/room/voice-signal', {
        roomId: onlineRoomId,
        clientId: onlineClientId,
        targetClientId: peer.id,
        signal
      }).catch(() => {
        if (!peer.closed && peer.pendingOutgoingIce.length < 64) peer.pendingOutgoingIce.push(signal);
      });
    }
  }

  function flushAllPendingOutgoingIce() {
    for (const peer of voicePeers.values()) flushPeerPendingOutgoingIce(peer);
  }

  function sendIceCandidateToPeer(peer, candidate) {
    if (!peer || peer.closed || !candidate || !candidate.candidate) return;
    const signal = { candidate };
    if (!streamReady || !onlineRoomId) {
      if (peer.pendingOutgoingIce.length < 64) peer.pendingOutgoingIce.push(signal);
      return;
    }
    apiPost('/api/room/voice-signal', {
      roomId: onlineRoomId,
      clientId: onlineClientId,
      targetClientId: peer.id,
      signal
    }).catch(() => {
      if (!peer.closed && peer.pendingOutgoingIce.length < 64) peer.pendingOutgoingIce.push(signal);
    });
  }

  async function sendVoiceDescriptionToPeer(peer, desc) {
    if (!peer || peer.closed || !desc || !desc.type || typeof desc.sdp !== 'string') return;
    if (!streamReady || !onlineRoomId || appMode !== 'online') throw new Error('voice stream not ready');
    await apiPost('/api/room/voice-signal', {
      roomId: onlineRoomId,
      clientId: onlineClientId,
      targetClientId: peer.id,
      signal: { sdp: { type: desc.type, sdp: desc.sdp } }
    });
  }

  function closeVoicePeer(id) {
    const peer = voicePeers.get(id);
    if (peer) {
      peer.closed = true;
      teardownRemoteAudio(id);
      voicePeers.delete(id);
      try { peer.pc.onicecandidate = null; } catch (_) {}
      try { peer.pc.ontrack = null; } catch (_) {}
      try { peer.pc.onconnectionstatechange = null; } catch (_) {}
      try { peer.pc.oniceconnectionstatechange = null; } catch (_) {}
      try { peer.pc.onicecandidateerror = null; } catch (_) {}
      try { peer.pc.onsignalingstatechange = null; } catch (_) {}
      try { peer.pc.close(); } catch (_) {}
      try {
        if (peer.remoteStream && peer.remoteStream.getTracks) {
          for (const track of peer.remoteStream.getTracks()) {
            try { track.stop(); } catch (_) {}
            try { peer.remoteStream.removeTrack(track); } catch (_) {}
          }
        }
      } catch (_) {}
    } else {
      teardownRemoteAudio(id);
    }
  }

  function closeAllPeers() {
    voiceSessionEpoch++;
    for (const id of [...voicePeers.keys()]) closeVoicePeer(id);
    for (const id of [...remoteAudioEls.keys()]) teardownRemoteAudio(id);
    for (const id of [...voicePlayFailures.keys()]) voicePlayFailures.delete(id);
    for (const id of [...incomingSignalChains.keys()]) incomingSignalChains.delete(id);
    syncVoiceResumeButton();
    stopVoiceWatchdog();
  }

  function destroyLocalStream(stream) {
    if (!stream) return;
    let tracks = [];
    try {
      tracks = typeof stream.getTracks === 'function' ? stream.getTracks() : getStreamAudioTracks(stream);
    } catch (_) {
      tracks = [];
    }
    for (const track of tracks) {
      try { track.onended = null; } catch (_) {}
      try { track.stop(); } catch (_) {}
    }
  }

  function clearLocalCapture() {
    micPending = false;
    micActive = false;
    for (const peer of voicePeers.values()) {
      if (peer && !peer.closed) attachLocalTrackToPeer(peer);
    }
    if (micStream) {
      destroyLocalStream(micStream);
      micStream = null;
    }
    teardownLocalLevel();
  }

  function stopLocalMic(notifyServer = true) {
    clearLocalCapture();
    syncVoiceButtons();
    if (notifyServer && streamReady && onlineRoomId) publishMic();
  }

  function stopVoiceSession(notifyServer = true) {
    micRequest++;
    clearLocalCapture();
    closeAllPeers();
    stopVoiceMeter();
    teardownVoiceAudioContext();
    if (voiceWatchdogSoonTimer) {
      clearTimeout(voiceWatchdogSoonTimer);
      voiceWatchdogSoonTimer = null;
    }
    closeVoiceDebugModal();
    syncVoiceResumeButton();
    syncVoiceButtons();
    if (notifyServer && streamReady && onlineRoomId) publishMic();
  }

  function publishMic() {
    if (!streamReady || !onlineRoomId || appMode !== 'online') return;
    const revision = ++voiceRevision;
    apiPost('/api/room/voice-state', {
      micOn: !!micActive,
      recvOn: voicePlaybackOn(),
      revision
    }).catch(() => {
      if (revision !== voiceRevision || !streamReady) return;
      showToast('语音状态同步失败，正在重试');
      setTimeout(() => { if (revision === voiceRevision && streamReady) publishMic(); }, 2000);
    });
  }

  async function ensureVoiceIceConfig(force = false) {
    const now = Date.now();
    if (!force && voiceIceConfig && voiceIceConfig.expiresAt - 60000 > now) return voiceIceConfig;
    if (voiceIceConfigPromise) return voiceIceConfigPromise;
    voiceIceConfigPromise = (async () => {
      try {
        const resp = await fetch(apiUrl('/api/voice/ice-config?clientId=' + encodeURIComponent(onlineClientId)), { cache: 'no-store' });
        if (!resp.ok) throw new Error('ice-config HTTP ' + resp.status);
        const data = await resp.json();
        if (data && Array.isArray(data.iceServers)) {
          const ttl = Math.max(60, Math.min(86400, Number(data.ttlSeconds) || 3600));
          const cfg = {
            iceServers: data.iceServers,
            ttlSeconds: ttl,
            turnEnabled: !!data.turnEnabled,
            fetchedAt: now,
            expiresAt: now + ttl * 1000,
            fallback: false
          };
          voiceIceConfig = cfg;
          voiceDiag.iceConfigError = null;
          return cfg;
        }
        throw new Error('ice-config empty');
      } catch (err) {
        voiceDiag.iceConfigError = String(err && err.message || err);
        if (voiceIceConfig) return voiceIceConfig;
        voiceIceConfig = {
          iceServers: DEFAULT_ICE_SERVERS,
          ttlSeconds: 300,
          turnEnabled: false,
          fetchedAt: now,
          expiresAt: now + 300000,
          fallback: true
        };
        return voiceIceConfig;
      }
    })().finally(() => {
      voiceIceConfigPromise = null;
    });
    return voiceIceConfigPromise;
  }

  function findAudioTransceiver(pc) {
    try {
      const list = pc.getTransceivers();
      const isAudio = tr => {
        try {
          if (tr && tr.receiver && tr.receiver.track && tr.receiver.track.kind === 'audio') return true;
        } catch (_) {}
        try {
          if (tr && tr.sender && tr.sender.track && tr.sender.track.kind === 'audio') return true;
        } catch (_) {}
        return false;
      };
      return list.find(tr => tr && tr.mid !== null && isAudio(tr))
        || list.find(tr => tr && !tr.stopped && isAudio(tr))
        || null;
    } catch (_) {
      return null;
    }
  }

  function ensurePeerTransceiver(peer) {
    if (!peer || peer.closed || !peer.pc) return null;
    let transceiver = null;
    try {
      if (peer.transceiver && peer.pc.getTransceivers().includes(peer.transceiver) && !peer.transceiver.stopped) {
        transceiver = peer.transceiver;
      }
    } catch (_) {}
    if (!transceiver) transceiver = findAudioTransceiver(peer.pc);
    if (!transceiver) {
      try {
        transceiver = peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
      } catch (err) {
        voiceDiag.iceErrors.push({ stage: 'addTransceiver', message: String(err && err.message || err), ts: Date.now() });
        if (voiceDiag.iceErrors.length > 20) voiceDiag.iceErrors.shift();
        return null;
      }
    }
    peer.transceiver = transceiver;
    return transceiver;
  }

  function createVoicePeer(id, config) {
    const pc = new RTCPeerConnection({ iceServers: config.iceServers });
    const peer = {
      id,
      pc,
      polite: onlineClientId > id,
      createdAt: Date.now(),
      lastOfferAt: 0,
      lastRestartAt: 0,
      retryCount: 0,
      makingOffer: false,
      ignoreOffer: false,
      answeringOffer: false,
      offerToken: 0,
      disconnectedAt: 0,
      pendingIce: [],
      pendingOutgoingIce: [],
      transceiver: null,
      remoteStream: new MediaStream(),
      remoteTrack: null,
      levelSource: null,
      levelAnalyser: null,
      levelBuf: null,
      volume: 0,
      audioPlayError: null,
      lastSignalAt: 0,
      closed: false
    };
    voicePeers.set(id, peer);

    pc.onicecandidate = ev => {
      if (peer.closed || voicePeers.get(id) !== peer) return;
      if (!ev.candidate) return;
      let candidate = null;
      try {
        candidate = typeof ev.candidate.toJSON === 'function' ? ev.candidate.toJSON() : {
          candidate: ev.candidate.candidate,
          sdpMid: ev.candidate.sdpMid,
          sdpMLineIndex: ev.candidate.sdpMLineIndex,
          usernameFragment: ev.candidate.usernameFragment
        };
      } catch (_) {
        candidate = null;
      }
      if (candidate && candidate.candidate) sendIceCandidateToPeer(peer, candidate);
    };

    pc.ontrack = ev => {
      if (peer.closed || voicePeers.get(id) !== peer) return;
      const track = ev.track;
      if (!track || track.kind !== 'audio') return;
      try {
        for (const old of peer.remoteStream.getAudioTracks()) {
          if (old !== track) peer.remoteStream.removeTrack(old);
        }
        if (!peer.remoteStream.getAudioTracks().includes(track)) peer.remoteStream.addTrack(track);
      } catch (_) {}
      peer.remoteTrack = track;
      teardownPeerLevel(peer);
      try {
        track.onended = () => {
          if (!peer.closed && voicePeers.get(id) === peer) {
            clearSpeakingForClient(id);
            teardownRemoteAudio(id);
          }
        };
      } catch (_) {}
      syncRemoteAudio(id, 'ontrack');
    };

    pc.onconnectionstatechange = () => {
      if (peer.closed) return;
      if (pc.connectionState === 'connected') {
        peer.retryCount = 0;
        peer.disconnectedAt = 0;
        flushPeerPendingOutgoingIce(peer);
      } else if (pc.connectionState === 'disconnected') {
        if (!peer.disconnectedAt) peer.disconnectedAt = Date.now();
      } else if (pc.connectionState === 'failed') {
        peer.disconnectedAt = Date.now();
        scheduleVoiceWatchdogSoon();
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (peer.closed) return;
      if (pc.iceConnectionState === 'failed') {
        peer.disconnectedAt = Date.now();
        scheduleVoiceWatchdogSoon();
      } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        peer.retryCount = 0;
        peer.disconnectedAt = 0;
      }
    };

    pc.onicecandidateerror = ev => {
      voiceDiag.iceErrors.push({
        url: ev && ev.url ? String(ev.url) : '',
        errorCode: ev && ev.errorCode,
        errorText: ev && ev.errorText ? String(ev.errorText) : '',
        ts: Date.now()
      });
      if (voiceDiag.iceErrors.length > 20) voiceDiag.iceErrors.shift();
    };

    return peer;
  }

  async function getOrCreateVoicePeer(id, epoch = voiceSessionEpoch) {
    const existing = voicePeers.get(id);
    if (existing && !existing.closed) return existing;
    const pending = peerCreatePromises.get(id);
    if (pending && pending.epoch === voiceSessionEpoch) return pending.promise;
    const entry = { epoch, promise: null };
    entry.promise = (async () => {
      if (epoch !== voiceSessionEpoch || !isVoicePeerAllowed(id)) return null;
      if (typeof RTCPeerConnection === 'undefined') {
        showToast('当前环境不支持 WebRTC 语音');
        return null;
      }
      const config = await ensureVoiceIceConfig();
      if (epoch !== voiceSessionEpoch || !isVoicePeerAllowed(id)) return null;
      const again = voicePeers.get(id);
      if (again && !again.closed) return again;
      const peer = createVoicePeer(id, config);
      startVoiceWatchdog();
      if (!peer.polite) {
        schedulePeerOffer(peer, false).catch(() => {});
      }
      return peer;
    })();
    peerCreatePromises.set(id, entry);
    try {
      return await entry.promise;
    } finally {
      if (peerCreatePromises.get(id) === entry) peerCreatePromises.delete(id);
    }
  }

  async function flushPeerPendingIce(peer) {
    if (!peer || peer.closed || !peer.pc.remoteDescription) return;
    const queued = peer.pendingIce.splice(0);
    for (const candidate of queued) {
      if (peer.closed) return;
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch (_) {}
    }
  }

  async function answerPeerOffer(peer) {
    if (!peer || peer.closed || peer.answeringOffer) return;
    if (peer.pc.signalingState !== 'have-remote-offer') return;
    peer.answeringOffer = true;
    try {
      // 应答端必须在 createAnswer 前把收发器设为 sendrecv，否则默认应答为 recvonly，
      // 之后 replaceTrack 也只能接收，无法把自己的麦克风发出去。
      const transceiver = ensurePeerTransceiver(peer);
      if (transceiver) {
        try { transceiver.direction = 'sendrecv'; } catch (_) {}
        attachLocalTrackToPeer(peer);
      }
      const answer = await peer.pc.createAnswer();
      if (peer.closed || voicePeers.get(peer.id) !== peer) return;
      await peer.pc.setLocalDescription(answer);
      await sendVoiceDescriptionToPeer(peer, peer.pc.localDescription);
      peer.lastSignalAt = Date.now();
    } catch (err) {
      voiceDiag.lastSignalError = { phase: 'answer', message: String(err && err.message || err), ts: Date.now() };
    } finally {
      peer.answeringOffer = false;
    }
  }

  async function processVoiceSignal(peer, signal, epoch = voiceSessionEpoch) {
    if (!peer || peer.closed || !signal || epoch !== voiceSessionEpoch) return;
    peer.lastSignalAt = Date.now();

    if (signal.restart || signal.renegotiate) {
      const wasPolite = peer.polite;
      closeVoicePeer(peer.id);
      if (signal.renegotiate && wasPolite) return;
      if (epoch !== voiceSessionEpoch || !streamReady) return;
      await getOrCreateVoicePeer(peer.id, epoch);
      return;
    }

    if (signal.sdp) {
      const desc = signal.sdp;
      if (!desc || !desc.type) return;
      if (desc.type === 'offer') {
        const collision = peer.makingOffer || peer.pc.signalingState !== 'stable';
        if (collision) {
          if (!peer.polite) {
            peer.ignoreOffer = true;
            return;
          }
          peer.offerToken++;
          try {
            await peer.pc.setLocalDescription({ type: 'rollback' });
          } catch (_) {}
          peer.makingOffer = false;
        }
        peer.ignoreOffer = false;
        try {
          await peer.pc.setRemoteDescription({ type: desc.type, sdp: desc.sdp });
        } catch (err) {
          voiceDiag.lastSignalError = { phase: 'setRemoteDescription(offer)', message: String(err && err.message || err), ts: Date.now() };
          return;
        }
        await flushPeerPendingIce(peer);
        await answerPeerOffer(peer);
      } else if (desc.type === 'answer') {
        if (peer.pc.signalingState !== 'have-local-offer') return;
        try {
          await peer.pc.setRemoteDescription({ type: desc.type, sdp: desc.sdp });
          peer.ignoreOffer = false;
          await flushPeerPendingIce(peer);
        } catch (err) {
          voiceDiag.lastSignalError = { phase: 'setRemoteDescription(answer)', message: String(err && err.message || err), ts: Date.now() };
        }
      }
      return;
    }

    if (signal.candidate !== undefined && signal.candidate !== null) {
      if (peer.ignoreOffer) return;
      const candidate = signal.candidate;
      if (!candidate || typeof candidate.candidate !== 'string' || !candidate.candidate) return;
      if (!peer.pc.remoteDescription) {
        if (peer.pendingIce.length < 128) peer.pendingIce.push(candidate);
        return;
      }
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch (err) {
        if (!peer.pc.remoteDescription && peer.pendingIce.length < 128) peer.pendingIce.push(candidate);
      }
    }
  }

  function enqueueIncomingVoiceSignal(fromClientId, signal) {
    if (!fromClientId || fromClientId === onlineClientId || !signal || typeof signal !== 'object') return;
    const epoch = voiceSessionEpoch;
    const prev = incomingSignalChains.get(fromClientId) || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      if (epoch !== voiceSessionEpoch || !streamReady || !onlineRoomId || appMode !== 'online') return;
      if (!isVoicePeerAllowed(fromClientId)) return;
      const peer = await getOrCreateVoicePeer(fromClientId, epoch);
      if (!peer || peer.closed || epoch !== voiceSessionEpoch) return;
      await processVoiceSignal(peer, signal, epoch);
    }).catch(err => {
      voiceDiag.lastSignalError = { phase: 'queue', message: String(err && err.message || err), ts: Date.now() };
    });
    incomingSignalChains.set(fromClientId, next);
    const cleanup = () => {
      if (incomingSignalChains.get(fromClientId) === next) incomingSignalChains.delete(fromClientId);
    };
    next.then(cleanup, cleanup);
  }

  async function schedulePeerOffer(peer, iceRestart = false) {
    if (!peer || peer.closed || peer.makingOffer) return;
    if (peer.pc.signalingState !== 'stable') return;
    peer.makingOffer = true;
    const token = ++peer.offerToken;
    peer.lastOfferAt = Date.now();
    try {
      const transceiver = ensurePeerTransceiver(peer);
      if (transceiver) {
        if (transceiver.currentDirection === null && transceiver.direction !== 'sendrecv') {
          try { transceiver.direction = 'sendrecv'; } catch (_) {}
        }
        attachLocalTrackToPeer(peer);
      }
      const offer = await peer.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (peer.closed || token !== peer.offerToken || voicePeers.get(peer.id) !== peer) return;
      await peer.pc.setLocalDescription(offer);
      if (peer.closed || token !== peer.offerToken || voicePeers.get(peer.id) !== peer) return;
      await sendVoiceDescriptionToPeer(peer, peer.pc.localDescription);
    } catch (err) {
      voiceDiag.lastOfferError = { message: String(err && err.message || err), iceRestart: !!iceRestart, ts: Date.now() };
    } finally {
      if (token === peer.offerToken) peer.makingOffer = false;
    }
  }

  function scheduleVoiceWatchdogSoon() {
    if (voiceWatchdogSoonTimer) return;
    voiceWatchdogSoonTimer = setTimeout(() => {
      voiceWatchdogSoonTimer = null;
      voiceWatchdogTick();
    }, 300);
  }

  function startVoiceWatchdog() {
    if (voiceWatchdogTimer) return;
    voiceWatchdogTimer = setInterval(voiceWatchdogTick, 1200);
  }

  function stopVoiceWatchdog() {
    if (voiceWatchdogTimer) {
      clearInterval(voiceWatchdogTimer);
      voiceWatchdogTimer = null;
    }
  }

  function voiceWatchdogTick() {
    if (!onlineRoomId || appMode !== 'online' || !streamReady) return;
    const now = Date.now();
    for (const peer of [...voicePeers.values()]) {
      if (!peer || peer.closed) continue;
      const pc = peer.pc;

      if (pc.connectionState === 'disconnected') {
        if (!peer.disconnectedAt) peer.disconnectedAt = now;
      } else if (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        if (peer.retryCount || peer.disconnectedAt) {
          peer.retryCount = 0;
          peer.disconnectedAt = 0;
        }
      }

      const failed = pc.connectionState === 'failed' || pc.iceConnectionState === 'failed';
      const longDisconnected = pc.connectionState === 'disconnected' && peer.disconnectedAt && now - peer.disconnectedAt > 4000;
      if (failed || longDisconnected) {
        if (now - peer.lastRestartAt < 3500) continue;
        peer.lastRestartAt = now;
        const attempt = ++peer.retryCount;
        if (attempt >= 3) {
          closeVoicePeer(peer.id);
          if (streamReady) getOrCreateVoicePeer(peer.id, voiceSessionEpoch).catch(() => {});
          continue;
        }
        if (!peer.polite) {
          if (pc.signalingState === 'stable' && !peer.makingOffer) {
            schedulePeerOffer(peer, true).catch(() => {});
          } else {
            closeVoicePeer(peer.id);
            if (streamReady) getOrCreateVoicePeer(peer.id, voiceSessionEpoch).catch(() => {});
          }
        } else {
          closeVoicePeer(peer.id);
          if (streamReady) getOrCreateVoicePeer(peer.id, voiceSessionEpoch).catch(() => {});
          apiPost('/api/room/voice-signal', {
            roomId: onlineRoomId,
            clientId: onlineClientId,
            targetClientId: peer.id,
            signal: { restart: true }
          }).catch(() => {});
        }
        continue;
      }

      if (pc.signalingState === 'stable' && !pc.remoteDescription && !peer.makingOffer) {
        if (!peer.polite) {
          schedulePeerOffer(peer, false).catch(() => {});
        } else if (now - peer.createdAt > 2200 && now - peer.lastOfferAt > 3600) {
          schedulePeerOffer(peer, false).catch(() => {});
        }
      } else if (pc.signalingState === 'have-local-offer' && !peer.makingOffer && now - peer.lastOfferAt > 5000) {
        peer.lastOfferAt = now;
        if (!peer.polite) {
          pc.setLocalDescription({ type: 'rollback' }).catch(() => {}).then(() => {
            if (!peer.closed && voicePeers.get(peer.id) === peer) schedulePeerOffer(peer, false).catch(() => {});
          });
        } else {
          pc.setLocalDescription({ type: 'rollback' }).catch(() => {}).then(() => {
            if (!peer.closed && voicePeers.get(peer.id) === peer && streamReady) {
              apiPost('/api/room/voice-signal', {
                roomId: onlineRoomId,
                clientId: onlineClientId,
                targetClientId: peer.id,
                signal: { renegotiate: true }
              }).catch(() => {});
            }
          });
        }
      } else if (pc.signalingState === 'have-remote-offer' && !peer.answeringOffer && now - peer.lastSignalAt > 3000) {
        answerPeerOffer(peer).catch(() => {});
      }
    }
  }

  async function syncPeers() {
    if (!onlineRoomId || appMode !== 'online' || !streamReady) return;
    const activeIds = getActiveVoicePeerIds();
    for (const id of [...voicePeers.keys()]) {
      if (!activeIds.includes(id)) closeVoicePeer(id);
    }
    for (const id of [...remoteAudioEls.keys()]) {
      if (!activeIds.includes(id)) teardownRemoteAudio(id);
    }
    for (const id of [...voicePlayFailures.keys()]) {
      if (!activeIds.includes(id)) {
        voicePlayFailures.delete(id);
        syncVoiceResumeButton();
      }
    }
    for (const id of activeIds) {
      syncRemoteAudio(id, 'sync-peers');
      getOrCreateVoicePeer(id, voiceSessionEpoch).then(peer => {
        if (peer && !peer.closed) syncRemoteAudio(id, 'peer-ready');
      }).catch(() => {});
    }
    if (activeIds.length) startVoiceWatchdog();
    else stopVoiceWatchdog();
    flushAllPendingOutgoingIce();
  }

  async function toggleMicrophone() {
    if (micActive || micPending) {
      micRequest++;
      micPending = false;
      stopLocalMic(true);
      showToast('麦克风已关闭');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('当前环境不支持麦克风，请使用 HTTPS 或本机访问');
      return;
    }
    const request = ++micRequest;
    micPending = true;
    syncVoiceButtons();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      if (request !== micRequest || appMode === 'hall' || leaving) {
        destroyLocalStream(stream);
        return;
      }
      micStream = stream;
      micActive = true;
      micPending = false;
      voiceDiag.lastMicError = null;
      refreshVoicePermissionState();
      for (const track of getStreamAudioTracks(stream)) {
        try {
          track.onended = () => {
            if (stream === micStream) {
              stopLocalMic(true);
              showToast('麦克风已断开');
            }
          };
        } catch (_) {}
      }
      syncVoiceButtons();
      syncLocalTrackToAllPeers();
      setupLocalLevelMonitor(stream);
      if (onlineRoomId) syncPeers();
      showToast('麦克风已开启');
      publishMic();
    } catch (err) {
      if (request !== micRequest) return;
      micPending = false;
      micActive = false;
      voiceDiag.lastMicError = {
        name: err && err.name ? err.name : 'Error',
        message: err && err.message ? err.message : String(err || ''),
        ts: Date.now()
      };
      refreshVoicePermissionState();
      syncVoiceButtons();
      showToast(err && err.name === 'NotAllowedError' ? '麦克风权限被拒绝，仍可接收其他玩家语音' : '未能获取麦克风权限', 2600);
    }
  }

  async function refreshVoicePermissionState() {
    try {
      if (!navigator.permissions || typeof navigator.permissions.query !== 'function') return;
      const status = await navigator.permissions.query({ name: 'microphone' });
      voiceDiag.permissionState = status.state || 'unknown';
      status.onchange = () => { voiceDiag.permissionState = status.state || 'unknown'; };
    } catch (_) {
      if (voiceDiag.permissionState === 'unknown') voiceDiag.permissionState = 'unavailable';
    }
  }

  async function collectPeerVoiceDiagnostics(peer) {
    const pc = peer.pc;
    const info = voiceSeatInfoForClient(peer.id);
    const out = {
      remoteClientId: peer.id,
      remoteSeat: info ? info.seatIndex : null,
      polite: peer.polite,
      remoteMicOn: isRemoteMicOn(peer.id),
      signalingState: pc.signalingState,
      connectionState: pc.connectionState,
      iceConnectionState: pc.iceConnectionState,
      iceGatheringState: pc.iceGatheringState,
      transceiver: peer.transceiver ? {
        mid: peer.transceiver.mid,
        direction: peer.transceiver.direction,
        currentDirection: peer.transceiver.currentDirection,
        senderTrack: (() => {
          try {
            const t = peer.transceiver.sender && peer.transceiver.sender.track;
            return t ? { id: t.id, readyState: t.readyState, enabled: !!t.enabled, muted: !!t.muted } : null;
          } catch (_) { return null; }
        })(),
        receiverTrack: (() => {
          try {
            const t = peer.transceiver.receiver && peer.transceiver.receiver.track;
            return t ? { id: t.id, readyState: t.readyState, muted: !!t.muted } : null;
          } catch (_) { return null; }
        })()
      } : null,
      remoteStreamTracks: (() => {
        try {
          return peer.remoteStream.getTracks().map(t => ({
            id: t.id, kind: t.kind, readyState: t.readyState, muted: !!t.muted
          }));
        } catch (_) { return []; }
      })(),
      remoteTrackPresent: !!peer.remoteTrack,
      audioElementPresent: remoteAudioEls.has(peer.id),
      audioPaused: remoteAudioEls.has(peer.id) ? remoteAudioEls.get(peer.id).paused : null,
      audioMuted: remoteAudioEls.has(peer.id) ? remoteAudioEls.get(peer.id).muted : null,
      audioPlayError: peer.audioPlayError || null,
      volume: Math.round(peer.volume || 0),
      bytesSent: 0,
      bytesReceived: 0,
      candidateType: null,
      remoteCandidateType: null,
      route: 'unknown',
      selectedCandidatePair: null,
      statsAudioLevel: null
    };
    try {
      const stats = await pc.getStats();
      const candidates = new Map();
      let selectedPair = null;
      let sendBytes = 0;
      let recvBytes = 0;
      let audioLevel = null;
      stats.forEach(report => {
        if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
          candidates.set(report.id, report);
        }
        if (report.type === 'candidate-pair' && report.state === 'succeeded') {
          if (!selectedPair || report.nominated || report.selected) selectedPair = report;
        }
        if (report.type === 'outbound-rtp' && report.kind === 'audio' && Number.isFinite(report.bytesSent)) {
          sendBytes += report.bytesSent;
        }
        if (report.type === 'inbound-rtp' && report.kind === 'audio') {
          if (Number.isFinite(report.bytesReceived)) recvBytes += report.bytesReceived;
          if (typeof report.audioLevel === 'number') audioLevel = report.audioLevel;
        }
      });
      const localCand = selectedPair ? candidates.get(selectedPair.localCandidateId) : null;
      const remoteCand = selectedPair ? candidates.get(selectedPair.remoteCandidateId) : null;
      const localType = localCand && localCand.candidateType ? localCand.candidateType : null;
      const remoteType = remoteCand && remoteCand.candidateType ? remoteCand.candidateType : null;
      out.selectedCandidatePair = selectedPair ? {
        state: selectedPair.state,
        nominated: !!selectedPair.nominated,
        bytesSent: Number.isFinite(selectedPair.bytesSent) ? selectedPair.bytesSent : sendBytes,
        bytesReceived: Number.isFinite(selectedPair.bytesReceived) ? selectedPair.bytesReceived : recvBytes
      } : null;
      out.bytesSent = selectedPair && Number.isFinite(selectedPair.bytesSent) ? selectedPair.bytesSent : sendBytes;
      out.bytesReceived = selectedPair && Number.isFinite(selectedPair.bytesReceived) ? selectedPair.bytesReceived : recvBytes;
      out.candidateType = localType;
      out.remoteCandidateType = remoteType;
      out.route = (localType === 'relay' || remoteType === 'relay') ? 'relay' : (localType ? 'direct' : 'unknown');
      out.statsAudioLevel = audioLevel;
    } catch (err) {
      out.statsError = String(err && err.message || err);
    }
    return out;
  }

  async function buildVoiceDiagnostics() {
    await refreshVoicePermissionState();
    const peers = [];
    for (const peer of voicePeers.values()) {
      if (!peer || peer.closed) continue;
      peers.push(await collectPeerVoiceDiagnostics(peer));
    }
    const localTracks = getStreamAudioTracks(micStream);
    return {
      ts: Date.now(),
      online: appMode === 'online',
      roomId: onlineRoomId,
      streamReady,
      speakerOn: voicePlaybackOn(),
      micActive,
      micPending,
      micPermission: voiceDiag.permissionState,
      micError: voiceDiag.lastMicError,
      localTrack: localTracks.map(t => ({
        id: t.id,
        kind: t.kind,
        label: t.label || '',
        enabled: !!t.enabled,
        muted: !!t.muted,
        readyState: t.readyState
      })),
      localVolume: Math.round(voiceLocalVolume || 0),
      iceConfig: voiceIceConfig ? {
        turnEnabled: !!voiceIceConfig.turnEnabled,
        ttlSeconds: voiceIceConfig.ttlSeconds,
        fallback: !!voiceIceConfig.fallback,
        fetchedAt: voiceIceConfig.fetchedAt,
        serverUrls: voiceIceConfig.iceServers.map(s => ({
          urls: s.urls,
          hasCredential: !!s.credential
        }))
      } : null,
      iceConfigError: voiceDiag.iceConfigError,
      serverMicOn: onlineLastMeta && onlineLastMeta.seats && onlineLastMeta.seats[onlineSeat] ? !!onlineLastMeta.seats[onlineSeat].micOn : null,
      seats: onlineLastMeta && Array.isArray(onlineLastMeta.seats)
        ? onlineLastMeta.seats.map((s, i) => s ? {
          seat: i,
          clientId: s.clientId,
          micOn: !!s.micOn,
          recvOn: s.recvOn !== false,
          connected: s.connected !== false
        } : null)
        : [],
      peers,
      audioPlayFailures: [...voicePlayFailures.entries()].map(([id, f]) => Object.assign({ remoteClientId: id }, f)),
      recentAudioPlayFailures: voiceDiag.audioPlayFailures.slice(-10),
      playPromptVisible: !!(el.btnVoiceResume && !el.btnVoiceResume.classList.contains('hidden')),
      lastSignalError: voiceDiag.lastSignalError,
      lastOfferError: voiceDiag.lastOfferError,
      lastReplaceTrackError: voiceDiag.lastReplaceTrackError,
      iceErrors: voiceDiag.iceErrors.slice(-10)
    };
  }

  async function refreshVoiceDebugModal() {
    if (!el.voiceDebugBody) return null;
    try {
      const diag = await buildVoiceDiagnostics();
      el.voiceDebugBody.textContent = JSON.stringify(diag, null, 2);
      return diag;
    } catch (err) {
      el.voiceDebugBody.textContent = '诊断采集失败: ' + String(err && err.message || err);
      return null;
    }
  }

  function openVoiceDebugModal() {
    if (!el.voiceDebugModal) return;
    el.voiceDebugModal.classList.remove('hidden');
    refreshVoiceDebugModal();
    if (voiceDebugRefreshTimer) clearInterval(voiceDebugRefreshTimer);
    voiceDebugRefreshTimer = setInterval(() => {
      if (el.voiceDebugModal && !el.voiceDebugModal.classList.contains('hidden')) refreshVoiceDebugModal();
    }, 1000);
  }

  function closeVoiceDebugModal() {
    if (voiceDebugRefreshTimer) {
      clearInterval(voiceDebugRefreshTimer);
      voiceDebugRefreshTimer = null;
    }
    if (el.voiceDebugModal) el.voiceDebugModal.classList.add('hidden');
  }


  /* ------------------------ 相同牌高亮与听牌预览 ------------------------ */

  function applySameTileHighlight(tileId) {
    hoveredTileId = tileId;
    el.mahjongTable.querySelectorAll('.same-highlight').forEach(node => node.classList.remove('same-highlight'));
    if (tileId === null || tileId === undefined) return;
    el.mahjongTable.querySelectorAll(`[data-tile-id="${tileId}"]`).forEach(node => node.classList.add('same-highlight'));
  }

  function renderWaitBarContent(state, waits) {
    if (!state || !waits || !waits.length) {
      el.waitBar.classList.add('hidden');
      return;
    }

    const me = state.players[state.viewerSeat];
    const seen = new Int8Array(34);
    if (me && Array.isArray(me.hand)) {
      for (const t of me.hand) seen[t.id]++;
    }
    for (const p of state.players) {
      for (const m of (p.melds || [])) {
        if (m.open) { for (const mt of m.tiles) seen[mt.id]++; }
      }
      for (const d of (p.discards || [])) {
        if (!d.called) seen[d.tile.id]++;
      }
    }

    el.waitBar.innerHTML = '';

    let totalRemain = 0;
    const items = waits.map(wid => {
      const rem = Math.max(0, 4 - seen[wid]);
      totalRemain += rem;
      return { wid, rem };
    });

    // 左侧：听牌标题 + 总余枚
    const leftBox = document.createElement('div');
    leftBox.className = 'wait-left';
    const lbl = document.createElement('span');
    lbl.className = 'wait-bar-label';
    lbl.textContent = '听牌';
    const tot = document.createElement('span');
    tot.className = 'wait-bar-total';
    tot.textContent = `共${totalRemain}枚`;
    leftBox.appendChild(lbl);
    leftBox.appendChild(tot);
    el.waitBar.appendChild(leftBox);

    // 右侧：待牌列表（枚数在牌正下方）
    const listBox = document.createElement('div');
    listBox.className = 'wait-list';
    for (const { wid, rem } of items) {
      const item = document.createElement('div');
      item.className = 'wait-item';

      const tileBox = document.createElement('div');
      tileBox.className = 'wait-item-tile';
      const img = document.createElement('img');
      img.src = tileSvgSrc(wid);
      img.alt = YH.tileName(wid);
      tileBox.appendChild(img);

      const cnt = document.createElement('span');
      cnt.className = 'wait-item-cnt' + (rem === 0 ? ' is-zero' : '');
      cnt.textContent = `${rem}枚`;

      item.appendChild(tileBox);
      item.appendChild(cnt);
      listBox.appendChild(item);
    }
    el.waitBar.appendChild(listBox);
    el.waitBar.classList.remove('hidden');
  }

  function updateWaitPreview(state, candidateTileUid) {
    if (!state || state.phase !== 'TURN' || state.currentSeat !== state.viewerSeat) {
      if (!tenpaiPinned && !tenpaiHovering) el.waitBar.classList.add('hidden');
      return;
    }
    const me = state.players[state.viewerSeat];
    if (!me || !Array.isArray(me.hand) || me.hand.length % 3 !== 2 || candidateTileUid === null || candidateTileUid === undefined) {
      if (!tenpaiPinned && !tenpaiHovering) el.waitBar.classList.add('hidden');
      return;
    }
    const remIds = [];
    let skipped = false;
    for (const t of me.hand) {
      if (!skipped && t.uid === candidateTileUid) { skipped = true; continue; }
      remIds.push(t.id);
    }
    if (!skipped) { el.waitBar.classList.add('hidden'); return; }
    const waits = YH.getWaitingTiles(remIds, me.melds || []);
    if (!waits.length) { el.waitBar.classList.add('hidden'); return; }

    renderWaitBarContent(state, waits);
  }

  function syncTenpaiIndicator(state) {
    latestTableState = state;
    const me = state && state.players ? state.players[state.viewerSeat] : null;
    if (state && state.phase !== 'ROUND_END' && me && Array.isArray(me.hand) && me.hand.length % 3 === 1) {
      currentTenpaiWaits = YH.getWaitingTiles(me.hand.map(t => t.id), me.melds || []);
    } else {
      currentTenpaiWaits = [];
    }

    const isTenpai = currentTenpaiWaits.length > 0;
    el.btnTenpaiInfo.classList.toggle('hidden', !isTenpai);

    if (!isTenpai) {
      tenpaiPinned = false;
      tenpaiHovering = false;
      el.btnTenpaiInfo.classList.remove('pinned');
      if (!state || state.phase !== 'TURN' || state.currentSeat !== state.viewerSeat) {
        el.waitBar.classList.add('hidden');
      }
      return;
    }

    if (tenpaiPinned || tenpaiHovering) {
      renderWaitBarContent(state, currentTenpaiWaits);
    }
  }

  /* ------------------------ 精确四方位副露渲染 ------------------------ */

  function createMeldCell(tile, boxClass, rotClass, opts = {}) {
    const cell = document.createElement('div');
    cell.className = `meld-cell ${boxClass}`;
    const inner = document.createElement('div');
    inner.className = `meld-tile ${rotClass}`;
    if (opts.back) {
      inner.classList.add('tile-back');
    } else {
      inner.dataset.tileId = String(tile.id);
      if (opts.called) inner.classList.add('is-called');
      const img = document.createElement('img');
      img.src = tileSvgSrc(tile.id);
      img.alt = YH.tileName(tile.id);
      img.draggable = false;
      inner.appendChild(img);
    }
    cell.appendChild(inner);
    return cell;
  }

  function buildMeldGroupEl(meld, ownerAbsSeat, viewerSeat) {
    const relSeat = (ownerAbsSeat - viewerSeat + 4) % 4;
    const ori = ORIENT[relSeat];
    const group = document.createElement('div');
    group.className = `meld-group meld-rel-${relSeat}`;

    if (!meld.open) {
      meld.tiles.forEach((t, idx) => {
        group.appendChild(createMeldCell(t, ori.normalBox, ori.normalRot, { back: idx === 0 || idx === 3 }));
      });
      return group;
    }

    const tiles = meld.tiles || [];
    let calledIdxInArr = -1;
    if (meld.calledTile) {
      calledIdxInArr = tiles.findIndex(t => t === meld.calledTile || t.uid === meld.calledTile.uid);
    }
    if (calledIdxInArr < 0) calledIdxInArr = 0;

    const calledTile = tiles[calledIdxInArr];
    const others = tiles.filter((_, i) => i !== calledIdxInArr);

    const isKakan = meld.kanType === 'kakan' && others.length >= 3;
    const isDaiminkan = meld.kanType === 'daiminkan' && others.length >= 3;
    let addedTile = null;
    if (isKakan) addedTile = others.pop();

    const totalSlots = isDaiminkan ? 4 : 3;
    const relFrom = (meld.fromSeat !== null && meld.fromSeat !== undefined)
      ? (meld.fromSeat - ownerAbsSeat + 4) % 4
      : 3;

    let calledSlot = 0;
    if (relFrom === 2) calledSlot = 1;
    else if (relFrom === 1) calledSlot = totalSlots - 1;

    let otherCursor = 0;
    for (let slot = 0; slot < totalSlots; slot++) {
      if (slot === calledSlot) {
        if (isKakan && addedTile) {
          const stack = document.createElement('div');
          stack.className = 'meld-kakan-stack';
          stack.appendChild(createMeldCell(calledTile, ori.sideBox, ori.sideRot, { called: true }));
          stack.appendChild(createMeldCell(addedTile, ori.sideBox, ori.sideRot, { called: true }));
          group.appendChild(stack);
        } else {
          group.appendChild(createMeldCell(calledTile, ori.sideBox, ori.sideRot, { called: true }));
        }
      } else {
        const ot = others[otherCursor++];
        if (ot) group.appendChild(createMeldCell(ot, ori.normalBox, ori.normalRot));
      }
    }
    return group;
  }

  /* ------------------------ 牌河渲染（牌头朝中心） ------------------------ */

  function createRiverCell(t, ori, latestDiscardUid) {
    const cell = document.createElement('div');
    cell.className = `rv-cell ${ori.normalBox}`;
    cell.dataset.tileUid = String(t.uid);
    if (latestDiscardUid !== null && t.uid === latestDiscardUid) {
      cell.classList.add('rv-latest');
    }
    if (activeDiscardAnims.has(t.uid)) {
      cell.classList.add('rv-anim-hidden');
    }
    const inner = document.createElement('div');
    inner.className = `rv-tile ${ori.normalRot}`;
    inner.dataset.tileId = String(t.id);
    const img = document.createElement('img');
    img.decoding = 'async';
    img.src = tileSvgSrc(t.id);
    img.alt = YH.tileName(t.id);
    img.draggable = false;
    inner.appendChild(img);
    cell.appendChild(inner);
    return cell;
  }

  function syncRiverCellStates(container, latestDiscardUid) {
    const cells = container.querySelectorAll('.rv-cell');
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const uid = Number(cell.dataset.tileUid);
      cell.classList.toggle('rv-latest', latestDiscardUid !== null && uid === latestDiscardUid);
      cell.classList.toggle('rv-anim-hidden', activeDiscardAnims.has(uid));
    }
  }

  function renderRiver(container, discards, relSeat, latestDiscardUid) {
    const ori = ORIENT[relSeat];
    const visible = (discards || []).filter(d => !d.called);
    const uids = visible.map(e => e.tile.uid);
    const sig = uids.join(',');

    // 快速路径 1：牌河牌序未变化，仅同步高亮与动画隐藏状态，避免重建 <img>
    if (container._riverRel === relSeat && container._riverSig === sig) {
      syncRiverCellStates(container, latestDiscardUid);
      return;
    }

    // 快速路径 2：仅在末尾新增 1 张牌，增量追加节点
    const prevUids = container._riverUids;
    if (container._riverRel === relSeat && Array.isArray(prevUids) && uids.length === prevUids.length + 1) {
      let prefixMatch = true;
      for (let i = 0; i < prevUids.length; i++) {
        if (prevUids[i] !== uids[i]) { prefixMatch = false; break; }
      }
      if (prefixMatch) {
        syncRiverCellStates(container, latestDiscardUid);
        const prevLen = prevUids.length;
        const rowIdx = prevLen < 6 ? 0 : (prevLen < 12 ? 1 : 2);
        let line = container.children[rowIdx];
        if (!line) {
          line = document.createElement('div');
          line.className = 'river-line';
          container.appendChild(line);
        }
        line.appendChild(createRiverCell(visible[prevLen].tile, ori, latestDiscardUid));
        container._riverUids = uids;
        container._riverSig = sig;
        return;
      }
    }

    // 兜底重建（新局 / 被鸣走 / 回放跳转 / 切换视角）
    container.innerHTML = '';
    // 雀魂 / 天凤标准 3 排牌河：前两排各 6 张，第 13 张起全部排在第 3 排并向外侧自然延展，永不出现第 4 排挤压手牌
    const rows = [];
    if (visible.length > 0) rows.push(visible.slice(0, 6));
    if (visible.length > 6) rows.push(visible.slice(6, 12));
    if (visible.length > 12) rows.push(visible.slice(12));

    for (const rowEntries of rows) {
      const line = document.createElement('div');
      line.className = 'river-line';
      for (const entry of rowEntries) {
        line.appendChild(createRiverCell(entry.tile, ori, latestDiscardUid));
      }
      container.appendChild(line);
    }
    container._riverRel = relSeat;
    container._riverUids = uids;
    container._riverSig = sig;
  }

  /* ------------------------ 三方连续笔直 3D 立体牌墙（零锯齿 / 零缝隙） ------------------------ */

  function buildTopWallSvg(count, afterPon) {
    if (count <= 0) return '';
    const tileW = 26;
    const hasDrawGap = !afterPon && count % 3 === 2 && count >= 2;
    const baseCount = hasDrawGap ? count - 1 : count;
    const gap = 8;
    const padX = 3;
    const slotSpan = tileW + gap;
    // 左右对称预留摸牌位，确保基础牌墙居中且摸/切牌纹丝不动
    const totalW = padX * 2 + baseCount * tileW + slotSpan * 2;

    const parts = [
      `<svg class="opp-wall-svg opp-wall-top" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} 62" aria-hidden="true">`,
      `<defs>`,
      `<linearGradient id="stIv" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#fffefb"/><stop offset="100%" stop-color="#e8dec6"/></linearGradient>`,
      `<linearGradient id="stBlTop" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#6bc7fc"/><stop offset="100%" stop-color="#2987cb"/></linearGradient>`,
      `<linearGradient id="stBlFace" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#339be2"/><stop offset="56%" stop-color="#175d95"/><stop offset="100%" stop-color="#0b355a"/></linearGradient>`,
      `<linearGradient id="stSh" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#000" stop-opacity="0.48"/><stop offset="100%" stop-color="#000" stop-opacity="0.06"/></linearGradient>`,
      `</defs>`
    ];

    const baseStartX = padX + slotSpan;
    const segs = [];
    if (hasDrawGap) segs.push({ a: padX, b: padX + tileW, count: 1, isDraw: true });
    if (baseCount > 0) segs.push({ a: baseStartX, b: baseStartX + baseCount * tileW, count: baseCount, isDraw: false });

    for (const s of segs) {
      if (s.isDraw) parts.push(`<g class="opp-drawn-tile">`);
      parts.push(`<polygon points="${s.a + 1},52 ${s.b - 1},52 ${s.b + 2},60 ${s.a - 2},60" fill="url(#stSh)"/>`);
      parts.push(`<rect x="${s.a}" y="3" width="${s.b - s.a}" height="7" fill="url(#stIv)"/>`);
      parts.push(`<rect x="${s.a}" y="10" width="${s.b - s.a}" height="5" fill="url(#stBlTop)"/>`);
      parts.push(`<rect x="${s.a}" y="15" width="${s.b - s.a}" height="38" fill="url(#stBlFace)"/>`);
      parts.push(`<rect x="${s.a}" y="50.4" width="${s.b - s.a}" height="2.6" fill="#08233c" opacity="0.72"/>`);
      parts.push(`<line x1="${s.a + 0.5}" y1="4" x2="${s.b - 0.5}" y2="4" stroke="#ffffff" stroke-width="0.9" stroke-opacity="0.86"/>`);
      for (let k = 0; k < s.count; k++) {
        const x0 = s.a + k * tileW;
        const x1 = x0 + tileW;
        parts.push(`<rect x="${x0 + 2.8}" y="18.2" width="${tileW - 5.6}" height="29.5" rx="2" fill="none" stroke="#9fd9ff" stroke-width="0.85" stroke-opacity="0.3"/>`);
        if (k < s.count - 1) {
          parts.push(`<line x1="${x1}" y1="3" x2="${x1}" y2="10" stroke="#9d9078" stroke-width="0.9"/>`);
          parts.push(`<line x1="${x1}" y1="10" x2="${x1}" y2="15" stroke="#12507f" stroke-width="0.9"/>`);
          parts.push(`<line x1="${x1}" y1="15" x2="${x1}" y2="53" stroke="#08233d" stroke-width="1"/>`);
          parts.push(`<line x1="${x1 + 0.85}" y1="15.6" x2="${x1 + 0.85}" y2="50.2" stroke="#8ad1ff" stroke-width="0.65" stroke-opacity="0.32"/>`);
        }
      }
      parts.push(`<rect x="${s.a}" y="3" width="${s.b - s.a}" height="50" rx="1.8" fill="none" stroke="#0a2845" stroke-width="1.05"/>`);
      parts.push(`<line x1="${s.a}" y1="10" x2="${s.b}" y2="10" stroke="#1a639a" stroke-width="0.85"/>`);
      parts.push(`<line x1="${s.a}" y1="15" x2="${s.b}" y2="15" stroke="#0b3458" stroke-width="0.95"/>`);
      if (s.isDraw) parts.push(`</g>`);
    }

    parts.push(`</svg>`);
    return parts.join('');
  }

  function buildSideWallSvg(count, isRight, afterPon) {
    if (count <= 0) return '';
    const pitch = 26;
    const hasDrawGap = !afterPon && count % 3 === 2 && count >= 2;
    const baseCount = hasDrawGap ? count - 1 : count;
    const gap = 10;
    const slotSpan = pitch + gap;
    // 左右对称预留上下摸牌位，确保上家/下家基础牌墙高度范围严格对称且摸/切牌纹丝不动
    const totalH = 6 + baseCount * pitch + slotSpan * 2 + 20;
    const pfx = isRight ? 'sr' : 'sl';

    // 5 条严格笔直的纵线坐标（绝无锯齿/凸起，比例自然修长）
    const X_OUT = 4;    // 象牙外缘
    const X_MID = 19;   // 顶面象牙/蓝背分界
    const X_TOP = 27;   // 顶面内棱（蓝背上沿）
    const X_BACK = 43;  // 朝向牌桌中心的蓝色背面底棱
    const X_SH = 56;    // 桌面投影外缘
    const DX = 16;      // 3D 挤压 dx
    const DY = 12;      // 3D 挤压 dy

    const parts = [
      `<svg class="opp-wall-svg ${isRight ? 'opp-wall-right' : 'opp-wall-left'}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 62 ${totalH}" aria-hidden="true">`,
      `<defs>`,
      `<linearGradient id="${pfx}IvTop" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#fffefb"/><stop offset="100%" stop-color="#ebe1ca"/></linearGradient>`,
      `<linearGradient id="${pfx}BlTop" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#6cc8fc"/><stop offset="100%" stop-color="#2a87cb"/></linearGradient>`,
      `<linearGradient id="${pfx}BlBack" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#359de4"/><stop offset="56%" stop-color="#175f98"/><stop offset="100%" stop-color="#0b3860"/></linearGradient>`,
      `<linearGradient id="${pfx}IvCap" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#dfd5be"/><stop offset="100%" stop-color="#b0a182"/></linearGradient>`,
      `<linearGradient id="${pfx}BlCap" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#165285"/><stop offset="100%" stop-color="#092c4e"/></linearGradient>`,
      `<linearGradient id="${pfx}Sh" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#000" stop-opacity="0.46"/><stop offset="100%" stop-color="#000" stop-opacity="0.06"/></linearGradient>`,
      `</defs>`
    ];

    if (isRight) {
      parts.push(`<g transform="translate(62,0) scale(-1,1)">`);
    } else {
      parts.push(`<g>`);
    }

    // 上下对称：左右基础牌墙均严格从 y0 = 4 + slotSpan 开始；右家摸牌位在顶部，左家摸牌位在底部
    const baseY0 = 4 + slotSpan;
    const segs = [];
    if (isRight) {
      if (hasDrawGap) segs.push({ start: 0, len: 1, y0: 4, isDraw: true });
      if (baseCount > 0) segs.push({ start: hasDrawGap ? 1 : 0, len: baseCount, y0: baseY0, isDraw: false });
    } else {
      if (baseCount > 0) segs.push({ start: 0, len: baseCount, y0: baseY0, isDraw: false });
      if (hasDrawGap) segs.push({ start: baseCount, len: 1, y0: baseY0 + baseCount * pitch + gap, isDraw: true });
    }

    for (const s of segs) {
      if (s.isDraw) parts.push(`<g class="opp-drawn-tile">`);
      const yA = s.y0;
      const yB = s.y0 + s.len * pitch;

      // 连续软投影
      parts.push(`<polygon points="${X_BACK},${yA + DY} ${X_SH},${yA + DY + 4} ${X_SH},${yB + DY + 5} ${X_BACK - 12},${yB + DY + 4} ${X_OUT + DX},${yB + DY} ${X_BACK},${yB + DY}" fill="url(#${pfx}Sh)"/>`);

      // 面3：底端朝向观察者的 3D 厚度切面（每段尾张完整露出）
      parts.push(`<polygon points="${X_OUT},${yB} ${X_MID},${yB} ${X_MID + DX},${yB + DY} ${X_OUT + DX},${yB + DY}" fill="url(#${pfx}IvCap)" stroke="#7c7059" stroke-width="0.9" stroke-linejoin="round"/>`);
      parts.push(`<polygon points="${X_MID},${yB} ${X_TOP},${yB} ${X_TOP + DX},${yB + DY} ${X_MID + DX},${yB + DY}" fill="url(#${pfx}BlCap)" stroke="#08243f" stroke-width="0.9" stroke-linejoin="round"/>`);

      // 面2：连续笔直、朝向牌桌中心的蓝色牌背立面
      parts.push(`<polygon points="${X_TOP},${yA} ${X_BACK},${yA + DY} ${X_BACK},${yB + DY} ${X_TOP},${yB}" fill="url(#${pfx}BlBack)"/>`);

      // 面1：连续笔直的双层顶面（外侧象牙白 + 内侧天蓝夹层）
      parts.push(`<rect x="${X_OUT}" y="${yA}" width="${X_MID - X_OUT}" height="${yB - yA}" fill="url(#${pfx}IvTop)"/>`);
      parts.push(`<rect x="${X_MID}" y="${yA}" width="${X_TOP - X_MID}" height="${yB - yA}" fill="url(#${pfx}BlTop)"/>`);

      // 段内逐牌分界线（全部平行，绝不改变外缘直线度）
      for (let k = 1; k < s.len; k++) {
        const yy = yA + k * pitch;
        parts.push(`<line x1="${X_OUT}" y1="${yy}" x2="${X_MID}" y2="${yy}" stroke="#9a8d75" stroke-width="0.85"/>`);
        parts.push(`<line x1="${X_OUT + 0.8}" y1="${yy + 0.9}" x2="${X_MID - 0.8}" y2="${yy + 0.9}" stroke="#ffffff" stroke-width="0.7" stroke-opacity="0.75"/>`);
        parts.push(`<line x1="${X_MID}" y1="${yy}" x2="${X_TOP}" y2="${yy}" stroke="#12507f" stroke-width="0.85"/>`);
        parts.push(`<line x1="${X_TOP}" y1="${yy}" x2="${X_BACK}" y2="${yy + DY}" stroke="#082540" stroke-width="0.95"/>`);
        parts.push(`<line x1="${X_TOP + 1}" y1="${yy + 1.4}" x2="${X_BACK - 1}" y2="${yy + DY + 0.2}" stroke="#9ad7ff" stroke-width="0.6" stroke-opacity="0.35"/>`);
      }

      // 顶部首棱高光
      parts.push(`<line x1="${X_OUT}" y1="${yA}" x2="${X_TOP}" y2="${yA}" stroke="#8a7e66" stroke-width="0.9"/>`);
      parts.push(`<line x1="${X_TOP}" y1="${yA}" x2="${X_BACK}" y2="${yA + DY}" stroke="#9edbff" stroke-width="0.85" stroke-opacity="0.6"/>`);

      // 4 条绝对笔直的纵棱描边
      parts.push(`<line x1="${X_OUT}" y1="${yA}" x2="${X_OUT}" y2="${yB}" stroke="#8b7f68" stroke-width="0.95"/>`);
      parts.push(`<line x1="${X_MID}" y1="${yA}" x2="${X_MID}" y2="${yB}" stroke="#16588a" stroke-width="0.8"/>`);
      parts.push(`<line x1="${X_TOP}" y1="${yA}" x2="${X_TOP}" y2="${yB}" stroke="#0c3a61" stroke-width="0.95"/>`);
      parts.push(`<line x1="${X_BACK}" y1="${yA + DY}" x2="${X_BACK}" y2="${yB + DY}" stroke="#082540" stroke-width="1"/>`);
      if (s.isDraw) parts.push(`</g>`);
    }

    parts.push(`</g></svg>`);
    return parts.join('');
  }

  function renderOpponentHand(container, count, relSeat, roundLabel, afterPon) {
    const sig = `${roundLabel || ''}|${count}|${afterPon}`;
    if (lastOppHandSigs[relSeat] === sig && container.children.length > 0) return;
    const prevCount = prevOppHandCounts[relSeat];
    lastOppHandSigs[relSeat] = sig;
    prevOppHandCounts[relSeat] = count;

    if (relSeat === 2) {
      container.innerHTML = buildTopWallSvg(count, afterPon);
    } else if (relSeat === 3) {
      container.innerHTML = buildSideWallSvg(count, false, afterPon);
    } else {
      container.innerHTML = buildSideWallSvg(count, true, afterPon);
    }

    if (!afterPon && prevCount !== null && count % 3 === 2 && prevCount % 3 !== 2) {
      if (AudioAPI) AudioAPI.playTileDraw(true);
      const drawnEl = container.querySelector('.opp-drawn-tile');
      if (drawnEl && typeof drawnEl.animate === 'function') {
        drawnEl.animate([
          { transform: 'translateY(-14px)', opacity: 0 },
          { transform: 'translateY(0px)', opacity: 1 }
        ], {
          duration: 240,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'none'
        });
      }
    }
  }

  /* ------------------------ 正方形表盘与四方头像框渲染 ------------------------ */

  function setScoreElText(node, sc) {
    if (!node) return;
    node.textContent = sc > 0 ? `+${sc}` : String(sc);
    node.classList.remove('score-pos', 'score-neg', 'score-zero');
    node.classList.add(sc > 0 ? 'score-pos' : (sc < 0 ? 'score-neg' : 'score-zero'));
  }

  function triggerScoreMergeEffect(rel, prevScore, newScore) {
    const scoreNode = el.seatBadgeScores[rel];
    const host = el.seatBadgeDeltaHosts[rel];
    if (!scoreNode || !host) {
      setScoreElText(scoreNode, newScore);
      return;
    }
    const diff = newScore - prevScore;
    if (diff === 0) {
      setScoreElText(scoreNode, newScore);
      return;
    }
    if (scoreMergeTimers[rel]) {
      clearTimeout(scoreMergeTimers[rel]);
      scoreMergeTimers[rel] = null;
    }

    const floater = document.createElement('span');
    floater.className = 'badge-score-delta ' + (diff > 0 ? 'is-pos' : 'is-neg');
    floater.textContent = diff > 0 ? `+${diff}` : String(diff);
    host.appendChild(floater);

    if (typeof floater.animate === 'function') {
      const anim = floater.animate([
        { offset: 0,    transform: 'translate(-50%, -30px) scale(0.82)', opacity: 0 },
        { offset: 0.16, transform: 'translate(-50%, -28px) scale(1.14)', opacity: 1 },
        { offset: 0.54, transform: 'translate(-50%, -26px) scale(1)',    opacity: 1 },
        { offset: 1,    transform: 'translate(-50%, 4px) scale(0.66)',   opacity: 0 }
      ], {
        duration: 1150,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards'
      });
      const rm = () => floater.remove();
      anim.finished.then(rm, rm);
    } else {
      setTimeout(() => floater.remove(), 1150);
    }

    scoreMergeTimers[rel] = setTimeout(() => {
      scoreMergeTimers[rel] = null;
      setScoreElText(scoreNode, newScore);
      if (typeof scoreNode.animate === 'function') {
        scoreNode.animate([
          { transform: 'scale(1)' },
          { transform: 'scale(1.26)' },
          { transform: 'scale(1)' }
        ], {
          duration: 240,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'none'
        });
      }
    }, 620);
  }

  function renderConsoleAndBadges(state) {
    const viewerSeat = state.viewerSeat;
    el.roundLabel.textContent = state.roundLabel || '第 1 局';
    el.wallRemain.textContent = `余 ${state.wallRemain}`;

    for (let rel = 0; rel < 4; rel++) {
      const abs = (viewerSeat + rel) % 4;
      const p = state.players[abs];
      if (!p) continue;

      const isDealer = abs === state.dealerSeat;
      el.winds[rel].textContent = isDealer ? '庄' : WINDS[(abs - state.dealerSeat + 4) % 4];
      el.winds[rel].classList.toggle('is-dealer', isDealer);
      el.names[rel].textContent = p.name;

      const sc = Number(p.score) || 0;
      setScoreElText(el.scores[rel], sc);

      const prevSc = prevBadgeScores[abs];
      if (prevSc !== null && sc !== prevSc && state.phase !== 'ROUND_END') {
        triggerScoreMergeEffect(rel, prevSc, sc);
      } else if (state.phase === 'ROUND_END') {
        if (scoreMergeTimers[rel]) {
          clearTimeout(scoreMergeTimers[rel]);
          scoreMergeTimers[rel] = null;
        }
        setScoreElText(el.seatBadgeScores[rel], sc);
      } else if (!scoreMergeTimers[rel]) {
        setScoreElText(el.seatBadgeScores[rel], sc);
      }
      prevBadgeScores[abs] = sc;

      el.leds[rel].classList.toggle('active', state.phase === 'TURN' && state.currentSeat === abs);

      // 对角头像框同步
      const av = resolveAvatarUrl(p.avatar || (abs === viewerSeat ? profile.avatar : AI_DEFAULT_AVATARS[abs % AI_DEFAULT_AVATARS.length]));
      el.seatAvatars[rel].src = av;
      const status = p.clientId && !p.connected ? '离线' : p.auto ? '托管' : '';
      el.seatBadgeNames[rel].textContent = status ? status + ' · ' + p.name : p.name;
      if (rel !== 0) {
        el.seatBadges[rel].classList.toggle('mic-on', !!p.micOn);
      }
    }
  }

  /* ------------------------ 自己手牌渲染 ------------------------ */

  function animateOwnDraw(btn) {
    return btn.animate([
      { transform: 'translate3d(0, -28px, 0)', opacity: 0 },
      { transform: 'translate3d(0, 0, 0)', opacity: 1 }
    ], {
      duration: 260,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'none'
    });
  }

  let openingDeal = null;

  function stopOpeningDeal() {
    if (!openingDeal) return;
    const { timers, animations, buttons } = openingDeal;
    openingDeal = null;
    timers.forEach(clearTimeout);
    animations.forEach(anim => anim.cancel());
    for (const btn of buttons) {
      btn.style.removeProperty('order');
      btn.style.removeProperty('visibility');
    }
    el.hands[0].inert = false;
    el.actionBar.inert = false;
  }

  function beginOpeningDeal(rendered) {
    const buttons = rendered.map(entry => entry.btn);
    const deal = openingDeal = { timers: [], animations: [], buttons };
    const later = (ms, fn) => deal.timers.push(setTimeout(() => {
      if (openingDeal === deal) fn();
    }, ms));
    el.hands[0].inert = true;
    el.actionBar.inert = true;
    // Only shuffle the visual slots. The dealer's draw stays outside the first 13.
    const row = buttons.slice(0, 13);
    for (let i = 12; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [row[i], row[j]] = [row[j], row[i]];
    }
    buttons.forEach(btn => { btn.style.visibility = 'hidden'; });
    row.forEach((btn, i) => { btn.style.order = String(i - 13); });
    function land(group) {
      for (const btn of group) {
        btn.style.visibility = '';
        deal.animations.push(animateOwnDraw(btn));
      }
      if (AudioAPI) AudioAPI.playTileDraw(false);
    }
    function dealBatch(i) {
      land(row.slice(i * 4, i * 4 + 4));
      if (i < 3) later(265, () => dealBatch(i + 1));
      else later(355, sortHand);
    }
    function sortHand() {
      const upright = 'perspective(520px) rotateX(0deg)';
      const down = 'perspective(520px) rotateX(74deg)';
      for (const btn of row) {
        const frame = (transform, offset) => ({ transform, offset, transformOrigin: '50% 100%' });
        deal.animations.push(btn.animate([
          frame(upright, 0), frame(down, .36), frame(down, .62), frame(upright, 1)
        ], { duration: 680, easing: 'ease-in-out' }));
        deal.animations.push(btn.firstElementChild.animate([
          { opacity: 1, offset: .30 }, { opacity: 0, offset: .35 },
          { opacity: 0, offset: .64 }, { opacity: 1, offset: .69 }
        ], { duration: 680 }));
        deal.animations.push(btn.animate([
          { backgroundColor: '#f8fbff', offset: .30 }, { backgroundImage: 'none', backgroundColor: '#2789bc', offset: .35 },
          { backgroundImage: 'none', backgroundColor: '#2789bc', offset: .64 }, { backgroundColor: '#f8fbff', offset: .69 }
        ], { duration: 680 }));
      }
      later(335, () => {
        row.forEach(btn => { btn.style.order = ''; });
        if (AudioAPI) AudioAPI.playTileInsert();
      });
      if (buttons.length === 14) {
        later(750, () => {
          land([buttons[13]]);
          later(260, finish);
        });
      } else later(680, finish);
    }
    function finish() {
      stopOpeningDeal();
      if (appMode === 'local') scheduleLocalAI();
      if (latestTableState) scheduleAutoAssist(latestTableState);
    }
    dealBatch(0);
  }

  function renderOwnHand(state) {
    const container = el.hands[0];
    const viewerSeat = state.viewerSeat;
    const me = state.players[viewerSeat];
    if (!me || !Array.isArray(me.hand)) {
      container.innerHTML = '';
      lastOwnHandSig = null;
      return;
    }

    const myTurnCanDiscard = !state.auto && state.phase === 'TURN' && state.currentSeat === viewerSeat && me.hand.length % 3 === 2;
    const hasDraw = !state.mustDiscardAfterPon && me.hand.length % 3 === 2;
    const newUids = me.hand.map(t => t.uid);
    const handSig = `${state.roundLabel || ''}|${myTurnCanDiscard ? 1 : 0}|${hasDraw}|${newUids.join(',')}`;

    // 手牌序列与可切状态未变化时，跳过重建以保护进行中的摸牌/插牌动画
    if (handSig === lastOwnHandSig && container.children.length > 0) {
      container.querySelectorAll('.hand-tile').forEach(node => {
        node.classList.toggle('selected', selectedTileUid !== null && node.dataset.tileUid === String(selectedTileUid));
      });
      return;
    }

    stopOpeningDeal();
    const stageRect = el.mahjongTable ? el.mahjongTable.getBoundingClientRect() : container.getBoundingClientRect();
    const prevRects = new Map();
    container.querySelectorAll('.hand-tile').forEach(node => {
      const uid = Number(node.dataset.tileUid);
      if (Number.isFinite(uid)) {
        const r = rectInStage(node.getBoundingClientRect(), stageRect);
        prevRects.set(uid, { left: r.left, top: r.top, width: r.width, height: r.height });
      }
    });

    container.innerHTML = '';
    const finePointer = isFinePointerDesktop();
    const renderedBtns = [];

    me.hand.forEach((tile, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hand-tile';
      btn.dataset.tileId = String(tile.id);
      btn.dataset.tileUid = String(tile.uid);
      btn.setAttribute('aria-label', YH.tileName(tile.id));

      if (hasDraw && idx === me.hand.length - 1) btn.classList.add('drawn-gap');
      if (selectedTileUid === tile.uid) btn.classList.add('selected');

      const img = document.createElement('img');
      img.src = tileSvgSrc(tile.id);
      img.alt = YH.tileName(tile.id);
      img.draggable = false;
      btn.appendChild(img);

      btn.addEventListener('pointerenter', () => {
        applySameTileHighlight(tile.id);
        const cur = latestTableState || state;
        const curMe = cur && cur.players ? cur.players[cur.viewerSeat] : null;
        const canDiscardNow = cur && !cur.auto && cur.phase === 'TURN' && cur.currentSeat === cur.viewerSeat && curMe && Array.isArray(curMe.hand) && curMe.hand.length % 3 === 2;
        if (finePointer && canDiscardNow) updateWaitPreview(cur, tile.uid);
      });
      btn.addEventListener('pointerleave', () => {
        applySameTileHighlight(null);
        if (finePointer) updateWaitPreview(latestTableState || state, selectedTileUid);
      });

      btn.addEventListener('click', () => {
        const cur = latestTableState || state;
        const curMe = cur && cur.players ? cur.players[cur.viewerSeat] : null;
        const canDiscardNow = cur && !cur.auto && cur.phase === 'TURN' && cur.currentSeat === cur.viewerSeat && curMe && Array.isArray(curMe.hand) && curMe.hand.length % 3 === 2;
        if (!canDiscardNow) {
          applySameTileHighlight(hoveredTileId === tile.id ? null : tile.id);
          return;
        }
        const captureOrigin = () => {
          const fxRect = el.fxLayer.getBoundingClientRect();
          const btnRect = rectInStage(btn.getBoundingClientRect(), fxRect);
          pendingDiscardOrigin = {
            tileUid: tile.uid,
            x: btnRect.left + btnRect.width / 2,
            y: btnRect.top + btnRect.height / 2,
            width: btnRect.width,
            height: btnRect.height
          };
        };
        const requireDoubleClick = profile.discardMode === 'double';
        if (!requireDoubleClick) {
          captureOrigin();
          selectedTileUid = null;
          updateWaitPreview(null, null);
          sendAction({ type: 'discard', tileUid: tile.uid });
        } else {
          if (selectedTileUid === tile.uid) {
            captureOrigin();
            selectedTileUid = null;
            updateWaitPreview(null, null);
            sendAction({ type: 'discard', tileUid: tile.uid });
          } else {
            selectedTileUid = tile.uid;
            el.hands[0].querySelectorAll('.hand-tile').forEach(node => {
              node.classList.toggle('selected', node.dataset.tileUid === String(tile.uid));
            });
            applySameTileHighlight(tile.id);
            updateWaitPreview(cur, tile.uid);
            if (AudioAPI) AudioAPI.playTileSelect();
          }
        }
      });

      container.appendChild(btn);
      renderedBtns.push({ btn, tile, idx });
    });

    // 未摸牌状态预留摸牌位，确保摸牌/切牌后左侧手牌完全不动
    if (me.hand.length % 3 !== 2) {
      const placeholder = document.createElement('div');
      placeholder.className = 'hand-draw-placeholder';
      placeholder.setAttribute('aria-hidden', 'true');
      container.appendChild(placeholder);
    }

    lastOwnHandSig = handSig;
    if (!prevOwnHandSnapshot && !inReplayMode && state.phase === 'TURN'
        && state.currentSeat === state.dealerSeat && !state.lastDiscardInfo
        && me.hand.length === (viewerSeat === state.dealerSeat ? 14 : 13)
        && state.players.every(p => !p.discards.length && !p.melds.length)
        && typeof HTMLElement.prototype.animate === 'function'
        && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      beginOpeningDeal(renderedBtns);
    }

    // 摸牌下落 & 手切插牌弧线 / 邻牌平滑让位动画（FLIP + WAAPI）
    if (prevOwnHandSnapshot && prevOwnHandSnapshot.roundLabel === state.roundLabel && typeof HTMLElement.prototype.animate === 'function') {
      const prevUids = prevOwnHandSnapshot.uids;
      const prevUidSet = prevOwnHandSnapshot.uidSet;
      const prevDrawnUid = prevOwnHandSnapshot.drawnUid;
      const newUidSet = new Set(newUids);
      const lastTile = me.hand.length > 0 ? me.hand[me.hand.length - 1] : null;
      const hasNewlyDrawn = hasDraw && lastTile && !prevUidSet.has(lastTile.uid) && prevUids.length > 0;
      const isHandCutInsert = prevDrawnUid !== null && me.hand.length === prevUids.length - 1 && newUidSet.has(prevDrawnUid);
      if (hasNewlyDrawn && AudioAPI) AudioAPI.playTileDraw(false);
      let insertSoundPlayed = false;

      renderedBtns.forEach(({ btn, tile, idx }) => {
        const newRect = rectInStage(btn.getBoundingClientRect(), stageRect);
        if (hasNewlyDrawn && idx === me.hand.length - 1) {
          animateOwnDraw(btn);
          return;
        }

        const prevRect = prevRects.get(tile.uid);
        if (!prevRect) return;
        const dx = prevRect.left - newRect.left;

        if (isHandCutInsert && tile.uid === prevDrawnUid) {
          if (Math.abs(dx) > 1 && !insertSoundPlayed && AudioAPI) {
            insertSoundPlayed = true;
            AudioAPI.playTileInsert();
          }
          if (Math.abs(dx) > newRect.width * 0.8) {
            const liftY = -Math.round(newRect.height * 0.85);
            btn.style.zIndex = '15';
            const anim = btn.animate([
              { offset: 0,    transform: `translate3d(${dx}px, 0px, 0)`,        easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
              { offset: 0.2,  transform: `translate3d(${dx}px, ${liftY}px, 0)`, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
              { offset: 0.74, transform: `translate3d(0px, ${liftY}px, 0)`,     easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
              { offset: 1,    transform: 'translate3d(0px, 0px, 0)' }
            ], {
              duration: 600,
              fill: 'none'
            });
            const clearZ = () => { btn.style.zIndex = ''; };
            anim.finished.then(clearZ, clearZ);
          } else if (Math.abs(dx) > 1) {
            btn.animate([
              { offset: 0,    transform: `translate3d(${dx}px, 0px, 0)`,   easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
              { offset: 0.28, transform: `translate3d(${dx}px, -16px, 0)`, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
              { offset: 0.72, transform: 'translate3d(0px, -16px, 0)',     easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
              { offset: 1,    transform: 'translate3d(0px, 0px, 0)' }
            ], {
              duration: 390,
              fill: 'none'
            });
          }
          return;
        }

        if (Math.abs(dx) > 1) {
          btn.animate([
            { transform: `translate3d(${dx}px, 0px, 0)` },
            { transform: 'translate3d(0px, 0px, 0)' }
          ], {
            duration: 420,
            easing: 'cubic-bezier(0.25, 0.85, 0.3, 1)',
            fill: 'none'
          });
        }
      });
    }

    prevOwnHandSnapshot = {
      roundLabel: state.roundLabel,
      uids: newUids,
      uidSet: new Set(newUids),
      drawnUid: (hasDraw && me.hand.length > 0) ? me.hand[me.hand.length - 1].uid : null
    };
  }

  /* ------------------------ 附露 / 跳过操作按钮栏 ------------------------ */

  function renderActionBar(state) {
    el.actionBar.innerHTML = '';
    const buttons = [];

    if (state.phase === 'TURN' && state.currentSeat === state.viewerSeat && state.turnActions) {
      const ta = state.turnActions;
      if (ta.canTsumo) buttons.push({ label: '自摸', cls: 'btn-call', action: { type: 'tsumo' } });
      const totalKan = (ta.ankanOptions || []).length + (ta.kakanOptions || []).length;
      for (const id of (ta.ankanOptions || [])) buttons.push({ label: totalKan > 1 ? `杠 ${YH.tileName(id)}` : '杠', cls: 'btn-call', action: { type: 'ankan', tileId: id } });
      for (const id of (ta.kakanOptions || [])) buttons.push({ label: totalKan > 1 ? `杠 ${YH.tileName(id)}` : '杠', cls: 'btn-call', action: { type: 'kakan', tileId: id } });
    } else if (state.phase === 'CALL_WAIT' && state.callOptions) {
      const co = state.callOptions;
      if (co.canRon) buttons.push({ label: '胡', cls: 'btn-call', action: { type: 'call', callType: 'ron' } });
      if (co.canDaiminkan) buttons.push({ label: '杠', cls: 'btn-call', action: { type: 'call', callType: 'kan' } });
      if (co.canPon) buttons.push({ label: '碰', cls: 'btn-call', action: { type: 'call', callType: 'pon' } });
      if (buttons.length > 0) buttons.push({ label: '跳过', cls: 'btn-skip', action: { type: 'call', callType: 'skip' } });
    }

    if (!buttons.length) {
      el.actionBar.classList.add('hidden');
      return;
    }

    if (state.phase === 'CALL_WAIT' && state.callOptions && AudioAPI) {
      const promptKey = `${state.roundLabel || ''}_${state.lastDiscardInfo && state.lastDiscardInfo.tile ? state.lastDiscardInfo.tile.uid : state.decisionId}`;
      if (promptKey !== lastCallPromptKey) {
        lastCallPromptKey = promptKey;
        AudioAPI.playCallPrompt();
      }
    }

    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = b.cls;
      btn.dataset.action = b.action.callType || b.action.type;
      btn.textContent = b.label;
      btn.addEventListener('click', () => sendAction(b.action));
      el.actionBar.appendChild(btn);
    }
    el.actionBar.classList.remove('hidden');
  }

  /* ------------------------ 单局结算弹窗 ------------------------ */

  function createModalMiniTile(id, isWinTile = false) {
    const span = document.createElement('span');
    span.className = 'modal-mini-tile' + (isWinTile ? ' is-win-tile' : '');
    const img = document.createElement('img');
    img.src = tileSvgSrc(id);
    img.alt = YH.tileName(id);
    span.appendChild(img);
    return span;
  }

  function renderRoundModal(state) {
    const res = state.lastRoundResult;
    if (!res) return;

    const roundKey = `${state.roundLabel}_${res.type}_${res.nextDealerSeat}`;
    el.roundVoice.classList.toggle('hidden', appMode !== 'online');
    syncVoiceButtons();
    lastShownRoundKey = roundKey;

    el.roundModalTitle.textContent = res.type === 'win'
      ? (res.isTsumo ? '自摸' : (res.isChankan ? '抢杠胡' : (res.winners.length > 1 ? `一炮 ${res.winners.length} 响` : '胡')))
      : (res.title || '荒牌流局');
    el.roundModalSub.textContent = res.roundLabel || state.roundLabel;
    el.roundModalBody.innerHTML = '';

    if (res.type === 'win') {
      for (const w of res.winners) {
        const p = state.players[w.seat];
        const block = document.createElement('div');
        block.className = 'winner-block';
        const head = document.createElement('div');
        head.className = 'winner-header';
        const nm = document.createElement('span');
        nm.className = 'winner-name';
        nm.textContent = `${p ? p.name : '玩家'}${res.isTsumo ? ' 自摸' : ' 胡'}`;
        const pat = document.createElement('span');
        pat.className = 'winner-pattern';
        const note = w.result.multiplierNote ? ` · ${w.result.multiplierNote}` : '';
        const scoreLabel = w.result.isChiihou && w.delta && w.delta[w.seat] === 20
          ? '庄家付 10，另两家各付 5，共 20 分'
          : res.isTsumo ? `每家 ${w.result.unitPoints} 分` : `${w.result.unitPoints} 分`;
        pat.textContent = `${w.result.name}（${scoreLabel}${note}）`;
        head.appendChild(nm);
        head.appendChild(pat);
        block.appendChild(head);

        if (p && Array.isArray(p.hand)) {
          const row = document.createElement('div');
          row.className = 'winner-tiles-row';
          const displayHand = res.isTsumo ? p.hand.slice(0, Math.max(0, p.hand.length - 1)) : p.hand.slice();
          displayHand.forEach(t => row.appendChild(createModalMiniTile(t.id)));
          if (w.winTile) row.appendChild(createModalMiniTile(w.winTile.id, true));
          for (const m of (p.melds || [])) {
            const mg = document.createElement('span');
            mg.className = 'modal-meld-gap';
            (m.tiles || []).forEach(mt => mg.appendChild(createModalMiniTile(mt.id)));
            row.appendChild(mg);
          }
          block.appendChild(row);
        }
        el.roundModalBody.appendChild(block);
      }
    } else {
      const reason = document.createElement('div');
      reason.className = 'kan-log-list';
      reason.textContent = res.reason || '牌山已摸完（无后烧）';
      el.roundModalBody.appendChild(reason);
    }

    const readySet = new Set(Array.isArray(state.nextRoundReady) ? state.nextRoundReady : []);
    const activeHumans = Array.isArray(state.activeHumanSeats) ? state.activeHumanSeats : [];

    const grid = document.createElement('div');
    grid.className = 'score-summary-grid';
    for (let s = 0; s < 4; s++) {
      const p = state.players[s];
      const delta = (res.deltas && res.deltas[s]) || 0;
      const cell = document.createElement('div');
      cell.className = 'score-summary-cell';
      const nm = document.createElement('div');
      nm.className = 'score-summary-name';
      nm.textContent = `${p ? p.name : '玩家'}${s === state.dealerSeat ? '（庄）' : ''}`;
      const dEl = document.createElement('div');
      dEl.className = 'score-summary-delta ' + (delta > 0 ? 'text-pos' : (delta < 0 ? 'text-neg' : 'text-zero'));
      dEl.textContent = delta > 0 ? `+${delta}` : String(delta);
      const tot = document.createElement('div');
      tot.className = 'score-summary-total';
      const totalScore = p ? p.score : 0;
      tot.textContent = `总分 ${totalScore > 0 ? '+' + totalScore : totalScore}`;
      cell.appendChild(nm);
      cell.appendChild(dEl);
      cell.appendChild(tot);

      if (appMode === 'online' && activeHumans.includes(s)) {
        const rt = document.createElement('span');
        const isRdy = readySet.has(s);
        rt.className = 'score-ready-tag' + (isRdy ? ' ready' : '');
        rt.textContent = !p.connected ? '离线保留中' : isRdy ? '已准备' : '待准备';
        cell.appendChild(rt);
      }
      grid.appendChild(cell);
    }
    el.roundModalBody.appendChild(grid);

    if (appMode === 'online') {
      const totalHumans = activeHumans.length || 1;
      const readyCount = activeHumans.filter(s => readySet.has(s)).length;
      const iAmReady = readySet.has(state.viewerSeat);
      el.btnNextRound.textContent = iAmReady
        ? `取消准备 (${readyCount}/${totalHumans})`
        : `准备下一局 (${readyCount}/${totalHumans})`;
      el.btnNextRound.disabled = !streamReady;
    } else {
      el.btnNextRound.textContent = '下一局';
      el.btnNextRound.disabled = false;
    }
    el.roundModal.classList.remove('hidden');
  }

  /* ------------------------ 出牌 20s 黄色小闹钟 ------------------------ */

  function playClockRingTick() {
    if (!profile.sfxEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      [0, 0.09].forEach(offset => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1480, now + offset);
        osc.frequency.exponentialRampToValueAtTime(1760, now + offset + 0.06);
        gain.gain.setValueAtTime(0.06, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.08);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.085);
      });
      setTimeout(() => ctx.close().catch(() => {}), 320);
    } catch (_) {}
  }

  function renderTurnClockFace(remain) {
    if (!el.turnClock || !el.turnClockNum) return;
    el.turnClockNum.textContent = String(remain);
    const isUrgent = remain <= 3;
    const isRinging = remain >= 1 && remain <= 3;
    el.turnClock.classList.toggle('urgent', isUrgent);
    el.turnClock.classList.toggle('ringing', isRinging);
  }

  function stopTurnClock() {
    if (turnClockTimer) {
      clearInterval(turnClockTimer);
      turnClockTimer = null;
    }
    turnClockKey = null;
    if (el.turnClock) {
      el.turnClock.classList.remove('urgent', 'ringing');
      el.turnClock.classList.add('hidden');
    }
  }

  function startTurnClockInterval() {
    const end = Date.now() + turnClockRemain * 1000;
    if (turnClockTimer) {
      clearInterval(turnClockTimer);
      turnClockTimer = null;
    }
    turnClockTimer = setInterval(() => {
      if (turnClockRemain <= 0) {
        clearInterval(turnClockTimer);
        turnClockTimer = null;
        return;
      }
      turnClockRemain = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      renderTurnClockFace(turnClockRemain);
      if (turnClockRemain >= 1 && turnClockRemain <= 3) {
        playClockRingTick();
      } else if (turnClockRemain === 0) {
        // 联机由服务器处理超时，本地模式仅提醒
        clearInterval(turnClockTimer);
        turnClockTimer = null;
      }
    }, 1000);
  }

  function syncTurnClock(state) {
    if (!el.turnClock || !el.turnClockNum) return;
    const online = appMode === 'online';
    const responding = online && state?.phase === 'CALL_WAIT' && state.callOptions;
    if (!state || (!responding && state.phase !== 'TURN')) {
      stopTurnClock();
      return;
    }

    const viewerSeat = state.viewerSeat || 0;
    const rel = responding ? 0 : (state.currentSeat - viewerSeat + 4) % 4;
    const key = online ? state.decisionId : [state.roundLabel, state.currentSeat, state.wallRemain].join('_');

    el.turnClock.classList.remove('clock-rel-0', 'clock-rel-1', 'clock-rel-2', 'clock-rel-3', 'hidden');
    el.turnClock.classList.add(`clock-rel-${rel}`);

    if (key === turnClockKey && (!online || Math.abs((state.remainingMs ?? 0) / 1000 - turnClockRemain) < 1.5)) {
      renderTurnClockFace(turnClockRemain);
      return;
    }

    turnClockKey = key;
    turnClockRemain = online ? Math.ceil((state.remainingMs ?? 20000) / 1000) : 20;
    renderTurnClockFace(turnClockRemain);
    startTurnClockInterval();
  }

  /* ------------------------ 鸣牌 / 胡牌配音与音效（委托至 sound.js） ------------------------ */

  function playCallVoice(label, kind) {
    if (AudioAPI) {
      AudioAPI.playCallVoice(label, kind);
    }
  }

  function showCallSplash(text, kind = 'call', duration = 1050, absSeat = null) {
    if (!text || !el.callSplash || !el.callSplashText) return;
    const now = Date.now();
    if (lastSplashMeta.text === text && now - lastSplashMeta.ts < 300) return;
    lastSplashMeta = { text, ts: now };

    let relSeat = null;
    if (Number.isInteger(absSeat)) {
      const viewerSeat = inReplayMode ? replayViewSeat : (appMode === 'online' ? onlineSeat : 0);
      relSeat = (absSeat - viewerSeat + 4) % 4;
    }

    el.callSplashText.textContent = text;
    el.callSplash.classList.remove(
      'is-win', 'is-draw', 'hidden',
      'splash-center', 'splash-rel-0', 'splash-rel-1', 'splash-rel-2', 'splash-rel-3'
    );
    el.callSplash.classList.add(relSeat !== null ? `splash-rel-${relSeat}` : 'splash-center');
    if (kind === 'win') el.callSplash.classList.add('is-win');
    else if (kind === 'draw') el.callSplash.classList.add('is-draw');
    // 重启动画
    el.callSplashText.style.animation = 'none';
    void el.callSplashText.offsetWidth;
    el.callSplashText.style.animation = '';
    el.callSplashText.style.animationDuration = inReplayMode ? duration + 'ms' : '';
    clearTimeout(splashTimer);
    splashTimer = setTimeout(() => {
      el.callSplash.classList.add('hidden');
    }, duration);

    playCallVoice(text, kind);
  }

  /* ------------------------ 统一渲染入口 ------------------------ */

  function clearAutoAssistTimer() {
    if (autoAssistTimer) {
      clearTimeout(autoAssistTimer);
      autoAssistTimer = null;
    }
  }

  function syncAssistUI() {
    if (el.chkAutoWin) el.chkAutoWin.checked = !!assistState.autoWin;
    if (el.chkNoCall) el.chkNoCall.checked = !!assistState.noCall;
    if (el.chkAutoTsumogiri) el.chkAutoTsumogiri.checked = !!assistState.autoTsumogiri;
    if (el.assistActiveDot) {
      const anyOn = assistState.autoWin || assistState.noCall || assistState.autoTsumogiri;
      el.assistActiveDot.classList.toggle('hidden', !anyOn);
    }
  }

  function resetAssistState() {
    clearAutoAssistTimer();
    lastAutoAssistKey = null;
    assistState.autoWin = false;
    assistState.noCall = false;
    assistState.autoTsumogiri = false;
    syncAssistUI();
  }

  function scheduleAutoAssist(state) {
    if (openingDeal) return;
    clearAutoAssistTimer();
    if (!state || appMode === 'hall' || state.auto) return;
    if (state.phase === 'DISCARD_SETTLING' || state.phase === 'ROUND_END' || gatedDrawDiscardUid !== null) return;

    const viewerSeat = state.viewerSeat || 0;
    const me = state.players && state.players[viewerSeat];

    if (state.phase === 'CALL_WAIT' && state.callOptions) {
      const co = state.callOptions;
      const discardUid = state.lastDiscardInfo && state.lastDiscardInfo.tile ? state.lastDiscardInfo.tile.uid : 'x';
      const key = `call_${state.roundLabel || ''}_${discardUid}_${state.decisionId || 0}`;
      if (assistState.autoWin && co.canRon) {
        if (lastAutoAssistKey === key) return;
        lastAutoAssistKey = key;
        autoAssistTimer = setTimeout(() => {
          autoAssistTimer = null;
          if (assistState.autoWin) sendAction({ type: 'call', callType: 'ron' });
        }, 240);
      } else if (assistState.noCall && !co.canRon && (co.canPon || co.canDaiminkan)) {
        if (lastAutoAssistKey === key) return;
        lastAutoAssistKey = key;
        autoAssistTimer = setTimeout(() => {
          autoAssistTimer = null;
          if (assistState.noCall) sendAction({ type: 'call', callType: 'skip' });
        }, 240);
      }
      return;
    }

    if (!state.mustDiscardAfterPon && state.phase === 'TURN' && state.currentSeat === viewerSeat && me && Array.isArray(me.hand) && me.hand.length % 3 === 2) {
      const drawnTile = me.hand[me.hand.length - 1];
      const key = `turn_${state.roundLabel || ''}_${state.wallRemain}_${drawnTile ? drawnTile.uid : 'x'}_${state.decisionId || 0}`;
      const canTsumo = !!(state.turnActions && state.turnActions.canTsumo);
      if (assistState.autoWin && canTsumo) {
        if (lastAutoAssistKey === key) return;
        lastAutoAssistKey = key;
        autoAssistTimer = setTimeout(() => {
          autoAssistTimer = null;
          if (assistState.autoWin) sendAction({ type: 'tsumo' });
        }, 260);
      } else if (assistState.autoTsumogiri && !canTsumo && drawnTile) {
        if (lastAutoAssistKey === key) return;
        lastAutoAssistKey = key;
        autoAssistTimer = setTimeout(() => {
          autoAssistTimer = null;
          if (!assistState.autoTsumogiri || !el.hands[0] || !el.fxLayer) return;
          const lastBtn = el.hands[0].querySelector(`.hand-tile[data-tile-uid="${drawnTile.uid}"]`) || el.hands[0].querySelector('.hand-tile:last-child');
          if (lastBtn) {
            const fxRect = el.fxLayer.getBoundingClientRect();
            const btnRect = rectInStage(lastBtn.getBoundingClientRect(), fxRect);
            pendingDiscardOrigin = {
              tileUid: drawnTile.uid,
              x: btnRect.left + btnRect.width / 2,
              y: btnRect.top + btnRect.height / 2,
              width: btnRect.width,
              height: btnRect.height
            };
          }
          selectedTileUid = null;
          updateWaitPreview(null, null);
          sendAction({ type: 'discard', tileUid: drawnTile.uid });
        }, 380);
      }
    }
  }

  function resetTableAnimState() {
    stopOpeningDeal();
    gatedDrawDiscardUid = null;
    lastSettledDiscardUid = null;
    pendingDiscardOrigin = null;
    lastAnimatedDiscardUid = null;
    lastOwnHandSig = null;
    prevOwnHandSnapshot = null;
    lastOppHandSigs = [null, null, null, null];
    prevOppHandCounts = [null, null, null, null];
    lastRenderedRoundLabel = null;
    lastCallPromptKey = null;
    lastMeldSigs = [null, null, null, null];
    prevMeldSnap = [null, null, null, null];
    prevBadgeScores = [null, null, null, null];
    for (let i = 0; i < 4; i++) {
      if (scoreMergeTimers[i]) {
        clearTimeout(scoreMergeTimers[i]);
        scoreMergeTimers[i] = null;
      }
      if (el.seatBadgeDeltaHosts[i]) el.seatBadgeDeltaHosts[i].innerHTML = '';
      if (el.rivers[i]) {
        el.rivers[i]._riverRel = null;
        el.rivers[i]._riverUids = null;
        el.rivers[i]._riverSig = null;
      }
    }
    clearAutoAssistTimer();
    lastAutoAssistKey = null;
    finishAllDiscardAnims(true);
  }

  function shouldGateNextDraw(rawState) {
    if (!rawState || rawState.phase !== 'TURN') return false;
    const info = rawState.lastDiscardInfo;
    if (!info || !info.tile) return false;
    const uid = info.tile.uid;
    if (uid === lastSettledDiscardUid) return false;
    const fromSeat = info.seat;
    if (rawState.currentSeat !== (fromSeat + 1) % 4) return false;
    const fromPlayer = rawState.players && rawState.players[fromSeat];
    if (!fromPlayer || !Array.isArray(fromPlayer.discards)) return false;
    const stillInRiver = fromPlayer.discards.some(d => !d.called && d.tile && d.tile.uid === uid);
    if (!stillInRiver) return false;
    const nextPlayer = rawState.players[rawState.currentSeat];
    if (!nextPlayer) return false;
    const nextCount = Array.isArray(nextPlayer.hand) ? nextPlayer.hand.length : (nextPlayer.handCount || 0);
    if (nextCount % 3 !== 2) return false;
    return uid !== lastAnimatedDiscardUid || activeDiscardAnims.has(uid);
  }

  function buildPreDrawDisplayState(rawState) {
    const drawSeat = rawState.currentSeat;
    return Object.assign({}, rawState, {
      phase: 'DISCARD_SETTLING',
      wallRemain: (rawState.wallRemain || 0) + 1,
      turnActions: null,
      callOptions: null,
      players: rawState.players.map((p, idx) => {
        if (!p || idx !== drawSeat) return p;
        const count = Array.isArray(p.hand) ? p.hand.length : (p.handCount || 0);
        return Object.assign({}, p, {
          hand: Array.isArray(p.hand) ? p.hand.slice(0, Math.max(0, p.hand.length - 1)) : p.hand,
          handCount: Math.max(0, count - 1)
        });
      })
    });
  }

  function renderTableState(rawState) {
    if (!rawState) return;
    latestRawState = rawState;
    if (openingDeal && (rawState.phase !== 'TURN' || rawState.lastDiscardInfo)) stopOpeningDeal();

    if (rawState.roundLabel !== lastRenderedRoundLabel) {
      resetTableAnimState();
      resetAssistState();
      lastRenderedRoundLabel = rawState.roundLabel;
      if (appMode !== 'hall' && AudioAPI) AudioAPI.playRoundStart();
    }

    let state = rawState;
    if (shouldGateNextDraw(rawState)) {
      gatedDrawDiscardUid = rawState.lastDiscardInfo.tile.uid;
      state = buildPreDrawDisplayState(rawState);
    } else if (gatedDrawDiscardUid !== null) {
      gatedDrawDiscardUid = null;
    }

    const viewerSeat = state.viewerSeat || 0;
    const latestDiscardUid = state.lastDiscardInfo && state.lastDiscardInfo.tile ? state.lastDiscardInfo.tile.uid : null;

    renderConsoleAndBadges(state);
    renderOwnHand(state);

    if (Array.isArray(state.roundHistory) && state.roundHistory.length > 0) {
      lastMatchSnapshot = {
        players: state.players.map(p => ({ name: p ? p.name : '玩家', score: p ? Number(p.score) || 0 : 0 })),
        roundHistory: state.roundHistory.slice()
      };
    }

    for (let rel = 0; rel < 4; rel++) {
      const abs = (viewerSeat + rel) % 4;
      const p = state.players[abs];
      if (!p) continue;

      if (rel !== 0) {
        const handCount = Array.isArray(p.hand) ? p.hand.length : (p.handCount || 0);
        renderOpponentHand(el.hands[rel], handCount, rel, state.roundLabel, state.mustDiscardAfterPon && abs === state.currentSeat);
      }

      const meldStrip = el.melds[rel];
      const melds = p.melds || [];
      const meldSig = melds.map(m => `${m.kind}:${m.kanType || ''}:${(m.tiles || []).map(t => t.uid).join('.')}`).join('|');
      if (meldSig !== lastMeldSigs[rel]) {
        const prevSnap = prevMeldSnap[rel];
        meldStrip.innerHTML = '';
        melds.forEach((m, meldIdx) => {
          const groupEl = buildMeldGroupEl(m, abs, viewerSeat);
          meldStrip.appendChild(groupEl);
          if (prevSnap) {
            const isNew = meldIdx >= prevSnap.count;
            const isKakanUpgrade = !isNew && (m.tiles || []).length > (prevSnap.tileCounts[meldIdx] || 0);
            if (isNew || isKakanUpgrade) {
              groupEl.classList.add('meld-just-formed');
              if (typeof groupEl.animate === 'function') {
                const offset = isKakanUpgrade
                  ? 'scale(1.18)'
                  : (rel === 0 ? 'translateY(-14px) scale(1.12)' :
                    (rel === 2 ? 'translateY(14px) scale(1.12)' :
                    (rel === 1 ? 'translateX(-14px) scale(1.12)' : 'translateX(14px) scale(1.12)')));
                groupEl.animate([
                  { transform: offset, opacity: 0.35 },
                  { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 }
                ], {
                  duration: isKakanUpgrade ? 260 : 280,
                  easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                  fill: 'none'
                });
              }
              setTimeout(() => groupEl.classList.remove('meld-just-formed'), 650);
            }
          }
        });
        lastMeldSigs[rel] = meldSig;
        prevMeldSnap[rel] = { count: melds.length, tileCounts: melds.map(m => (m.tiles || []).length) };
      }

      renderRiver(el.rivers[rel], p.discards || [], rel, latestDiscardUid);
    }

    renderActionBar(state);
    syncTenpaiIndicator(state);
    if (el.furitenBadge) {
      const meP = state.players[viewerSeat];
      el.furitenBadge.classList.toggle('hidden', !(state.phase !== 'ROUND_END' && meP && meP.tempFuriten));
    }
    syncTurnClock(state);
    syncBackHallButton();
    syncDiscardAnimation(rawState);
    if (hoveredTileId !== null) applySameTileHighlight(hoveredTileId);
    scheduleAutoAssist(state);

    if (rawState.phase === 'ROUND_END' && rawState.lastRoundResult) {
      if (rawState.lastRoundReplay && rawState.lastRoundReplay.id !== lastSavedReplayId) {
        lastSavedReplayId = rawState.lastRoundReplay.id;
        saveRoundToMatchStorage(rawState.lastRoundReplay);
        if (appMode === 'local' && localGame) {
          reportLocalMatchLeaderboard(rawState);
        }
      } else if (appMode === 'online' && rawState.lastRoundReplayId && rawState.lastRoundReplayId !== lastSavedReplayId) {
        fetchOnlineRoundReplay(rawState.lastRoundReplayId);
      }
      resetAssistState();
      el.waitBar.classList.add('hidden');
      el.btnTenpaiInfo.classList.add('hidden');
      if (el.furitenBadge) el.furitenBadge.classList.add('hidden');
      const res = rawState.lastRoundResult;
      const roundKey = `${rawState.roundLabel}_${res.type}_${res.nextDealerSeat}`;

      // 弹窗已展开时立即刷新（用于联机实时更新准备人数）
      if (!el.roundModal.classList.contains('hidden') && lastShownRoundKey === roundKey) {
        renderRoundModal(rawState);
      } else if (pendingRoundModalKey !== roundKey) {
        pendingRoundModalKey = roundKey;
        // 先弹大字「自摸 / 胡 / 抢杠 / 流局」，停顿 0.6 秒后再弹出结算界面
        if (res.type === 'win') {
          const wLabel = res.isTsumo ? '自摸' : '胡';
          const winSeat = res.winners && res.winners[0] ? res.winners[0].seat : null;
          showCallSplash(wLabel, 'win', 1100, winSeat);
        } else {
          showCallSplash('流局', 'draw', 1000, null);
        }
        clearTimeout(roundModalDelayTimer);
        roundModalDelayTimer = setTimeout(() => {
          roundModalDelayTimer = null;
          if (pendingRoundModalKey === roundKey && appMode !== 'hall') renderRoundModal(latestRawState || rawState);
        }, 600);
      }
    } else {
      clearTimeout(roundModalDelayTimer);
      roundModalDelayTimer = null;
      pendingRoundModalKey = null;
      el.roundModal.classList.add('hidden');
      lastShownRoundKey = null;
    }
  }

  /* ------------------------ 出牌飞行与停顿归位动画 ------------------------ */

  function getSeatAngle(relSeat) {
    if (relSeat === 1) return -90;
    if (relSeat === 2) return 180;
    if (relSeat === 3) return 90;
    return 0;
  }

  function getStagedOffset(relSeat) {
    const compact = isAutoLandscapeRotated() || window.innerHeight <= 540 || window.innerWidth <= 680;
    const ox = compact ? 5 : 8;
    const oy = compact ? 6 : 10;
    if (relSeat === 1) return { dx: oy, dy: -ox };
    if (relSeat === 2) return { dx: -ox, dy: -oy };
    if (relSeat === 3) return { dx: -oy, dy: ox };
    return { dx: ox, dy: oy };
  }

  const DISCARD_FLY_MS = 170;
  const DISCARD_PAUSE_MS = 440;
  const DISCARD_SETTLE_MS = 160;
  const SHADOW_STAGED = '0 10px 20px rgba(10, 26, 36, 0.42), 0 0 12px rgba(245, 158, 11, 0.72)';
  const SHADOW_LATEST = '0 0 12px rgba(245, 158, 11, 0.85)';
  const SHADOW_NORMAL = '0 2px 3px rgba(0, 0, 0, 0.44)';

  function releaseGatedDraw(uid) {
    lastSettledDiscardUid = uid;
    if (gatedDrawDiscardUid === uid) {
      gatedDrawDiscardUid = null;
      if (latestRawState && appMode !== 'hall') {
        renderTableState(latestRawState);
        if (appMode === 'local') scheduleLocalAI();
      }
    }
  }

  function finishDiscardAnim(uid, immediateReveal = true) {
    lastSettledDiscardUid = uid;
    const anim = activeDiscardAnims.get(uid);
    if (anim) {
      anim.disposed = true;
      if (anim.pauseTimer) { clearTimeout(anim.pauseTimer); anim.pauseTimer = null; }
      if (anim.settleTimer) { clearTimeout(anim.settleTimer); anim.settleTimer = null; }
      if (anim.webAnim) {
        try { anim.webAnim.cancel(); } catch (_) {}
        anim.webAnim = null;
      }
    }
    if (immediateReveal && el.mahjongTable) {
      const cell = el.mahjongTable.querySelector(`.rv-cell[data-tile-uid="${uid}"]`);
      if (cell) cell.classList.remove('rv-anim-hidden');
    }
    if (anim) {
      if (anim.el) anim.el.remove();
      activeDiscardAnims.delete(uid);
    }
    if (gatedDrawDiscardUid === uid) {
      gatedDrawDiscardUid = null;
      if (latestRawState && appMode !== 'hall') {
        renderTableState(latestRawState);
        if (appMode === 'local') scheduleLocalAI();
      }
    }
  }

  function finishAllDiscardAnims(immediateReveal = true) {
    for (const uid of Array.from(activeDiscardAnims.keys())) {
      finishDiscardAnim(uid, immediateReveal);
    }
    if (immediateReveal && el.mahjongTable) {
      el.mahjongTable.querySelectorAll('.rv-anim-hidden').forEach(node => {
        node.classList.remove('rv-anim-hidden');
      });
    }
  }

  function settleDiscardAnim(anim) {
    if (!anim || anim.disposed || anim.stage === 'settling') return;
    if (anim.pauseTimer) { clearTimeout(anim.pauseTimer); anim.pauseTimer = null; }

    const targetCell = el.mahjongTable && el.mahjongTable.querySelector(`.rv-cell[data-tile-uid="${anim.uid}"]`);
    if (!targetCell) {
      finishDiscardAnim(anim.uid, true);
      return;
    }

    const fxRect = el.fxLayer.getBoundingClientRect();
    const tr = rectInStage(targetCell.getBoundingClientRect(), fxRect);
    const tx = tr.left + tr.width / 2;
    const ty = tr.top + tr.height / 2;

    let curX = anim.stagedX;
    let curY = anim.stagedY;
    let curScaleX = 1;
    let curScaleY = 1;
    if (anim.stage === 'flying' && anim.webAnim) {
      const timing = anim.webAnim.effect && typeof anim.webAnim.effect.getComputedTiming === 'function'
        ? anim.webAnim.effect.getComputedTiming()
        : null;
      const p = Math.max(0, Math.min(1, timing && timing.progress != null ? timing.progress : 1));
      curX = anim.sx + (anim.stagedX - anim.sx) * p;
      curY = anim.sy + (anim.stagedY - anim.sy) * p;
      curScaleX = anim.startScaleX + (1 - anim.startScaleX) * p;
      curScaleY = anim.startScaleY + (1 - anim.startScaleY) * p;
    }

    anim.stage = 'settling';
    const isLatest = targetCell.classList.contains('rv-latest');
    anim.el.classList.toggle('is-latest', isLatest);
    const endShadow = isLatest ? SHADOW_LATEST : SHADOW_NORMAL;

    if (anim.webAnim) {
      try { anim.webAnim.cancel(); } catch (_) {}
      anim.webAnim = null;
    }

    if (typeof anim.el.animate !== 'function') {
      finishDiscardAnim(anim.uid, true);
      return;
    }

    anim.webAnim = anim.el.animate([
      {
        transform: `translate3d(${curX}px, ${curY}px, 0) rotate(${anim.angle}deg) scale(${curScaleX}, ${curScaleY})`,
        boxShadow: SHADOW_STAGED
      },
      {
        transform: `translate3d(${tx}px, ${ty}px, 0) rotate(${anim.angle}deg) scale(1, 1)`,
        boxShadow: endShadow
      }
    ], {
      duration: DISCARD_SETTLE_MS,
      easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)',
      fill: 'forwards'
    });

    anim.webAnim.finished.then(() => {
      if (!anim.disposed) finishDiscardAnim(anim.uid, true);
    }, () => {});

    anim.settleTimer = setTimeout(() => {
      if (!anim.disposed) finishDiscardAnim(anim.uid, true);
    }, DISCARD_SETTLE_MS + 100);
  }

  function startDiscardAnim(state, discardInfo) {
    const tile = discardInfo && discardInfo.tile;
    if (!tile || !el.fxLayer || !el.mahjongTable) {
      if (tile) releaseGatedDraw(tile.uid);
      return;
    }
    const targetCell = el.mahjongTable.querySelector(`.rv-cell[data-tile-uid="${tile.uid}"]`);
    if (!targetCell) {
      releaseGatedDraw(tile.uid);
      return;
    }

    const fxRect = el.fxLayer.getBoundingClientRect();
    if (!fxRect.width) {
      releaseGatedDraw(tile.uid);
      return;
    }

    const viewerSeat = state.viewerSeat || 0;
    const relSeat = (discardInfo.seat - viewerSeat + 4) % 4;
    const tr = rectInStage(targetCell.getBoundingClientRect(), fxRect);
    const tx = tr.left + tr.width / 2;
    const ty = tr.top + tr.height / 2;
    const rvW = (relSeat === 1 || relSeat === 3) ? tr.height : tr.width;
    const rvH = (relSeat === 1 || relSeat === 3) ? tr.width : tr.height;

    let sx;
    let sy;
    let startScaleX = 1;
    let startScaleY = 1;
    if (relSeat === 0 && pendingDiscardOrigin && pendingDiscardOrigin.tileUid === tile.uid) {
      sx = pendingDiscardOrigin.x;
      sy = pendingDiscardOrigin.y;
      if (rvW > 0 && pendingDiscardOrigin.width > 0) {
        startScaleX = Math.max(1, Math.min(2.5, pendingDiscardOrigin.width / rvW));
      }
      if (rvH > 0 && pendingDiscardOrigin.height > 0) {
        startScaleY = Math.max(1, Math.min(2.5, pendingDiscardOrigin.height / rvH));
      }
      pendingDiscardOrigin = null;
    } else {
      const handEl = el.hands[relSeat];
      const hr = handEl ? rectInStage(handEl.getBoundingClientRect(), fxRect) : { left: 0, top: 0, width: tr.stageW, height: tr.stageH };
      sx = hr.left + hr.width / 2;
      sy = hr.top + hr.height / 2;
    }

    const { dx, dy } = getStagedOffset(relSeat);
    const angle = getSeatAngle(relSeat);
    const stagedX = tx + dx;
    const stagedY = ty + dy;

    targetCell.classList.add('rv-anim-hidden');

    const floater = document.createElement('div');
    floater.className = 'fx-discard-tile is-latest';
    floater.dataset.tileId = String(tile.id);
    const img = document.createElement('img');
    img.src = tileSvgSrc(tile.id);
    img.alt = YH.tileName(tile.id);
    img.draggable = false;
    floater.appendChild(img);
    el.fxLayer.appendChild(floater);

    const anim = {
      uid: tile.uid,
      relSeat,
      el: floater,
      stage: state.phase === 'CALL_WAIT' ? 'holding_call' : 'flying',
      sx,
      sy,
      startScaleX,
      startScaleY,
      stagedX,
      stagedY,
      angle,
      webAnim: null,
      pauseTimer: null,
      settleTimer: null,
      disposed: false
    };
    activeDiscardAnims.set(tile.uid, anim);

    if (typeof floater.animate !== 'function') {
      finishDiscardAnim(tile.uid, true);
      return;
    }

    if (AudioAPI) AudioAPI.playTileDiscard();

    anim.webAnim = floater.animate([
      {
        transform: `translate3d(${sx}px, ${sy}px, 0) rotate(${angle}deg) scale(${startScaleX}, ${startScaleY})`,
        boxShadow: SHADOW_STAGED
      },
      {
        transform: `translate3d(${stagedX}px, ${stagedY}px, 0) rotate(${angle}deg) scale(1, 1)`,
        boxShadow: SHADOW_STAGED
      }
    ], {
      duration: DISCARD_FLY_MS,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards'
    });

    anim.webAnim.finished.then(() => {
      if (anim.disposed || anim.stage === 'settling') return;
      if (anim.stage === 'holding_call') return;
      anim.stage = 'holding_pause';
      anim.pauseTimer = setTimeout(() => {
        if (!anim.disposed) settleDiscardAnim(anim);
      }, DISCARD_PAUSE_MS);
    }, () => {});
  }

  function syncDiscardAnimation(state) {
    const info = state && state.lastDiscardInfo;
    const uid = info && info.tile ? info.tile.uid : null;
    if (uid === null || state.phase === 'ROUND_END') {
      gatedDrawDiscardUid = null;
      finishAllDiscardAnims(true);
      lastAnimatedDiscardUid = null;
      return;
    }

    for (const other of Array.from(activeDiscardAnims.values())) {
      const cell = el.mahjongTable && el.mahjongTable.querySelector(`.rv-cell[data-tile-uid="${other.uid}"]`);
      if (!cell) {
        finishDiscardAnim(other.uid, true);
      } else if (other.uid !== uid) {
        other.el.classList.remove('is-latest');
        if (other.stage !== 'settling') settleDiscardAnim(other);
      }
    }

    if (uid !== lastAnimatedDiscardUid) {
      lastAnimatedDiscardUid = uid;
      startDiscardAnim(state, info);
      return;
    }

    const anim = activeDiscardAnims.get(uid);
    if (anim) {
      if (state.phase === 'CALL_WAIT') {
        if (anim.stage !== 'settling') {
          anim.stage = 'holding_call';
          if (anim.pauseTimer) { clearTimeout(anim.pauseTimer); anim.pauseTimer = null; }
        }
      } else if (anim.stage === 'holding_call') {
        settleDiscardAnim(anim);
      }
    }
  }

  /* ------------------------ 本地人机模式 ------------------------ */

  function buildLocalState() {
    const g = localGame;
    if (!g) return null;
    const viewerSeat = 0;
    return {
      viewerSeat,
      roundLabel: g.getRoundLabel(),
      wallRemain: g.liveWall.length,
      dealerSeat: g.dealerSeat,
      currentSeat: g.currentSeat,
      mustDiscardAfterPon: g.mustDiscardAfterPon,
      phase: g.phase,
      lastDiscardInfo: g.lastDiscardInfo,
      players: g.players.map((p, idx) => ({
        seat: p.seat,
        name: p.name,
        avatar: idx === 0 ? profile.avatar : AI_DEFAULT_AVATARS[(idx - 1) % AI_DEFAULT_AVATARS.length],
        micOn: idx === 0 ? micActive : false,
        score: p.score,
        tempFuriten: !!p.tempFuriten,
        isHuman: p.isHuman,
        hand: p.hand,
        handCount: p.hand.length,
        melds: p.melds,
        discards: p.discards
      })),
      turnActions: g.phase === 'TURN' && g.currentSeat === viewerSeat ? g.getAvailableTurnActions(viewerSeat) : null,
      callOptions: (() => {
        if (g.phase !== 'CALL_WAIT' || !g.pendingCall) return null;
        if (g.pendingCall.responses[viewerSeat]) return null;
        const opt = g.getCallOptionsForSeat(viewerSeat);
        return opt ? Object.assign({}, opt, { isChankan: g.pendingCall.kind === 'chankan' }) : null;
      })(),
      lastRoundResult: g.lastRoundResult,
      wallCommitment: g.wallBundle ? g.wallBundle.commitment : null,
      lastRoundReplay: g.phase === 'ROUND_END' ? (g.lastRoundReplay || null) : null,
      roundHistory: Array.isArray(g.roundHistory) ? g.roundHistory.slice() : []
    };
  }

  function renderLocalState() {
    if (!localGame) return;
    renderTableState(buildLocalState());
  }

  function scheduleLocalAI() {
    if (openingDeal) return;
    clearLocalTimer();
    if (!localGame || appMode !== 'local' || localGame.phase === 'ROUND_END') return;
    if (gatedDrawDiscardUid !== null) return;

    if (localGame.phase === 'CALL_WAIT' && localGame.pendingCall) {
      const hasPendingAI = localGame.pendingCall.waiters.some(w =>
        !localGame.players[w.seat].isHuman && !localGame.pendingCall.responses[w.seat]
      );
      if (hasPendingAI) {
        localAiTimer = setTimeout(() => {
          localGame.submitPendingAIResponses();
          renderLocalState();
          scheduleLocalAI();
        }, AI_CALL_MS);
      }
      return;
    }

    if (localGame.phase === 'TURN' && !localGame.players[localGame.currentSeat].isHuman) {
      localAiTimer = setTimeout(() => {
        localGame.stepAI();
        renderLocalState();
        scheduleLocalAI();
      }, AI_AFTER_DRAW_MS);
    }
  }

  function startLocalGame() {
    tryNativeLandscapeFromGesture();
    clearLocalTimer();
    closeOnlineStream();
    stopVoiceSession(false);
    onlineRoomId = null;
    appMode = 'local';
    selectedTileUid = null;
    hoveredTileId = null;
    lastShownRoundKey = null;
    lastMatchSnapshot = null;
    latestRawState = null;
    resetTableAnimState();
    resetAssistState();
    chatHistory = [];
    chatUnread = 0;
    el.chatUnreadBadge.classList.add('hidden');
    renderChatMessages();

    loadPolicyModel();
    localGame = new YH.Game({
      humanSeat: 0,
      names: [profile.nickname, '雀士·南', '雀士·西', '雀士·北'],
      aiPolicy: getActiveAiPolicy(),
      onEvent: ev => {
        if (ev.type === 'call') {
          let label = ev.label || '';
          if (ev.callType === 'kan') label = '杠';
          else if (ev.callType === 'ron') label = '胡';
          else if (ev.callType === 'tsumo') label = '自摸';
          const isWin = ev.callType === 'ron' || ev.callType === 'tsumo';
          showCallSplash(label, isWin ? 'win' : 'call', 1050, ev.seat);
        } else if (ev.type === 'toast' && ev.label) {
          if (ev.label.includes('暗杠') || ev.label.includes('补杠')) showCallSplash('杠', 'call', 1050, ev.seat);
          else if (ev.label.includes('前烧')) showCallSplash('烧庄', 'call', 1050, ev.seat);
        }
      }
    });

    setActiveView('table');
    renderLocalState();
    pushMatchHistoryGuard();
    scheduleLocalAI();
  }

  /* ------------------------ 联机好友房模式 ------------------------ */

  let backendAwake = false;
  let backendWakePromise = null;

  function setWakeBanner(visible, text) {
    if (!el.serverWakeBanner) return;
    if (text && el.serverWakeText) el.serverWakeText.textContent = text;
    el.serverWakeBanner.classList.toggle('hidden', !visible);
  }

  async function probeBackendHealth(timeoutMs = 8000) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const resp = await fetch(apiUrl('/health'), {
        method: 'GET',
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined
      });
      return resp.ok;
    } catch (_) {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function ensureBackendReady({ interactive = false } = {}) {
    if (backendAwake) return Promise.resolve(true);
    if (interactive) {
      setWakeBanner(true, '正在唤醒服务器，首次打开可能需要 30~60 秒，请稍候…（人机对战可立即游玩）');
      showToast('正在唤醒服务器，首次打开可能需要 30~60 秒，请稍候…', 3200);
    }
    if (backendWakePromise) return backendWakePromise;

    backendWakePromise = (async () => {
      const startTs = Date.now();
      const maxWaitMs = 70000;
      const slowTimer = setTimeout(() => {
        if (!backendAwake) {
          setWakeBanner(true, '正在唤醒服务器，首次打开可能需要 30~60 秒，请稍候…（人机对战可立即游玩）');
        }
      }, 1200);

      try {
        while (Date.now() - startTs < maxWaitMs) {
          const ok = await probeBackendHealth(8000);
          if (ok) {
            backendAwake = true;
            setWakeBanner(false);
            loadAvailableAudioFiles();
            return true;
          }
          if (!backendAwake) {
            setWakeBanner(true, '正在唤醒服务器，首次打开可能需要 30~60 秒，请稍候…（人机对战可立即游玩）');
          }
          await new Promise(r => setTimeout(r, 2500));
        }
        setWakeBanner(true, '联机服务器暂未响应，点击创建/加入房间时会自动重试（人机对战不受影响）');
        return false;
      } finally {
        clearTimeout(slowTimer);
        backendWakePromise = null;
      }
    })();

    return backendWakePromise;
  }

  async function apiPost(path, payload = {}) {
    if (sessionId) payload = { roomId: onlineRoomId, clientId: onlineClientId, sessionId, ...payload };
    const resp = await fetch(apiUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {})
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if ([403, 404].includes(resp.status) && sessionId && payload.sessionId === sessionId && path !== '/api/room/start') {
        resetRoom();
      }
      throw new Error(data.error || `请求失败 (${resp.status})`);
    }
    return data;
  }

  function renderWaitingRoom(roomInfo) {
    onlineLastMeta = roomInfo;
    el.waitRoomCode.textContent = roomInfo.roomId;
    onlineIsHost = roomInfo.hostClientId === onlineClientId;
    for (let i = 0; i < 4; i++) {
      const seat = roomInfo.seats[i];
      const box = el.waitSeats[i];
      box.innerHTML = '';
      box.classList.toggle('occupied', !!seat);

      const left = document.createElement('span');
      left.className = 'wait-seat-left';
      if (seat) {
        const av = document.createElement('img');
        av.className = 'wait-seat-avatar';
        av.src = resolveAvatarUrl(seat.avatar);
        av.alt = '';
        left.appendChild(av);
      }
      const wind = document.createElement('span');
      wind.className = 'wait-seat-wind';
      wind.textContent = WINDS[i];
      const nm = document.createElement('span');
      nm.textContent = seat ? seat.name : '空位（补 AI）';
      left.appendChild(wind);
      left.appendChild(nm);

      const tag = document.createElement('span');
      tag.className = 'wait-seat-tag';
      if (seat) {
        if (!seat.connected) tag.textContent = '重连中';
        else if (seat.clientId === roomInfo.hostClientId) { tag.textContent = '房主'; tag.classList.add('host'); }
        else if (seat.ready) { tag.textContent = '已准备'; tag.classList.add('host'); }
        else tag.textContent = seat.connected ? '未准备' : '重连中';
      } else tag.textContent = 'AI';
      box.appendChild(left);
      box.appendChild(tag);
    }

    const allReady = streamReady && roomInfo.canStart;
    const offline = roomInfo.seats.some(s => s && !s.connected);
    el.waitingStatus.textContent = !streamReady ? '正在连接房间…' : offline ? '等待重连，掉线座位保留 30 秒'
      : allReady ? '真人已全部准备，空位由 AI 补齐' : '所有真人准备后，房主即可开局';
    el.btnReadyRoom.disabled = !streamReady;
    const mySeat = roomInfo.seats.find(s => s && s.clientId === onlineClientId);
    el.btnStartRoom.classList.toggle('hidden', !onlineIsHost);
    el.btnReadyRoom.classList.toggle('hidden', onlineIsHost);
    if (onlineIsHost) {
      el.btnStartRoom.disabled = !allReady;
      el.btnStartRoom.textContent = allReady ? '开始对局' : '等待全员准备';
    } else if (mySeat) {
      el.btnReadyRoom.textContent = mySeat.ready ? '取消准备' : '准备';
    }
  }

  function connectOnlineStream(roomId) {
    closeOnlineStream();
    const url = apiUrl('/api/room/stream?' + new URLSearchParams({ roomId, clientId: onlineClientId, sessionId }));
    const es = new EventSource(url);
    onlineEventSource = es;
    es.addEventListener('heartbeat', () => {
      if (onlineEventSource === es) apiPost('/api/room/heartbeat').catch(() => {});
    });
    for (const event of ['replaced', 'expired']) {
      es.addEventListener(event, () => {
        if (onlineEventSource !== es) return;
        resetRoom();
        showToast(event === 'replaced' ? '牌桌已在其他页面打开' : '房间或座位已过期，请重新加入');
      });
    }

    es.addEventListener('room', e => {
      try {
        const msg = JSON.parse(e.data);
        if (onlineEventSource !== es) return;
        const reconnected = !streamReady;
        streamReady = true;
        onlineLastMeta = msg;
        if (reconnected) publishMic();
        syncPeers();
        syncAllRemoteAudio('room');
        flushAllPendingOutgoingIce();
        if (msg.status === 'WAITING') {
          setActiveView('waiting');
          renderWaitingRoom(msg);
        } else if (msg.status === 'PLAYING' && msg.state) {
          onlineSeat = msg.state.viewerSeat;
          onlineIsHost = msg.hostClientId === onlineClientId;
          onlineLastState = msg.state;
          if (msg.state.splashEvent && msg.state.splashEvent.seq > lastSeenSplashSeq) {
            lastSeenSplashSeq = msg.state.splashEvent.seq;
            showCallSplash(
              msg.state.splashEvent.label,
              msg.state.splashEvent.kind,
              1050,
              msg.state.splashEvent.seat
            );
          }
          setActiveView('table');
          if (!inReplayMode) {
            renderTableState(msg.state);
          } else if (msg.state.phase === 'ROUND_END' && msg.state.lastRoundReplay && msg.state.lastRoundReplay.id !== lastSavedReplayId) {
            lastSavedReplayId = msg.state.lastRoundReplay.id;
            saveRoundToMatchStorage(msg.state.lastRoundReplay);
          } else if (msg.state.phase === 'ROUND_END' && msg.state.lastRoundReplayId && msg.state.lastRoundReplayId !== lastSavedReplayId) {
            fetchOnlineRoundReplay(msg.state.lastRoundReplayId);
          }
          if (msg.state.phase !== 'ROUND_END') pushMatchHistoryGuard();
        }
      } catch (err) {
        console.error('SSE 解析失败:', err);
      }
    });

    es.addEventListener('chat', e => {
      try {
        receiveChatMessage(JSON.parse(e.data), true);
      } catch (_) {}
    });

    es.addEventListener('emote', e => {
      try {
        receiveEmoteMessage(JSON.parse(e.data));
      } catch (_) {}
    });

    es.addEventListener('interact', e => {
      try {
        const iv = JSON.parse(e.data);
        playInteractionFx(iv.fromSeat, iv.targetSeat, iv.propId);
      } catch (_) {}
    });

    es.addEventListener('chat_history', e => {
      try {
        chatHistory = JSON.parse(e.data) || [];
        renderChatMessages();
      } catch (_) {}
    });

    es.addEventListener('voice_state', e => {
      try {
        const vs = JSON.parse(e.data);
        const rel = (vs.seat - onlineSeat + 4) % 4;
        if (el.seatBadges[rel]) {
          el.seatBadges[rel].classList.toggle('mic-on', !!vs.micOn);
        }
        const seat = onlineLastMeta?.seats[vs.seat];
        if (seat && seat.clientId === vs.clientId) {
          seat.micOn = !!vs.micOn;
          if (typeof vs.recvOn === 'boolean') seat.recvOn = vs.recvOn;
        }
        if (onlineLastMeta?.seats?.[vs.seat] && onlineLastMeta.seats[vs.seat].clientId === vs.clientId && typeof vs.recvOn === 'boolean') {
          onlineLastMeta.seats[vs.seat].recvOn = vs.recvOn;
        }
        if (onlineLastState?.players[vs.seat]) {
          onlineLastState.players[vs.seat].micOn = !!vs.micOn;
        }
        if (!vs.micOn) clearSpeakingForClient(vs.clientId);
        syncRemoteAudio(vs.clientId, 'voice-state');
      } catch (_) {}
    });

    es.addEventListener('voice_signal', e => {
      try {
        const payload = JSON.parse(e.data);
        enqueueIncomingVoiceSignal(payload && payload.fromClientId, payload && payload.signal);
      } catch (_) {}
    });

    es.addEventListener('error', () => {
      if (onlineEventSource !== es) return;
      streamReady = false;
      closeAllPeers();
      syncAllRemoteAudio('stream-error');
      stopTurnClock();
      if (onlineLastMeta?.status === 'WAITING') renderWaitingRoom(onlineLastMeta);
      el.btnNextRound.disabled = true;
      if (!leaving) showToast('连接波动，正在重连...');
      if (es.readyState === EventSource.CLOSED) {
        setTimeout(() => { if (onlineEventSource === es) connectOnlineStream(roomId); }, 2500);
      }
    });
  }

  function createOnlineRoom() {
    return enterRoom(null);
  }

  function joinOnlineRoom(roomId, silent = false) {
    const clean = String(roomId || '').replace(/\D/g, '').slice(0, 6);
    if (clean.length !== 6) {
      el.joinError.textContent = '请输入 6 位数字房间号';
      el.joinError.classList.remove('hidden');
      return;
    }
    return enterRoom(clean, silent);
  }

  async function enterRoom(code, silent = false) {
    if (entering || appMode !== 'hall') return;
    if (!silent) tryNativeLandscapeFromGesture();
    entering = true;
    const controls = [el.btnCreateRoom, el.btnOpenJoin, el.btnConfirmJoin];
    controls.forEach(b => { b.disabled = true; });
    el.joinError.classList.add('hidden');
    try {
      if (!backendAwake) {
        const ready = await ensureBackendReady({ interactive: !silent });
        if (!ready) throw new Error('服务器正在唤醒或暂不可达，请稍后再试');
      }
      const data = await apiPost(code ? '/api/room/join' : '/api/room/create', {
        clientId: onlineClientId, name: profile.nickname, avatar: profile.avatar,
        ...(code ? { roomId: code } : { createId: onlineClientId + '-' + Date.now() })
      });
      clearLocalTimer();
      stopVoiceSession(false);
      localGame = null;
      appMode = 'online';
      onlineRoomId = data.roomId;
      sessionId = data.sessionId;
      onlineSeat = data.seat;
      try {
        sessionStorage.setItem(ACTIVE_ROOM_KEY, data.roomId);
        const url = new URL(location.href);
        url.searchParams.delete('room');
        history.replaceState(history.state, '', url);
      } catch (_) {}
      chatHistory = [];
      chatUnread = 0;
      el.chatUnreadBadge.classList.add('hidden');
      renderChatMessages();
      el.joinModal.classList.add('hidden');
      setActiveView('waiting');
      renderWaitingRoom(data);
      connectOnlineStream(data.roomId);
      if (!code) showToast(`房间 ${data.roomId} 已创建`);
    } catch (err) {
      if (silent) {
        try { sessionStorage.removeItem(ACTIVE_ROOM_KEY); } catch (_) {}
      } else if (code) {
        el.joinError.textContent = err.message || '加入房间失败';
        el.joinError.classList.remove('hidden');
      } else showToast(err.message || '创建房间失败');
    } finally {
      entering = false;
      controls.forEach(b => { b.disabled = false; });
    }
  }

  function resetRoom() {
    streamReady = false;
    voiceRevision++;
    closeOnlineStream();
    stopTurnClock();
    stopVoiceSession(false);
    clearTimeout(roundModalDelayTimer);
    clearTimeout(splashTimer);
    el.callSplash.classList.add('hidden');
    pendingRoundModalKey = lastShownRoundKey = latestTableState = latestRawState = null;
    selectedTileUid = hoveredTileId = null;
    resetTableAnimState();
    resetAssistState();
    lastSeenSplashSeq = 0;
    lastSplashMeta = { text: '', ts: 0 };
    try { sessionStorage.removeItem(ACTIVE_ROOM_KEY); } catch (_) {}
    matchHistoryPushed = false;
    sessionId = onlineRoomId = onlineLastState = onlineLastMeta = null;
    appMode = 'hall';
    el.roundModal.classList.add('hidden');
    setActiveView('hall');
  }

  function formatSummaryText(snap) {
    const names = snap.players.map(p => p.name);
    const lines = [`【宜黄麻将 终局战绩汇总（共 ${snap.roundHistory.length} 局）】`];
    snap.roundHistory.forEach(r => {
      const ds = r.deltas.map((d, i) => `${names[i]} ${d > 0 ? '+' + d : d}`).join(' / ');
      lines.push(`${r.roundLabel}（${r.summary}）：${ds}`);
    });
    const tots = snap.players.map(p => `${p.name} ${p.score > 0 ? '+' + p.score : p.score}`).join(' / ');
    lines.push(`最终总分：${tots}`);
    return lines.join('\n');
  }

  function openMatchSummaryModal(snap) {
    if (!el.matchSummaryModal || !el.matchSummaryBody || !snap || !snap.roundHistory || !snap.roundHistory.length) return;
    el.matchSummarySub.textContent = `共 ${snap.roundHistory.length} 局`;
    el.matchSummaryBody.innerHTML = '';

    // 1. 最终排名卡片
    const ranked = snap.players
      .map((p, idx) => ({ idx, name: p.name, score: Number(p.score) || 0 }))
      .sort((a, b) => b.score - a.score);
    const rankGrid = document.createElement('div');
    rankGrid.className = 'summary-rank-grid';
    ranked.forEach((p, rIdx) => {
      const card = document.createElement('div');
      card.className = 'summary-rank-card' + (rIdx === 0 ? ' is-top' : '');
      const badge = document.createElement('div');
      badge.className = 'summary-rank-badge';
      badge.textContent = `第 ${rIdx + 1} 名`;
      const nm = document.createElement('div');
      nm.className = 'summary-rank-name';
      nm.textContent = p.name;
      const sc = document.createElement('div');
      sc.className = 'summary-rank-score ' + (p.score > 0 ? 'text-pos' : (p.score < 0 ? 'text-neg' : 'text-zero'));
      sc.textContent = p.score > 0 ? `+${p.score}` : String(p.score);
      card.appendChild(badge);
      card.appendChild(nm);
      card.appendChild(sc);
      rankGrid.appendChild(card);
    });
    el.matchSummaryBody.appendChild(rankGrid);

    // 2. 各局得分明细表 + 最终总计行
    const wrap = document.createElement('div');
    wrap.className = 'summary-table-wrap';
    const table = document.createElement('table');
    table.className = 'summary-table';
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    ['局次', '结果', ...snap.players.map(p => p.name)].forEach(txt => {
      const th = document.createElement('th');
      th.textContent = txt;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    snap.roundHistory.forEach(r => {
      const tr = document.createElement('tr');
      const tdLbl = document.createElement('td');
      tdLbl.textContent = r.roundLabel;
      const tdRes = document.createElement('td');
      tdRes.className = 'summary-result-cell';
      tdRes.textContent = r.summary || (r.type === 'win' ? '胡' : '流局');
      tdRes.title = tdRes.textContent;
      tr.appendChild(tdLbl);
      tr.appendChild(tdRes);
      for (let s = 0; s < 4; s++) {
        const d = (r.deltas && r.deltas[s]) || 0;
        const td = document.createElement('td');
        td.className = d > 0 ? 'text-pos' : (d < 0 ? 'text-neg' : 'text-zero');
        td.textContent = d > 0 ? `+${d}` : String(d);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });

    const totalTr = document.createElement('tr');
    totalTr.className = 'summary-total-row';
    const tLbl = document.createElement('td');
    tLbl.textContent = '总计';
    const tEmpty = document.createElement('td');
    tEmpty.textContent = '最终点数';
    totalTr.appendChild(tLbl);
    totalTr.appendChild(tEmpty);
    snap.players.forEach(p => {
      const sc = Number(p.score) || 0;
      const td = document.createElement('td');
      td.className = sc > 0 ? 'text-pos' : (sc < 0 ? 'text-neg' : 'text-zero');
      td.textContent = sc > 0 ? `+${sc}` : String(sc);
      totalTr.appendChild(td);
    });
    tbody.appendChild(totalTr);

    table.appendChild(tbody);
    wrap.appendChild(table);
    el.matchSummaryBody.appendChild(wrap);
    el.matchSummaryModal.dataset.copyText = formatSummaryText(snap);
    el.matchSummaryModal.classList.remove('hidden');
  }

  async function leaveOnlineRoom() {
    if (leaving || !onlineRoomId) return;
    if (isMatchInProgress()) {
      showToast('对局中可托管，本局结算后可退出');
      return;
    }
    const snap = lastMatchSnapshot;
    leaving = true;
    try {
      await apiPost('/api/room/leave');
      resetRoom();
      if (snap && snap.roundHistory && snap.roundHistory.length > 0) {
        openMatchSummaryModal(snap);
      }
      lastMatchSnapshot = null;
    } catch (err) {
      showToast(err.message || '当前无法退出房间');
    } finally {
      leaving = false;
    }
  }

  /* ------------------------ 统一动作分发 ------------------------ */

  async function sendAction(action) {
    if (openingDeal) return;
    if (appMode === 'local') {
      if (!localGame) return;
      const seat = 0;
      let ok = false;
      if (action.type === 'discard') ok = localGame.discardTile(seat, action.tileUid);
      else if (action.type === 'tsumo') ok = localGame.declareTsumo(seat);
      else if (action.type === 'ankan') ok = localGame.declareAnkan(seat, action.tileId);
      else if (action.type === 'kakan') ok = localGame.declareKakan(seat, action.tileId);
      else if (action.type === 'call') ok = localGame.submitCallResponse(seat, { type: action.callType });
      else if (action.type === 'next_round') { localGame.nextRound(); ok = true; }
      if (ok) {
        selectedTileUid = null;
        renderLocalState();
        scheduleLocalAI();
      }
      return;
    }

    if (appMode === 'online' && onlineRoomId) {
      try {
        if (!streamReady || !onlineLastState || leaving) return showToast('请等待连接恢复');
        await apiPost('/api/room/action', Object.assign({
          decisionId: onlineLastState.decisionId,
          roomId: onlineRoomId,
          clientId: onlineClientId
        }, action));
        selectedTileUid = null;
        el.waitBar.classList.add('hidden');
      } catch (err) {
        showToast(err.message || '操作失败');
      }
    }
  }

  /* ------------------------ 事件绑定 ------------------------ */

  el.btnPlayAI.addEventListener('click', startLocalGame);
  el.btnCreateRoom.addEventListener('click', createOnlineRoom);
  el.btnOpenJoin.addEventListener('click', () => {
    tryNativeLandscapeFromGesture();
    el.joinError.classList.add('hidden');
    el.joinModal.classList.remove('hidden');
    el.joinCodeInput.focus();
  });
  el.btnCancelJoin.addEventListener('click', () => el.joinModal.classList.add('hidden'));
  el.btnConfirmJoin.addEventListener('click', () => {
    tryNativeLandscapeFromGesture();
    joinOnlineRoom(el.joinCodeInput.value);
  });
  el.joinCodeInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') joinOnlineRoom(el.joinCodeInput.value);
  });

  // 个人中心
  el.btnProfile.addEventListener('click', openProfileModal);
  el.hallProfileBar.addEventListener('click', openProfileModal);
  el.btnCloseProfile.addEventListener('click', closeProfileModalCancel);
  el.btnCancelProfile.addEventListener('click', closeProfileModalCancel);
  el.btnSaveProfile.addEventListener('click', saveProfileModal);
  if (el.profileBgmVolRange && el.profileBgmVolVal) {
    el.profileBgmVolRange.addEventListener('input', () => {
      const v = Math.min(100, Math.max(0, Math.round(Number(el.profileBgmVolRange.value) || 0)));
      draftProfile.bgmVolume = v;
      el.profileBgmVolVal.textContent = `${v}%`;
      if (AudioAPI && typeof AudioAPI.setBgmVolume === 'function') AudioAPI.setBgmVolume(v / 100);
    });
  }
  if (el.profileSfxVolRange && el.profileSfxVolVal) {
    el.profileSfxVolRange.addEventListener('input', () => {
      const v = Math.min(100, Math.max(0, Math.round(Number(el.profileSfxVolRange.value) || 0)));
      draftProfile.sfxVolume = v;
      el.profileSfxVolVal.textContent = `${v}%`;
      if (AudioAPI && typeof AudioAPI.setSfxVolume === 'function') AudioAPI.setSfxVolume(v / 100);
    });
  }
  if (el.discardModeGroup) {
    el.discardModeGroup.querySelectorAll('.mat-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        draftProfile.discardMode = btn.dataset.mode === 'double' ? 'double' : 'single';
        syncDiscardModePills();
      });
    });
  }
  if (el.mahjongTable) {
    el.mahjongTable.addEventListener('click', e => {
      if (selectedTileUid !== null && !e.target.closest('.hand-tile')) {
        selectedTileUid = null;
        el.hands[0].querySelectorAll('.hand-tile.selected').forEach(n => n.classList.remove('selected'));
        updateWaitPreview(null, null);
      }
    });
  }
  if (el.btnAssistHandle && el.assistDrawer) {
    el.btnAssistHandle.addEventListener('click', () => {
      const opening = !el.assistDrawer.classList.contains('is-open');
      el.assistDrawer.classList.toggle('is-open', opening);
      el.btnAssistHandle.setAttribute('aria-expanded', String(opening));
    });
    el.assistDrawer.addEventListener('pointerdown', e => {
      assistSwipeStartX = isAutoLandscapeRotated() ? e.clientY : e.clientX;
    });
    el.assistDrawer.addEventListener('pointerup', e => {
      if (assistSwipeStartX === null) return;
      const dx = (isAutoLandscapeRotated() ? e.clientY : e.clientX) - assistSwipeStartX;
      assistSwipeStartX = null;
      if (dx > 28) {
        el.assistDrawer.classList.add('is-open');
        el.btnAssistHandle.setAttribute('aria-expanded', 'true');
      } else if (dx < -28) {
        el.assistDrawer.classList.remove('is-open');
        el.btnAssistHandle.setAttribute('aria-expanded', 'false');
      }
    });
  }
  if (el.chkAutoWin) {
    el.chkAutoWin.addEventListener('change', () => {
      assistState.autoWin = !!el.chkAutoWin.checked;
      lastAutoAssistKey = null;
      syncAssistUI();
      if (assistState.autoWin) scheduleAutoAssist(latestTableState);
    });
  }
  if (el.chkNoCall) {
    el.chkNoCall.addEventListener('change', () => {
      assistState.noCall = !!el.chkNoCall.checked;
      lastAutoAssistKey = null;
      syncAssistUI();
      if (assistState.noCall) scheduleAutoAssist(latestTableState);
    });
  }
  if (el.chkAutoTsumogiri) {
    el.chkAutoTsumogiri.addEventListener('change', () => {
      assistState.autoTsumogiri = !!el.chkAutoTsumogiri.checked;
      lastAutoAssistKey = null;
      syncAssistUI();
      if (assistState.autoTsumogiri) scheduleAutoAssist(latestTableState);
    });
  }
  el.btnUploadAvatar.addEventListener('click', () => el.avatarFileInput.click());
  el.profilePreviewTrigger.addEventListener('click', () => el.avatarFileInput.click());
  el.profilePreviewTrigger.addEventListener('dragover', e => {
    e.preventDefault();
    el.profilePreviewTrigger.classList.add('drag-over');
  });
  el.profilePreviewTrigger.addEventListener('dragleave', () => {
    el.profilePreviewTrigger.classList.remove('drag-over');
  });
  el.profilePreviewTrigger.addEventListener('drop', e => {
    e.preventDefault();
    el.profilePreviewTrigger.classList.remove('drag-over');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleAvatarUpload(e.dataTransfer.files[0]);
    }
  });
  el.avatarFileInput.addEventListener('change', e => {
    if (e.target.files && e.target.files[0]) handleAvatarUpload(e.target.files[0]);
    e.target.value = '';
  });
  el.matStyleGrid.querySelectorAll('.mat-swatch').forEach(btn => {
    btn.addEventListener('click', () => {
      draftProfile.matStyle = btn.dataset.mat;
      syncMatSwatches();
    });
  });
  if (el.btnUploadMat) {
    el.btnUploadMat.addEventListener('click', () => el.matFileInput.click());
  }
  if (el.matPreviewBox) {
    el.matPreviewBox.addEventListener('click', () => el.matFileInput.click());
    el.matPreviewBox.addEventListener('dragover', e => {
      e.preventDefault();
      el.matPreviewBox.classList.add('drag-over');
    });
    el.matPreviewBox.addEventListener('dragleave', () => {
      el.matPreviewBox.classList.remove('drag-over');
    });
    el.matPreviewBox.addEventListener('drop', e => {
      e.preventDefault();
      el.matPreviewBox.classList.remove('drag-over');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleMatUpload(e.dataTransfer.files[0]);
      }
    });
  }
  if (el.matFileInput) {
    el.matFileInput.addEventListener('change', e => {
      if (e.target.files && e.target.files[0]) handleMatUpload(e.target.files[0]);
      e.target.value = '';
    });
  }
  if (el.btnClearCustomMat) {
    el.btnClearCustomMat.addEventListener('click', () => {
      draftCustomMat = null;
      syncCustomMatPanel();
      showToast('已清除自定义桌布');
    });
  }
  if (el.matFitGroup) {
    el.matFitGroup.querySelectorAll('.mat-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        draftProfile.matFit = btn.dataset.fit;
        syncCustomMatPanel();
      });
    });
  }
  if (el.matPosGroup) {
    el.matPosGroup.querySelectorAll('.mat-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        draftProfile.matPos = btn.dataset.pos;
        syncCustomMatPanel();
      });
    });
  }
  if (el.matDimRange) {
    el.matDimRange.addEventListener('input', () => {
      draftProfile.matDim = Number(el.matDimRange.value) || 0;
      syncCustomMatPanel();
    });
  }
  if (el.matBlurRange) {
    el.matBlurRange.addEventListener('input', () => {
      draftProfile.matBlur = Number(el.matBlurRange.value) || 0;
      syncCustomMatPanel();
    });
  }
  el.profileModal.addEventListener('click', e => {
    if (e.target === el.profileModal) el.profileModal.classList.add('hidden');
  });

  // 对话大厅 & 语音
  function openChatPanel() {
    el.chatPanel.classList.remove('hidden');
    chatUnread = 0;
    el.chatUnreadBadge.classList.add('hidden');
    scheduleChatKeyboardLayout();
  }

  function closeChatPanel() {
    endChatKeyboardState({ blur: true });
    el.chatPanel.classList.add('hidden');
    const stillFocused = document.activeElement === el.chatInput
      || !!(document.activeElement && el.chatForm && el.chatForm.contains(document.activeElement));
    if (!stillFocused) endChatKeyboardState();
  }

  el.btnMic.addEventListener('click', toggleMicrophone);
  el.roundMic.addEventListener('click', toggleMicrophone);
  el.roundMute.addEventListener('click', toggleVoicePlayback);
  if (el.btnVoiceAudioToggle) el.btnVoiceAudioToggle.addEventListener('click', toggleVoicePlayback);
  if (el.btnSpeaker) el.btnSpeaker.addEventListener('click', toggleVoicePlayback);
  if (el.btnVoiceResume) el.btnVoiceResume.addEventListener('click', () => resumeVoicePlayback('button'));
  el.btnChatToggle.addEventListener('click', () => {
    if (isChatPanelOpen()) closeChatPanel();
    else openChatPanel();
  });
  el.btnCloseChat.addEventListener('click', closeChatPanel);
  if (el.btnBgmToggle) {
    el.btnBgmToggle.addEventListener('click', () => {
      if (AudioAPI) AudioAPI.unlock();
      profile.bgmEnabled = !profile.bgmEnabled;
      saveProfileToStorage();
      if (AudioAPI) AudioAPI.setBgmEnabled(profile.bgmEnabled);
      syncBgmButton();
      showToast(profile.bgmEnabled ? '已开启背景音乐' : '已关闭背景音乐');
    });
  }
  el.tabEmote.addEventListener('click', () => switchChatTab('emote'));
  el.tabQuick.addEventListener('click', () => switchChatTab('quick'));
  el.tabChat.addEventListener('click', () => switchChatTab('chat'));

  // 语音自动播放恢复、网络切换与退出清理
  function maybeResumeVoiceOnGesture() {
    if (!onlineRoomId || appMode !== 'online' || !streamReady || !voicePlaybackOn()) return;
    if (voicePlayFailures.size > 0) {
      resumeVoicePlayback('gesture');
      return;
    }
    if (voiceAudioCtx && voiceAudioCtx.state === 'suspended') {
      try { voiceAudioCtx.resume().catch(() => {}); } catch (_) {}
    }
  }
  document.addEventListener('pointerdown', maybeResumeVoiceOnGesture, { passive: true, capture: true });
  document.addEventListener('keydown', maybeResumeVoiceOnGesture, { capture: true });
  window.addEventListener('online', () => {
    if (!onlineRoomId || appMode !== 'online') return;
    if (streamReady) publishMic();
    syncPeers();
    syncAllRemoteAudio('online');
    flushAllPendingOutgoingIce();
    if (voicePlayFailures.size) resumeVoicePlayback('online');
  });
  window.addEventListener('offline', () => {
    if (onlineRoomId && appMode === 'online') showToast('网络已断开，等待恢复', 2200);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!onlineRoomId || appMode !== 'online' || !streamReady) return;
    syncPeers();
    syncAllRemoteAudio('visibility');
    flushAllPendingOutgoingIce();
    if (voicePlayFailures.size) resumeVoicePlayback('visibility');
    if (voiceAudioCtx && voiceAudioCtx.state === 'suspended') {
      try { voiceAudioCtx.resume().catch(() => {}); } catch (_) {}
    }
  });
  window.addEventListener('pagehide', () => {
    stopVoiceSession(false);
  });

  // 语音诊断弹窗
  if (el.btnVoiceDebug) {
    el.btnVoiceDebug.addEventListener('click', openVoiceDebugModal);
  }
  if (el.btnCloseVoiceDebug) {
    el.btnCloseVoiceDebug.addEventListener('click', closeVoiceDebugModal);
  }
  if (el.voiceDebugModal) {
    el.voiceDebugModal.addEventListener('click', e => {
      if (e.target === el.voiceDebugModal) closeVoiceDebugModal();
    });
  }
  if (el.btnRefreshVoiceDebug) {
    el.btnRefreshVoiceDebug.addEventListener('click', () => refreshVoiceDebugModal());
  }
  if (el.btnCopyVoiceDebug) {
    el.btnCopyVoiceDebug.addEventListener('click', async () => {
      const text = el.voiceDebugBody ? el.voiceDebugBody.textContent : '';
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
        else if (!document.execCommand('copy')) throw new Error('copy unavailable');
        showToast('诊断信息已复制');
      } catch (_) {
        showToast('复制失败，请手动选择文本');
      }
    });
  }
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (el.repJunMenu && !el.repJunMenu.classList.contains('hidden')) {
      toggleRepJunMenu(false);
    } else if (el.repRoundMenu && !el.repRoundMenu.classList.contains('hidden')) {
      toggleRepRoundMenu(false);
    } else if (el.wallOverlay && !el.wallOverlay.classList.contains('hidden')) {
      toggleWallOverlay(false);
    } else if (el.voiceDebugModal && !el.voiceDebugModal.classList.contains('hidden')) {
      closeVoiceDebugModal();
    }
  });

  // 聊天与昵称输入框：安卓竖屏点击时先尝试切换系统真横屏再唤起横屏键盘，并保留软键盘适配
  attachLandscapeBeforeFocus(el.profileNickInput);
  attachLandscapeBeforeFocus(el.chatInput);
  el.chatInput.addEventListener('pointerdown', () => {
    if (!chatBaseline) captureChatBaseline();
  }, { passive: true });
  el.chatInput.addEventListener('focus', prepareChatKeyboard);
  el.chatInput.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement === el.chatInput) return;
      const active = document.activeElement;
      if (active && el.chatForm && el.chatForm.contains(active)) {
        scheduleChatKeyboardLayout();
        return;
      }
      endChatKeyboardState();
    }, 0);
  });
  el.chatInput.addEventListener('compositionstart', () => {
    chatComposing = true;
  });
  el.chatInput.addEventListener('compositionend', () => {
    chatComposing = false;
    lastChatCompositionEndAt = Date.now();
  });
  el.chatInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    if (event.isComposing || chatComposing || event.keyCode === 229) return;
    event.preventDefault();
    submitChatInput();
  });

  // 点击头像：回放模式切换视角；对局模式他家弹出互动道具菜单
  [0, 1, 2, 3].forEach(rel => {
    el.seatBadges[rel].addEventListener('click', e => {
      e.stopPropagation();
      if (inReplayMode) {
        replayViewSeat = (replayViewSeat + rel) % 4;
        renderReplayStep(replayStepIdx);
        return;
      }
      if (rel !== 0) openPropMenu(rel);
    });
  });
  el.chatForm.addEventListener('submit', e => {
    e.preventDefault();
    submitChatInput();
  });

  el.btnCopyCode.addEventListener('click', () => {
    if (!onlineRoomId) return;
    navigator.clipboard?.writeText(onlineRoomId).then(
      () => showToast('房间号已复制'),
      () => showToast(`房间号：${onlineRoomId}`)
    );
  });
  el.btnCopyLink.addEventListener('click', () => {
    if (!onlineRoomId) return;
    const url = `${location.origin}${location.pathname}?room=${onlineRoomId}`;
    navigator.clipboard?.writeText(url).then(
      () => showToast('邀请链接已复制'),
      () => showToast(url, 3200)
    );
  });

  el.btnReadyRoom.addEventListener('click', async () => {
    if (!onlineRoomId || !onlineLastMeta || !streamReady) return;
    tryNativeLandscapeFromGesture();
    const mySeat = onlineLastMeta.seats.find(s => s && s.clientId === onlineClientId);
    const nextReady = !(mySeat && mySeat.ready);
    try {
      await apiPost('/api/room/ready', { roomId: onlineRoomId, clientId: onlineClientId, ready: nextReady });
    } catch (err) {
      showToast(err.message || '操作失败');
    }
  });

  el.btnStartRoom.addEventListener('click', async () => {
    if (!onlineRoomId || !streamReady || el.btnStartRoom.disabled) return;
    tryNativeLandscapeFromGesture();
    el.btnStartRoom.disabled = true;
    try { await apiPost('/api/room/start'); }
    catch (err) {
      if (onlineLastMeta?.status === 'WAITING') renderWaitingRoom(onlineLastMeta);
      showToast(err.message || '开局失败');
    }
  });
  el.btnLeaveRoom.addEventListener('click', leaveOnlineRoom);

  el.btnBackHall.addEventListener('click', () => {
    if (inReplayMode) {
      exitReplayMode();
      return;
    }
    if (el.replayView && !el.replayView.classList.contains('hidden')) {
      setActiveView('hall');
      return;
    }
    if (el.leaderboardView && !el.leaderboardView.classList.contains('hidden')) {
      setActiveView('hall');
      return;
    }
    if (appMode === 'online' && isMatchInProgress()) {
      sendAction({ type: 'auto', enabled: !onlineLastState.auto });
      return;
    }
    if (isMatchInProgress()) {
      showToast('对局进行中，无法中途退出（本局结算后可退出）', 2400);
      return;
    }
    if (appMode === 'online') {
      leaveOnlineRoom();
    } else {
      const snap = lastMatchSnapshot;
      clearLocalTimer();
      localGame = null;
      resetRoom();
      if (snap && snap.roundHistory && snap.roundHistory.length > 0) {
        openMatchSummaryModal(snap);
      }
      lastMatchSnapshot = null;
    }
  });

  window.addEventListener('popstate', () => {
    if (isMatchInProgress()) {
      try { history.pushState({ yihuangMatch: true }, ''); } catch (_) {}
      showToast('对局进行中，无法中途退出（本局结算后可退出）', 2200);
    } else {
      matchHistoryPushed = false;
    }
  });

  window.addEventListener('beforeunload', e => {
    if (isMatchInProgress()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  el.btnModalHall.addEventListener('click', () => el.btnBackHall.click());
  el.btnNextRound.addEventListener('click', () => {
    const ready = !onlineLastState?.nextRoundReady.includes(onlineSeat);
    sendAction({ type: 'next_round', ready });
  });

  el.btnRules.addEventListener('click', () => el.rulesModal.classList.remove('hidden'));
  el.btnCloseRules.addEventListener('click', () => el.rulesModal.classList.add('hidden'));
  if (el.btnCopySummary) {
    el.btnCopySummary.addEventListener('click', () => {
      const text = el.matchSummaryModal?.dataset.copyText || '';
      if (!text) return;
      navigator.clipboard?.writeText(text).then(
        () => showToast('终局战绩已复制'),
        () => showToast('复制失败，请手动查看')
      );
    });
  }
  if (el.btnCloseSummary) {
    el.btnCloseSummary.addEventListener('click', () => el.matchSummaryModal.classList.add('hidden'));
  }
  if (el.matchSummaryModal) {
    el.matchSummaryModal.addEventListener('click', e => {
      if (e.target === el.matchSummaryModal) el.matchSummaryModal.classList.add('hidden');
    });
  }
  el.rulesModal.addEventListener('click', e => {
    if (e.target === el.rulesModal) el.rulesModal.classList.add('hidden');
  });
  el.joinModal.addEventListener('click', e => {
    if (e.target === el.joinModal) el.joinModal.classList.add('hidden');
  });

  if (el.btnRotateLandscape) {
    el.btnRotateLandscape.addEventListener('click', () => enterLandscapeFullscreen());
  }
  el.btnDismissRotate.addEventListener('click', () => el.rotateHint.classList.add('hidden'));

  // 听牌圆形感叹号按钮：悬停即时显示 / 点击固定或收起
  el.btnTenpaiInfo.addEventListener('pointerenter', () => {
    if (!currentTenpaiWaits.length || !latestTableState) return;
    tenpaiHovering = true;
    renderWaitBarContent(latestTableState, currentTenpaiWaits);
  });
  el.btnTenpaiInfo.addEventListener('pointerleave', () => {
    tenpaiHovering = false;
    if (!tenpaiPinned) el.waitBar.classList.add('hidden');
  });
  el.btnTenpaiInfo.addEventListener('click', e => {
    e.stopPropagation();
    if (!currentTenpaiWaits.length || !latestTableState) return;
    tenpaiPinned = !tenpaiPinned;
    el.btnTenpaiInfo.classList.toggle('pinned', tenpaiPinned);
    if (tenpaiPinned) {
      renderWaitBarContent(latestTableState, currentTenpaiWaits);
    } else {
      el.waitBar.classList.add('hidden');
    }
  });
  el.mahjongTable.addEventListener('click', e => {
    if (!el.propMenu.classList.contains('hidden') && !el.propMenu.contains(e.target)) {
      closePropMenu();
    }
    if (tenpaiPinned && !el.btnTenpaiInfo.contains(e.target) && !el.waitBar.contains(e.target)) {
      tenpaiPinned = false;
      el.btnTenpaiInfo.classList.remove('pinned');
      el.waitBar.classList.add('hidden');
    }
    if (el.repRoundMenu && !el.repRoundMenu.classList.contains('hidden')
      && (!el.repRoundPicker || !el.repRoundPicker.contains(e.target))) {
      toggleRepRoundMenu(false);
    }
    if (el.repJunMenu && !el.repJunMenu.classList.contains('hidden')
      && (!el.repJunPicker || !el.repJunPicker.contains(e.target))) {
      toggleRepJunMenu(false);
    }
    if (el.wallOverlay && !el.wallOverlay.classList.contains('hidden')
      && !el.wallOverlay.contains(e.target)
      && (!el.btnRepWall || !el.btnRepWall.contains(e.target))
      && (!el.replayBar || !el.replayBar.contains(e.target))
      && !e.target.closest('.seat-badge')) {
      toggleWallOverlay(false);
    }
  });

  el.btnFullscreen.addEventListener('click', async () => {
    if (!isFullscreen()) return enterLandscapeFullscreen();
    try {
      if (document.exitFullscreen) await document.exitFullscreen();
      else document.webkitExitFullscreen();
    } catch {
      showToast('请使用系统返回键退出全屏');
    }
  });

  /* ------------------------ 牌谱存储 / 牌局回放 / 雀魂式牌山校验 ------------------------ */

  function copyPlainText(text, okMsg = '已复制') {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(okMsg)).catch(() => showToast('复制失败，请手动选中复制'));
      return;
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(okMsg);
    } catch (_) {
      showToast('复制失败，请手动选中复制');
    }
  }

  function normalizeToMatch(obj) {
    if (!obj || typeof obj !== 'object') return null;
    if (Array.isArray(obj.rounds) && obj.rounds.length > 0) {
      const rounds = obj.rounds.filter(r => r && Array.isArray(r.steps) && r.steps.length > 0);
      if (!rounds.length) return null;
      const last = rounds[rounds.length - 1];
      return {
        version: 'yihuang-match-replay-v2',
        id: obj.id || last.matchId || `match_${Date.now()}_${Math.floor(Math.random() * 1e5)}`,
        timestamp: obj.timestamp || last.timestamp || Date.now(),
        names: Array.isArray(obj.names) ? obj.names.slice() : (Array.isArray(last.names) ? last.names.slice() : ['东家', '南家', '西家', '北家']),
        rounds
      };
    }
    if (Array.isArray(obj.steps) && obj.steps.length > 0) {
      const rec = Object.assign({}, obj);
      if (!rec.id) rec.id = `imp_${Date.now()}_${Math.floor(Math.random() * 1e5)}`;
      const mid = rec.matchId || rec.id;
      rec.matchId = mid;
      return {
        version: 'yihuang-match-replay-v2',
        id: mid,
        timestamp: rec.timestamp || Date.now(),
        names: Array.isArray(rec.names) ? rec.names.slice() : ['东家', '南家', '西家', '北家'],
        rounds: [rec]
      };
    }
    return null;
  }

  function saveMatchesToStorage(list) {
    const trimmed = list.slice(0, MAX_MATCH_REPLAYS);
    try {
      localStorage.setItem(MATCH_REPLAY_STORAGE_KEY, JSON.stringify(trimmed));
    } catch (_) {
      try {
        localStorage.setItem(MATCH_REPLAY_STORAGE_KEY, JSON.stringify(trimmed.slice(0, 5)));
      } catch (__) {}
    }
  }

  function loadMatchesFromStorage() {
    try {
      const raw = localStorage.getItem(MATCH_REPLAY_STORAGE_KEY);
      let list = raw ? JSON.parse(raw) : null;
      if (!Array.isArray(list)) list = [];
      // 自动迁移旧版单局存储 yihuang_replays_v1
      const legacyRaw = localStorage.getItem(LEGACY_REPLAY_STORAGE_KEY);
      if (legacyRaw) {
        const legacyArr = JSON.parse(legacyRaw);
        if (Array.isArray(legacyArr) && legacyArr.length > 0) {
          const map = new Map();
          for (const m of list) if (m && m.id) map.set(m.id, m);
          for (const rec of legacyArr) {
            if (!rec || !Array.isArray(rec.steps)) continue;
            const mid = rec.matchId || rec.id;
            if (!mid) continue;
            if (!map.has(mid)) {
              const nm = normalizeToMatch(rec);
              if (nm) { map.set(mid, nm); list.push(nm); }
            } else {
              const existing = map.get(mid);
              if (!existing.rounds.some(x => x.id === rec.id)) {
                existing.rounds.push(rec);
              }
            }
          }
          saveMatchesToStorage(list);
        }
        try { localStorage.removeItem(LEGACY_REPLAY_STORAGE_KEY); } catch (_) {}
      }
      return list.filter(m => m && Array.isArray(m.rounds) && m.rounds.length > 0);
    } catch (_) {
      return [];
    }
  }

  function saveRoundToMatchStorage(rec) {
    if (!rec || !rec.id || !Array.isArray(rec.steps)) return;
    const mid = rec.matchId || rec.id;
    const list = loadMatchesFromStorage();
    let match = list.find(m => m.id === mid);
    if (!match) {
      match = {
        version: 'yihuang-match-replay-v2',
        id: mid,
        timestamp: rec.timestamp || Date.now(),
        names: Array.isArray(rec.names) ? rec.names.slice() : ['东家', '南家', '西家', '北家'],
        rounds: [rec]
      };
      list.unshift(match);
    } else {
      const idx = match.rounds.findIndex(r => r && r.id === rec.id);
      if (idx >= 0) match.rounds[idx] = rec;
      else match.rounds.push(rec);
      match.rounds.sort((a, b) => (a.roundNumber ?? a.timestamp ?? 0) - (b.roundNumber ?? b.timestamp ?? 0));
      match.timestamp = rec.timestamp || Date.now();
      if (Array.isArray(rec.names)) match.names = rec.names.slice();
      const mIdx = list.indexOf(match);
      if (mIdx > 0) {
        list.splice(mIdx, 1);
        list.unshift(match);
      }
    }
    saveMatchesToStorage(list);
  }

  function saveMatchToStorage(matchObj) {
    const normalized = normalizeToMatch(matchObj);
    if (!normalized) return false;
    const list = loadMatchesFromStorage().filter(m => m.id !== normalized.id);
    list.unshift(normalized);
    saveMatchesToStorage(list);
    return true;
  }

  function buildWallTileEl(uid, stateClass) {
    const id = Math.floor(uid / 4);
    const chip = document.createElement('div');
    chip.className = `wall-ms-tile ${stateClass}`;
    const img = document.createElement('img');
    img.src = tileSvgSrc(id);
    img.alt = YH.tileName(id);
    img.decoding = 'async';
    chip.appendChild(img);
    return chip;
  }

  function appendWallRows(container, items) {
    for (let r = 0; r < items.length; r += 12) {
      const row = document.createElement('div');
      row.className = 'wall-ms-row';
      for (let g = 0; g < 3; g++) {
        const start = r + g * 4;
        if (start >= items.length) break;
        const group = document.createElement('div');
        group.className = 'wall-ms-group';
        const end = Math.min(start + 4, r + 12, items.length);
        for (let k = start; k < end; k++) {
          group.appendChild(buildWallTileEl(items[k].uid, items[k].cls));
        }
        row.appendChild(group);
      }
      container.appendChild(row);
    }
  }

  function renderWallOverlay(record, stepCtx) {
    if (!el.wallOverlay || !el.wallDealGrid || !el.wallLiveGrid) return;
    el.wallDealGrid.innerHTML = '';
    el.wallLiveGrid.innerHTML = '';
    const fair = record && (record.fair || record);
    const wall = fair && Array.isArray(fair.wall) ? fair.wall : null;
    if (!wall || wall.length !== 136) {
      el.wallDealGrid.textContent = '暂无完整牌山数据';
      if (el.wvWallCodeVal) el.wvWallCodeVal.textContent = '';
      if (el.wvSaltVal) el.wvSaltVal.textContent = '';
      return;
    }

    const dealerSeat = Number.isInteger(fair.dealerSeat) ? fair.dealerSeat : (record.dealerSeat || 0);
    const events = Array.isArray(fair.events) ? fair.events : [];

    // 1. 起手配牌 0..51（按每家 4 张一组视觉排布，12 张一排，当前视角淡黄色、他家灰色）
    const dealItems = [];
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) {
        const seat = (dealerSeat + i) % 4;
        const cls = seat === replayViewSeat ? 'is-self' : 'is-drawn';
        for (let k = 0; k < 4; k++) {
          dealItems.push({ uid: wall[i * 13 + round * 4 + k], cls });
        }
      }
    }
    for (let i = 0; i < 4; i++) {
      const seat = (dealerSeat + i) % 4;
      const cls = seat === replayViewSeat ? 'is-self' : 'is-drawn';
      dealItems.push({ uid: wall[i * 13 + 12], cls });
    }
    appendWallRows(el.wallDealGrid, dealItems);

    // 2. 摸牌牌山 52..135（12 张一排，独立 4 张分组容器避免第 4 张被压缩；未摸纯白、他家已摸灰、自己已摸淡黄）
    const drawInfo = new Map();
    let head = 52;
    let tail = 135;
    for (const ev of events) {
      if (ev.type === 'draw') {
        const idx = ev.fromRinshan ? tail-- : head++;
        drawInfo.set(idx, { seat: ev.seat, fromRinshan: !!ev.fromRinshan });
      }
    }
    const curHead = stepCtx && Number.isInteger(stepCtx.wallPtrHead) ? stepCtx.wallPtrHead : head;
    const curTail = stepCtx && Number.isInteger(stepCtx.wallPtrTail) ? stepCtx.wallPtrTail : tail;

    const liveItems = [];
    for (let idx = 52; idx < 136; idx++) {
      const info = drawInfo.get(idx);
      const drawnAtStep = idx < curHead || idx > curTail;
      const cls = drawnAtStep
        ? (info && info.seat === replayViewSeat ? 'is-self' : 'is-drawn')
        : 'is-remain';
      liveItems.push({ uid: wall[idx], cls });
    }
    appendWallRows(el.wallLiveGrid, liveItems);

    // 3. 极简两栏校验码（牌山代码 / 盐字符串）
    if (el.wvWallCodeVal) {
      el.wvWallCodeVal.textContent = fair.wallCode || (FairAPI ? FairAPI.wallToMpsz(wall) : '');
    }
    if (el.wvSaltVal) {
      el.wvSaltVal.textContent = fair.salt || '';
    }
  }

  function toggleWallOverlay(forceState) {
    if (!el.wallOverlay) return;
    const willOpen = typeof forceState === 'boolean'
      ? forceState
      : el.wallOverlay.classList.contains('hidden');
    if (willOpen) {
      if (!replayRecord) return;
      renderWallOverlay(replayRecord, replayRecord.steps[replayStepIdx] || null);
      el.wallOverlay.classList.remove('hidden');
    } else {
      el.wallOverlay.classList.add('hidden');
    }
    if (el.btnRepWall) el.btnRepWall.setAttribute('aria-pressed', String(willOpen));
  }

  function exportReplayJson(record) {
    if (!record) return;
    try {
      const json = JSON.stringify(record, null, 2);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `yihuang-replay-${(record.id || Date.now())}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('已导出牌谱 JSON');
    } catch (_) {
      showToast('导出失败');
    }
  }

  function renderReplayList() {
    const container = el.replayListContainer;
    if (!container) return;
    const list = loadMatchesFromStorage();
    container.innerHTML = '';
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty';
      empty.textContent = '暂无本地牌谱，打完一局或导入 JSON 即可回放与校验。';
      container.appendChild(empty);
      return;
    }

    list.forEach(match => {
      const rounds = Array.isArray(match.rounds) ? match.rounds : [];
      const lastRound = rounds[rounds.length - 1] || null;
      const names = Array.isArray(match.names) ? match.names : (lastRound && lastRound.names ? lastRound.names : ['东家', '南家', '西家', '北家']);
      const card = document.createElement('div');
      card.className = 'match-card';

      const head = document.createElement('div');
      head.className = 'match-card-head';

      const info = document.createElement('div');
      info.className = 'replay-item-info';
      const title = document.createElement('div');
      title.className = 'replay-item-title';
      title.textContent = `${names.join(' / ')} · 共 ${rounds.length} 局`;
      const meta = document.createElement('div');
      meta.className = 'replay-item-meta';
      const tStr = match.timestamp ? new Date(match.timestamp).toLocaleString() : '';
      const scoreSummary = (lastRound && Array.isArray(lastRound.finalScores))
        ? lastRound.finalScores.map((sc, i) => `${names[i] || `P${i + 1}`} ${sc > 0 ? '+' + sc : sc}`).join(' / ')
        : '';
      meta.textContent = `${tStr}${scoreSummary ? ` · 终局 ${scoreSummary}` : ''}`;
      info.appendChild(title);
      info.appendChild(meta);

      const isExpanded = expandedMatchIds.has(match.id);
      const acts = document.createElement('div');
      acts.className = 'replay-item-actions';

      const bPlayAll = document.createElement('button');
      bPlayAll.type = 'button'; bPlayAll.className = 'rep-chip rep-chip-accent'; bPlayAll.textContent = '查看回放';
      bPlayAll.addEventListener('click', () => enterReplayMode(match, 0, { view: 'replay' }));

      const bToggle = document.createElement('button');
      bToggle.type = 'button'; bToggle.className = 'rep-chip'; bToggle.textContent = `小局 (${rounds.length}) ${isExpanded ? '▴' : '▾'}`;
      bToggle.addEventListener('click', () => {
        if (expandedMatchIds.has(match.id)) expandedMatchIds.delete(match.id);
        else expandedMatchIds.add(match.id);
        renderReplayList();
      });

      const bExp = document.createElement('button');
      bExp.type = 'button'; bExp.className = 'rep-chip'; bExp.textContent = '导出';
      bExp.addEventListener('click', () => exportReplayJson(match));

      const bDel = document.createElement('button');
      bDel.type = 'button'; bDel.className = 'rep-chip rep-chip-exit'; bDel.textContent = '删除';
      bDel.addEventListener('click', () => {
        const next = loadMatchesFromStorage().filter(x => x && x.id !== match.id);
        saveMatchesToStorage(next);
        expandedMatchIds.delete(match.id);
        renderReplayList();
      });

      acts.appendChild(bPlayAll);
      acts.appendChild(bToggle);
      acts.appendChild(bExp);
      acts.appendChild(bDel);
      head.appendChild(info);
      head.appendChild(acts);
      card.appendChild(head);

      if (isExpanded) {
        const rList = document.createElement('div');
        rList.className = 'match-rounds-list';
        rounds.forEach((rec, rIdx) => {
          const row = document.createElement('div');
          row.className = 'match-round-row';
          const rInfo = document.createElement('div');
          rInfo.className = 'match-round-info';
          const cShort = rec.fair && rec.fair.commitment ? ` · 校验 ${rec.fair.commitment.slice(0, 8)}…` : '';
          rInfo.textContent = `${rec.roundLabel || `第 ${rIdx + 1} 局`} · ${rec.summary || ''}${cShort}`;
          const rActs = document.createElement('div');
          rActs.className = 'replay-item-actions';
          const rbPlay = document.createElement('button');
          rbPlay.type = 'button'; rbPlay.className = 'rep-chip rep-chip-accent'; rbPlay.textContent = '回放';
          rbPlay.addEventListener('click', () => enterReplayMode(match, rIdx, { view: 'replay' }));
          rActs.appendChild(rbPlay);
          row.appendChild(rInfo);
          row.appendChild(rActs);
          rList.appendChild(row);
        });
        card.appendChild(rList);
      }

      container.appendChild(card);
    });
  }

  function openReplayPage() {
    renderReplayList();
    setActiveView('replay');
  }

  function fetchOnlineRoundReplay(replayId) {
    if (!replayId || !onlineRoomId || !sessionId || fetchingReplayIds.has(replayId) || replayId === lastSavedReplayId) return;
    fetchingReplayIds.add(replayId);
    const qs = new URLSearchParams({ roomId: onlineRoomId, clientId: onlineClientId, sessionId });
    fetch(apiUrl(`/api/room/replay?${qs.toString()}`), { cache: 'default' })
      .then(r => (r.ok ? r.json() : null))
      .then(rec => {
        if (rec && rec.id && rec.id !== lastSavedReplayId) {
          lastSavedReplayId = rec.id;
          saveRoundToMatchStorage(rec);
        }
      })
      .catch(() => {})
      .finally(() => { fetchingReplayIds.delete(replayId); });
  }

  function reportLocalMatchLeaderboard(rawState) {
    try {
      if (!localGame || !rawState || !Array.isArray(rawState.players) || !rawState.players[0]) return;
      const rounds = Array.isArray(rawState.roundHistory) ? rawState.roundHistory.length : 1;
      if (rounds < 1) return;
      fetch(apiUrl('/api/leaderboard/record'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          matchId: localGame.matchId,
          clientId: onlineClientId,
          name: profile.nickname,
          avatar: profile.avatar,
          score: Number(rawState.players[0].score) || 0,
          rounds
        })
      }).catch(() => {});
    } catch (_) {}
  }

  function renderLeaderboardRows(data) {
    const container = el.leaderboardList;
    if (!container) return;
    container.innerHTML = '';
    const players = data && Array.isArray(data.players) ? data.players : [];
    if (!players.length) {
      const empty = document.createElement('div');
      empty.className = 'lb-empty';
      empty.textContent = '暂无真人对局记录，完成一局即可上榜。';
      container.appendChild(empty);
      return;
    }
    for (const p of players) {
      const isMe = p.clientId === onlineClientId;
      const row = document.createElement('div');
      row.className = 'lb-row' + (isMe ? ' is-me' : '');

      const rankCol = document.createElement('div');
      rankCol.className = 'lb-col-rank';
      const badge = document.createElement('span');
      badge.className = 'lb-rank-badge' + (p.rank <= 3 ? ` is-top-${p.rank}` : '');
      badge.textContent = String(p.rank);
      rankCol.appendChild(badge);

      const playerCol = document.createElement('div');
      playerCol.className = 'lb-col-player';
      const av = document.createElement('img');
      av.className = 'lb-avatar';
      av.src = resolveAvatarUrl(p.avatar);
      av.alt = '';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'lb-name';
      nameSpan.textContent = p.name || '雀士';
      playerCol.appendChild(av);
      playerCol.appendChild(nameSpan);
      if (isMe) {
        const meTag = document.createElement('span');
        meTag.className = 'lb-me-tag';
        meTag.textContent = '我';
        playerCol.appendChild(meTag);
      }

      const scoreCol = document.createElement('span');
      const sc = Number(p.totalScore) || 0;
      scoreCol.className = 'lb-col-score ' + (sc > 0 ? 'is-pos' : (sc < 0 ? 'is-neg' : 'is-zero'));
      scoreCol.textContent = sc > 0 ? `+${sc}` : String(sc);

      const rateCol = document.createElement('span');
      rateCol.className = 'lb-col-rate';
      const ratePct = (Number(p.winRate) || 0) * 100;
      rateCol.textContent = `${ratePct.toFixed(1)}%`;

      const matchCol = document.createElement('span');
      matchCol.className = 'lb-col-matches';
      matchCol.textContent = `${p.winMatches || 0}/${p.totalMatches || 0}`;

      row.appendChild(rankCol);
      row.appendChild(playerCol);
      row.appendChild(scoreCol);
      row.appendChild(rateCol);
      row.appendChild(matchCol);
      container.appendChild(row);
    }
  }

  async function loadAndRenderLeaderboard() {
    if (!el.leaderboardList) return;
    el.leaderboardList.innerHTML = '<div class="lb-empty">正在加载积分榜…</div>';
    try {
      const res = await fetch(apiUrl('/api/leaderboard'), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      renderLeaderboardRows(data);
    } catch (_) {
      el.leaderboardList.innerHTML = '<div class="lb-empty">暂无法连接服务器，请稍后点击刷新重试。</div>';
    }
  }

  function openLeaderboardPage() {
    setActiveView('leaderboard');
    loadAndRenderLeaderboard();
  }

  function importReplayJsonText(text) {
    try {
      const obj = JSON.parse(String(text || '').trim());
      if (!obj || typeof obj !== 'object') {
        showToast('JSON 格式不合法，缺少牌谱数据');
        return;
      }
      const match = normalizeToMatch(obj);
      if (match) {
        saveMatchToStorage(match);
        expandedMatchIds.add(match.id);
        renderReplayList();
        showToast(`已导入场次（共 ${match.rounds.length} 局）`);
      } else {
        showToast('JSON 格式不合法，缺少牌谱数据');
      }
    } catch (_) {
      showToast('JSON 解析失败，请检查内容');
    }
  }

  function syncPlayButton() {
    const btn = el.btnRepPlay;
    if (!btn) return;
    btn.title = replayPlaying ? '暂停' : '播放';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', String(replayPlaying));
  }

  function stopReplayPlayback() {
    replayPlaying = false;
    if (replayTimer) {
      clearInterval(replayTimer);
      replayTimer = null;
    }
    syncPlayButton();
  }

  function getStepJun(step) {
    if (!step) return 0;
    if (Number.isInteger(step.jun)) return step.jun;
    if (Number.isInteger(step.totalDiscards)) return Math.floor(step.totalDiscards / 4);
    const totalD = (step.players || []).reduce((acc, p) => acc + ((p.d && p.d.length) || 0), 0);
    return Math.floor(totalD / 4);
  }

  function computeReplaySeatWaits(players, seat) {
    const p = players[seat];
    if (!p || !Array.isArray(p.hand) || p.hand.length % 3 !== 1) return null;
    const waits = YH.getWaitingTiles(p.hand.map(t => t.id), p.melds || []);
    if (!waits || !waits.length) return null;

    const seen = new Int8Array(34);
    for (const t of p.hand) seen[t.id]++;
    for (const m of (p.melds || [])) {
      if (!m.open) {
        for (const mt of (m.tiles || [])) seen[mt.id]++;
      }
    }
    for (const op of players) {
      for (const m of (op.melds || [])) {
        if (m.open) {
          for (const mt of (m.tiles || [])) seen[mt.id]++;
        }
      }
      for (const d of (op.discards || [])) {
        if (!d.called) seen[d.tile.id]++;
      }
    }

    let totalRemain = 0;
    const items = waits.map(wid => {
      const rem = Math.max(0, 4 - seen[wid]);
      totalRemain += rem;
      return { wid, rem };
    });
    return { waits, items, totalRemain };
  }

  function renderReplayTenpaiBoxes(fakeState) {
    const players = fakeState.players || [];
    const viewerSeat = fakeState.viewerSeat;
    for (let rel = 0; rel < 4; rel++) {
      const box = el.seatBadgeTenpais[rel];
      if (!box) continue;
      if (!replayTenpaiOn || fakeState.phase === 'ROUND_END') {
        box.classList.add('hidden');
        box.innerHTML = '';
        continue;
      }
      const abs = (viewerSeat + rel) % 4;
      const info = computeReplaySeatWaits(players, abs);
      if (!info) {
        box.classList.add('hidden');
        box.innerHTML = '';
        continue;
      }
      box.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'badge-tenpai-head';
      head.textContent = `听 · 共${info.totalRemain}枚`;
      const row = document.createElement('div');
      row.className = 'badge-tenpai-tiles';
      for (const { wid, rem } of info.items) {
        const chip = document.createElement('div');
        chip.className = 'badge-tenpai-tile' + (rem === 0 ? ' is-empty' : '');
        chip.title = `${YH.tileName(wid)} 余${rem}枚`;
        const img = document.createElement('img');
        img.src = tileSvgSrc(wid);
        img.alt = YH.tileName(wid);
        chip.appendChild(img);
        row.appendChild(chip);
      }
      box.appendChild(head);
      box.appendChild(row);
      box.classList.remove('hidden');
    }
  }

  function computeAllTenpaiWaitIds(players) {
    const waitsSet = new Set();
    if (!Array.isArray(players)) return waitsSet;
    for (let s = 0; s < 4; s++) {
      const p = players[s];
      if (!p || !Array.isArray(p.hand) || p.hand.length % 3 !== 1) continue;
      const waits = YH.getWaitingTiles(p.hand.map(t => t.id), p.melds || []);
      for (const wid of waits) waitsSet.add(wid);
    }
    return waitsSet;
  }

  function applyReplayRonDangerTint(ronTileIds) {
    if (!el.mahjongTable) return;
    el.mahjongTable.querySelectorAll('.is-ron-danger').forEach(node => node.classList.remove('is-ron-danger'));
    if (!ronTileIds || ronTileIds.size === 0) return;
    el.mahjongTable
      .querySelectorAll('.hand-tile[data-tile-id], .opp-open-tile[data-tile-id], .rv-tile[data-tile-id], .meld-tile[data-tile-id]')
      .forEach(node => {
        const tid = Number(node.dataset.tileId);
        if (ronTileIds.has(tid)) node.classList.add('is-ron-danger');
      });
  }

  function isViewTurnStep(step, seat) {
    return !!step && step.seat === seat && (step.kind === 'draw' || step.kind === 'pon');
  }

  function findAdjacentViewTurn(steps, curIdx, seat, delta) {
    if (!Array.isArray(steps) || !steps.length) return -1;
    if (delta > 0) {
      for (let i = curIdx + 1; i < steps.length; i++) {
        if (isViewTurnStep(steps[i], seat)) return i;
      }
      // 当前视角没有下一巡时，仍可前进到本局最后一帧。
      return curIdx < steps.length - 1 ? steps.length - 1 : -1;
    }
    for (let i = curIdx - 1; i >= 0; i--) {
      if (isViewTurnStep(steps[i], seat)) return i;
    }
    return -1;
  }

  function isReplayUnitStep(step, idx, maxIdx) {
    if (!step) return false;
    if (idx === 0 || idx === maxIdx) return true;
    return step.kind === 'draw' || step.kind === 'discard' || step.kind === 'pon' || step.kind === 'kan';
  }

  function findAdjacentUnitStep(steps, curIdx, delta) {
    if (!Array.isArray(steps) || !steps.length) return -1;
    const maxIdx = steps.length - 1;
    if (delta > 0) {
      for (let i = curIdx + 1; i <= maxIdx; i++) {
        if (isReplayUnitStep(steps[i], i, maxIdx)) return i;
      }
      return -1;
    }
    for (let i = curIdx - 1; i >= 0; i--) {
      if (isReplayUnitStep(steps[i], i, maxIdx)) return i;
    }
    return -1;
  }

  function renderOpenOpponentHand(container, handTiles, relSeat, afterPon) {
    lastOppHandSigs[relSeat] = null;
    prevOppHandCounts[relSeat] = null;
    container.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = relSeat === 2 ? 'opp-open-top' : (relSeat === 1 ? 'opp-open-right' : 'opp-open-left');
    const tiles = Array.isArray(handTiles) ? handTiles : [];
    tiles.forEach((t, idx) => {
      const div = document.createElement('div');
      div.className = 'opp-open-tile' + (relSeat === 1 || relSeat === 3 ? ' is-side' : '');
      div.dataset.tileId = String(t.id);
      if (!afterPon && tiles.length % 3 === 2 && idx === tiles.length - 1) div.classList.add('opp-open-draw-gap');
      const img = document.createElement('img');
      img.src = tileSvgSrc(t.id);
      img.alt = YH.tileName(t.id);
      div.appendChild(img);
      wrap.appendChild(div);
    });
    container.appendChild(wrap);
  }

  function uidToObj(uid) {
    return { uid, id: Math.floor(uid / 4), aka: false };
  }

  function fmtRoundDelta(v) {
    const n = Number(v) || 0;
    return n > 0 ? `+${n}` : String(n);
  }

  function buildRoundMenuRows(rec) {
    const names = Array.isArray(rec.names) ? rec.names : ['东家', '南家', '西家', '北家'];
    const res = rec.result || {};
    const deltas = Array.isArray(rec.deltas)
      ? rec.deltas
      : (Array.isArray(res.deltas) ? res.deltas : [0, 0, 0, 0]);
    const rows = [];

    if (res.type === 'exhaustive_draw' || !res.type) {
      const order = [0, 1, 2, 3].map(seat => ({ seat, delta: Number(deltas[seat]) || 0 }))
        .sort((a, b) => b.delta - a.delta || a.seat - b.seat);
      order.forEach((item, i) => {
        rows.push({
          tag: i === 0 ? '荒牌流局' : '',
          tagCls: 'is-draw',
          name: names[item.seat] || `玩家${item.seat + 1}`,
          delta: item.delta,
          divider: false
        });
      });
      return rows;
    }

    const winners = Array.isArray(res.winners) ? res.winners : [];
    const winnerSeats = new Set(winners.map(w => w.seat));
    const winnerItems = winners.map(w => ({ seat: w.seat, delta: Number(deltas[w.seat]) || 0 }))
      .sort((a, b) => b.delta - a.delta || a.seat - b.seat);

    if (res.isTsumo) {
      winnerItems.forEach((item, i) => {
        rows.push({
          tag: i === 0 ? '自摸' : '',
          tagCls: 'is-tsumo',
          name: names[item.seat] || `玩家${item.seat + 1}`,
          delta: item.delta,
          divider: false
        });
      });
      // 若有杠分/前烧等导致其他三家变动不一致，则将有变动的其他家按从高到低一并列出（不加标签）
      const others = [0, 1, 2, 3].filter(s => !winnerSeats.has(s))
        .map(seat => ({ seat, delta: Number(deltas[seat]) || 0 }));
      const allSameLoser = others.length === 3 && others.every(o => o.delta === others[0].delta);
      if (!allSameLoser) {
        const changed = others.filter(o => o.delta !== 0).sort((a, b) => b.delta - a.delta || a.seat - b.seat);
        changed.forEach((item, i) => {
          rows.push({
            tag: '',
            tagCls: '',
            name: names[item.seat] || `玩家${item.seat + 1}`,
            delta: item.delta,
            divider: i === 0
          });
        });
      }
      return rows;
    }

    // 荣胡 / 抢杠：若仅有胡牌者与放铳者变动，按「胡牌 / 分割线 / 放铳」；若另有杠分/前烧变动，则所有变动家按分从高到低排（仅标注胡牌/放铳）
    const loserSeat = Number.isInteger(res.loserSeat) ? res.loserSeat : -1;
    const extraChanged = [0, 1, 2, 3]
      .filter(s => !winnerSeats.has(s) && s !== loserSeat)
      .map(seat => ({ seat, delta: Number(deltas[seat]) || 0 }))
      .filter(x => x.delta !== 0);

    if (extraChanged.length === 0) {
      winnerItems.forEach((item, i) => {
        rows.push({
          tag: i === 0 ? '胡牌' : '',
          tagCls: 'is-win',
          name: names[item.seat] || `玩家${item.seat + 1}`,
          delta: item.delta,
          divider: false
        });
      });
      if (loserSeat >= 0 && !winnerSeats.has(loserSeat)) {
        rows.push({
          tag: '放铳',
          tagCls: 'is-deal',
          name: names[loserSeat] || `玩家${loserSeat + 1}`,
          delta: Number(deltas[loserSeat]) || 0,
          divider: winnerItems.length > 0
        });
      }
      return rows;
    }

    const allChanged = [0, 1, 2, 3]
      .map(seat => ({ seat, delta: Number(deltas[seat]) || 0 }))
      .filter(x => winnerSeats.has(x.seat) || x.seat === loserSeat || x.delta !== 0)
      .sort((a, b) => b.delta - a.delta || a.seat - b.seat);
    let winTagged = false;
    allChanged.forEach(item => {
      let tag = '';
      let tagCls = '';
      if (winnerSeats.has(item.seat)) {
        if (!winTagged) { tag = '胡牌'; tagCls = 'is-win'; winTagged = true; }
      } else if (item.seat === loserSeat) {
        tag = '放铳';
        tagCls = 'is-deal';
      }
      rows.push({
        tag,
        tagCls,
        name: names[item.seat] || `玩家${item.seat + 1}`,
        delta: item.delta,
        divider: false
      });
    });
    return rows;
  }

  function renderRepRoundMenu() {
    if (!el.repRoundMenu || !replayMatch) return;
    el.repRoundMenu.innerHTML = '';
    replayMatch.rounds.forEach((r, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rep-round-item' + (i === replayRoundIdx ? ' is-active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(i === replayRoundIdx));

      const head = document.createElement('div');
      head.className = 'rep-round-item-head';
      head.textContent = r.roundLabel || `第 ${i + 1} 局`;
      btn.appendChild(head);

      const body = document.createElement('div');
      body.className = 'rep-round-item-body';
      for (const row of buildRoundMenuRows(r)) {
        const line = document.createElement('div');
        line.className = 'rep-round-row' + (row.divider ? ' has-divider' : '');
        const tag = document.createElement('span');
        tag.className = 'rep-round-tag ' + (row.tagCls || '');
        tag.textContent = row.tag;
        const name = document.createElement('span');
        name.className = 'rep-round-player';
        name.textContent = row.name;
        const delta = document.createElement('span');
        delta.className = 'rep-round-delta ' + (row.delta > 0 ? 'is-pos' : (row.delta < 0 ? 'is-neg' : ''));
        delta.textContent = fmtRoundDelta(row.delta);
        line.appendChild(tag);
        line.appendChild(name);
        line.appendChild(delta);
        body.appendChild(line);
      }
      btn.appendChild(body);
      btn.addEventListener('click', () => {
        toggleRepRoundMenu(false);
        selectReplayRound(i);
      });
      el.repRoundMenu.appendChild(btn);
    });
  }

  function renderRepJunMenu() {
    if (!el.repJunMenu || !replayRecord || !Array.isArray(replayRecord.steps)) return;
    el.repJunMenu.innerHTML = '';
    const steps = replayRecord.steps;
    const diffSet = new Set();
    if (replayAdviceOn && replayModel && window.YihuangPolicy && replayMatch) {
      const review = reviewForSeat(replayMatch, replayViewSeat);
      for (const d of review.differences) {
        if (d.round === replayRoundIdx) diffSet.add(d.index);
      }
    }
    const items = [];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (isViewTurnStep(step, replayViewSeat) && step.currentSeat === replayViewSeat && step.phase !== 'ROUND_END') {
        items.push({ index: i, jun: getStepJun(step), hasDiff: diffSet.has(i) });
      }
    }
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'rep-jun-empty';
      empty.textContent = '本局暂无出牌阶段';
      el.repJunMenu.appendChild(empty);
      return;
    }
    let activeIdx = -1;
    for (const it of items) {
      if (it.index <= replayStepIdx) activeIdx = it.index;
    }
    for (const it of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rep-jun-item'
        + (it.index === activeIdx ? ' is-active' : '')
        + (it.hasDiff ? ' has-diff' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(it.index === activeIdx));
      btn.textContent = `${it.jun}巡`;
      if (it.hasDiff) {
        btn.title = `${it.jun}巡 · 与 AI 推荐不同`;
        const badge = document.createElement('span');
        badge.className = 'rep-jun-diff-icon';
        badge.setAttribute('aria-hidden', 'true');
        badge.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>';
        btn.appendChild(badge);
      }
      btn.addEventListener('click', () => {
        stopReplayPlayback();
        toggleRepJunMenu(false);
        renderReplayStep(it.index);
      });
      el.repJunMenu.appendChild(btn);
    }
  }

  function toggleRepJunMenu(forceOpen) {
    if (!el.repJunMenu || !el.btnRepJunSelect) return;
    const willOpen = typeof forceOpen === 'boolean'
      ? forceOpen
      : el.repJunMenu.classList.contains('hidden');
    if (willOpen) {
      toggleRepRoundMenu(false);
      renderRepJunMenu();
      el.repJunMenu.classList.remove('hidden');
      const active = el.repJunMenu.querySelector('.rep-jun-item.is-active');
      if (active) active.scrollIntoView({ block: 'nearest' });
    } else {
      el.repJunMenu.classList.add('hidden');
    }
    el.btnRepJunSelect.setAttribute('aria-expanded', String(willOpen));
  }

  function toggleRepRoundMenu(forceOpen) {
    if (!el.repRoundMenu || !el.btnRepRoundSelect) return;
    const willOpen = typeof forceOpen === 'boolean'
      ? forceOpen
      : el.repRoundMenu.classList.contains('hidden');
    if (willOpen) {
      toggleRepJunMenu(false);
      renderRepRoundMenu();
      el.repRoundMenu.classList.remove('hidden');
      const active = el.repRoundMenu.querySelector('.rep-round-item.is-active');
      if (active) active.scrollIntoView({ block: 'nearest' });
    } else {
      el.repRoundMenu.classList.add('hidden');
    }
    el.btnRepRoundSelect.setAttribute('aria-expanded', String(willOpen));
  }

  function syncReplayControlsUI() {
    if (el.btnRepOptOpenHands) {
      el.btnRepOptOpenHands.classList.toggle('is-on', replayOpenHands);
      el.btnRepOptOpenHands.setAttribute('aria-pressed', String(replayOpenHands));
    }
    if (el.btnRepOptRonHint) {
      el.btnRepOptRonHint.classList.toggle('is-on', replayRonHint);
      el.btnRepOptRonHint.setAttribute('aria-pressed', String(replayRonHint));
    }
    if (el.btnRepOptAnim) {
      el.btnRepOptAnim.classList.toggle('is-on', replayAnim);
      el.btnRepOptAnim.setAttribute('aria-pressed', String(replayAnim));
    }
    if (el.btnRepOptNames) {
      el.btnRepOptNames.classList.toggle('is-on', replayShowNames);
      el.btnRepOptNames.setAttribute('aria-pressed', String(replayShowNames));
    }
    if (el.mahjongTable) {
      el.mahjongTable.classList.toggle('hide-rep-names', inReplayMode && !replayShowNames);
    }
    if (el.btnRepToolbarToggle) {
      el.btnRepToolbarToggle.classList.toggle('is-on', replayToolbarOn);
      el.btnRepToolbarToggle.setAttribute('aria-pressed', String(replayToolbarOn));
      const st = el.btnRepToolbarToggle.querySelector('.rep-diamond-state');
      if (st) st.textContent = replayToolbarOn ? 'ON' : 'OFF';
    }
    if (el.replayBar) {
      el.replayBar.classList.toggle('hidden', !inReplayMode || !replayToolbarOn);
    }
    if (el.btnRepTenpaiToggle) {
      el.btnRepTenpaiToggle.classList.toggle('is-on', replayTenpaiOn);
      el.btnRepTenpaiToggle.setAttribute('aria-pressed', String(replayTenpaiOn));
      const st = el.btnRepTenpaiToggle.querySelector('.rep-diamond-state');
      if (st) st.textContent = replayTenpaiOn ? 'ON' : 'OFF';
    }
    if (el.repRoundLabel && replayMatch && replayMatch.rounds[replayRoundIdx]) {
      const r = replayMatch.rounds[replayRoundIdx];
      el.repRoundLabel.textContent = r.roundLabel || `第 ${replayRoundIdx + 1} 局`;
    }
    if (!inReplayMode || !replayToolbarOn) {
      toggleRepRoundMenu(false);
      toggleRepJunMenu(false);
    }
    if (el.repRoundMenu && !el.repRoundMenu.classList.contains('hidden')) {
      renderRepRoundMenu();
    }
    if (el.repJunMenu && !el.repJunMenu.classList.contains('hidden')) {
      renderRepJunMenu();
    }
    for (let rel = 0; rel < 4; rel++) {
      if (el.seatBadges[rel]) el.seatBadges[rel].classList.toggle('is-rep-view', inReplayMode && rel === 0);
    }
  }

  const REPLAY_MIN_PROBABILITY = 0.05;
  // 同一帧只有一位行动者，切换视角只影响选帧，不改变该帧推理。
  const replayOptionsCache = new WeakMap();

  function optionsForStep(record, step, state) {
    if (!replayOptionsCache.has(step)) {
      const snapshot = state || buildReplayState(record, step);
      replayOptionsCache.set(step, window.YihuangPolicy.replayOptions(replayModel, snapshot));
    }
    return replayOptionsCache.get(step);
  }

  function replayDiscardUid(next, seat) {
    if (next?.kind !== 'discard' || next.seat !== seat || next.lastDiscard?.seat !== seat) return null;
    return Number.isInteger(next.lastDiscard.uid) ? next.lastDiscard.uid : null;
  }

  // 评分和差异导航共用同一份结果。整场按出牌次数累加，不平均各局百分比。
  const replayReviews = new WeakMap();

  function reviewForSeat(match, seat) {
    if (!replayReviews.has(match)) replayReviews.set(match, new Map());
    const reviews = replayReviews.get(match);
    if (reviews.has(seat)) return reviews.get(seat);
    const review = {total: 0, matched: 0, rounds: [], differences: []};
    match.rounds.forEach((record, round) => {
      const stats = {total: 0, matched: 0};
      const steps = record.steps;
      for (let index = 0; index < steps.length - 1; index++) {
        const step = steps[index];
        if (!isViewTurnStep(step, seat) || step.currentSeat !== seat || step.phase === 'ROUND_END') continue;
        const uid = replayDiscardUid(steps[index + 1], seat);
        if (uid === null || !step.players?.[seat]?.h?.includes(uid)) continue;
        const best = optionsForStep(record, step)[0]?.action;
        if (!best) continue;
        stats.total++;
        if (best.type === 'discard' && best.tileId === uidToObj(uid).id) {
          stats.matched++;
        } else {
          review.differences.push({round, index, jun: getStepJun(step)});
        }
      }
      review.rounds.push(stats);
      review.total += stats.total;
      review.matched += stats.matched;
    });
    reviews.set(seat, review);
    return review;
  }

  function findReplayDifference(delta) {
    const {differences} = reviewForSeat(replayMatch, replayViewSeat);
    const distance = d => d.round - replayRoundIdx || d.index - replayStepIdx;
    return delta > 0 ? differences.find(d => distance(d) > 0) : differences.findLast(d => distance(d) < 0);
  }

  function renderReplayRatings(review) {
    const round = review.rounds[replayRoundIdx];
    const rate = s => s.total ? (100 * s.matched / s.total).toFixed(1) + '%' : '—';
    const count = s => s.total ? s.matched + '/' + s.total : '无有效出牌';
    el.repMatchRate.textContent = rate(review);
    el.repRoundRate.textContent = rate(round);
    el.repRatings.title = `AI 出牌一致率 · 全场 ${count(review)} · 本局 ${count(round)}`;
    el.repRatings.setAttribute('aria-label', `全场评分 ${rate(review)}，本局评分 ${rate(round)}，${el.repRatings.title}`);
  }

  function syncReplayDifferences() {
    const active = replayAdviceOn && replayModel && window.YihuangPolicy;
    el.repDiffNav.classList.toggle('hidden', !active);
    el.repRatings.classList.toggle('hidden', !active);
    if (!active) return;
    renderReplayRatings(reviewForSeat(replayMatch, replayViewSeat));
    for (const [button, delta] of [[el.btnRepPrevDiff, -1], [el.btnRepNextDiff, 1]]) {
      const target = findReplayDifference(delta);
      button.disabled = !target;
      button.title = target
        ? (replayMatch.rounds[target.round].roundLabel || `第 ${target.round + 1} 局`) + ` · ${target.jun} 巡`
        : (delta < 0 ? '之前没有出牌差异' : '之后没有出牌差异');
    }
  }

  function jumpReplayDifference(delta) {
    if (!inReplayMode || !replayAdviceOn || !replayModel) return;
    const target = findReplayDifference(delta);
    if (target) selectReplayRound(target.round, target.index);
  }

  function clearReplayChoices() {
    el.mahjongTable.querySelectorAll('.is-ai-choice').forEach(t => t.classList.remove('is-ai-choice'));
    // 同一帧切换 AI 时手牌 DOM 可能复用。
    el.hands[0].querySelectorAll('.rep-pick, .rep-played').forEach(tag => {
      tag.parentElement.removeAttribute('aria-description');
      tag.remove();
    });
  }

  function markReplayDiscards(handNodes, options, nextStep) {
    // 只用紧接的同家弃牌做事后标记，下一帧不参与模型推理。
    const playedUid = replayDiscardUid(nextStep, replayViewSeat);
    const byUid = new Map(Array.from(handNodes, node => [Number(node.dataset.tileUid), node]));
    const played = byUid.get(playedUid);
    const addTag = (node, cls, text, description) => {
      const tag = document.createElement('span');
      tag.className = cls;
      tag.textContent = text;
      tag.setAttribute('aria-hidden', 'true');
      node.appendChild(tag);
      const prev = node.getAttribute('aria-description');
      node.setAttribute('aria-description', prev ? prev + '，' + description : description);
    };
    for (const {action, probability} of options) {
      if (action.type !== 'discard' || probability < REPLAY_MIN_PROBABILITY) continue;
      // 同种牌只有一个概率，实际也打这种牌时把两个标签对齐到同一张。
      const node = played && Number(played.dataset.tileId) === action.tileId
        ? played : byUid.get(action.tileUid);
      if (!node) continue;
      const best = action === options[0].action;
      const pct = Math.round(probability * 100) + '%';
      addTag(node, best ? 'rep-pick is-best' : 'rep-pick', pct, (best ? 'AI 首选 ' : 'AI 推荐 ') + pct);
    }
    if (played) addTag(played, 'rep-played', '我打', '我打');
  }

  function renderReplayAdvice(state, step) {
    clearReplayChoices();
    if (el.replayAdvice) el.replayAdvice.classList.add('hidden');
    if (!replayAdviceOn) return;
    const seat = state.currentSeat;
    const rel = (seat - replayViewSeat + 4) % 4;
    if (state.phase === 'ROUND_END' || !['draw', 'pon'].includes(step.kind) || (rel && !replayOpenHands) || !replayModel || !window.YihuangPolicy) {
      return;
    }
    const options = optionsForStep(replayRecord, step, state);
    const action = options[0]?.action;
    if (!action) return;
    const handNodes = el.hands[rel].querySelectorAll('.hand-tile, .opp-open-tile');
    if (rel === 0) markReplayDiscards(handNodes, options, replayRecord.steps[replayStepIdx + 1]);
    if (action.type === 'discard' && rel !== 0) {
      const pos = state.players[seat].hand.findIndex(t => t.uid === action.tileUid);
      if (handNodes[pos]) handNodes[pos].classList.add('is-ai-choice');
    } else if (action.type === 'ankan' || action.type === 'kakan') {
      state.players[seat].hand.forEach((t, idx) => {
        if (t.id === action.tileId && handNodes[idx]) handNodes[idx].classList.add('is-ai-choice');
      });
    }
  }

  function buildReplayState(record, step) {
    const names = Array.isArray(record.names) ? record.names : ['东家', '南家', '西家', '北家'];
    return {
      viewerSeat: replayViewSeat,
      roundLabel: record.roundLabel || '回放',
      wallRemain: step.wallRemain,
      dealerSeat: record.dealerSeat || 0,
      currentSeat: step.currentSeat,
      mustDiscardAfterPon: step.kind === 'pon',
      phase: step.phase === 'ROUND_END' ? 'ROUND_END' : 'TURN',
      lastDiscardInfo: step.lastDiscard ? { seat: step.lastDiscard.seat, tile: uidToObj(step.lastDiscard.uid) } : null,
      players: step.players.map((sp, s) => ({
        seat: s,
        name: names[s] || `玩家${s + 1}`,
        avatar: s === 0 ? profile.avatar : AI_DEFAULT_AVATARS[(s - 1) % AI_DEFAULT_AVATARS.length],
        micOn: false,
        score: sp.s,
        isHuman: false,
        hand: sp.h.map(uidToObj),
        handCount: sp.h.length,
        discards: sp.d.map(([u, c]) => ({ tile: uidToObj(u), called: !!c })),
        melds: sp.m.map(m => ({
          kind: m.k,
          open: !!m.o,
          kanType: m.kt,
          tiles: m.t.map(uidToObj),
          calledTile: m.c !== null && m.c !== undefined ? uidToObj(m.c) : null,
          fromSeat: m.f
        }))
      })),
      turnActions: null,
      callOptions: null
    };
  }

  function renderReplayStep(idx) {
    if (!replayRecord || !Array.isArray(replayRecord.steps) || !replayRecord.steps.length) return;
    const maxIdx = replayRecord.steps.length - 1;
    replayStepIdx = Math.max(0, Math.min(maxIdx, idx));
    const step = replayRecord.steps[replayStepIdx];
    const fakeState = buildReplayState(replayRecord, step);
    renderConsoleAndBadges(fakeState);
    // 回放中底部手牌不可点击出牌
    renderOwnHand(Object.assign({}, fakeState, { auto: true }));

    const latestDiscardUid = fakeState.lastDiscardInfo ? fakeState.lastDiscardInfo.tile.uid : null;
    for (let rel = 0; rel < 4; rel++) {
      const abs = (replayViewSeat + rel) % 4;
      const p = fakeState.players[abs];
      if (!p) continue;
      if (rel !== 0) {
        if (replayOpenHands) {
          renderOpenOpponentHand(el.hands[rel], p.hand, rel, fakeState.mustDiscardAfterPon && abs === fakeState.currentSeat);
        } else {
          renderOpponentHand(el.hands[rel], p.handCount, rel, `${fakeState.roundLabel}_rep_${replayStepIdx}`, fakeState.mustDiscardAfterPon && abs === fakeState.currentSeat);
        }
      }
      const meldStrip = el.melds[rel];
      meldStrip.innerHTML = '';
      for (const m of (p.melds || [])) {
        meldStrip.appendChild(buildMeldGroupEl(m, abs, replayViewSeat));
      }
      renderRiver(el.rivers[rel], p.discards || [], rel, latestDiscardUid);
    }

    const ronSet = (replayRonHint && fakeState.phase !== 'ROUND_END')
      ? computeAllTenpaiWaitIds(fakeState.players)
      : new Set();
    applyReplayRonDangerTint(ronSet);

    renderReplayTenpaiBoxes(fakeState);
    renderReplayAdvice(fakeState, step);
    syncReplayDifferences();

    if (replayAnim && step.splash && step.splash.label) {
      showCallSplash(step.splash.label, step.splash.kind || 'call', replayStepIdx === maxIdx ? 1800 : 750, step.splash.seat);
    } else {
      el.callSplash.classList.add('hidden');
    }

    if (el.replayScrub) {
      el.replayScrub.max = String(maxIdx);
      el.replayScrub.value = String(replayStepIdx);
    }
    if (el.replayStepText) el.replayStepText.textContent = `${replayStepIdx}/${maxIdx}`;
    if (el.replayJunBadge) el.replayJunBadge.textContent = `${getStepJun(step)}巡`;
    el.btnRepPrevRound.disabled = replayRoundIdx === 0;
    el.btnRepNextRound.disabled = replayRoundIdx === replayMatch.rounds.length - 1;
    el.btnRepPrevJun.disabled = findAdjacentViewTurn(replayRecord.steps, replayStepIdx, replayViewSeat, -1) < 0;
    el.btnRepNextJun.disabled = findAdjacentViewTurn(replayRecord.steps, replayStepIdx, replayViewSeat, 1) < 0;
    el.btnRepPrev.disabled = findAdjacentUnitStep(replayRecord.steps, replayStepIdx, -1) < 0;
    el.btnRepNext.disabled = findAdjacentUnitStep(replayRecord.steps, replayStepIdx, 1) < 0;
    syncReplayControlsUI();
    if (el.wallOverlay && !el.wallOverlay.classList.contains('hidden')) {
      renderWallOverlay(replayRecord, step);
    }
  }

  function selectReplayRound(idx, stepIdx = 0) {
    if (!replayMatch || !Array.isArray(replayMatch.rounds) || !replayMatch.rounds.length) return;
    const clamped = Math.max(0, Math.min(replayMatch.rounds.length - 1, idx));
    stopReplayPlayback();
    replayRoundIdx = clamped;
    replayRecord = replayMatch.rounds[clamped];
    resetTableAnimState();
    renderReplayStep(stepIdx);
  }

  function jumpReplayJun(delta) {
    if (!replayRecord || !Array.isArray(replayRecord.steps) || !replayRecord.steps.length) return;
    stopReplayPlayback();
    const targetIdx = findAdjacentViewTurn(replayRecord.steps, replayStepIdx, replayViewSeat, delta);
    if (targetIdx >= 0) renderReplayStep(targetIdx);
  }

  function stepReplayUnit(delta) {
    if (!replayRecord || !Array.isArray(replayRecord.steps) || !replayRecord.steps.length) return;
    stopReplayPlayback();
    const targetIdx = findAdjacentUnitStep(replayRecord.steps, replayStepIdx, delta);
    if (targetIdx >= 0) renderReplayStep(targetIdx);
  }

  function startReplayPlayback() {
    if (!replayRecord || !replayRecord.steps.length) return;
    if (replayStepIdx >= replayRecord.steps.length - 1) renderReplayStep(0);
    stopReplayPlayback();
    replayPlaying = true;
    syncPlayButton();
    const interval = Math.round(900 / replaySpeed);
    replayTimer = setInterval(() => {
      if (!inReplayMode || !replayRecord) { stopReplayPlayback(); return; }
      if (replayStepIdx >= replayRecord.steps.length - 1) {
        stopReplayPlayback();
        return;
      }
      renderReplayStep(replayStepIdx + 1);
    }, interval);
  }

  function enterReplayMode(matchOrRecord, roundIdx = 0, returnCtx = null) {
    const match = normalizeToMatch(matchOrRecord);
    if (!match || !match.rounds.length) {
      showToast('该牌谱缺少回放步骤');
      return;
    }
    tryNativeLandscapeFromGesture();
    stopReplayPlayback();
    stopTurnClock();
    clearAutoAssistTimer();
    finishAllDiscardAnims(true);

    replayReturnCtx = returnCtx || { view: 'hall' };
    inReplayMode = true;
    replayMatch = match;
    replayRoundIdx = Math.max(0, Math.min(match.rounds.length - 1, roundIdx || 0));
    replayRecord = match.rounds[replayRoundIdx];
    replayStepIdx = 0;
    replayViewSeat = 0;
    replayToolbarOn = true;

    toggleWallOverlay(false);
    toggleRepRoundMenu(false);
    toggleRepJunMenu(false);
    el.roundModal.classList.add('hidden');
    el.actionBar.classList.add('hidden');
    el.waitBar.classList.add('hidden');
    el.btnTenpaiInfo.classList.add('hidden');
    if (el.furitenBadge) el.furitenBadge.classList.add('hidden');
    if (el.assistDrawer) el.assistDrawer.classList.add('hidden');
    if (el.commDock) el.commDock.classList.add('hidden');
    endChatKeyboardState({ blur: true });
    el.chatPanel.classList.add('hidden');

    el.mahjongTable.classList.add('is-replay-mode');
    if (el.btnRepExit) el.btnRepExit.classList.remove('hidden');
    if (el.repWrenchDrawer) {
      el.repWrenchDrawer.classList.remove('hidden', 'is-open');
      if (el.btnRepWrenchTab) el.btnRepWrenchTab.setAttribute('aria-expanded', 'false');
    }
    if (el.btnRepToolbarToggle) el.btnRepToolbarToggle.classList.remove('hidden');
    if (el.repRightStack) el.repRightStack.classList.remove('hidden');
    if (el.replayBar) el.replayBar.classList.toggle('hidden', !replayToolbarOn);

    resetTableAnimState();
    setActiveView('table');
    renderReplayStep(0);
  }

  function exitReplayMode() {
    stopReplayPlayback();
    el.callSplash.classList.add('hidden');
    toggleWallOverlay(false);
    toggleRepRoundMenu(false);
    toggleRepJunMenu(false);
    inReplayMode = false;
    replayMatch = null;
    replayRecord = null;
    replayRoundIdx = 0;
    clearReplayChoices();
    el.repRatings.classList.add('hidden');
    applyReplayRonDangerTint(null);
    if (el.replayAdvice) el.replayAdvice.classList.add('hidden');
    el.mahjongTable.classList.remove('is-replay-mode', 'hide-rep-names');
    if (el.replayBar) el.replayBar.classList.add('hidden');
    if (el.btnRepExit) el.btnRepExit.classList.add('hidden');
    if (el.repWrenchDrawer) el.repWrenchDrawer.classList.add('hidden', 'is-open');
    if (el.btnRepToolbarToggle) el.btnRepToolbarToggle.classList.add('hidden');
    if (el.repRightStack) el.repRightStack.classList.add('hidden');
    for (let rel = 0; rel < 4; rel++) {
      if (el.seatBadgeTenpais[rel]) {
        el.seatBadgeTenpais[rel].classList.add('hidden');
        el.seatBadgeTenpais[rel].innerHTML = '';
      }
      if (el.seatBadges[rel]) el.seatBadges[rel].classList.remove('is-rep-view');
    }
    if (el.assistDrawer) el.assistDrawer.classList.remove('hidden');
    if (el.commDock) el.commDock.classList.remove('hidden');
    resetTableAnimState();

    if (replayReturnCtx && replayReturnCtx.view === 'table' && appMode !== 'hall' && latestRawState) {
      setActiveView('table');
      renderTableState(latestRawState);
      if (replayReturnCtx.hadRoundModal && latestRawState.phase === 'ROUND_END') {
        renderRoundModal(latestRawState);
      }
    } else if (replayReturnCtx && replayReturnCtx.view === 'replay') {
      openReplayPage();
    } else {
      setActiveView('hall');
    }
    replayReturnCtx = null;
  }

  /* ------------------------ 初始化 ------------------------ */

  // 牌谱回放全屏页面、积分榜页面、牌山浮层、回放控制绑定
  if (el.btnHallReplays) el.btnHallReplays.addEventListener('click', openReplayPage);
  if (el.btnReplayBackHall) el.btnReplayBackHall.addEventListener('click', () => setActiveView('hall'));
  if (el.btnHallLeaderboard) el.btnHallLeaderboard.addEventListener('click', openLeaderboardPage);
  if (el.btnLeaderboardBackHall) el.btnLeaderboardBackHall.addEventListener('click', () => setActiveView('hall'));
  if (el.btnRefreshLeaderboard) el.btnRefreshLeaderboard.addEventListener('click', loadAndRenderLeaderboard);

  if (el.btnImportReplayFile && el.replayFileInput) {
    el.btnImportReplayFile.addEventListener('click', () => el.replayFileInput.click());
    el.replayFileInput.addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => importReplayJsonText(ev.target.result);
      reader.readAsText(file, 'utf-8');
      e.target.value = '';
    });
  }
  if (el.btnTogglePasteImport && el.pasteImportBox) {
    el.btnTogglePasteImport.addEventListener('click', () => el.pasteImportBox.classList.toggle('hidden'));
  }
  if (el.btnConfirmPasteImport && el.pasteImportInput) {
    el.btnConfirmPasteImport.addEventListener('click', () => {
      importReplayJsonText(el.pasteImportInput.value);
      el.pasteImportInput.value = '';
      el.pasteImportBox.classList.add('hidden');
    });
  }

  if (el.btnCloseWallOverlay) el.btnCloseWallOverlay.addEventListener('click', () => toggleWallOverlay(false));
  if (el.wvWallCodeVal) el.wvWallCodeVal.addEventListener('click', () => copyPlainText(el.wvWallCodeVal.textContent, '已复制牌山代码'));
  if (el.wvSaltVal) el.wvSaltVal.addEventListener('click', () => copyPlainText(el.wvSaltVal.textContent, '已复制盐字符串'));

  if (el.btnRepWrenchTab && el.repWrenchDrawer) {
    el.btnRepWrenchTab.addEventListener('click', () => {
      const open = !el.repWrenchDrawer.classList.contains('is-open');
      el.repWrenchDrawer.classList.toggle('is-open', open);
      el.btnRepWrenchTab.setAttribute('aria-expanded', String(open));
    });
  }
  if (el.btnRepOptOpenHands) {
    el.btnRepOptOpenHands.addEventListener('click', () => {
      replayOpenHands = !replayOpenHands;
      renderReplayStep(replayStepIdx);
    });
  }
  if (el.btnRepOptRonHint) {
    el.btnRepOptRonHint.addEventListener('click', () => {
      replayRonHint = !replayRonHint;
      renderReplayStep(replayStepIdx);
    });
  }
  if (el.btnRepOptAnim) {
    el.btnRepOptAnim.addEventListener('click', () => {
      replayAnim = !replayAnim;
      syncReplayControlsUI();
      showToast(replayAnim ? '已开启回放动画' : '已关闭回放动画');
    });
  }
  if (el.btnRepOptNames) {
    el.btnRepOptNames.addEventListener('click', () => {
      replayShowNames = !replayShowNames;
      syncReplayControlsUI();
    });
  }
  if (el.btnRepToolbarToggle) {
    el.btnRepToolbarToggle.addEventListener('click', () => {
      replayToolbarOn = !replayToolbarOn;
      syncReplayControlsUI();
    });
  }
  if (el.btnRepTenpaiToggle) {
    el.btnRepTenpaiToggle.addEventListener('click', () => {
      replayTenpaiOn = !replayTenpaiOn;
      renderReplayStep(replayStepIdx);
    });
  }
  if (el.btnRepMaka) {
    el.btnRepMaka.addEventListener('click', async () => {
      if (!replayModel) {
        el.btnRepMaka.disabled = true;
        try {
          const loaded = await loadPolicyModel();
          if (!loaded) throw Error('weights unavailable');
        } catch {
          showToast('模型加载失败，请通过本地服务器打开游戏并检查 training/v1.json', 3200);
          return;
        } finally {
          el.btnRepMaka.disabled = false;
        }
      }
      if (!inReplayMode) return;
      replayAdviceOn = !replayAdviceOn;
      if (replayAdviceOn) replayToolbarOn = true;
      el.btnRepMaka.setAttribute('aria-pressed', String(replayAdviceOn));
      el.btnRepMaka.querySelector('.rep-maka-sub').textContent = replayAdviceOn ? '已开启' : '试用';
      renderReplayStep(replayStepIdx);
    });
  }

  el.repRatings.addEventListener('click', () => showToast(el.repRatings.title, 3000));
  el.btnRepPrevDiff.addEventListener('click', () => jumpReplayDifference(-1));
  el.btnRepNextDiff.addEventListener('click', () => jumpReplayDifference(1));
  if (el.btnRepPrevRound) el.btnRepPrevRound.addEventListener('click', () => selectReplayRound(replayRoundIdx - 1));
  if (el.btnRepNextRound) el.btnRepNextRound.addEventListener('click', () => selectReplayRound(replayRoundIdx + 1));
  if (el.btnRepRoundSelect) el.btnRepRoundSelect.addEventListener('click', e => { e.stopPropagation(); toggleRepRoundMenu(); });
  if (el.btnRepJunSelect) el.btnRepJunSelect.addEventListener('click', e => { e.stopPropagation(); toggleRepJunMenu(); });
  if (el.btnRepPrevJun) el.btnRepPrevJun.addEventListener('click', () => jumpReplayJun(-1));
  if (el.btnRepNextJun) el.btnRepNextJun.addEventListener('click', () => jumpReplayJun(1));
  if (el.btnRepPrev) el.btnRepPrev.addEventListener('click', () => stepReplayUnit(-1));
  if (el.btnRepNext) el.btnRepNext.addEventListener('click', () => stepReplayUnit(1));
  if (el.btnRepPlay) el.btnRepPlay.addEventListener('click', () => { if (replayPlaying) stopReplayPlayback(); else startReplayPlayback(); });
  if (el.btnRepWall) {
    el.btnRepWall.addEventListener('click', () => toggleWallOverlay());
  }
  if (el.btnRepExit) el.btnRepExit.addEventListener('click', exitReplayMode);

  applyProfileToUI();
  preloadAllTiles();
  renderEmoteGrid();
  renderQuickPhrases();
  loadPolicyModel();
  ensureBackendReady({ interactive: false });
  renderChatMessages();

  let hasRoomParam = false;
  try {
    const params = new URLSearchParams(location.search);
    const roomParam = (params.get('room') || '').replace(/\D/g, '').slice(0, 6);
    if (roomParam.length === 6) {
      hasRoomParam = true;
      el.joinCodeInput.value = roomParam;
      el.joinModal.classList.remove('hidden');
    }
  } catch (_) {}

  window.__YIHUANG_APP__ = {
    getLocalGame: () => localGame,
    renderFromLocal: () => renderLocalState(),
    startLocalGame,
    getVoiceDiagnostics: buildVoiceDiagnostics,
    refreshVoiceDebugModal,
    openVoiceDebugModal,
    closeVoiceDebugModal,
    retryVoicePlayback: () => resumeVoicePlayback('api'),
    getVoiceState: () => ({
      micActive,
      micPending,
      speakerOn: voicePlaybackOn(),
      peers: [...voicePeers.keys()],
      audioIds: [...remoteAudioEls.keys()],
      playFailures: [...voicePlayFailures.keys()],
      nativeLandscapeLocked
    }),
    isAutoLandscapeRotated,
    enterLandscapeFullscreen
  };

  setActiveView('hall');

  if (!hasRoomParam) {
    try {
      const savedCode = (sessionStorage.getItem(ACTIVE_ROOM_KEY) || '').replace(/\D/g, '').slice(0, 6);
      if (savedCode.length === 6) {
        joinOnlineRoom(savedCode, true);
      }
    } catch (_) {}
  }
})();
