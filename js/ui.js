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
    // Keep the existing preset IDs in accounts and saved replays.
    const preset = PRESET_AVATARS.find(item => item.src === s) || (!s && PRESET_AVATARS[0]);
    if (preset) return preset.image;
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
  const AUTH_TOKEN_KEY = 'yihuang_auth_token_v1';
  const ACTIVE_ROOM_KEY = 'yihuang_active_room_v1';
  const VALID_MATS = ['indigo', 'jade', 'crimson', 'bamboo', 'gilded', 'seigaiha', 'custom'];
  const VALID_MAT_FITS = ['cover', 'contain', 'tile'];
  const VALID_MAT_POS = ['center', 'top', 'bottom'];

  const PRESET_AVATARS = [
    { src: './img/avatars/av1.svg', image: './img/avatars/openmoji-1F43C.svg', label: '熊猫' },
    { src: './img/avatars/av2.svg', image: './img/avatars/openmoji-1F431.svg', label: '小猫' },
    { src: './img/avatars/av3.svg', image: './img/avatars/openmoji-1F436.svg', label: '小狗' },
    { src: './img/avatars/av4.svg', image: './img/avatars/openmoji-1F430.svg', label: '兔子' },
    { src: './img/avatars/av5.svg', image: './img/avatars/openmoji-1F43B.svg', label: '棕熊' },
    { src: './img/avatars/av6.svg', image: './img/avatars/openmoji-1F98A.svg', label: '狐狸' }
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
    egg: `<svg viewBox="0 0 48 48" fill="none"><defs><radialGradient id="pg-egg-b" cx="38%" cy="32%" r="65%"><stop offset="0%" stop-color="#fffef9"/><stop offset="55%" stop-color="#f7e3b5"/><stop offset="100%" stop-color="#d49d54"/></radialGradient><radialGradient id="pg-egg-s" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ffffff" stop-opacity="0.95"/><stop offset="100%" stop-color="#ffffff" stop-opacity="0"/></radialGradient></defs><ellipse cx="24" cy="43" rx="11" ry="2.6" fill="#000" opacity="0.16"/><path d="M24 6C15.5 6 10 17.5 10 28C10 36.8 15.8 42.5 24 42.5C32.2 42.5 38 36.8 38 28C38 17.5 32.5 6 24 6Z" fill="url(#pg-egg-b)" stroke="#a86d28" stroke-width="1.4"/><ellipse cx="18.5" cy="18.5" rx="4.2" ry="7.2" fill="url(#pg-egg-s)" transform="rotate(-18 18.5 18.5)"/><path d="M16 34.5C18.5 38.2 23 39.8 28.5 38.8" stroke="#fff7e6" stroke-width="1.4" stroke-linecap="round" opacity="0.45"/></svg>`,
    flower: `<svg viewBox="0 0 48 48" fill="none"><defs><radialGradient id="pg-rose-o" cx="42%" cy="35%" r="65%"><stop offset="0%" stop-color="#ff6b8b"/><stop offset="55%" stop-color="#e11d48"/><stop offset="100%" stop-color="#881337"/></radialGradient><radialGradient id="pg-rose-i" cx="45%" cy="35%" r="60%"><stop offset="0%" stop-color="#fda4af"/><stop offset="50%" stop-color="#f43f5e"/><stop offset="100%" stop-color="#be123c"/></radialGradient><linearGradient id="pg-rose-stem" x1="24" y1="24" x2="24" y2="45" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#22c55e"/><stop offset="100%" stop-color="#15803d"/></linearGradient></defs><path d="M24 25C24 31 23.2 38 22 44" stroke="url(#pg-rose-stem)" stroke-width="3.2" stroke-linecap="round"/><path d="M23.5 35C16.5 34.5 12 31.5 11.5 27.5C16.5 27.2 21 29.8 23.5 33.2Z" fill="#16a34a"/><path d="M23.5 32.5C29.5 31.5 35 28.8 36.5 24.8C31.5 24.8 26.8 27.2 23.8 30.8Z" fill="#22c55e"/><circle cx="17.5" cy="18.5" r="7.2" fill="url(#pg-rose-o)"/><circle cx="30.5" cy="18.5" r="7.2" fill="url(#pg-rose-o)"/><circle cx="24" cy="13.5" r="7.8" fill="url(#pg-rose-o)"/><circle cx="20.2" cy="22.5" r="6.8" fill="url(#pg-rose-o)"/><circle cx="27.8" cy="22.5" r="6.8" fill="url(#pg-rose-o)"/><circle cx="24" cy="17.8" r="6.4" fill="url(#pg-rose-i)"/><path d="M20.2 16.8C20.8 14 25 13 27.2 15.2C29 17 28 20.5 25 21C22.2 21.4 20.8 19.2 22 17.5C23 16.1 25.2 16.4 25.4 17.9" stroke="#ffe4e6" stroke-width="1.5" stroke-linecap="round" opacity="0.88"/><path d="M19 25.5L24 27.5L29 25.5L24 23.5Z" fill="#15803d"/></svg>`,
    bomb: `<svg viewBox="0 0 48 48" fill="none"><defs><radialGradient id="pg-bomb-b" cx="35%" cy="30%" r="68%"><stop offset="0%" stop-color="#64748b"/><stop offset="35%" stop-color="#273244"/><stop offset="78%" stop-color="#0f172a"/><stop offset="100%" stop-color="#020617"/></radialGradient><linearGradient id="pg-bomb-cap" x1="18" y1="9" x2="29" y2="16" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#94a3b8"/><stop offset="100%" stop-color="#334155"/></linearGradient><radialGradient id="pg-bomb-sp" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ffffff"/><stop offset="45%" stop-color="#fde047"/><stop offset="100%" stop-color="#f97316" stop-opacity="0"/></radialGradient></defs><ellipse cx="21" cy="43.5" rx="12" ry="2.4" fill="#000" opacity="0.18"/><path d="M27.5 13.5C30 9.2 34.5 7.5 39 9.5" stroke="#b45309" stroke-width="3" stroke-linecap="round"/><path d="M27.5 13.5C30 9.2 34.5 7.5 39 9.5" stroke="#fde68a" stroke-width="1.2" stroke-dasharray="2.5 2.5" stroke-linecap="round"/><circle cx="39.5" cy="9.5" r="7" fill="url(#pg-bomb-sp)"/><path d="M39.5 3.5L41.2 7.8L45.5 9.5L41.2 11.2L39.5 15.5L37.8 11.2L33.5 9.5L37.8 7.8Z" fill="#fef08a"/><rect x="19" y="10.2" width="9.2" height="5.8" rx="2" fill="url(#pg-bomb-cap)" stroke="#1e293b" stroke-width="1.2" transform="rotate(24 23.6 13.1)"/><circle cx="21.5" cy="28.5" r="14.2" fill="url(#pg-bomb-b)" stroke="#020617" stroke-width="1.4"/><ellipse cx="15.8" cy="22.4" rx="4.4" ry="2.7" fill="#cbd5e1" opacity="0.58" transform="rotate(-34 15.8 22.4)"/><circle cx="13.8" cy="26.2" r="1.4" fill="#e2e8f0" opacity="0.5"/></svg>`,
    tea: `<svg viewBox="0 0 48 48" fill="none"><defs><linearGradient id="pg-tea-cup" x1="10" y1="18" x2="36" y2="39" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#d5efe4"/><stop offset="48%" stop-color="#9ad0be"/><stop offset="100%" stop-color="#5d9c89"/></linearGradient><radialGradient id="pg-tea-liq" cx="45%" cy="40%" r="55%"><stop offset="0%" stop-color="#d9f99d"/><stop offset="60%" stop-color="#84cc16"/><stop offset="100%" stop-color="#4d7c0f"/></radialGradient><linearGradient id="pg-tea-saucer" x1="8" y1="38" x2="40" y2="42" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#bce3d5"/><stop offset="100%" stop-color="#5c9584"/></linearGradient></defs><ellipse cx="24" cy="40.5" rx="16" ry="3.8" fill="url(#pg-tea-saucer)" stroke="#3d6e60" stroke-width="1.1"/><path d="M11 20.5C11 33.5 16 39 24 39C32 39 37 33.5 37 20.5Z" fill="url(#pg-tea-cup)" stroke="#3d6e60" stroke-width="1.4"/><ellipse cx="24" cy="20.5" rx="13" ry="4.4" fill="#e6f7f0" stroke="#4f8574" stroke-width="1.2"/><ellipse cx="24" cy="20.8" rx="10.4" ry="3" fill="url(#pg-tea-liq)"/><path d="M15.2 26C16.2 31.8 19.2 35.5 23 36.2" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" opacity="0.52"/><path d="M18.5 14.5C17 11.8 19.5 9.8 18.2 7" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.88"/><path d="M25.5 13.5C24 10.5 26.8 8.2 25.5 5.2" stroke="#e2f7ef" stroke-width="2" stroke-linecap="round" opacity="0.82"/><path d="M31.5 15C30.4 12.6 32.4 11 31.2 8.6" stroke="#ffffff" stroke-width="1.7" stroke-linecap="round" opacity="0.72"/></svg>`,
    slipper: `<svg viewBox="0 0 48 48" fill="none"><defs><linearGradient id="pg-slip-sole" x1="12" y1="7" x2="36" y2="42" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="55%" stop-color="#0284c7"/><stop offset="100%" stop-color="#0369a1"/></linearGradient><linearGradient id="pg-slip-strap" x1="12" y1="16" x2="36" y2="26" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb923c"/><stop offset="100%" stop-color="#ea580c"/></linearGradient></defs><g transform="rotate(-18 24 24)"><path d="M24 5.5C30.5 5.5 34.5 11.5 34 21C33.6 28.5 32.2 34.5 31.2 38C30.2 41.5 27.5 43.2 23.8 43.2C20.2 43.2 17.5 41.5 16.5 37.8C15.5 34.2 14.2 28.5 14 21C13.8 11.5 17.5 5.5 24 5.5Z" fill="#075985" transform="translate(1.5, 2)"/><path d="M24 5.5C30.5 5.5 34.5 11.5 34 21C33.6 28.5 32.2 34.5 31.2 38C30.2 41.5 27.5 43.2 23.8 43.2C20.2 43.2 17.5 41.5 16.5 37.8C15.5 34.2 14.2 28.5 14 21C13.8 11.5 17.5 5.5 24 5.5Z" fill="url(#pg-slip-sole)" stroke="#0c4a6e" stroke-width="1.3"/><path d="M18 11.5H30M17.5 33.5H30.5M18.8 37.5H29.2" stroke="#bae6fd" stroke-width="1.2" stroke-linecap="round" opacity="0.45"/><path d="M13.6 18.5C17.5 15.2 30.5 15.2 34.4 18.5L33.6 26.2C29.5 23.4 18.5 23.4 14.4 26.2Z" fill="url(#pg-slip-strap)" stroke="#9a3412" stroke-width="1.2"/><path d="M16.5 19.2C20.5 17.4 27.5 17.4 31.5 19.2" stroke="#fed7aa" stroke-width="1.5" stroke-linecap="round" opacity="0.72"/></g></svg>`,
    tomato: `<svg viewBox="0 0 48 48" fill="none"><defs><radialGradient id="pg-tom-b" cx="36%" cy="32%" r="66%"><stop offset="0%" stop-color="#ff7a7a"/><stop offset="42%" stop-color="#ef4444"/><stop offset="85%" stop-color="#b91c1c"/><stop offset="100%" stop-color="#7f1d1d"/></radialGradient></defs><ellipse cx="24" cy="42.5" rx="13" ry="2.5" fill="#000" opacity="0.16"/><path d="M24 14.5C14.5 14.5 8 20.5 8.5 29.2C9 37.2 15.6 42 24 42C32.4 42 39 37.2 39.5 29.2C40 20.5 33.5 14.5 24 14.5Z" fill="url(#pg-tom-b)" stroke="#991b1b" stroke-width="1.3"/><ellipse cx="17.2" cy="22.8" rx="4.6" ry="3" fill="#fecaca" opacity="0.65" transform="rotate(-28 17.2 22.8)"/><circle cx="14.5" cy="26.8" r="1.4" fill="#fee2e2" opacity="0.6"/><path d="M24 14.5L23.2 8.2C24.2 7.6 25.4 7.8 25.8 8.6L25 14.5Z" fill="#15803d"/><path d="M24 14.8C20.5 11.8 16.5 12.2 14.5 14.5C17.8 15.2 20.5 16.2 23 17.4C20.2 18.2 18.2 19.6 17.5 21.4C20.4 20.2 22.8 18.8 24 17.8C25.2 18.8 27.6 20.2 30.5 21.4C29.8 19.6 27.8 18.2 25 17.4C27.5 16.2 30.2 15.2 33.5 14.5C31.5 12.2 27.5 11.8 24 14.8Z" fill="#22c55e" stroke="#166534" stroke-width="1" stroke-linejoin="round"/></svg>`,
    hammer: `<svg viewBox="0 0 48 48" fill="none"><defs><linearGradient id="pg-ham-h" x1="12" y1="8" x2="34" y2="24" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f59e0b"/><stop offset="50%" stop-color="#b45309"/><stop offset="100%" stop-color="#78350f"/></linearGradient><linearGradient id="pg-ham-s" x1="20" y1="22" x2="40" y2="42" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fde68a"/><stop offset="100%" stop-color="#d97706"/></linearGradient></defs><g transform="rotate(-12 24 24)"><rect x="23" y="21" width="6.2" height="22" rx="3" fill="url(#pg-ham-s)" stroke="#92400e" stroke-width="1.3" transform="rotate(-32 26 32)"/><rect x="10" y="9.5" width="23" height="13.5" rx="3.2" fill="url(#pg-ham-h)" stroke="#78350f" stroke-width="1.4" transform="rotate(-32 21.5 16.2)"/><ellipse cx="13.2" cy="21" rx="3" ry="6.2" fill="#fcd34d" stroke="#78350f" stroke-width="1.2" transform="rotate(-32 13.2 21)"/><path d="M16 14L27.5 7.2" stroke="#fef3c7" stroke-width="1.6" stroke-linecap="round" opacity="0.55"/></g></svg>`,
    ice: `<svg viewBox="0 0 48 48" fill="none"><defs><linearGradient id="pg-ice-top" x1="10" y1="8" x2="38" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f0f9ff"/><stop offset="100%" stop-color="#bae6fd"/></linearGradient><linearGradient id="pg-ice-l" x1="9" y1="17" x2="24" y2="41" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#7dd3fc"/><stop offset="100%" stop-color="#0284c7"/></linearGradient><linearGradient id="pg-ice-r" x1="24" y1="17" x2="40" y2="41" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#0369a1"/></linearGradient></defs><polygon points="24,7 39,15 24,23 9,15" fill="url(#pg-ice-top)" stroke="#0ea5e9" stroke-width="1.3" stroke-linejoin="round"/><polygon points="9,15 24,23 24,41 9,33" fill="url(#pg-ice-l)" stroke="#0284c7" stroke-width="1.3" stroke-linejoin="round"/><polygon points="39,15 24,23 24,41 39,33" fill="url(#pg-ice-r)" stroke="#0369a1" stroke-width="1.3" stroke-linejoin="round"/><path d="M14 14.5L23.5 10.2M13 21.5L19.5 25M28.5 25.5L35 21.8" stroke="#ffffff" stroke-width="1.7" stroke-linecap="round" opacity="0.82"/><path d="M35 8.5L36 10.5L38 11.5L36 12.5L35 14.5L34 12.5L32 11.5L34 10.5Z" fill="#ffffff"/></svg>`
  };
  PROP_SVGS.cheers = PROP_SVGS.tea;

  const PROPS = [
    { id: 'egg',     label: '扔鸡蛋' },
    { id: 'flower',  label: '赠鲜花' },
    { id: 'bomb',    label: '丢炸弹' },
    { id: 'tea',     label: '敬好茶' },
    { id: 'slipper', label: '拍拖鞋' },
    { id: 'tomato',  label: '砸番茄' },
    { id: 'hammer',  label: '敲木锤' },
    { id: 'ice',     label: '冻冰块' }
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
    waitRuleBadge: document.getElementById('waitRuleBadge'),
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
    chkAutoSort: document.getElementById('chkAutoSort'),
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
    turnClockBank: document.getElementById('turnClockBank'),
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
    repCallWeights: document.getElementById('repCallWeights'),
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
  let lastSeenBannerSeq = 0;
  let lastSplashMeta = { text: '', ts: 0 };
  let table3d = null;
  let table3dInitializing = false;
  let lastTable3dPayload = null;
  let table3dResizeObs = null;
  let table3dMatCfg = { style: 'indigo', customUrl: '' };
  let consoleDiffActive = false;
  let consoleDiffTimer = null;
  let lastConsoleActiveSeat = 0;

  // 投影使用牌桌的局部坐标。竖屏浏览器旋转 90° 后仍按同一套尺寸排布。
  let tableOverlayFrame = 0;
  function scheduleTableOverlays() {
    if (tableOverlayFrame) return;
    tableOverlayFrame = requestAnimationFrame(() => {
      tableOverlayFrame = 0;
      if (!isTable3DActive() || !table3d.canvas.clientWidth) return;
      const canvasRect = table3d.canvas.getBoundingClientRect();
      const rect = node => rectInStage(node.getBoundingClientRect(), canvasRect);
      const w = table3d.canvas.clientWidth, h = table3d.canvas.clientHeight;
      const tiles = table3d.projectedTileBounds();
      const hand = el.hands[0];
      // 摸牌空位也计入宽度，避免摸切时缩放整排。DOM 副露只保留给动画定位。
      const melds = tiles.filter(tile => tile.ownMeld);
      // 锁定左端锚点绝不随副露位移；仅在副露极多（如多杠）空间不足时按比例收窄牌宽防止重叠。
      hand.style.removeProperty('translate');
      if (melds.length && hand.children.length) {
        const span = Math.min(...melds.map(tile => tile.left)) - rect(hand).left;
        const room = span - Math.max(6, w * .012);
        const slots = Math.max(hand.children.length, 14 - table3d.liveState.seats[0].melds.length * 3);
        const handWidth = slots * .9 + .32;
        hand.style.setProperty('--meld-limit', Math.max(1, room) / handWidth + 'px');
      } else {
        hand.style.removeProperty('--meld-limit');
      }

      const badges = el.seatBadges;
      const waits = el.seatBadgeTenpais;
      for (const node of [...badges, ...waits, el.waitBar]) node.style.removeProperty('translate');
      const far = table3d.projectWorldToScreenNorm(0, .12, -3);
      const near = table3d.projectWorldToScreenNorm(3, 0, 3);
      const blocked = [...tiles, {left:(1-near.u)*w, top:far.v*h, right:near.u*w, bottom:near.v*h}];
      const controls = '#hand0, #replayBar, #repWrenchDrawer:not(.is-open) #btnRepWrenchTab, #assistDrawer:not(.is-open) #btnAssistHandle, #btnRepToolbarToggle, #repRightStack, #repRatings, #btnTableExit, #btnRepExit, #btnSettings, #turnClock, #btnTenpaiInfo, #commDock, .action-bar';
      for (const node of document.querySelectorAll(controls)) {
        const r = rect(node);
        if (r.width && r.height) blocked.push(r);
      }
      const original = badges.map(rect);
      const waitRects = waits.map(rect);
      function place(node, r, parentX = 0, parentY = 0) {
        if (!r.width || !r.height) return [0, 0];
        const x0 = r.left + parentX, y0 = r.top + parentY;
        const fits = (x, y) => x >= 2 && y >= 2 && x + r.width <= w - 2 && y + r.height <= h - 2 &&
          !blocked.some(b => x < b.right + 3 && x + r.width > b.left - 3 &&
            y < b.bottom + 3 && y + r.height > b.top - 3);
        // 优先沿原有边缘就近挪动，不固定某一种屏幕的坐标。
        let x = x0, y = y0;
        if (!fits(x, y)) {
          let best = Infinity;
          for (const b of blocked) {
            for (const [px, py] of [[b.left - r.width - 4, y0], [b.right + 4, y0],
              [x0, b.top - r.height - 4], [x0, b.bottom + 4]]) {
              const dist = Math.abs(px - x0) + Math.abs(py - y0);
              if (dist < best && fits(px, py)) {
                x = px; y = py; best = dist;
              }
            }
          }
          // 两轴同时偏移往往能留在头像近旁，避免听牌框跨过整条牌河。
          const step = Math.max(4, Math.round(h / 90));
          for (let radius = step; radius < best && radius <= Math.max(w, h); radius += step) {
            for (let i = -radius; i <= radius; i += step) {
              const dist = radius + Math.abs(i);
              if (dist >= best) continue;
              for (const [dx, dy] of [[i,radius], [i,-radius], [radius,i], [-radius,i]]) {
                if (fits(x0 + dx, y0 + dy)) {
                  x = x0 + dx; y = y0 + dy; best = dist;
                  break;
                }
              }
            }
          }
          node.style.translate = (x - x0) + 'px ' + (y - y0) + 'px';
        }
        blocked.push({left:x, top:y, right:x+r.width, bottom:y+r.height});
        return [x - x0, y - y0];
      }
      place(el.waitBar, rect(el.waitBar));
      const shifts = badges.map((badge, i) => place(badge, original[i]));
      waits.forEach((box, i) => {
        if (waitRects[i].width) place(box, waitRects[i], ...shifts[i]);
      });
    });
  }

  function ensureTable3D() {
    const canvas = document.getElementById('table3dCanvas');
    if (!canvas || !el.mahjongTable) return null;
    if (table3d) return table3d;
    if (table3dInitializing || typeof window.MahjongTable3D !== 'function') return null;
    table3dInitializing = true;
    try {
      const inst = new window.MahjongTable3D(canvas, { autoScene: false });
      inst.init().then(() => {
        table3d = inst;
        el.mahjongTable._table3d = inst;
        window.__table3d = inst;
        table3dInitializing = false;
        el.mahjongTable.classList.add('is-3d-mode');
        if (typeof ResizeObserver === 'function' && !table3dResizeObs) {
          table3dResizeObs = new ResizeObserver(() => {
            if (table3d && el.tableView && !el.tableView.classList.contains('hidden')) {
              table3d.resize();
              scheduleTableOverlays();
            }
          });
          table3dResizeObs.observe(el.mahjongTable);
          const overlayObserver = new ResizeObserver(scheduleTableOverlays);
          for (const box of [...el.seatBadgeTenpais, el.waitBar, el.replayBar, el.actionBar]) {
            if (box) overlayObserver.observe(box);
          }
        }
        table3d.setMatStyle(table3dMatCfg.style, table3dMatCfg.customUrl);
        if (lastTable3dPayload) {
          table3d.setLiveState(lastTable3dPayload);
        }
        table3d.resize();
        scheduleTableOverlays();
      }).catch(err => {
        table3dInitializing = false;
        el.mahjongTable.classList.remove('is-3d-mode');
        console.warn('[table3d] init failed, falling back to 2.5D:', err);
      });
    } catch (err) {
      table3dInitializing = false;
      el.mahjongTable.classList.remove('is-3d-mode');
      console.warn('[table3d] WebGL unavailable, falling back to 2.5D:', err);
    }
    return null;
  }

  function buildTable3DPayload(state, opts = {}) {
    if (!state || !Array.isArray(state.players)) return null;
    const viewerSeat = state.viewerSeat || 0;
    const latestDiscardUid = state.lastDiscardInfo && state.lastDiscardInfo.tile ? state.lastDiscardInfo.tile.uid : null;
    const ronDangerIds = opts.ronDangerIds || null;
    const openHands = !!opts.openHands;
    const isReplay = !!opts.isReplay;
    const activeAbs = (state.phase === 'DISCARD_SETTLING' && state.lastDiscardInfo)
      ? state.lastDiscardInfo.seat
      : state.currentSeat;
    if (Number.isInteger(activeAbs) && activeAbs >= 0) {
      lastConsoleActiveSeat = (activeAbs - viewerSeat + 4) % 4;
    }
    const consoleInfo = {
      roundLabel: state.roundLabel || '第 1 局',
      wallRemain: state.wallRemain ?? 0,
      activeSeat: lastConsoleActiveSeat,
      dealerRelSeat: (state.dealerSeat - viewerSeat + 4) % 4,
      scores: [0, 1, 2, 3].map(r => {
        const sc = Number(state.players[(viewerSeat + r) % 4]?.score) || 0;
        return sc > 0 ? `+${sc}` : String(sc);
      }),
      rawScores: [0, 1, 2, 3].map(r => Number(state.players[(viewerSeat + r) % 4]?.score) || 0),
      diffMode: consoleDiffActive,
      winds: [0, 1, 2, 3].map(r => {
        const abs = (viewerSeat + r) % 4;
        return WINDS[(abs - state.dealerSeat + 4) % 4];
      })
    };
    const seats = [0, 1, 2, 3].map(rel => {
      const abs = (viewerSeat + rel) % 4;
      const p = state.players[abs];
      if (!p) return null;
      const discards = (p.discards || [])
        .filter(d => !d.called && d.tile)
        .map(d => ({
          uid: d.tile.uid,
          id: d.tile.id,
          tsumogiri: isReplay && !!d.tsumogiri,
          dimTsumogiri: isReplay && !!d.tsumogiri,
          ronDanger: !!(ronDangerIds && ronDangerIds.has(d.tile.id)),
          latest: latestDiscardUid !== null && d.tile.uid === latestDiscardUid
        }));
      const melds = (p.melds || []).map(m => {
        const tiles = m.tiles || [];
        let kind = 'pon';
        if (!m.open) kind = 'ankan';
        else if (m.kanType === 'kakan') kind = 'kakan';
        else if (m.kanType === 'daiminkan' || tiles.length === 4) kind = 'kan';
        const fromRel = (m.fromSeat !== null && m.fromSeat !== undefined)
          ? (m.fromSeat - abs + 4) % 4
          : 3;
        const meldTileId = tiles[0] ? tiles[0].id : 0;
        return { kind, id: meldTileId, fromRel };
      });
      const isRevealed = rel !== 0 && openHands && Array.isArray(p.hand);
      const handIds = isRevealed ? p.hand.map(t => t.id) : [];
      const handUids = isRevealed ? p.hand.map(t => t.uid) : [];
      const handCount = Array.isArray(p.hand) ? p.hand.length : (p.handCount || 0);
      const drawGap = handCount % 3 === 2;
      return { discards, melds, open: isRevealed, hand: handIds, handUids, handCount, drawGap };
    });
    return { consoleInfo, seats };
  }

  function isTable3DActive() {
    return !!(table3d && el.mahjongTable && el.mahjongTable.classList.contains('is-3d-mode'));
  }

  function refreshConsoleScoreDiff() {
    if (!lastTable3dPayload || !lastTable3dPayload.consoleInfo) return;
    lastTable3dPayload.consoleInfo.diffMode = consoleDiffActive;
    if (table3d && isTable3DActive()) {
      table3d.setConsoleInfo(lastTable3dPayload.consoleInfo);
      table3d.renderOnce();
    }
  }

  function triggerConsoleScoreDiff() {
    if (!isTable3DActive() || !lastTable3dPayload || !lastTable3dPayload.consoleInfo) return;
    consoleDiffActive = true;
    if (consoleDiffTimer) {
      clearTimeout(consoleDiffTimer);
      consoleDiffTimer = null;
    }
    refreshConsoleScoreDiff();
    consoleDiffTimer = setTimeout(() => {
      consoleDiffTimer = null;
      consoleDiffActive = false;
      refreshConsoleScoreDiff();
    }, 2000);
  }

  function syncTable3D(state, opts = {}) {
    const payload = buildTable3DPayload(state, opts);
    if (!payload) return;
    lastTable3dPayload = payload;
    const inst = ensureTable3D();
    if (inst) {
      inst.setLiveState(payload);
      scheduleTableOverlays();
    }
  }

  window.addEventListener('yihuang:table3d-ready', () => {
    ensureTable3D();
  });
  let matchHistoryPushed = false;
  let turnClockTimer = null;
  let turnClockKey = null;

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
  const guestClientId = getOrCreateClientId();
  let onlineClientId = guestClientId;
  let authToken = '';
  let authAutoLoginPref = true;
  let currentAuthUser = null;
  let authMode = 'login';
  try {
    const savedLocal = localStorage.getItem(AUTH_TOKEN_KEY) || '';
    const savedSess = sessionStorage.getItem(AUTH_TOKEN_KEY) || '';
    authToken = savedLocal || savedSess;
    authAutoLoginPref = !!savedLocal || !savedSess;
  } catch (_) {}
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
  let lastReplayRenderedStep = -1;
  let replayPlaying = false;
  let replayTimer = null;
  let replaySpeed = 1;
  let replayModel = null;
  let replayModelV2 = null;
  let replayModelPromise = null;
  let replayAdviceOn = false;

  function loadPolicyModel() {
    if (replayModel) return Promise.resolve(replayModelV2 || replayModel);
    if (replayModelPromise) return replayModelPromise;
    replayModelPromise = (async () => {
      try {
        const res = await fetch('./training/v1.json');
        if (!res.ok) throw Error('weights unavailable');
        const data = await res.json();
        if (data && data.version === 'yh-bc-v1' && window.YihuangPolicy && typeof window.YihuangPolicy.choose === 'function') {
          replayModel = data;
          try {
            if (window.YihuangPolicyV2 && typeof window.YihuangPolicyV2.choose === 'function') {
              const r2 = await fetch('./training/rl/v2.json');
              if (r2.ok) {
                const d2 = await r2.json();
                if (d2 && Array.isArray(d2.layers)) replayModelV2 = d2;
              }
            }
          } catch (_) {}
          if (localGame) {
            localGame.aiPolicy = getActiveAiPolicy();
          }
          return replayModelV2 || replayModel;
        }
      } catch (_) {}
      return null;
    })().finally(() => {
      replayModelPromise = null;
    });
    return replayModelPromise;
  }

  function getActiveAiPolicy() {
    if (replayModel && replayModelV2 && window.YihuangPolicyV2 && typeof window.YihuangPolicyV2.choose === 'function') {
      const v1 = replayModel;
      return {
        choose: (m, g, seat, waiter) => window.YihuangPolicyV2.choose(m, v1, g, seat, waiter),
        model: replayModelV2
      };
    }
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
    table3dMatCfg = { style: effective, customUrl: effective === 'custom' ? customUrl : '' };
    if (table3d) table3d.setMatStyle(table3dMatCfg.style, table3dMatCfg.customUrl);
  }

  function syncBgmButton() {
    if (!el.btnBgmToggle) return;
    const on = !!profile.bgmEnabled;
    el.btnBgmToggle.textContent = on ? '♪ 音乐' : '♪ 已关';
    el.btnBgmToggle.setAttribute('aria-pressed', String(on));
    el.btnBgmToggle.classList.toggle('is-off', !on);
  }

  function applyProfileToUI() {
    if (el.topAvatar) el.topAvatar.src = resolveAvatarUrl(profile.avatar);
    if (el.topNickname) el.topNickname.textContent = profile.nickname;
    el.hallAvatar.src = resolveAvatarUrl(profile.avatar);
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

  let watching = false;
  function isMatchInProgress() {
    if (watching) return false;
    if (appMode === 'local' && localGame && localGame.phase !== 'ROUND_END') return true;
    if (appMode === 'online' && onlineRoomId && onlineLastState && onlineLastState.phase !== 'ROUND_END') return true;
    return false;
  }

  function syncBackHallButton() {
    if (!el.btnBackHall) return;
    el.btnBackHall.classList.remove('is-locked');
    el.btnBackHall.setAttribute('aria-disabled', 'false');
    el.btnBackHall.textContent = onlineRoomId ? '退出房间' : '返回大厅';
    el.btnBackHall.title = el.btnBackHall.textContent;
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
    const inLiveGame = viewName === 'table' && !inReplayMode;
    const appShellEl = document.getElementById('appShell');
    if (appShellEl) {
      appShellEl.classList.toggle('is-in-game', inLiveGame);
      appShellEl.classList.toggle('is-local-mode', inLiveGame && appMode === 'local');
    }
    const tableExitBtn = document.getElementById('btnTableExit');
    if (tableExitBtn) tableExitBtn.classList.toggle('hidden', !inLiveGame);
    if (inLiveGame && typeof syncInGameSettingsUI === 'function') syncInGameSettingsUI();
    if (viewName === 'table') {
      ensureTable3D();
      if (table3d) requestAnimationFrame(() => table3d && table3d.resize());
    }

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
      img.src = item.image;
      img.alt = item.label;
      btn.appendChild(img);
      btn.addEventListener('click', () => {
        draftProfile.avatar = item.src;
        el.profilePreviewImg.src = item.image;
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

  function paintVolume(input) {
    input.style.setProperty('--volume', input.value + '%');
  }
  document.querySelectorAll('input[type="range"][id$="VolRange"]').forEach(input => {
    paintVolume(input);
    input.addEventListener('input', () => paintVolume(input));
  });

  function openProfileModal() {
    draftProfile = Object.assign({}, profile);
    draftCustomMat = customMatDataUrl;
    el.profilePreviewImg.src = resolveAvatarUrl(draftProfile.avatar);
    resetProfileSections();
    el.profileNickInput.value = draftProfile.nickname;
    el.profileTtsToggle.checked = !!draftProfile.ttsEnabled;
    if (el.profileVoiceToggle) el.profileVoiceToggle.checked = draftProfile.voicePlaybackEnabled !== false;
    if (el.profileBgmToggle) el.profileBgmToggle.checked = !!draftProfile.bgmEnabled;
    if (el.profileSfxToggle) el.profileSfxToggle.checked = !!draftProfile.sfxEnabled;
    if (el.profileBgmVolRange && el.profileBgmVolVal) {
      el.profileBgmVolRange.value = String(draftProfile.bgmVolume);
      paintVolume(el.profileBgmVolRange);
      el.profileBgmVolVal.textContent = `${draftProfile.bgmVolume}%`;
    }
    if (el.profileSfxVolRange && el.profileSfxVolVal) {
      el.profileSfxVolRange.value = String(draftProfile.sfxVolume);
      paintVolume(el.profileSfxVolRange);
      el.profileSfxVolVal.textContent = `${draftProfile.sfxVolume}%`;
    }
    syncDiscardModePills();
    renderPresetAvatars();
    syncMatSwatches();
    if (typeof showPwdMsg === 'function') showPwdMsg('');
    if (typeof setProfileTab === 'function') setProfileTab('account');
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
    if (authToken && currentAuthUser) {
      syncCloudProfile();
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

  function normalizePropId(propId) {
    return propId === 'cheers' ? 'tea' : (PROP_SVGS[propId] ? propId : 'flower');
  }

  function playPropSfx(propId, phase = 'impact') {
    if (!profile.sfxEnabled) return;
    const pid = normalizePropId(propId);
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const vol = Math.max(0.05, Math.min(1, Number(profile.sfxVolume ?? 0.85)));

      const makeNoise = (durSec) => {
        const len = Math.max(1, Math.floor(ctx.sampleRate * durSec));
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        return src;
      };

      if (pid === 'bomb' && phase === 'fuse') {
        const n = makeNoise(0.35);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(3400, now);
        bp.Q.value = 1.6;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.045 * vol, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
        n.connect(bp); bp.connect(g); g.connect(ctx.destination);
        n.start(now); n.stop(now + 0.35);
      } else if (pid === 'bomb') {
        // 深沉爆炸低频 + 冲击噪声
        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(145, now);
        osc.frequency.exponentialRampToValueAtTime(28, now + 0.42);
        og.gain.setValueAtTime(0.28 * vol, now);
        og.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
        osc.connect(og); og.connect(ctx.destination);
        osc.start(now); osc.stop(now + 0.46);

        const n = makeNoise(0.42);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(1400, now);
        lp.frequency.exponentialRampToValueAtTime(180, now + 0.4);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.22 * vol, now);
        ng.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
        n.connect(lp); lp.connect(ng); ng.connect(ctx.destination);
        n.start(now); n.stop(now + 0.43);
      } else if (pid === 'egg' || pid === 'tomato') {
        // 脆裂 + 汁液拍溅
        const n = makeNoise(0.18);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(pid === 'egg' ? 1900 : 1200, now);
        bp.Q.value = 0.9;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.18 * vol, now);
        ng.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
        n.connect(bp); bp.connect(ng); ng.connect(ctx.destination);
        n.start(now); n.stop(now + 0.18);

        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(pid === 'egg' ? 360 : 250, now);
        osc.frequency.exponentialRampToValueAtTime(95, now + 0.15);
        og.gain.setValueAtTime(0.14 * vol, now);
        og.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.connect(og); og.connect(ctx.destination);
        osc.start(now); osc.stop(now + 0.17);
      } else if (pid === 'flower') {
        // 柔和竖琴滑音
        [587.3, 739.9, 880, 1174.6].forEach((freq, idx) => {
          const t0 = now + idx * 0.055;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, t0);
          g.gain.setValueAtTime(0.075 * vol, t0);
          g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.32);
          osc.connect(g); g.connect(ctx.destination);
          osc.start(t0); osc.stop(t0 + 0.34);
        });
      } else if (pid === 'tea') {
        // 清脆青瓷碰杯声
        [2480, 3720].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + idx * 0.01);
          g.gain.setValueAtTime((idx === 0 ? 0.11 : 0.06) * vol, now + idx * 0.01);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
          osc.connect(g); g.connect(ctx.destination);
          osc.start(now + idx * 0.01); osc.stop(now + 0.4);
        });
      } else if (pid === 'slipper') {
        // 清脆拍打声
        const n = makeNoise(0.12);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(950, now);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.28 * vol, now);
        ng.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
        n.connect(hp); hp.connect(ng); ng.connect(ctx.destination);
        n.start(now); n.stop(now + 0.12);

        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(210, now);
        osc.frequency.exponentialRampToValueAtTime(70, now + 0.09);
        og.gain.setValueAtTime(0.18 * vol, now);
        og.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        osc.connect(og); og.connect(ctx.destination);
        osc.start(now); osc.stop(now + 0.11);
      } else if (pid === 'hammer') {
        // 卡通木锤“咚”声
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(340, now);
        osc.frequency.exponentialRampToValueAtTime(145, now + 0.12);
        g.gain.setValueAtTime(0.2 * vol, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
        osc.connect(g); g.connect(ctx.destination);
        osc.start(now); osc.stop(now + 0.15);
      } else if (pid === 'ice' && phase === 'shatter') {
        // 冰层碎裂脆响
        const n = makeNoise(0.24);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(2600, now);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.18 * vol, now);
        ng.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        n.connect(hp); hp.connect(ng); ng.connect(ctx.destination);
        n.start(now); n.stop(now + 0.24);
        [2950, 4120, 5200].forEach((freq, idx) => {
          const t0 = now + idx * 0.025;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, t0);
          g.gain.setValueAtTime(0.06 * vol, t0);
          g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
          osc.connect(g); g.connect(ctx.destination);
          osc.start(t0); osc.stop(t0 + 0.16);
        });
      } else if (pid === 'ice') {
        // 结冰寒气晶莹声
        [1568, 2093, 2637].forEach((freq, idx) => {
          const t0 = now + idx * 0.04;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, t0);
          g.gain.setValueAtTime(0.065 * vol, t0);
          g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
          osc.connect(g); g.connect(ctx.destination);
          osc.start(t0); osc.stop(t0 + 0.26);
        });
      }
      setTimeout(() => ctx.close().catch(() => {}), 700);
    } catch (_) {}
  }

  function triggerBadgeClass(badge, cls, durationMs, timerKey) {
    if (!badge) return;
    if (badge[timerKey]) clearTimeout(badge[timerKey]);
    badge.classList.remove(cls);
    void badge.offsetWidth;
    badge.classList.add(cls);
    badge[timerKey] = setTimeout(() => {
      badge.classList.remove(cls);
      badge[timerKey] = null;
    }, durationMs);
  }

  function spawnImpactFx(x, y, propId, targetBadge, avSize = 72) {
    const pid = normalizePropId(propId);
    const s = avSize / 64;
    const impact = document.createElement('div');
    impact.className = 'fx-impact';
    impact.style.left = `${x}px`;
    impact.style.top = `${y}px`;
    impact.style.setProperty('--fx-av', `${avSize}px`);
    el.fxLayer.appendChild(impact);

    if (pid === 'bomb') {
      // 550~620ms 亮光命中 → 620~850ms 橙黄火焰爆开 → 850~1400ms 灰黑烟雾膨胀消散 → 1400~2200ms 头像熏黑恢复
      playPropSfx('bomb', 'impact');
      triggerBadgeClass(targetBadge, 'hit-shake', 680, '_fxShakeTimer');
      triggerBadgeClass(targetBadge, 'hit-scorch', 1650, '_fxScorchTimer');

      const flash = document.createElement('div');
      flash.className = 'fx-bomb-flash';
      impact.appendChild(flash);

      const shock = document.createElement('div');
      shock.className = 'fx-blast-ring';
      impact.appendChild(shock);

      const flame = document.createElement('div');
      flame.className = 'fx-bomb-flame';
      flame.innerHTML = `<svg viewBox="0 0 100 100"><defs><radialGradient id="fx-bf-g" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ffffff"/><stop offset="28%" stop-color="#fef08a"/><stop offset="65%" stop-color="#fb923c"/><stop offset="100%" stop-color="#dc2626" stop-opacity="0.88"/></radialGradient></defs><polygon points="50,4 60,28 84,18 70,42 96,54 68,61 78,86 52,70 36,94 34,66 8,70 26,46 6,28 34,32" fill="url(#fx-bf-g)"/><polygon points="50,20 56,36 72,30 62,45 78,54 59,58 64,74 50,62 39,76 40,58 23,59 35,46 24,33 41,36" fill="#fef9c3"/></svg>`;
      impact.appendChild(flame);

      // 火焰火星
      for (let i = 0; i < 10; i++) {
        const ang = (Math.PI * 2 * i) / 10 + (Math.random() - 0.5) * 0.25;
        const dist = (42 + Math.random() * 38) * s;
        const sp = document.createElement('div');
        sp.className = 'fx-bomb-spark-fly';
        sp.style.setProperty('--dx', `${Math.round(Math.cos(ang) * dist)}px`);
        sp.style.setProperty('--dy', `${Math.round(Math.sin(ang) * dist)}px`);
        sp.style.setProperty('--delay', `${40 + Math.round(Math.random() * 60)}ms`);
        impact.appendChild(sp);
      }

      // 灰黑色膨胀烟雾（850~1400ms 主导）
      for (let i = 0; i < 9; i++) {
        const ang = (Math.PI * 2 * i) / 9 + (Math.random() - 0.5) * 0.3;
        const dist = (28 + Math.random() * 36) * s;
        const sm = document.createElement('div');
        sm.className = 'fx-bomb-smoke';
        sm.style.setProperty('--dx', `${Math.round(Math.cos(ang) * dist)}px`);
        sm.style.setProperty('--dy', `${Math.round(Math.sin(ang) * dist - 18 * s)}px`);
        sm.style.setProperty('--sz', `${Math.round((30 + Math.random() * 20) * s)}px`);
        sm.style.setProperty('--delay', `${160 + Math.round(Math.random() * 110)}ms`);
        impact.appendChild(sm);
      }

      setTimeout(() => impact.remove(), 1850);
      return;
    }

    if (pid === 'egg') {
      // 蛋壳碎裂重力落下 + 半透明蛋黄蛋白覆盖并缓慢滑落（约 2 秒）
      playPropSfx('egg');
      triggerBadgeClass(targetBadge, 'hit-shake', 520, '_fxShakeTimer');

      const splat = document.createElement('div');
      splat.className = 'fx-egg-splat';
      splat.innerHTML = `<svg viewBox="0 0 92 104"><path d="M46 12 C60 10 73 20 71 34 C81 40 78 57 65 60 C63 72 60 86 56 86 C52 86 53 71 49 66 C45 74 42 94 37 94 C32 94 34 73 31 65 C19 67 11 53 17 41 C10 29 22 14 36 17 Z" fill="#fffdf5" fill-opacity="0.78" stroke="#e7e0d0" stroke-width="1.4"/><circle cx="46" cy="40" r="15" fill="#fbbf24" fill-opacity="0.88" stroke="#d97706" stroke-width="1.6"/><ellipse cx="41" cy="34" rx="5.2" ry="3.2" fill="#fef9c3" opacity="0.9"/><path d="M46 54 C48 64 49 74 46 78 C43 74 44 64 46 54 Z" fill="#f59e0b" fill-opacity="0.82"/></svg>`;
      impact.appendChild(splat);

      // 重力下落的碎蛋壳
      for (let i = 0; i < 7; i++) {
        const vx = ((i - 3) * 15 + (Math.random() - 0.5) * 10) * s;
        const peakY = -(24 + Math.random() * 22) * s;
        const endY = (60 + Math.random() * 34) * s;
        const sh = document.createElement('div');
        sh.className = 'fx-gravity-shard';
        sh.style.setProperty('--vx', `${Math.round(vx)}px`);
        sh.style.setProperty('--py', `${Math.round(peakY)}px`);
        sh.style.setProperty('--ey', `${Math.round(endY)}px`);
        sh.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 420)}deg`);
        sh.style.setProperty('--dur', `${780 + Math.round(Math.random() * 260)}ms`);
        sh.innerHTML = `<svg viewBox="0 0 20 20"><polygon points="3,14 9,3 17,9 13,17 6,16" fill="#fef3c7" stroke="#b45309" stroke-width="1.3"/></svg>`;
        impact.appendChild(sh);
      }

      setTimeout(() => impact.remove(), 2200);
      return;
    }

    if (pid === 'flower') {
      // 玫瑰绽放 + 花瓣四周散开 + 少量自然飘落 + 头像粉金色柔光
      playPropSfx('flower');
      triggerBadgeClass(targetBadge, 'hit-rose-glow', 1600, '_fxGlowTimer');

      const bloom = document.createElement('div');
      bloom.className = 'fx-rose-bloom';
      bloom.innerHTML = PROP_SVGS.flower;
      impact.appendChild(bloom);

      // 四周散开的花瓣
      for (let i = 0; i < 9; i++) {
        const ang = (Math.PI * 2 * i) / 9 + (Math.random() - 0.5) * 0.25;
        const dist = (42 + Math.random() * 30) * s;
        const p = document.createElement('div');
        p.className = 'fx-particle';
        p.style.setProperty('--dx', `${Math.round(Math.cos(ang) * dist)}px`);
        p.style.setProperty('--dy', `${Math.round(Math.sin(ang) * dist - 8 * s)}px`);
        p.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 320)}deg`);
        p.style.setProperty('--dur', '1.15s');
        p.innerHTML = `<svg viewBox="0 0 24 24"><path d="M12 4 C17 5 20 10 17 16 C14 20 9 19 6 15 C4 11 7 5 12 4 Z" fill="${i % 2 === 0 ? '#f43f5e' : '#fda4af'}"/></svg>`;
        impact.appendChild(p);
      }

      // 少量自然飘落的花瓣
      for (let i = 0; i < 6; i++) {
        const drift = document.createElement('div');
        drift.className = 'fx-petal-drift';
        drift.style.setProperty('--sx', `${Math.round((Math.random() - 0.5) * 48 * s)}px`);
        drift.style.setProperty('--sway', `${Math.round((i % 2 === 0 ? 1 : -1) * (16 + Math.random() * 14) * s)}px`);
        drift.style.setProperty('--delay', `${160 + i * 110}ms`);
        drift.innerHTML = `<svg viewBox="0 0 22 22"><path d="M11 3 C16 5 18 11 14 17 C10 19 6 16 5 11 C4 7 7 3 11 3 Z" fill="${i % 2 === 0 ? '#fb7185' : '#fecdd3'}"/></svg>`;
        impact.appendChild(drift);
      }

      setTimeout(() => impact.remove(), 2250);
      return;
    }

    if (pid === 'tea') {
      // 青瓷茶杯轻倾敬茶 → 回正 → 两缕白色水汽 + 瓷器碰杯声 + 书法「请喝茶」
      playPropSfx('tea');
      triggerBadgeClass(targetBadge, 'hit-tea-glow', 1500, '_fxGlowTimer');

      const cup = document.createElement('div');
      cup.className = 'fx-tea-offer';
      cup.innerHTML = PROP_SVGS.tea;
      impact.appendChild(cup);

      for (let i = 0; i < 2; i++) {
        const st = document.createElement('div');
        st.className = 'fx-tea-steam';
        st.style.setProperty('--sx', `${Math.round((i === 0 ? -10 : 9) * s)}px`);
        st.style.setProperty('--delay', `${360 + i * 180}ms`);
        st.innerHTML = `<svg viewBox="0 0 24 44"><path d="M12 40 C6 32 18 24 11 16 C6 10 14 5 12 2" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity="0.88"/></svg>`;
        impact.appendChild(st);
      }

      const cal = document.createElement('div');
      cal.className = y < avSize * 1.15 ? 'fx-tea-calligraphy is-below' : 'fx-tea-calligraphy';
      cal.textContent = '请喝茶';
      impact.appendChild(cal);

      setTimeout(() => impact.remove(), 2100);
      return;
    }

    if (pid === 'slipper') {
      // 拍在头像上 → 震动挤压 + 留下鞋印渐隐
      playPropSfx('slipper');
      triggerBadgeClass(targetBadge, 'hit-slap', 540, '_fxShakeTimer');

      const burst = document.createElement('div');
      burst.className = 'fx-slap-burst';
      burst.innerHTML = `<svg viewBox="0 0 90 90"><g stroke="#fde047" stroke-width="3.2" stroke-linecap="round"><line x1="45" y1="6" x2="45" y2="18"/><line x1="74" y1="16" x2="66" y2="25"/><line x1="84" y1="45" x2="72" y2="45"/><line x1="74" y1="74" x2="65" y2="65"/><line x1="16" y1="74" x2="25" y2="65"/><line x1="6" y1="45" x2="18" y2="45"/><line x1="16" y1="16" x2="25" y2="25"/></g></svg>`;
      impact.appendChild(burst);

      const print = document.createElement('div');
      print.className = 'fx-shoeprint';
      print.innerHTML = `<svg viewBox="0 0 64 84"><g transform="rotate(-16 32 42)" fill="#1e293b" fill-opacity="0.72"><path d="M32 6 C44 6 51 15 49 30 C48 40 45 48 43 56 C41 64 38 76 31 76 C24 76 21 65 20 56 C18 47 16 39 15 29 C14 15 20 6 32 6 Z"/><g stroke="#f8fafc" stroke-width="2" stroke-linecap="round" opacity="0.55"><line x1="21" y1="18" x2="43" y2="18"/><line x1="19" y1="26" x2="45" y2="26"/><line x1="20" y1="34" x2="44" y2="34"/><line x1="22" y1="42" x2="42" y2="42"/><line x1="24" y1="54" x2="40" y2="54"/><line x1="25" y1="62" x2="39" y2="62"/></g></g></svg>`;
      impact.appendChild(print);

      setTimeout(() => impact.remove(), 1950);
      return;
    }

    if (pid === 'tomato') {
      // 西红柿汁液飞溅 + 番茄籽重力掉落 + 红色果浆滑落
      playPropSfx('tomato');
      triggerBadgeClass(targetBadge, 'hit-shake', 520, '_fxShakeTimer');

      const splat = document.createElement('div');
      splat.className = 'fx-tomato-splat';
      splat.innerHTML = `<svg viewBox="0 0 92 104"><path d="M46 14 C58 10 72 19 72 34 C82 40 80 56 67 60 C65 73 61 88 57 88 C53 88 54 71 50 66 C45 75 43 96 38 96 C33 96 35 73 31 65 C18 67 10 53 16 40 C9 28 21 13 35 17 Z" fill="#dc2626" fill-opacity="0.78" stroke="#991b1b" stroke-width="1.3"/><ellipse cx="36" cy="36" rx="2.6" ry="4" fill="#fef08a" transform="rotate(-24 36 36)"/><ellipse cx="55" cy="42" rx="2.4" ry="3.8" fill="#fef08a" transform="rotate(20 55 42)"/><ellipse cx="44" cy="54" rx="2.2" ry="3.5" fill="#fef08a" transform="rotate(-10 44 54)"/><ellipse cx="50" cy="28" rx="4.5" ry="2.4" fill="#fca5a5" opacity="0.55"/></svg>`;
      impact.appendChild(splat);

      for (let i = 0; i < 8; i++) {
        const vx = ((i - 3.5) * 15 + (Math.random() - 0.5) * 10) * s;
        const peakY = -(22 + Math.random() * 24) * s;
        const endY = (56 + Math.random() * 34) * s;
        const drop = document.createElement('div');
        drop.className = 'fx-gravity-shard';
        drop.style.setProperty('--vx', `${Math.round(vx)}px`);
        drop.style.setProperty('--py', `${Math.round(peakY)}px`);
        drop.style.setProperty('--ey', `${Math.round(endY)}px`);
        drop.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 240)}deg`);
        drop.style.setProperty('--dur', `${700 + Math.round(Math.random() * 250)}ms`);
        drop.innerHTML = i % 3 === 0
          ? `<svg viewBox="0 0 16 16"><ellipse cx="8" cy="8" rx="3" ry="5" fill="#fef08a"/></svg>`
          : `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5" fill="#ef4444" opacity="0.88"/></svg>`;
        impact.appendChild(drop);
      }

      setTimeout(() => impact.remove(), 2200);
      return;
    }

    if (pid === 'ice') {
      // 头像逐渐结冰（约 1 秒）→ 随后冰层碎裂
      playPropSfx('ice', 'freeze');
      triggerBadgeClass(targetBadge, 'hit-freeze', 1120, '_fxFreezeTimer');

      const frost = document.createElement('div');
      frost.className = 'fx-ice-freeze';
      frost.innerHTML = `<svg viewBox="0 0 92 92"><defs><linearGradient id="fx-ic-g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.72"/><stop offset="50%" stop-color="#7dd3fc" stop-opacity="0.54"/><stop offset="100%" stop-color="#0284c7" stop-opacity="0.68"/></linearGradient></defs><polygon points="16,12 48,6 78,16 84,50 74,80 42,86 14,76 8,44" fill="url(#fx-ic-g)" stroke="#e0f2fe" stroke-width="2"/><path d="M22 24L44 42L68 26M44 42L38 72M44 42L66 64" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.85"/></svg>`;
      impact.appendChild(frost);

      setTimeout(() => {
        playPropSfx('ice', 'shatter');
        triggerBadgeClass(targetBadge, 'hit-shake', 420, '_fxShakeTimer');
        frost.remove();
        for (let i = 0; i < 11; i++) {
          const vx = ((i - 5) * 13 + (Math.random() - 0.5) * 12) * s;
          const peakY = -(26 + Math.random() * 28) * s;
          const endY = (66 + Math.random() * 34) * s;
          const sh = document.createElement('div');
          sh.className = 'fx-gravity-shard';
          sh.style.setProperty('--vx', `${Math.round(vx)}px`);
          sh.style.setProperty('--py', `${Math.round(peakY)}px`);
          sh.style.setProperty('--ey', `${Math.round(endY)}px`);
          sh.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 480)}deg`);
          sh.style.setProperty('--dur', `${760 + Math.round(Math.random() * 260)}ms`);
          sh.innerHTML = `<svg viewBox="0 0 20 20"><polygon points="10,2 18,9 12,18 3,12" fill="${i % 2 === 0 ? '#bae6fd' : '#7dd3fc'}" fill-opacity="0.9" stroke="#ffffff" stroke-width="1.2"/></svg>`;
          impact.appendChild(sh);
        }
      }, 1020);

      setTimeout(() => impact.remove(), 2200);
      return;
    }

    setTimeout(() => impact.remove(), 1700);
  }

  function playHammerFx(x, y, targetBadge, avSize = 72) {
    // 头像上方出现木锤，连续敲击三次
    const s = avSize / 64;
    const impact = document.createElement('div');
    impact.className = 'fx-impact';
    impact.style.left = `${x}px`;
    impact.style.top = `${y}px`;
    impact.style.setProperty('--fx-av', `${avSize}px`);
    el.fxLayer.appendChild(impact);

    const mallet = document.createElement('div');
    mallet.className = y < avSize * 1.15 ? 'fx-hammer-mallet is-low' : 'fx-hammer-mallet';
    mallet.innerHTML = PROP_SVGS.hammer;
    impact.appendChild(mallet);

    const hitTimes = [180, 500, 820];
    hitTimes.forEach((ms) => {
      setTimeout(() => {
        playPropSfx('hammer');
        triggerBadgeClass(targetBadge, 'hit-bonk', 280, '_fxShakeTimer');
        for (let i = 0; i < 5; i++) {
          const ang = -Math.PI * (0.15 + 0.7 * (i / 4)) + (Math.random() - 0.5) * 0.2;
          const dist = (34 + Math.random() * 24) * s;
          const st = document.createElement('div');
          st.className = 'fx-particle';
          st.style.setProperty('--dx', `${Math.round(Math.cos(ang) * dist)}px`);
          st.style.setProperty('--dy', `${Math.round(Math.sin(ang) * dist - 10 * s)}px`);
          st.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 200)}deg`);
          st.style.setProperty('--dur', '0.45s');
          st.innerHTML = `<svg viewBox="0 0 20 20"><path d="M10 1L12.5 7L19 8L14 12.5L15.5 19L10 15.5L4.5 19L6 12.5L1 8L7.5 7Z" fill="#fde047" stroke="#f59e0b" stroke-width="1"/></svg>`;
          impact.appendChild(st);
          setTimeout(() => st.remove(), 500);
        }
      }, ms);
    });

    setTimeout(() => impact.remove(), 1450);
  }

  function playInteractionFx(fromAbsSeat, targetAbsSeat, propId) {
    const pid = normalizePropId(propId);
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
    const avSize = Math.max(46, Math.min(120, Math.round(Math.max(tr.width, tr.height))));
    const targetBadge = el.seatBadges[targetRel];

    // 锤子：直接在目标头像上方弹出并连续敲击三次
    if (pid === 'hammer') {
      playHammerFx(x2, y2, targetBadge, avSize);
      return;
    }

    const proj = document.createElement('div');
    proj.className = `fx-projectile fx-proj-${pid}`;
    proj.style.setProperty('--fx-av', `${avSize}px`);
    proj.innerHTML = PROP_SVGS[pid] || PROP_SVGS.flower;
    if (pid === 'bomb') {
      const sp = document.createElement('span');
      sp.className = 'fx-fuse-spark';
      proj.appendChild(sp);
      playPropSfx('bomb', 'fuse');
    }
    el.fxLayer.appendChild(proj);

    const startTs = performance.now();
    const popMs = pid === 'bomb' ? 120 : 0;
    const flyMs = pid === 'bomb' ? 430 : (pid === 'slipper' ? 340 : (pid === 'flower' || pid === 'tea' ? 500 : 430));
    const totalMs = popMs + flyMs;
    const arcHeight = pid === 'tea'
      ? Math.min(64, Math.max(28, Math.hypot(x2 - x1, y2 - y1) * 0.12))
      : Math.min(115, Math.max(48, Math.hypot(x2 - x1, y2 - y1) * 0.22));
    let lastTrailTs = 0;

    function spawnTrailDot(tx, ty) {
      const dot = document.createElement('div');
      dot.className = pid === 'bomb' ? 'fx-trail-smoke' : 'fx-trail-frost';
      dot.style.left = `${tx}px`;
      dot.style.top = `${ty}px`;
      dot.style.setProperty('--fx-av', `${avSize}px`);
      el.fxLayer.appendChild(dot);
      setTimeout(() => dot.remove(), 460);
    }

    function step(now) {
      const elapsed = now - startTs;
      if (pid === 'bomb' && elapsed < popMs) {
        // 0~120ms：炸弹从自己头像弹出，引线冒火星
        const p = elapsed / popMs;
        const sc = 0.32 + Math.sin(p * Math.PI * 0.65) * 0.85;
        proj.style.transform = `translate3d(${x1}px, ${y1 - p * 12}px, 0) translate(-50%, -50%) scale(${sc.toFixed(3)}) rotate(${(-14 * (1 - p)).toFixed(1)}deg)`;
        requestAnimationFrame(step);
        return;
      }

      const t = Math.min(1, (elapsed - popMs) / flyMs);
      const ease = pid === 'slipper' ? (1 - Math.pow(1 - t, 1.15)) : (1 - Math.pow(1 - t, 1.32));
      const x = x1 + (x2 - x1) * ease;
      const y = (y1 - (pid === 'bomb' ? 12 * (1 - t) : 0)) + (y2 - y1) * ease - Math.sin(Math.PI * t) * arcHeight;
      const scale = 1 + Math.sin(Math.PI * t) * (pid === 'bomb' ? 0.24 : 0.16);
      let rot = 0;
      if (pid === 'tea') rot = Math.sin(t * Math.PI) * -8;
      else if (pid === 'flower') rot = t * 240;
      else if (pid === 'slipper') rot = t * 1080;
      else if (pid === 'bomb') rot = t * 580;
      else rot = t * 620;

      proj.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) scale(${scale.toFixed(3)}) rotate(${rot.toFixed(1)}deg)`;

      if ((pid === 'bomb' || pid === 'ice') && now - lastTrailTs >= 52 && t > 0.06 && t < 0.94) {
        lastTrailTs = now;
        spawnTrailDot(x, y);
      }

      if (elapsed < totalMs) {
        requestAnimationFrame(step);
      } else {
        proj.remove();
        spawnImpactFx(x2, y2, pid, targetBadge, avSize);
      }
    }
    requestAnimationFrame(step);
  }

  function closePropMenu() {
    el.propMenu.classList.add('hidden');
  }

  function openPropMenu(relSeat) {
    if (watching) return;
    const viewerSeat = appMode === 'online' ? onlineSeat : 0;
    const targetAbsSeat = (viewerSeat + relSeat) % 4;
    const badge = el.seatBadges[relSeat];
    if (!badge) return;

    el.propMenu.innerHTML = '';
    const grid = document.createElement('div');
    grid.className = PROPS.length > 4 ? 'prop-grid prop-grid-2row' : 'prop-grid';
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

    // 智能定位到头像旁，自动避让设置按钮、退出按钮、鸣牌按钮与通讯坞
    const tableRect = el.mahjongTable.getBoundingClientRect();
    const bRect = rectInStage(badge.getBoundingClientRect(), tableRect);
    const mw = el.propMenu.offsetWidth || 208;
    const mh = el.propMenu.offsetHeight || (PROPS.length > 4 ? 104 : 56);
    const pad = 10;

    const obstacleEls = [
      document.getElementById('btnSettings'),
      document.getElementById('btnQuickFullscreen'),
      el.btnTableExit,
      el.actionBar,
      document.getElementById('commDock')
    ].filter(node => node && !node.classList.contains('hidden') && node.offsetWidth > 0 && node.offsetHeight > 0);
    const obstacles = obstacleEls.map(node => rectInStage(node.getBoundingClientRect(), tableRect));

    const overlaps = (l, t) => {
      for (const ob of obstacles) {
        if (l < ob.right + 6 && l + mw > ob.left - 6 && t < ob.bottom + 6 && t + mh > ob.top - 6) {
          return true;
        }
      }
      return false;
    };

    const badgeCx = bRect.left + bRect.width / 2;
    const clampX = (x) => Math.max(pad, Math.min(bRect.stageW - mw - pad, x));
    const clampY = (y) => Math.max(pad, Math.min(bRect.stageH - mh - pad, y));

    const candidates = relSeat === 2
      ? [
          { left: clampX(badgeCx - mw / 2), top: bRect.bottom + 10, arrow: 'top' },
          { left: clampX(bRect.left - mw - 10), top: clampY(bRect.top), arrow: 'none' },
          { left: clampX(bRect.right + 10), top: clampY(bRect.top), arrow: 'none' }
        ]
      : [
          { left: clampX(badgeCx - mw / 2), top: bRect.top - mh - 10, arrow: 'bottom' },
          { left: clampX(badgeCx - mw / 2), top: bRect.bottom + 10, arrow: 'top' },
          { left: clampX(relSeat === 3 ? bRect.right + 10 : bRect.left - mw - 10), top: clampY(bRect.top + bRect.height / 2 - mh / 2), arrow: 'none' }
        ];

    let chosen = candidates[0];
    for (const c of candidates) {
      const fits = c.top >= pad && c.top + mh <= bRect.stageH - pad;
      if (fits && !overlaps(c.left, c.top)) {
        chosen = c;
        break;
      }
    }
    chosen.left = clampX(chosen.left);
    chosen.top = clampY(chosen.top);

    el.propMenu.style.left = `${Math.round(chosen.left)}px`;
    el.propMenu.style.top = `${Math.round(chosen.top)}px`;
    el.propMenu.dataset.arrow = chosen.arrow;
    const arrowX = Math.max(18, Math.min(mw - 18, badgeCx - chosen.left));
    el.propMenu.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);
  }

  async function sendInteraction(targetAbsSeat, propId) {
    const pid = normalizePropId(propId);
    const now = Date.now();
    if (now - lastInteractLocalTs < 150) return;
    lastInteractLocalTs = now;

    if (appMode === 'online' && onlineRoomId) {
      try {
        await apiPost('/api/room/interact', {
          roomId: onlineRoomId,
          clientId: onlineClientId,
          targetSeat: targetAbsSeat,
          propId: pid
        });
      } catch (err) {
        showToast(err.message || '互动失败');
      }
      return;
    }

    playInteractionFx(0, targetAbsSeat, pid);

    // 本地人机趣味回礼 / 回敬
    if (appMode === 'local' && localGame && Math.random() < 0.42) {
      setTimeout(() => {
        if (appMode !== 'local' || !localGame) return;
        const replyEm = (pid === 'flower' || pid === 'tea')
          ? 'clap'
          : (pid === 'bomb' || pid === 'hammer' || pid === 'slipper' ? 'angry' : (pid === 'ice' ? 'sweat' : 'cry'));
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
    if (el.chatForm) el.chatForm.classList.toggle('hidden', tab !== 'chat');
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

  function isVoiceMicSupported() {
    return !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function syncVoiceButtons() {
    const playbackOn = voicePlaybackOn();
    const micSupported = isVoiceMicSupported();
    if (el.btnMic) {
      el.btnMic.classList.toggle('active', micActive);
      el.btnMic.classList.toggle('pending', micPending);
      el.btnMic.classList.toggle('is-insecure', !micSupported);
      el.btnMic.title = !micSupported
        ? '语音通话需启用 HTTPS 域名后方可使用'
        : (micActive ? '关闭麦克风' : (micPending ? '正在获取麦克风…' : '开启麦克风'));
      el.btnMic.setAttribute('aria-pressed', String(micActive));
    }
    if (el.seatBadges[0]) el.seatBadges[0].classList.toggle('mic-on', micActive);
    if (el.btnSpeaker) {
      el.btnSpeaker.classList.toggle('active', playbackOn);
      el.btnSpeaker.classList.toggle('muted', !playbackOn);
      el.btnSpeaker.setAttribute('aria-pressed', String(playbackOn));
      el.btnSpeaker.title = playbackOn ? '接收玩家语音（开启）' : '接收玩家语音（已关闭）';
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
    if (watching) return;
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
    if (watching) return;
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
    if (!isVoiceMicSupported()) {
      showToast('语音通话需启用 HTTPS 域名后方可使用', 2800);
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
    if (table3d) table3d.setHighlightTileId(tileId);
    if (tileId === null || tileId === undefined) return;
    el.mahjongTable.querySelectorAll(`[data-tile-id="${tileId}"]`).forEach(node => {
      if (node.classList.contains('hand-tile')) return;
      node.classList.add('same-highlight');
    });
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
    scheduleTableOverlays();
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
    const ruleVariant = state.ruleVariant || (appMode === 'online' ? (onlineLastMeta?.ruleVariant || 'yihuang') : 'yihuang');
    const waits = YH.getWaitingTiles(remIds, me.melds || [], { ruleVariant });
    if (!waits.length) { el.waitBar.classList.add('hidden'); return; }

    renderWaitBarContent(state, waits);
  }

  function syncTenpaiIndicator(state) {
    latestTableState = state;
    const me = state && state.players ? state.players[state.viewerSeat] : null;
    const ruleVariant = state?.ruleVariant || (appMode === 'online' ? (onlineLastMeta?.ruleVariant || 'yihuang') : 'yihuang');
    if (state && state.phase !== 'ROUND_END' && me && Array.isArray(me.hand) && me.hand.length % 3 === 1) {
      currentTenpaiWaits = YH.getWaitingTiles(me.hand.map(t => t.id), me.melds || [], { ruleVariant });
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

  function createRiverCell(t, ori, latestDiscardUid, isTsumogiri = false) {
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
    if (isTsumogiri) inner.classList.add('is-tsumogiri');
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
    const sig = visible.map(e => `${e.tile.uid}:${e.tsumogiri ? 1 : 0}`).join(',');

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
        line.appendChild(createRiverCell(visible[prevLen].tile, ori, latestDiscardUid, !!visible[prevLen].tsumogiri));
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
        line.appendChild(createRiverCell(entry.tile, ori, latestDiscardUid, !!entry.tsumogiri));
      }
      container.appendChild(line);
    }
    container._riverRel = relSeat;
    container._riverUids = uids;
    container._riverSig = sig;
  }

  // 立牌和摊牌共用一个摸牌位。SVG 的 26 个单位等于 CSS 中的一张牌宽。
  const wallPitch = 26;
  const wallGap = wallPitch * .3;

  function buildStandingHand(count, edge, afterPon, gapIdx) {
    if (count <= 0) return '';
    const top = edge === 'top';
    const right = edge === 'right';
    const inserting = gapIdx >= 0 && gapIdx < count;
    const drawn = inserting || (!afterPon && count % 3 === 2);
    const base = count - Number(drawn && !inserting);
    const slot = wallPitch + wallGap;
    const length = base * wallPitch + slot;
    const start = top || right ? slot : 0;
    const positions = [];
    for (let i = 0; i < base; ++i) {
      if (i !== gapIdx) positions.push({ at: start + i * wallPitch });
    }
    if (drawn) positions.push({ at: start ? 0 : base * wallPitch + wallGap, draw: true });
    // 由远到近覆盖相邻的端面，摸牌空隙、手切空位也能露出瓷层。
    positions.sort((a, b) => a.at - b.at);
    const id = 'standing-' + edge;
    const width = wallPitch * 4 / 3;
    const box = top ? `0 0 ${length} 37` : `0 0 ${width} ${length}`;
    const parts = [
      `<svg class="opp-wall-svg opp-wall-${edge}" xmlns="http://www.w3.org/2000/svg" viewBox="${box}" aria-hidden="true">`,
      `<defs>
        <linearGradient id="${id}-back" x2="0" y2="1">
          <stop stop-color="#1c6197"/><stop offset=".55" stop-color="#308fbd"/><stop offset="1" stop-color="#5eb2ce"/>
        </linearGradient>
        <linearGradient id="${id}-cap" x2="0" y2="1">
          <stop stop-color="#fffef7"/><stop offset="1" stop-color="#d9dfe1"/>
        </linearGradient>
        <g id="${id}-mark" fill="none" stroke="#134870" stroke-width="1.65" opacity=".74">
          <path d="M0 -9Q2 -3 8 0Q2 3 0 9Q-2 3 -8 0Q-2 -3 0 -9Z"/>
          <circle r="2" fill="#164f7d"/>
          <path d="M-8 -3Q-7 -7 -3 -8M3 8Q7 7 8 3"/>
        </g>
        <g id="${id}-piece" stroke-linejoin="round" stroke="#193851" stroke-width=".85">`
    ];
    if (top) {
      parts.push(`
          <rect x=".2" y=".4" width="25.6" height="36" rx="2.6" fill="url(#${id}-cap)"/>
          <rect x=".2" y="4.6" width="25.6" height="31.8" rx="2.4" fill="#408fbc" stroke="none"/>
          <rect x=".2" y="9" width="25.6" height="27.4" rx="2.4" fill="url(#${id}-back)"/>
          <path d="M2 6H24" stroke="#a3d8ef"/>
          <use href="#${id}-mark" transform="translate(13 22.5) scale(1.15)"/>`);
    } else {
      // 顶面、朝向桌心的背面、朝向镜头的窄端。预补偿桌面投影造成的横移。
      parts.push(`
          <path d="M.4 24H21L33.9 49Q34 51 32 51H13Q11 51 10 49Z" fill="#bdc5c8"/>
          <path d="M11 24H21L33.9 49Q34 51 32 51H22Z" fill="#2e83ac" stroke="none"/>
          <path d="M22 .6L33.8 24Q34.2 25 34.2 27V49Q34 51 32 50L21 26Z" fill="url(#${id}-back)"/>
          <use href="#${id}-mark" transform="matrix(.57 1.15 0 1 28 25.5)"/>
          <rect x=".4" y="0" width="22" height="26" rx="1.6" fill="url(#${id}-cap)"/>
          <path d="M12 .45H20.6Q22 .45 22 2V24Q22 25.55 20.5 25.55H12Z" fill="#3189b7" stroke="none"/>
          <path d="M12 1V25" stroke="#8dcbe5"/>`);
    }
    parts.push('</g></defs>');
    for (const { at, draw } of positions) {
      const pos = top ? `translate(${at} 0)` :
        `translate(${right ? width : 0} ${at - 14}) scale(${right ? -1 : 1} 1)`;
      if (draw) parts.push('<g class="opp-drawn-tile">');
      parts.push(`<use href="#${id}-piece" transform="${pos}"/>`);
      if (draw) parts.push('</g>');
    }
    parts.push('</svg>');
    return parts.join('');
  }

  function buildTopWallSvg(count, afterPon, gapIdx = -1) {
    return buildStandingHand(count, 'top', afterPon, gapIdx);
  }

  function buildSideWallSvg(count, isRight, afterPon, gapIdx = -1) {
    return buildStandingHand(count, isRight ? 'right' : 'left', afterPon, gapIdx);
  }

  const oppTedashiTimers = [null, null, null, null];

  function clearOpponentTedashiAnim(relSeat) {
    if (relSeat === undefined) {
      for (let i = 0; i < 4; i++) clearOpponentTedashiAnim(i);
      return;
    }
    if (oppTedashiTimers[relSeat]) {
      clearTimeout(oppTedashiTimers[relSeat]);
      oppTedashiTimers[relSeat] = null;
    }
  }

  function triggerOpponentTedashiAnim(container, count, relSeat, gapIdx) {
    if (!container || count <= 0 || relSeat === 0 || inReplayMode && replayOpenHands) return;
    clearOpponentTedashiAnim(relSeat);
    const clampedIdx = Math.max(0, Math.min(count - 1, gapIdx));
    if (relSeat === 2) {
      container.innerHTML = buildTopWallSvg(count, false, clampedIdx);
    } else if (relSeat === 3) {
      container.innerHTML = buildSideWallSvg(count, false, false, clampedIdx);
    } else {
      container.innerHTML = buildSideWallSvg(count, true, false, clampedIdx);
    }
    const drawnEl = container.querySelector('.opp-drawn-tile');
    const closeWall = () => {
      oppTedashiTimers[relSeat] = null;
      if (relSeat === 2) container.innerHTML = buildTopWallSvg(count, false);
      else if (relSeat === 3) container.innerHTML = buildSideWallSvg(count, false, false);
      else container.innerHTML = buildSideWallSvg(count, true, false);
    };
    if (!drawnEl || typeof drawnEl.animate !== 'function') {
      closeWall();
      return;
    }
    let keyframes;
    if (relSeat === 2) {
      const targetX = (clampedIdx + 1) * wallPitch + wallGap;
      keyframes = [
        { offset: 0,    transform: 'translate(0px, 0px)',               easing: 'cubic-bezier(0.25, 0.8, 0.35, 1)' },
        { offset: 0.22, transform: 'translate(0px, -22px)',             easing: 'cubic-bezier(0.45, 0.05, 0.55, 0.95)' },
        { offset: 0.78, transform: `translate(${targetX}px, -22px)`,    easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        { offset: 1,    transform: `translate(${targetX}px, 0px)` }
      ];
    } else if (relSeat === 1) {
      const targetY = (clampedIdx + 1) * wallPitch + wallGap;
      keyframes = [
        { offset: 0,    transform: 'translate(0px, 0px)',               easing: 'cubic-bezier(0.25, 0.8, 0.35, 1)' },
        { offset: 0.22, transform: 'translate(-20px, 0px)',             easing: 'cubic-bezier(0.45, 0.05, 0.55, 0.95)' },
        { offset: 0.78, transform: `translate(-20px, ${targetY}px)`,    easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        { offset: 1,    transform: `translate(0px, ${targetY}px)` }
      ];
    } else {
      const targetY = -((count - clampedIdx) * wallPitch + wallGap);
      keyframes = [
        { offset: 0,    transform: 'translate(0px, 0px)',               easing: 'cubic-bezier(0.25, 0.8, 0.35, 1)' },
        { offset: 0.22, transform: 'translate(-20px, 0px)',             easing: 'cubic-bezier(0.45, 0.05, 0.55, 0.95)' },
        { offset: 0.78, transform: `translate(-20px, ${targetY}px)`,    easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        { offset: 1,    transform: `translate(0px, ${targetY}px)` }
      ];
    }
    const anim = drawnEl.animate(keyframes, {
      duration: 600,
      fill: 'forwards'
    });
    soundInsert(anim, 0.22, true);
    anim.finished.then(closeWall, () => {});
    oppTedashiTimers[relSeat] = setTimeout(closeWall, 680);
  }

  function renderOpponentHand(container, count, relSeat, roundLabel, afterPon) {
    const sig = `${roundLabel || ''}|${count}|${afterPon}`;
    if (lastOppHandSigs[relSeat] === sig && container.children.length > 0) return;
    clearOpponentTedashiAnim(relSeat);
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
      const drawnEl = container.querySelector('.opp-drawn-tile');
      if (drawnEl && typeof drawnEl.animate === 'function') {
        const drop = drawnEl.animate([
          { transform: 'translateY(-14px)', opacity: 0 },
          { transform: 'translateY(0px)', opacity: 1 }
        ], {
          duration: 240,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'none'
        });
        atTileMotion(drop, 0.97, () => AudioAPI.playTileDraw(true));
      } else if (AudioAPI) {
        AudioAPI.playTileDraw(true);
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

  // Follow the animation's eased progress. A falling tile visually lands
  // before the easing tail ends. Ignore stale callbacks after a table reset.
  let motionEpoch = 0;
  document.addEventListener('visibilitychange', () => { motionEpoch++; });
  function atTileMotion(anim, threshold, play) {
    if (!AudioAPI || document.hidden) return;
    const epoch = motionEpoch;
    function frame() {
      if (epoch !== motionEpoch || anim.playState === 'idle' || !anim.effect?.target?.isConnected
          || el.tableView.classList.contains('hidden')) return;
      const progress = anim.effect.getComputedTiming().progress;
      if (progress >= threshold || anim.playState === 'finished') play();
      else requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function soundInsert(anim, slideStart, opponent = false) {
    atTileMotion(anim, slideStart, () => AudioAPI.playTileInsert(false, opponent));
    atTileMotion(anim, 0.88, () => AudioAPI.playTileSettle(opponent));
  }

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
    AudioAPI?.stopTileSounds();
    const { timers, animations, buttons } = openingDeal;
    openingDeal = null;
    timers.forEach(clearTimeout);
    animations.forEach(anim => anim.cancel());
    for (const btn of buttons) {
      btn.style.removeProperty('order');
      btn.style.removeProperty('z-index');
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
      const lastDrop = deal.animations[deal.animations.length - 1];
      atTileMotion(lastDrop, 0.97, () => {
        if (group.length === 4) AudioAPI.playDealBatch();
        else AudioAPI.playTileDraw(false);
      });
      return lastDrop.finished;
    }
    function dealBatch(i) {
      land(row.slice(i * 4, i * 4 + 4)).then(() => {
        if (openingDeal !== deal) return;
        if (i < 3) later(5, () => dealBatch(i + 1));
        else later(80, sortHand);
      }, () => {});
    }
    function sortHand() {
      if (!el.chkAutoSort.checked) {
        const ordered = row.concat(buttons.slice(13));
        const placeholder = el.hands[0].querySelector('.hand-draw-placeholder');
        for (const btn of ordered) {
          btn.style.removeProperty('order');
          el.hands[0].insertBefore(btn, placeholder);
        }
        prevOwnHandSnapshot.uids = ordered.map(btn => Number(btn.dataset.tileUid));
        lastOwnHandSig = null;
        afterSort();
        return;
      }
      // Read the 13 equally sized slots in table coordinates before restoring DOM order.
      // Matching duplicates left to right avoids needless swaps of identical faces.
      const stage = el.mahjongTable.getBoundingClientRect();
      const starts = new Map();
      const slots = row.map(btn => {
        const x = rectInStage(btn.getBoundingClientRect(), stage).left;
        const id = btn.dataset.tileId;
        if (!starts.has(id)) starts.set(id, []);
        starts.get(id).push(x);
        return x;
      });
      row.forEach(btn => btn.style.removeProperty('order'));
      const slides = [];
      let longestSlide = null;
      const pitch = (slots[12] - slots[0]) / 12;
      buttons.slice(0, 13).forEach((btn, i) => {
        const dx = starts.get(btn.dataset.tileId).shift() - slots[i];
        if (Math.abs(dx) < 0.5 || pitch <= 0) return;
        const distance = Math.round(Math.abs(dx) / pitch);
        // Longer moves pass in front; nearby tiles settle first.
        btn.style.zIndex = String(distance);
        const slide = btn.animate([
          { transform: 'translateX(' + dx + 'px)' },
          { transform: 'translateX(0px)' }
        ], { duration: 285 + 13 * distance, easing: 'cubic-bezier(.32, .05, .22, 1)' });
        slides.push(slide.finished);
        if (!longestSlide || slide.effect.getTiming().duration > longestSlide.effect.getTiming().duration) {
          longestSlide = slide;
        }
        deal.animations.push(slide);
      });
      if (longestSlide && AudioAPI) {
        AudioAPI.playTileInsert(true);
        atTileMotion(longestSlide, 0.98, () => AudioAPI.playTileSettle());
      }
      Promise.allSettled(slides).then(() => {
        if (openingDeal !== deal) return;
        row.forEach(btn => btn.style.removeProperty('z-index'));
        afterSort();
      });
    }
    function afterSort() {
      if (buttons.length === 14) {
        later(70, () => {
          land([buttons[13]]).then(() => {
            if (openingDeal === deal) finish();
          }, () => {});
        });
      } else finish();
    }
    function finish() {
      stopOpeningDeal();
      if (!lastOwnHandSig && latestTableState) renderOwnHand(latestTableState);
      if (appMode === 'local') {
        syncTurnClock(latestTableState);
        scheduleLocalAI();
      }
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
    const hasDraw = me.hand.length % 3 === 2;
    // Preserve the visual order by tile UID only. Never change game or replay data.
    let hand = me.hand;
    if (!el.chkAutoSort.checked && !watching && !inReplayMode && prevOwnHandSnapshot?.roundLabel === state.roundLabel) {
      const order = new Map(prevOwnHandSnapshot.uids.map((uid, i) => [uid, i]));
      const lastUid = me.hand.at(-1)?.uid;
      const lastIsNewDraw = hasDraw && lastUid !== undefined && !order.has(lastUid);
      if (lastIsNewDraw) {
        const rest = hand.slice(0, -1).sort((a, b) => (order.get(a.uid) ?? 999) - (order.get(b.uid) ?? 999));
        hand = [...rest, me.hand.at(-1)];
      } else {
        hand = hand.slice().sort((a, b) => (order.get(a.uid) ?? 999) - (order.get(b.uid) ?? 999));
      }
    }
    const newUids = hand.map(t => t.uid);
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

    hand.forEach((tile, idx) => {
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

      const isMyTurnDiscardable = () => {
        const cur = latestTableState || state;
        const curMe = cur && cur.players ? cur.players[cur.viewerSeat] : null;
        return !!(cur && !cur.auto && cur.phase === 'TURN' && cur.currentSeat === cur.viewerSeat && curMe && Array.isArray(curMe.hand) && curMe.hand.length % 3 === 2);
      };

      const captureBtnOrigin = () => {
        const fxRect = el.fxLayer.getBoundingClientRect();
        const btnRect = rectInStage(btn.getBoundingClientRect(), fxRect);
        pendingDiscardOrigin = {
          tileUid: tile.uid,
          x: btnRect.left + btnRect.width / 2,
          y: btnRect.top + btnRect.height / 2,
          width: btnRect.width,
          height: btnRect.height,
          stageW: btnRect.stageW,
          stageH: btnRect.stageH
        };
      };

      let dragState = null;
      const clearSwapHighlights = () => {
        container.querySelectorAll('.hand-tile.is-swap-target').forEach(node => node.classList.remove('is-swap-target'));
      };

      btn.addEventListener('pointerdown', e => {
        if (inReplayMode || watching) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const cur = latestTableState || state;
        if (!cur || cur.phase === 'ROUND_END') return;
        const rotated = isAutoLandscapeRotated();
        const rect = btn.getBoundingClientRect();
        const tilesInDom = Array.from(container.querySelectorAll('.hand-tile'));
        const origIdx = tilesInDom.indexOf(btn);
        const centers = tilesInDom.map(node => {
          const r = node.getBoundingClientRect();
          return rotated ? (r.top + r.height / 2) : (r.left + r.width / 2);
        });
        dragState = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          rotated,
          tileW: rotated ? rect.height : rect.width,
          tileH: rotated ? rect.width : rect.height,
          origIdx,
          tilesInDom,
          centers,
          swapTargetIdx: null,
          dragging: false,
          dx: 0,
          dy: 0
        };
      });

      btn.addEventListener('pointermove', e => {
        if (!dragState || e.pointerId !== dragState.pointerId) return;
        const rawX = e.clientX - dragState.startX;
        const rawY = e.clientY - dragState.startY;
        const dx = dragState.rotated ? rawY : rawX;
        const dy = dragState.rotated ? -rawX : rawY;
        dragState.dx = dx;
        dragState.dy = dy;
        if (!dragState.dragging) {
          if (Math.hypot(dx, dy) <= 8) return;
          dragState.dragging = true;
          if (AudioAPI) AudioAPI.playTileSelect();
          try { btn.setPointerCapture(e.pointerId); } catch (_) {}
          btn.classList.add('is-dragging');
          applySameTileHighlight(tile.id);
          const cur = latestTableState || state;
          if (isMyTurnDiscardable()) updateWaitPreview(cur, tile.uid);
        }
        const canDiscardNow = isMyTurnDiscardable();
        const thresh = Math.max(44, dragState.tileH * 0.65);
        const readyToDiscard = canDiscardNow && dy < -thresh;
        btn.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.06)`;
        btn.classList.toggle('is-drag-ready', readyToDiscard);

        // 非自动理牌模式下，拖动到另一张手牌位置时高亮目标以便松手交换位置
        clearSwapHighlights();
        dragState.swapTargetIdx = null;
        if (!readyToDiscard && !el.chkAutoSort.checked && dragState.origIdx >= 0 && Math.abs(dy) < dragState.tileH * 1.15) {
          const curCenter = dragState.centers[dragState.origIdx] + dx;
          let bestIdx = null;
          let bestDist = dragState.tileW * 0.72;
          for (let i = 0; i < dragState.centers.length; i++) {
            if (i === dragState.origIdx) continue;
            const dist = Math.abs(curCenter - dragState.centers[i]);
            if (dist < bestDist) {
              bestDist = dist;
              bestIdx = i;
            }
          }
          if (bestIdx !== null && dragState.tilesInDom[bestIdx]) {
            dragState.swapTargetIdx = bestIdx;
            dragState.tilesInDom[bestIdx].classList.add('is-swap-target');
          }
        }
      });

      const resetDragVisual = () => {
        clearSwapHighlights();
        btn.classList.remove('is-dragging', 'is-drag-ready');
        btn.style.transform = '';
      };

      btn.addEventListener('pointerup', e => {
        if (!dragState || e.pointerId !== dragState.pointerId) return;
        const finished = dragState;
        dragState = null;
        if (!finished.dragging) return;
        btn.dataset.suppressClickUntil = String(Date.now() + 260);
        try { btn.releasePointerCapture(e.pointerId); } catch (_) {}
        const thresh = Math.max(44, finished.tileH * 0.65);
        const shouldDiscard = isMyTurnDiscardable() && finished.dy < -thresh;
        if (shouldDiscard) {
          captureBtnOrigin();
          resetDragVisual();
          applySameTileHighlight(null);
          selectedTileUid = null;
          updateWaitPreview(null, null);
          sendAction({ type: 'discard', tileUid: tile.uid });
        } else if (!el.chkAutoSort.checked && finished.swapTargetIdx !== null && finished.swapTargetIdx !== finished.origIdx) {
          const curState = latestTableState || state;
          const uids = finished.tilesInDom.map(node => Number(node.dataset.tileUid)).filter(Number.isFinite);
          if (finished.origIdx >= 0 && finished.origIdx < uids.length && finished.swapTargetIdx < uids.length) {
            const tmp = uids[finished.origIdx];
            uids[finished.origIdx] = uids[finished.swapTargetIdx];
            uids[finished.swapTargetIdx] = tmp;
            prevOwnHandSnapshot = {
              roundLabel: curState.roundLabel,
              uids,
              uidSet: new Set(uids),
              drawnUid: prevOwnHandSnapshot?.drawnUid ?? null
            };
            lastOwnHandSig = null;
            resetDragVisual();
            applySameTileHighlight(null);
            if (AudioAPI) AudioAPI.playTileSettle();
            renderOwnHand(curState);
          } else {
            resetDragVisual();
            applySameTileHighlight(null);
          }
        } else {
          resetDragVisual();
          applySameTileHighlight(null);
          updateWaitPreview(latestTableState || state, selectedTileUid);
        }
      });

      btn.addEventListener('pointercancel', e => {
        if (!dragState || e.pointerId !== dragState.pointerId) return;
        const wasDragging = dragState.dragging;
        dragState = null;
        if (wasDragging) {
          resetDragVisual();
          applySameTileHighlight(null);
          updateWaitPreview(latestTableState || state, selectedTileUid);
        }
      });

      btn.addEventListener('click', () => {
        if (Number(btn.dataset.suppressClickUntil || 0) > Date.now()) return;
        const cur = latestTableState || state;
        const canDiscardNow = isMyTurnDiscardable();
        if (!canDiscardNow) {
          applySameTileHighlight(hoveredTileId === tile.id ? null : tile.id);
          return;
        }
        const requireDoubleClick = profile.discardMode === 'double';
        if (!requireDoubleClick) {
          captureBtnOrigin();
          applySameTileHighlight(null);
          selectedTileUid = null;
          updateWaitPreview(null, null);
          sendAction({ type: 'discard', tileUid: tile.uid });
        } else {
          if (selectedTileUid === tile.uid) {
            captureBtnOrigin();
            applySameTileHighlight(null);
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
      const hasNewlyDrawn = hasDraw && !state.mustDiscardAfterPon && lastTile && !prevUidSet.has(lastTile.uid) && prevUids.length > 0;
      const isHandCutInsert = prevDrawnUid !== null && me.hand.length === prevUids.length - 1 && newUidSet.has(prevDrawnUid);

      renderedBtns.forEach(({ btn, tile, idx }) => {
        const newRect = rectInStage(btn.getBoundingClientRect(), stageRect);
        if (hasNewlyDrawn && idx === me.hand.length - 1) {
          atTileMotion(animateOwnDraw(btn), 0.97, () => AudioAPI.playTileDraw(false));
          return;
        }

        const prevRect = prevRects.get(tile.uid);
        if (!prevRect) return;
        const dx = prevRect.left - newRect.left;

        if (isHandCutInsert && tile.uid === prevDrawnUid) {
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
            soundInsert(anim, 0.2);
            const clearZ = () => { btn.style.zIndex = ''; };
            anim.finished.then(clearZ, clearZ);
          } else if (Math.abs(dx) > 1) {
            const anim = btn.animate([
              { offset: 0,    transform: `translate3d(${dx}px, 0px, 0)`,   easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
              { offset: 0.28, transform: `translate3d(${dx}px, -16px, 0)`, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
              { offset: 0.72, transform: 'translate3d(0px, -16px, 0)',     easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
              { offset: 1,    transform: 'translate3d(0px, 0px, 0)' }
            ], {
              duration: 390,
              fill: 'none'
            });
            soundInsert(anim, 0.28);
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

  function getActionButtonMotifSvg(actionKey) {
    if (actionKey === 'ron' || actionKey === 'tsumo') {
      return '<svg viewBox="0 0 120 72" fill="none" aria-hidden="true">'
        + '<circle cx="88" cy="36" r="24" stroke="rgba(255,250,224,0.34)" stroke-width="2"/>'
        + '<circle cx="88" cy="36" r="36" stroke="rgba(255,244,196,0.22)" stroke-width="1.5" stroke-dasharray="6 5"/>'
        + '<path d="M88 2 L92 22 M88 70 L92 50 M54 36 L74 36 M122 36 L102 36 M64 12 L78 26 M112 60 L98 46 M64 60 L78 46 M112 12 L98 26" stroke="rgba(255,252,230,0.30)" stroke-width="1.8" stroke-linecap="round"/>'
        + '</svg>';
    }
    if (actionKey === 'pon') {
      return '<svg viewBox="0 0 120 72" fill="none" aria-hidden="true">'
        + '<path d="M-8 54 Q20 26 52 44 T124 22" stroke="rgba(235,249,255,0.28)" stroke-width="2.4" stroke-linecap="round"/>'
        + '<path d="M12 68 Q44 40 76 56 T132 38" stroke="rgba(218,244,255,0.20)" stroke-width="1.8" stroke-linecap="round"/>'
        + '<circle cx="96" cy="20" r="10" stroke="rgba(235,249,255,0.24)" stroke-width="1.6"/>'
        + '</svg>';
    }
    if (actionKey === 'kan' || actionKey === 'ankan' || actionKey === 'kakan') {
      return '<svg viewBox="0 0 120 72" fill="none" aria-hidden="true">'
        + '<polygon points="90,8 114,36 90,64 66,36" stroke="rgba(220,255,246,0.28)" stroke-width="2"/>'
        + '<polygon points="90,19 104,36 90,53 76,36" stroke="rgba(220,255,246,0.18)" stroke-width="1.5"/>'
        + '<path d="M6 18 H46 M14 36 H42 M6 54 H46" stroke="rgba(214,255,244,0.20)" stroke-width="1.8" stroke-linecap="round"/>'
        + '</svg>';
    }
    return '<svg viewBox="0 0 120 72" fill="none" aria-hidden="true">'
      + '<path d="M72 18 L92 36 L72 54 M88 18 L108 36 L88 54" stroke="rgba(50,74,102,0.14)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'
      + '</svg>';
  }

  function renderActionBar(state) {
    el.actionBar.innerHTML = '';
    const buttons = [];
    const viewerSeat = state.viewerSeat || 0;
    const me = state.players && state.players[viewerSeat] ? state.players[viewerSeat] : null;

    if (state.phase === 'TURN' && state.currentSeat === state.viewerSeat && state.turnActions) {
      const ta = state.turnActions;
      const drawnId = me && Array.isArray(me.hand) && me.hand.length > 0 ? me.hand[me.hand.length - 1].id : null;
      if (ta.canTsumo) buttons.push({ label: '自摸', cls: 'btn-call', tileId: drawnId, action: { type: 'tsumo' } });
      for (const id of (ta.ankanOptions || [])) buttons.push({ label: '杠', cls: 'btn-call', tileId: id, action: { type: 'ankan', tileId: id } });
      for (const id of (ta.kakanOptions || [])) buttons.push({ label: '杠', cls: 'btn-call', tileId: id, action: { type: 'kakan', tileId: id } });
    } else if (state.phase === 'CALL_WAIT' && state.callOptions) {
      const co = state.callOptions;
      const callTileId = Number.isInteger(co.tileId)
        ? co.tileId
        : (state.lastDiscardInfo && state.lastDiscardInfo.tile ? state.lastDiscardInfo.tile.id : null);
      if (co.canRon) buttons.push({ label: '胡', cls: 'btn-call', tileId: callTileId, action: { type: 'call', callType: 'ron' } });
      if (co.canDaiminkan) buttons.push({ label: '杠', cls: 'btn-call', tileId: callTileId, action: { type: 'call', callType: 'kan' } });
      if (co.canPon) buttons.push({ label: '碰', cls: 'btn-call', tileId: callTileId, action: { type: 'call', callType: 'pon' } });
      if (buttons.length > 0) buttons.push({ label: '跳过', cls: 'btn-skip', tileId: null, action: { type: 'call', callType: 'skip' } });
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

    buttons.forEach((b, idx) => {
      const actionKey = b.action.callType || b.action.type;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = b.cls;
      btn.dataset.action = actionKey;
      btn.style.setProperty('--btn-idx', String(idx));
      btn.setAttribute('aria-label', Number.isInteger(b.tileId) ? `${b.label} ${YH.tileName(b.tileId)}` : b.label);

      const motif = document.createElement('span');
      motif.className = 'action-btn-motif';
      motif.setAttribute('aria-hidden', 'true');
      motif.innerHTML = getActionButtonMotifSvg(actionKey);
      btn.appendChild(motif);

      const inner = document.createElement('span');
      inner.className = 'action-btn-inner';

      const lbl = document.createElement('span');
      lbl.className = 'action-btn-label';
      lbl.textContent = b.label;
      inner.appendChild(lbl);

      if (Number.isInteger(b.tileId)) {
        const tileWrap = document.createElement('span');
        tileWrap.className = 'action-btn-tile';
        tileWrap.setAttribute('aria-hidden', 'true');
        const img = document.createElement('img');
        img.src = tileSvgSrc(b.tileId);
        img.alt = '';
        img.draggable = false;
        tileWrap.appendChild(img);
        inner.appendChild(tileWrap);
      } else if (actionKey === 'skip') {
        const ico = document.createElement('span');
        ico.className = 'action-btn-skip-ico';
        ico.setAttribute('aria-hidden', 'true');
        ico.textContent = '›';
        inner.appendChild(ico);
      }

      btn.appendChild(inner);
      btn.addEventListener('click', () => sendAction(b.action));
      el.actionBar.appendChild(btn);
    });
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
    document.getElementById('btnReturnRoom').classList.toggle('hidden', appMode !== 'online' || watching);
    el.btnModalHall.textContent = appMode === 'online' ? '退出房间' : '返回大厅';
    el.btnNextRound.classList.toggle('hidden', watching);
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
      const avatar = document.createElement('img');
      avatar.className = 'round-avatar';
      avatar.src = resolveAvatarUrl(p.avatar);
      avatar.alt = '';
      cell.appendChild(avatar);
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
        const isRdy = p.connected && readySet.has(s);
        cell.classList.toggle('is-ready', isRdy);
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
        : `准备 (${readyCount}/${totalHumans})`;
      el.btnNextRound.disabled = !streamReady;
    } else {
      el.btnNextRound.textContent = '下一局';
      el.btnNextRound.disabled = false;
    }
    el.roundModal.classList.remove('hidden');
  }

  /* ------------------------ 每局思考时间 + 每巡免费时间 ------------------------ */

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

  let localBankMs = 120000;
  let localTurnEnd = 0;

  function stopTurnClock() {
    if (localTurnEnd) localBankMs = Math.min(localBankMs, Math.max(0, localTurnEnd - Date.now()));
    localTurnEnd = 0;
    clearInterval(turnClockTimer);
    turnClockTimer = null;
    turnClockKey = null;
    el.turnClock?.classList.add('hidden');
  }

  function syncTurnClock(state) {
    const online = appMode === 'online';
    const responding = online && state?.phase === 'CALL_WAIT' && state.callOptions;
    if (!state || watching || inReplayMode || (!online && openingDeal) || state.spectator || state.auto ||
        (!responding && (state.phase !== 'TURN' || state.currentSeat !== state.viewerSeat))) {
      stopTurnClock();
      return;
    }
    const key = online ? state.decisionId : [state.roundLabel, state.wallRemain, state.players[0].discards.length].join('/');
    if (turnClockKey === key && turnClockTimer) return;
    stopTurnClock();
    turnClockKey = key;
    const bank = online ? (state.turnBankMs ?? 120000) : localBankMs;
    const end = online ? (state.clockDeadline ?? Date.now() + bank + 5000) : Date.now() + bank + 5000;
    if (!online) localTurnEnd = end;
    el.turnClock.classList.remove('hidden');
    let last = -1;
    function tick() {
      const ms = Math.max(0, end - Date.now());
      const remain = Math.ceil(ms / 1000);
      const free = Math.ceil(Math.max(0, ms - bank) / 1000);
      const usingBank = !responding && free === 0;
      el.turnClockNum.textContent = String(responding || usingBank ? remain : free);
      el.turnClockBank.textContent = responding || usingBank ? '' : '+' + Math.ceil(bank / 1000);
      el.turnClock.classList.toggle('using-bank', usingBank);
      el.turnClock.classList.toggle('urgent', remain <= 3);
      if (remain > 0 && remain <= 3 && remain !== last) playClockRingTick();
      last = remain;
      if (!remain) {
        stopTurnClock();
        if (!online && appMode === 'local' && localGame?.phase === 'TURN' && localGame.currentSeat === 0) {
          sendAction({type: 'discard', tileUid: localGame.players[0].hand.at(-1).uid});
        }
      }
    }
    turnClockTimer = setInterval(tick, 150);
    tick();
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
    const enabled = [...el.assistDrawer.querySelectorAll('input:checked')].map(input => input.nextElementSibling.textContent);
    el.btnAssistHandle.setAttribute('aria-label', '对局辅助，已开启' + (enabled.join('、') || '无'));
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
              height: btnRect.height,
              stageW: btnRect.stageW,
              stageH: btnRect.stageH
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
    motionEpoch++;
    if (consoleDiffTimer) {
      clearTimeout(consoleDiffTimer);
      consoleDiffTimer = null;
    }
    consoleDiffActive = false;
    if (AudioAPI) AudioAPI.stopTileSounds();
    stopOpeningDeal();
    clearOpponentTedashiAnim();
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

    const newRound = rawState.roundLabel !== lastRenderedRoundLabel;
    if (newRound) {
      stopTurnClock();
      localBankMs = 120000;
      resetTableAnimState();
      resetAssistState();
      lastRenderedRoundLabel = rawState.roundLabel;
    }

    let state = rawState;
    if (!watching && shouldGateNextDraw(rawState)) {
      gatedDrawDiscardUid = rawState.lastDiscardInfo.tile.uid;
      state = buildPreDrawDisplayState(rawState);
    } else if (gatedDrawDiscardUid !== null) {
      gatedDrawDiscardUid = null;
    }

    const viewerSeat = state.viewerSeat || 0;
    const latestDiscardUid = state.lastDiscardInfo && state.lastDiscardInfo.tile ? state.lastDiscardInfo.tile.uid : null;

    renderConsoleAndBadges(state);
    const autoBar = document.getElementById('autoTakeoverBar');
    if (autoBar) {
      const showTakeover = appMode === 'online' && !inReplayMode && !state.spectator && !!state.auto && state.phase !== 'ROUND_END';
      autoBar.classList.toggle('hidden', !showTakeover);
    }
    renderOwnHand(state);
    if (newRound && appMode !== 'hall' && AudioAPI && !state.lastDiscardInfo && state.phase === 'TURN') {
      AudioAPI.playRoundStart(!!openingDeal);
    }

    if (Array.isArray(state.roundHistory) && state.roundHistory.length > 0) {
      lastMatchSnapshot = {
        players: state.players.map((p, seat) => ({ name: p ? p.name : '玩家',
          avatar: p?.avatar || (seat === viewerSeat ? profile.avatar : AI_DEFAULT_AVATARS[seat % AI_DEFAULT_AVATARS.length]),
          score: p ? Number(p.score) || 0 : 0 })),
        roundHistory: state.roundHistory.slice()
      };
    }

    for (let rel = 0; rel < 4; rel++) {
      const abs = (viewerSeat + rel) % 4;
      const p = state.players[abs];
      if (!p) continue;

      if (rel !== 0) {
        const handCount = Array.isArray(p.hand) ? p.hand.length : (p.handCount || 0);
        renderOpponentHand(el.hands[rel], handCount, rel, state.roundLabel, false);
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

    if (!watching) {
      renderActionBar(state);
      syncTenpaiIndicator(state);
    }
    if (el.furitenBadge) {
      const meP = state.players[viewerSeat];
      el.furitenBadge.classList.toggle('hidden', !(state.phase !== 'ROUND_END' && meP && meP.tempFuriten));
    }
    syncTurnClock(state);
    syncBackHallButton();
    if (!watching) syncDiscardAnimation(rawState);
    if (hoveredTileId !== null) applySameTileHighlight(hoveredTileId);
    syncTable3D(state, { openHands: state.phase === 'ROUND_END', ronDangerIds: null, isReplay: false });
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
          const wLabel = res.isTsumo ? '自摸' : (res.isChankan ? '抢杠胡' : '胡');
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
      if (anim.is3d && table3d) {
        table3d.finishDiscardAnimation(uid);
      }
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
    if (table3d) {
      table3d.clearAnimations();
    }
    if (immediateReveal && el.mahjongTable) {
      el.mahjongTable.querySelectorAll('.rv-anim-hidden').forEach(node => {
        node.classList.remove('rv-anim-hidden');
      });
    }
  }

  function soundDiscardContact(anim) {
    if (anim.sounded || anim.disposed || !AudioAPI) return;
    anim.sounded = true;
    AudioAPI.playTileDiscard();
  }

  function settleDiscardAnim(anim) {
    if (!anim || anim.disposed || anim.stage === 'settling') return;
    if (anim.pauseTimer) { clearTimeout(anim.pauseTimer); anim.pauseTimer = null; }

    if (anim.is3d) {
      anim.stage = 'settling';
      if (!isTable3DActive()) {
        finishDiscardAnim(anim.uid, true);
        return;
      }
      table3d.settleDiscardAnimation(anim.uid, {
        settleMs: DISCARD_SETTLE_MS,
        onDone: () => {
          if (!anim.disposed) {
            soundDiscardContact(anim);
            finishDiscardAnim(anim.uid, true);
          }
        }
      });
      anim.settleTimer = setTimeout(() => {
        if (!anim.disposed) finishDiscardAnim(anim.uid, true);
      }, DISCARD_SETTLE_MS + 140);
      return;
    }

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
    // A quick pass may redirect a flying tile before the first contact.
    if (!anim.sounded) atTileMotion(anim.webAnim, 0.98, () => soundDiscardContact(anim));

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
    const isTsumogiri = !!(discardInfo && discardInfo.tsumogiri);

    if (isTable3DActive()) {
      const visibleDiscards = (state.players && state.players[discardInfo.seat] && Array.isArray(state.players[discardInfo.seat].discards))
        ? state.players[discardInfo.seat].discards.filter(d => !d.called && d.tile)
        : [];
      const riverIdx = visibleDiscards.findIndex(d => d.tile.uid === tile.uid);
      if (riverIdx < 0) {
        releaseGatedDraw(tile.uid);
        return;
      }
      let screenOrigin = null;
      if (pendingDiscardOrigin && pendingDiscardOrigin.tileUid === tile.uid) {
        if (relSeat === 0 && pendingDiscardOrigin.stageW > 0 && pendingDiscardOrigin.stageH > 0) {
          screenOrigin = {
            u: pendingDiscardOrigin.x / pendingDiscardOrigin.stageW,
            v: pendingDiscardOrigin.y / pendingDiscardOrigin.stageH,
            normW: pendingDiscardOrigin.width / pendingDiscardOrigin.stageW
          };
        }
        pendingDiscardOrigin = null;
      }
      const playerObj = state && state.players ? state.players[discardInfo.seat] : null;
      const baseCount = playerObj
        ? Math.max(1, (Array.isArray(playerObj.hand) ? playerObj.hand.length : (playerObj.handCount || 13)))
        : 13;
      const tedashiSlotIdx = (!isTsumogiri && relSeat !== 0)
        ? Math.floor(Math.random() * Math.max(1, baseCount > 1 ? baseCount - 1 : 1))
        : -1;
      const isLatest = !!(state.lastDiscardInfo && state.lastDiscardInfo.tile && state.lastDiscardInfo.tile.uid === tile.uid);
      const holdCall = state.phase === 'CALL_WAIT';

      const anim = {
        uid: tile.uid,
        relSeat,
        el: null,
        is3d: true,
        stage: holdCall ? 'holding_call' : 'flying',
        pauseTimer: null,
        settleTimer: null,
        sounded: false,
        disposed: false
      };
      activeDiscardAnims.set(tile.uid, anim);

      const started = table3d.startDiscardAnimation({
        uid: tile.uid,
        tileId: tile.id,
        relSeat,
        riverIdx,
        isTsumogiri,
        dimTsumogiri: !!inReplayMode && isTsumogiri,
        ronDanger: false,
        isLatest,
        holdCall,
        screenOrigin,
        handTileUid: relSeat !== 0 ? tile.uid : null,
        tedashiSlotIdx,
        baseHandCount: baseCount,
        flyMs: DISCARD_FLY_MS,
        onContact: () => soundDiscardContact(anim),
        onLanded: () => {
          if (anim.disposed || anim.stage === 'settling' || anim.stage === 'holding_call') return;
          anim.stage = 'holding_pause';
          const pauseMs = inReplayMode ? 180 : DISCARD_PAUSE_MS;
          anim.pauseTimer = setTimeout(() => {
            if (!anim.disposed) settleDiscardAnim(anim);
          }, pauseMs);
        }
      });
      if (!started) {
        activeDiscardAnims.delete(tile.uid);
        releaseGatedDraw(tile.uid);
      }
      return;
    }

    const tr = rectInStage(targetCell.getBoundingClientRect(), fxRect);
    const tx = tr.left + tr.width / 2;
    const ty = tr.top + tr.height / 2;
    const rvW = (relSeat === 1 || relSeat === 3) ? tr.height : tr.width;
    const rvH = (relSeat === 1 || relSeat === 3) ? tr.width : tr.height;
    let sx;
    let sy;
    let startScaleX = 1;
    let startScaleY = 1;
    if (pendingDiscardOrigin && pendingDiscardOrigin.tileUid === tile.uid) {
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
      const playerObj = state && state.players ? state.players[discardInfo.seat] : null;
      const baseCount = playerObj ? Math.max(1, (Array.isArray(playerObj.hand) ? playerObj.hand.length : (playerObj.handCount || 13))) : 13;
      if (isTsumogiri) {
        if (relSeat === 0) {
          sx = hr.left + hr.width - 28;
          sy = hr.top + hr.height / 2;
        } else if (relSeat === 1) {
          sx = hr.left + hr.width / 2;
          sy = hr.top + hr.height * 0.06;
        } else if (relSeat === 2) {
          sx = hr.left + hr.width * 0.06;
          sy = hr.top + hr.height / 2;
        } else {
          sx = hr.left + hr.width / 2;
          sy = hr.top + hr.height * 0.94;
        }
      } else if (relSeat !== 0 && !(inReplayMode && replayOpenHands) && handEl && baseCount > 0) {
        const slotIdx = Math.floor(Math.random() * baseCount);
        const totalSlots = baseCount + 2.35;
        if (relSeat === 2) {
          sx = hr.left + hr.width * ((1.18 + slotIdx + 0.5) / totalSlots);
          sy = hr.top + hr.height / 2;
        } else {
          sx = hr.left + hr.width / 2;
          sy = hr.top + hr.height * ((1.18 + slotIdx + 0.5) / totalSlots);
        }
        triggerOpponentTedashiAnim(handEl, baseCount, relSeat, slotIdx);
      } else {
        sx = hr.left + hr.width / 2;
        sy = hr.top + hr.height / 2;
      }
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
      soundDiscardContact(anim);
      finishDiscardAnim(tile.uid, true);
      return;
    }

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
    atTileMotion(anim.webAnim, 0.99, () => soundDiscardContact(anim));

    anim.webAnim.finished.then(() => {
      if (anim.disposed || anim.stage === 'settling') return;
      if (anim.stage === 'holding_call') return;
      anim.stage = 'holding_pause';
      const pauseMs = inReplayMode ? 180 : DISCARD_PAUSE_MS;
      anim.pauseTimer = setTimeout(() => {
        if (!anim.disposed) settleDiscardAnim(anim);
      }, pauseMs);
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
        if (other.el) other.el.classList.remove('is-latest');
        if (other.is3d && table3d) table3d.setDiscardAnimLatest(other.uid, false);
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
          if (anim.is3d && table3d) table3d.setDiscardAnimHoldCall(uid, true);
          if (anim.pauseTimer) { clearTimeout(anim.pauseTimer); anim.pauseTimer = null; }
        }
      } else if (anim.stage === 'holding_call') {
        if (anim.is3d && table3d) table3d.setDiscardAnimHoldCall(uid, false);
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
        return opt ? Object.assign({}, opt, {
          isChankan: g.pendingCall.kind === 'chankan',
          tileId: g.pendingCall.tile ? g.pendingCall.tile.id : null
        }) : null;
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
          else if (ev.callType === 'ron') label = label.includes('抢杠') ? '抢杠胡' : '胡';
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
      setWakeBanner(true, '正在连接服务器，请稍候…');
    }
    if (backendWakePromise) return backendWakePromise;

    backendWakePromise = (async () => {
      const startTs = Date.now();
      const maxWaitMs = 30000;
      const slowTimer = setTimeout(() => {
        if (!backendAwake) {
          setWakeBanner(true, '正在连接服务器，请稍候…');
        }
      }, 2500);

      try {
        while (Date.now() - startTs < maxWaitMs) {
          const ok = await probeBackendHealth(6000);
          if (ok) {
            backendAwake = true;
            setWakeBanner(false);
            loadAvailableAudioFiles();
            return true;
          }
          await new Promise(r => setTimeout(r, 2000));
        }
        setWakeBanner(true, '暂无法连接联机服务器，点击创建/加入房间时会重试（人机对战不受影响）');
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

  function ruleVariantLabel(variant) {
    return variant === 'fuzhou' ? '抚州麻将' : '宜黄麻将';
  }

  function renderWaitingRoom(roomInfo) {
    onlineLastMeta = roomInfo;
    el.waitRoomCode.textContent = roomInfo.roomId;
    if (el.waitRuleBadge) {
      const rv = roomInfo.ruleVariant === 'fuzhou' ? 'fuzhou' : 'yihuang';
      el.waitRuleBadge.textContent = ruleVariantLabel(rv);
      el.waitRuleBadge.classList.toggle('is-fuzhou', rv === 'fuzhou');
    }
    onlineIsHost = roomInfo.hostClientId === onlineClientId;
    const slots = document.getElementById('watchSlots');
    slots.replaceChildren();
    for (let i = 0; i < 4; i++) {
      const w = roomInfo.spectators?.[i];
      const slot = document.createElement('span');
      if (w) {
        const img = document.createElement('img');
        img.src = resolveAvatarUrl(w.avatar);
        img.alt = '';
        slot.append(img, document.createTextNode(w.name));
      } else slot.textContent = '空席 ' + (i + 1);
      slots.appendChild(slot);
    }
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
      if (!seat) {
        const empty = document.createElement('span');
        empty.className = 'wait-invite';
        empty.textContent = '＋';
        left.appendChild(empty);
      }
      const wind = document.createElement('span');
      wind.className = 'wait-seat-wind';
      wind.textContent = WINDS[i];
      const nm = document.createElement('span');
      nm.className = 'wait-name';
      nm.textContent = seat ? seat.name : '点击邀请好友';
      box.title = !seat && !watching ? '点击复制邀请链接' : '';
      box.onclick = !seat && !watching ? () => el.btnCopyLink.click() : null;
      if (!seat && !watching) {
        box.tabIndex = 0;
        box.setAttribute('role','button');
        box.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); box.click(); } };
      } else {
        box.removeAttribute('role');
        box.removeAttribute('tabindex');
        box.onkeydown = null;
      }
      left.appendChild(wind);
      left.appendChild(nm);

      const tag = document.createElement('span');
      tag.className = 'wait-seat-tag';
      if (seat) {
        if (!seat.connected) tag.textContent = '重连中';
        else if (seat.clientId === roomInfo.hostClientId) { tag.textContent = '房主'; tag.classList.add('host'); }
        else if (seat.ready) { tag.textContent = '已准备'; tag.classList.add('host'); }
        else tag.textContent = seat.connected ? '未准备' : '重连中';
      } else tag.textContent = '空位补 AI';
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
    el.btnReadyRoom.classList.toggle('hidden', onlineIsHost || watching);
    if (watching) el.waitingStatus.textContent = roomInfo.buffering ? '观战延迟 5 分钟，画面就绪后自动进入' : '观战席 · 开局 5 分钟后可观看';
    el.waitingView.classList.toggle('watching', watching);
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
        if (msg.state?.remainingMs != null) msg.state.clockDeadline = Date.now() + msg.state.remainingMs;
        if (reconnected) publishMic();
        syncPeers();
        syncAllRemoteAudio('room');
        flushAllPendingOutgoingIce();
        if (msg.status === 'WAITING') {
          if (typeof syncReturnVoteUI === 'function') syncReturnVoteUI(null);
          clearTimeout(roundModalDelayTimer);
          roundModalDelayTimer = null;
          clearTimeout(splashTimer);
          el.callSplash.classList.add('hidden');
          el.roundModal.classList.add('hidden');
          document.getElementById('watchExit').classList.add('hidden');
          const hadGameState = !!onlineLastState;
          if (hadGameState) {
            stopTurnClock();
            closeChatPanel();
            closePropMenu();
            resetTableAnimState();
            resetAssistState();
            pendingRoundModalKey = lastShownRoundKey = latestTableState = latestRawState = onlineLastState = null;
            if (!watching && lastMatchSnapshot) openMatchSummaryModal(lastMatchSnapshot);
            lastMatchSnapshot = null;
          } else {
            pendingRoundModalKey = null;
          }
          if (msg.bannerEvent && msg.bannerEvent.text && msg.bannerEvent.seq !== lastSeenBannerSeq) {
            lastSeenBannerSeq = msg.bannerEvent.seq;
            showToast(msg.bannerEvent.text, 2800);
          }
          setActiveView('waiting');
          renderWaitingRoom(msg);
        } else if (msg.status === 'PLAYING' && msg.state) {
          document.getElementById('watchExit').classList.toggle('hidden', !watching);
          el.matchSummaryModal.classList.add('hidden');
          if (watching && onlineSeat !== msg.state.viewerSeat) resetTableAnimState();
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
          if (typeof syncReturnVoteUI === 'function') syncReturnVoteUI(msg);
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

  let selectedCreateRule = 'yihuang';

  function openCreateRoomModal() {
    const modal = document.getElementById('createRoomModal');
    if (!modal) return createOnlineRoom('yihuang');
    modal.querySelectorAll('.rule-choice-btn').forEach(btn => {
      const on = btn.dataset.rule === selectedCreateRule;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    modal.classList.remove('hidden');
  }

  function createOnlineRoom(ruleVariant = selectedCreateRule) {
    return enterRoom(null, false, false, ruleVariant);
  }

  function joinOnlineRoom(roomId, silent = false, watch = false) {
    const clean = String(roomId || '').replace(/\D/g, '').slice(0, 6);
    if (clean.length !== 6) {
      el.joinError.textContent = '请输入 6 位数字房间号';
      el.joinError.classList.remove('hidden');
      return;
    }
    return enterRoom(clean, silent, watch);
  }

  async function enterRoom(code, silent = false, watch = false, ruleVariant = 'yihuang') {
    if (entering || appMode !== 'hall') return;
    if (!silent) tryNativeLandscapeFromGesture();
    entering = true;
    const controls = [el.btnCreateRoom, el.btnOpenJoin, el.btnConfirmJoin, document.getElementById('btnWatchRoom'), document.getElementById('btnConfirmCreateRoom')].filter(Boolean);
    controls.forEach(b => { b.disabled = true; });
    el.joinError.classList.add('hidden');
    try {
      if (!backendAwake) {
        const ready = await ensureBackendReady({ interactive: !silent });
        if (!ready) throw new Error('服务器正在唤醒或暂不可达，请稍后再试');
      }
      const data = await apiPost(code ? '/api/room/join' : '/api/room/create', {
        clientId: onlineClientId, name: profile.nickname, avatar: profile.avatar,
        ...(code ? { roomId: code, watch } : { createId: onlineClientId + '-' + Date.now(), ruleVariant })
      });
      clearLocalTimer();
      stopVoiceSession(false);
      localGame = null;
      appMode = 'online';
      onlineRoomId = data.roomId;
      sessionId = data.sessionId;
      onlineSeat = data.seat;
      watching = data.seat === -1;
      el.tableView.classList.toggle('watching', watching);
      try {
        sessionStorage.setItem(ACTIVE_ROOM_KEY, (watching ? 'watch:' : '') + data.roomId);
        const url = new URL(location.href);
        url.searchParams.delete('room');
        history.replaceState(history.state, '', url);
      } catch (_) {}
      chatHistory = [];
      chatUnread = 0;
      el.chatUnreadBadge.classList.add('hidden');
      renderChatMessages();
      el.joinModal.classList.add('hidden');
      const createModal = document.getElementById('createRoomModal');
      if (createModal) createModal.classList.add('hidden');
      setActiveView('waiting');
      renderWaitingRoom(data);
      connectOnlineStream(data.roomId);
      if (!code) showToast(`${ruleVariantLabel(data.ruleVariant)}房间 ${data.roomId} 已创建`);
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
    watching = false;
    el.tableView.classList.remove('watching');
    document.getElementById('watchExit').classList.add('hidden');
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
    lastSeenBannerSeq = 0;
    lastSplashMeta = { text: '', ts: 0 };
    try { sessionStorage.removeItem(ACTIVE_ROOM_KEY); } catch (_) {}
    matchHistoryPushed = false;
    sessionId = onlineRoomId = onlineLastState = onlineLastMeta = null;
    appMode = 'hall';
    const autoBar = document.getElementById('autoTakeoverBar');
    if (autoBar) autoBar.classList.add('hidden');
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
    el.btnCloseSummary.textContent = onlineRoomId ? '返回房间' : '返回大厅';
    el.matchSummarySub.textContent = `共 ${snap.roundHistory.length} 局`;
    el.matchSummaryBody.innerHTML = '';

    // 1. 最终排名卡片
    const ranked = snap.players
      .map((p, idx) => ({ idx, name: p.name, avatar: p.avatar, score: Number(p.score) || 0 }))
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
      const avatar = document.createElement('img');
      avatar.className = 'summary-avatar';
      avatar.src = resolveAvatarUrl(p.avatar);
      avatar.alt = '';
      card.append(avatar, badge, nm);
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
    tEmpty.textContent = '净得分';
    totalTr.appendChild(tLbl);
    totalTr.appendChild(tEmpty);
    snap.players.forEach(p => {
      const sc = Number(p.score) || 0;
      const td = document.createElement('td');
      td.className = sc > 0 ? 'text-pos' : (sc < 0 ? 'text-neg' : 'text-zero');
      td.textContent = sc > 0 ? `+${sc}` : String(sc);
      totalTr.appendChild(td);
    });
    table.appendChild(tbody);
    table.createTFoot().appendChild(totalTr);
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
    const snap = watching ? null : lastMatchSnapshot;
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
    if (watching) return;
    if (openingDeal && action.type !== 'auto') return;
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
        if (!tenpaiPinned && !tenpaiHovering) el.waitBar.classList.add('hidden');
      } catch (err) {
        showToast(err.message || '操作失败');
      }
    }
  }

  /* ------------------------ 事件绑定 ------------------------ */

  el.btnPlayAI.addEventListener('click', startLocalGame);
  el.btnCreateRoom.addEventListener('click', openCreateRoomModal);
  const createRoomModalEl = document.getElementById('createRoomModal');
  if (createRoomModalEl) {
    createRoomModalEl.querySelectorAll('.rule-choice-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        selectedCreateRule = btn.dataset.rule === 'fuzhou' ? 'fuzhou' : 'yihuang';
        createRoomModalEl.querySelectorAll('.rule-choice-btn').forEach(other => {
          const on = other === btn;
          other.classList.toggle('active', on);
          other.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      });
    });
    const btnCancelCreate = document.getElementById('btnCancelCreateRoom');
    const btnConfirmCreate = document.getElementById('btnConfirmCreateRoom');
    if (btnCancelCreate) btnCancelCreate.addEventListener('click', () => createRoomModalEl.classList.add('hidden'));
    if (btnConfirmCreate) btnConfirmCreate.addEventListener('click', () => createOnlineRoom(selectedCreateRule));
    createRoomModalEl.addEventListener('click', e => {
      if (e.target === createRoomModalEl) createRoomModalEl.classList.add('hidden');
    });
  }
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
  let lastSfxPreviewTs = 0;
  function playSfxPreview() {
    const now = Date.now();
    if (now - lastSfxPreviewTs < 180) return;
    lastSfxPreviewTs = now;
    if (AudioAPI && typeof AudioAPI.playTileDiscard === 'function' && profile.sfxEnabled) {
      AudioAPI.playTileDiscard();
    }
  }
  if (el.btnProfile) el.btnProfile.addEventListener('click', openProfileModal);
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
      playSfxPreview();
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
  el.chkAutoSort.addEventListener('change', () => {
    syncAssistUI();
    if (!openingDeal && latestTableState && !inReplayMode && !watching) renderOwnHand(latestTableState);
  });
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
    if (e.target === el.profileModal) closeProfileModalCancel();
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
      if (watching) {
        if (rel) apiPost('/api/room/view', { seat: (onlineSeat + rel) % 4 }).catch(err => showToast(err.message));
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
    copyPlainText(onlineRoomId, '房间号已复制', `房间号：${onlineRoomId}`);
  });
  el.btnCopyLink.addEventListener('click', () => {
    if (!onlineRoomId) return;
    const url = `${location.origin}${location.pathname}?room=${onlineRoomId}`;
    copyPlainText(url, '邀请链接已复制', url);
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

  document.getElementById('btnWatchRoom').onclick = () => joinOnlineRoom(el.joinCodeInput.value, false, true);
  document.getElementById('watchExit').onclick = leaveOnlineRoom;
  document.getElementById('btnReturnRoom').onclick = async e => {
    if (!onlineRoomId || watching || onlineLastState?.phase !== 'ROUND_END') return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await apiPost('/api/room/end-match', { decisionId: onlineLastState.decisionId });
    } catch (err) { showToast(err.message); }
    finally { btn.disabled = false; }
  };
  el.btnModalHall.addEventListener('click', () => el.btnBackHall.click());
  el.btnNextRound.addEventListener('click', () => {
    const ready = !onlineLastState?.nextRoundReady.includes(onlineSeat);
    sendAction({ type: 'next_round', ready });
  });

  el.btnRules.addEventListener('click', () => { renderRulesExamples(); el.rulesModal.classList.remove('hidden'); });
  const btnInGameRulesEl = document.getElementById('btnInGameRules');
  if (btnInGameRulesEl) {
    btnInGameRulesEl.addEventListener('click', () => {
      settingsMenu.open = false;
      renderRulesExamples();
      el.rulesModal.classList.remove('hidden');
    });
  }
  el.btnCloseRules.addEventListener('click', () => el.rulesModal.classList.add('hidden'));
  if (el.btnCopySummary) {
    el.btnCopySummary.addEventListener('click', () => {
      const text = el.matchSummaryModal?.dataset.copyText || '';
      if (!text) return;
      copyPlainText(text, '终局战绩已复制', '复制失败，请手动查看');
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
    if (isTable3DActive() && !e.target.closest('button, a, input, select, .hand-tile, .seat-badge, .replay-bar, .action-bar, .assist-drawer, .comm-dock, .wall-overlay, .modal-backdrop, .chat-panel')) {
      const cRect = table3d.canvas.getBoundingClientRect();
      const pt = rectInStage({ left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY, width: 0, height: 0 }, cRect);
      if (pt.stageW > 0 && pt.stageH > 0 && table3d.hitTestConsole(pt.left / pt.stageW, pt.top / pt.stageH)) {
        triggerConsoleScoreDiff();
      }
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
  el.mahjongTable.addEventListener('pointermove', e => {
    if (!isTable3DActive()) {
      el.mahjongTable.style.cursor = '';
      return;
    }
    if (e.target.closest('button, a, input, select, .hand-tile, .seat-badge, .replay-bar, .action-bar, .assist-drawer, .comm-dock, .wall-overlay, .modal-backdrop, .chat-panel')) {
      el.mahjongTable.style.cursor = '';
      return;
    }
    const cRect = table3d.canvas.getBoundingClientRect();
    const pt = rectInStage({ left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY, width: 0, height: 0 }, cRect);
    const over = pt.stageW > 0 && pt.stageH > 0 && table3d.hitTestConsole(pt.left / pt.stageW, pt.top / pt.stageH);
    el.mahjongTable.style.cursor = over ? 'pointer' : '';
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

  function fallbackExecCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    if (typeof ta.setSelectionRange === 'function') {
      ta.setSelectionRange(0, text.length);
    }
    let ok = false;
    try {
      ok = !!document.execCommand('copy');
    } catch (_) {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  function copyPlainText(text, okMsg = '已复制', failMsg = '复制失败，请手动选中复制') {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(
        () => showToast(okMsg),
        () => {
          const ok = fallbackExecCopy(text);
          showToast(ok ? okMsg : failMsg, ok ? 2200 : 3200);
        }
      );
      return;
    }
    if (fallbackExecCopy(text)) {
      showToast(okMsg);
    } else {
      showToast(failMsg, 3200);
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

  // Keep synchronous reads for the replay UI. Large histories overflow Web Storage.
  let replayCache = null;
  function mergeRounds(a, b) {
    const rounds = new Map();
    for (const r of [...a, ...b]) if (r) rounds.set(r.id ?? r.roundNumber, r);
    return [...rounds.values()].sort((x,y) => x.roundNumber - y.roundNumber);
  }
  const replayDB = new Promise((resolve, reject) => {
    const req = indexedDB.open('yihuang-replays', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('history');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  }).catch(() => null);
  const replayHydrated = replayDB.then(db => {
    if (!db) return;
    return new Promise(resolve => {
      const read = db.transaction('history').objectStore('history').get('matches');
      read.onerror = () => resolve();
      read.onsuccess = () => {
        if (Array.isArray(read.result)) {
          const all = new Map(read.result.map(m => [m.id, m]));
          for (const m of loadMatchesFromStorage()) {
            const old = all.get(m.id);
            all.set(m.id, old ? {...m, rounds:mergeRounds(old.rounds, m.rounds)} : m);
          }
          replayCache = [...all.values()].sort((a,b) => b.timestamp - a.timestamp).slice(0,MAX_MATCH_REPLAYS);
        }
        resolve();
      };
    });
  });

  function saveMatchesToStorage(list) {
    replayCache = list.slice(0, MAX_MATCH_REPLAYS);
    let small = false;
    try {
      localStorage.setItem(MATCH_REPLAY_STORAGE_KEY, JSON.stringify(replayCache));
      small = true;
    } catch (_) {}
    const warn = () => { if (!small) showToast('牌谱存储空间不足，请及时导出'); };
    replayHydrated.then(() => replayDB).then(db => {
      if (!db) return warn();
      const listAtWrite = replayCache;
      const tx = db.transaction('history','readwrite');
      tx.objectStore('history').put(listAtWrite, 'matches');
      tx.onabort = warn;
      tx.oncomplete = () => {
        if (!small && replayCache === listAtWrite) {
          try { localStorage.removeItem(MATCH_REPLAY_STORAGE_KEY); } catch (_) {}
        }
      };
    }).catch(warn);
  }

  function loadMatchesFromStorage() {
    if (replayCache) return replayCache.slice();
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
        avatars: Array.isArray(rec.avatars) ? rec.avatars.slice() : null,
        clientIds: Array.isArray(rec.clientIds) ? rec.clientIds.slice() : null,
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
      if (Array.isArray(rec.avatars)) match.avatars = rec.avatars.slice();
      if (Array.isArray(rec.clientIds)) match.clientIds = rec.clientIds.slice();
      const mIdx = list.indexOf(match);
      if (mIdx > 0) {
        list.splice(mIdx, 1);
        list.unshift(match);
      }
    }
    saveMatchesToStorage(list);
    if (authToken && currentAuthUser) syncCloudReplayUpload({...match, rounds:[rec]});
  }

  function saveMatchToStorage(matchObj) {
    const normalized = normalizeToMatch(matchObj);
    if (!normalized) return false;
    const list = loadMatchesFromStorage().filter(m => m.id !== normalized.id);
    list.unshift(normalized);
    saveMatchesToStorage(list);
    if (authToken && currentAuthUser) syncCloudReplayUpload(normalized);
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
    for (let r = 0; r < items.length; r += 24) {
      const row = document.createElement('div');
      row.className = 'wall-ms-row';
      for (let g = 0; g < 6; g++) {
        const start = r + g * 4;
        if (start >= items.length) break;
        const group = document.createElement('div');
        group.className = 'wall-ms-group';
        const end = Math.min(start + 4, r + 24, items.length);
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

    // 1. 起手配牌 0..51（按每家 4 张一组视觉排布，24 张一排，当前视角淡黄色、他家灰色）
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

    // 2. 摸牌牌山 52..135（24 张一排，独立 4 张分组容器避免第 4 张被压缩；未摸纯白、他家已摸灰、自己已摸淡黄）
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
      document.getElementById('wallOverlayScroll').scrollTop = 0;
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

  // 每个等级相隔五个百分点，按全场有效出牌次数加权。
  const matchGrades = ['S+', 'S', 'S-', 'A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D'];
  const gradeStorageKey = 'yh-replay-grades-bc-v1';
  const matchGradeCache = new Map();
  try {
    for (const [key, stats] of JSON.parse(localStorage.getItem(gradeStorageKey) || '[]')) {
      if (Array.isArray(stats) && stats.length === 4 && stats.every(s =>
        Number.isInteger(s?.total) && Number.isInteger(s?.matched) && s.matched >= 0 && s.matched <= s.total
      )) matchGradeCache.set(key, stats);
    }
  } catch (_) { /* 可选缓存，不影响原始牌谱 */ }

  function gradeKey(match) {
    return JSON.stringify([match.id, match.timestamp, match.rounds.map(r => [r.id, r.timestamp, r.steps?.length])]);
  }

  function persistGrades() {
    try {
      localStorage.setItem(gradeStorageKey, JSON.stringify([...matchGradeCache].slice(-MAX_MATCH_REPLAYS)));
    } catch (_) { /* 空间不足时仅在当前页面保存 */ }
  }

  function buildStandings(match, names, lastRound, analyze) {
    const grid = document.createElement('div');
    grid.className = 'record-grid';
    const key = gradeKey(match);
    const scores = lastRound.finalScores || lastRound.steps?.at(-1)?.players?.map(p => p.s) || [];
    const seats = [0, 1, 2, 3];
    const ranked = seats.every(i => Number.isFinite(scores[i]));
    if (ranked) seats.sort((a, b) => scores[b] - scores[a] || a - b);
    const badges = [];
    seats.forEach((seat, i) => {
      const row = document.createElement('div');
      row.className = 'record-player';
      const name = names[seat] || ('玩家' + (seat + 1));
      if (name === profile.nickname && names.filter(n => n === name).length === 1) row.classList.add('record-self');
      const field = (cls, value) => {
        const span = document.createElement('span');
        span.className = cls;
        span.textContent = value;
        row.appendChild(span);
        return span;
      };
      field('record-rank', ranked ? (i + 1) + '位' : '座' + (seat + 1));
      field('record-name', name).title = name;
      const score = scores[seat];
      field('record-score', Number.isFinite(score) ? (score > 0 ? '+' : '') + score : '—');
      badges[seat] = field('record-grade', '·');
      grid.appendChild(row);
    });
    function paint(stats) {
      badges.forEach((badge, seat) => {
        const { matched, total } = stats[seat];
        const rate = total ? 100 * matched / total : 0;
        const grade = total ? matchGrades[Math.min(12, Math.floor((100 - rate) / 5))] : '—';
        badge.textContent = grade;
        badge.dataset.tier = grade[0];
        badge.title = total ? 'AI 出牌一致率 ' + rate.toFixed(1) + '%（' + matched + '/' + total + '）' : '无有效出牌';
        badge.setAttribute('aria-label', grade + ' ' + badge.title);
      });
      analyze.textContent = '查看评分';
      grid.classList.add('rated');
    }
    const detail = document.createElement('div');
    detail.className = 'record-detail';
    detail.hidden = true;
    grid.appendChild(detail);
    const cached = matchGradeCache.get(key);
    if (cached) paint(cached);
    analyze.onclick = async () => {
      if (matchGradeCache.has(key)) {
        detail.hidden = !detail.hidden;
        detail.textContent = seats.map(i => (names[i] || '玩家' + (i+1)) + '  ' + badges[i].title).join('　 ·　 ');
        analyze.textContent = detail.hidden ? '查看评分' : '收起评分';
        return;
      }
      analyze.disabled = true;
      analyze.textContent = '分析中…';
      try {
        if (!await loadPolicyModel()) throw Error('模型加载失败');
        const stats = [];
        for (let seat = 0; seat < 4; seat++) {
          await new Promise(resolve => setTimeout(resolve, 0));
          if (!grid.isConnected) return;
          const { matched, total } = reviewForSeat(match, seat);
          stats.push({ matched, total });
        }
        matchGradeCache.set(key, stats);
        persistGrades();
        paint(stats);
      } catch (err) {
        analyze.textContent = '重新分析';
        showToast('分析失败，请检查模型和牌谱数据');
      } finally {
        analyze.disabled = false;
      }
    };
    return grid;
  }

  function renderReplayList() {
    const container = el.replayListContainer;
    if (!container) return;
    const list = loadMatchesFromStorage();
    document.getElementById('recordCount').textContent = '共 ' + list.length + ' 场';
    container.innerHTML = '';
    if (!list.length) {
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
      title.textContent = '宜黄麻将 · 四人场';
      const meta = document.createElement('time');
      meta.className = 'replay-item-meta';
      const when = new Date(match.timestamp || lastRound.timestamp || NaN);
      const pad = n => String(n).padStart(2, '0');
      meta.textContent = Number.isFinite(+when)
        ? `${when.getFullYear()}/${pad(when.getMonth()+1)}/${pad(when.getDate())}  ${pad(when.getHours())}:${pad(when.getMinutes())}` : '时间未知';
      info.append(title, meta);
      const analyze = document.createElement('button');
      analyze.type = 'button';
      analyze.className = 'rep-chip record-ai';
      analyze.textContent = 'AI 分析';
      analyze.title = '按全场出牌与 AI 首选的一致率评级，95% 起为 S+，每 5 个百分点降一级';
      const grid = buildStandings(match, names, lastRound, analyze);

      const isExpanded = expandedMatchIds.has(match.id);
      const acts = document.createElement('div');
      acts.className = 'replay-item-actions';

      const bPlayAll = document.createElement('button');
      bPlayAll.type = 'button'; bPlayAll.className = 'rep-chip rep-chip-accent'; bPlayAll.textContent = '查看回放';
      bPlayAll.addEventListener('click', () => enterReplayMode(match, 0, { view: 'replay' }));

      const bToggle = document.createElement('button');
      bToggle.type = 'button'; bToggle.className = 'rep-chip';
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
        matchGradeCache.delete(gradeKey(match));
        persistGrades();
        renderReplayList();
      });

      bToggle.textContent = rounds.length + ' 局 ' + (isExpanded ? '▴' : '▾');
      bToggle.setAttribute('aria-expanded', String(isExpanded));
      bToggle.title = '小局明细、导出和删除';
      acts.append(bToggle, analyze, bPlayAll);
      head.append(info, acts);
      card.append(head, grid);

      if (isExpanded) {
        const rList = document.createElement('div');
        rList.className = 'match-rounds-list';
        const tools = document.createElement('div');
        tools.className = 'record-tools';
        tools.append(bExp, bDel);
        rList.appendChild(tools);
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

  async function openReplayPage() {
    await replayHydrated;
    renderReplayList();
    setActiveView('replay');
  }

  function fetchOnlineRoundReplay(replayId) {
    if (!replayId || !onlineRoomId || !sessionId || fetchingReplayIds.has(replayId) || replayId === lastSavedReplayId) return;
    fetchingReplayIds.add(replayId);
    const qs = new URLSearchParams({ roomId: onlineRoomId, clientId: onlineClientId, sessionId });
    qs.set('replayId', replayId);
    fetch(apiUrl(`/api/room/replay?${qs.toString()}`), { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(rec => {
        if (!rec || rec.id !== replayId) throw new Error('replay mismatch');
        if (rec.id !== lastSavedReplayId) {
          lastSavedReplayId = rec.id;
          saveRoundToMatchStorage(rec);
        }
      })
      .catch(() => showToast('本局牌谱下载失败'))
      .finally(() => { fetchingReplayIds.delete(replayId); });
  }

  function reportLocalMatchLeaderboard() {
    // 仅四名真人联机对局计入排行榜，人机对战不上报积分
  }

  function renderLeaderboardRows(data) {
    const container = el.leaderboardList;
    if (!container) return;
    container.innerHTML = '';
    const personal = document.getElementById('lbPersonal');
    personal.replaceChildren();
    personal.classList.add('hidden');
    container.scrollTop = 0;
    const players = data && Array.isArray(data.players) ? data.players : [];
    if (!players.length) {
      const empty = document.createElement('div');
      empty.className = 'lb-empty lb-no-games';
      const icon = document.createElement('img');
      icon.src = './img/tiles/Chun.svg';
      icon.alt = '';
      const title = document.createElement('strong');
      title.textContent = '暂无上榜记录';
      empty.append(icon, title, '四名真人联机完成对局后计入积分榜');
      container.appendChild(empty);
      return;
    }
    for (const p of players) {
      const isMe = p.clientId === onlineClientId;
      const row = document.createElement('div');
      row.className = 'lb-row' + (isMe ? ' is-me' : '');
      if (p.rank <= 3) row.dataset.medal = String(p.rank);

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
      if (isMe) personal.appendChild(row.cloneNode(true));
    }
    if (!personal.hasChildNodes()) personal.textContent = '我的排名 · 暂未上榜';
    personal.classList.remove('hidden');
  }

  async function loadAndRenderLeaderboard() {
    if (!el.leaderboardList) return;
    document.getElementById('lbPersonal').classList.add('hidden');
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
    const ruleVariant = replayRecord?.ruleVariant || 'yihuang';
    const waits = YH.getWaitingTiles(p.hand.map(t => t.id), p.melds || [], { ruleVariant });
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
    scheduleTableOverlays();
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
    const ruleVariant = replayRecord?.ruleVariant || 'yihuang';
    for (let s = 0; s < 4; s++) {
      const p = players[s];
      if (!p || !Array.isArray(p.hand) || p.hand.length % 3 !== 1) continue;
      const waits = YH.getWaitingTiles(p.hand.map(t => t.id), p.melds || [], { ruleVariant });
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

  function findFirstViewTurn(steps, seat) {
    if (!Array.isArray(steps) || !steps.length) return 0;
    for (let i = 0; i < steps.length; i++) {
      if (isViewTurnStep(steps[i], seat)) return i;
    }
    return 0;
  }

  function findLastViewTurn(steps, seat) {
    if (!Array.isArray(steps) || !steps.length) return 0;
    for (let i = steps.length - 1; i >= 0; i--) {
      if (isViewTurnStep(steps[i], seat)) return i;
    }
    return Math.max(0, steps.length - 1);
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
    const hasDraw = !afterPon && tiles.length % 3 === 2;
    tiles.forEach((t, idx) => {
      const div = document.createElement('div');
      div.className = 'opp-open-tile' + (relSeat === 1 || relSeat === 3 ? ' is-side' : '');
      div.dataset.tileId = String(t.id);
      div.dataset.tileUid = String(t.uid);
      if (hasDraw && idx === tiles.length - 1) div.classList.add('opp-open-draw-gap');
      const img = document.createElement('img');
      img.src = tileSvgSrc(t.id);
      img.alt = YH.tileName(t.id);
      div.appendChild(img);
      wrap.appendChild(div);
    });
    if (!hasDraw) {
      const ph = document.createElement('div');
      ph.className = 'opp-open-tile opp-open-draw-placeholder opp-open-draw-gap' + (relSeat === 1 || relSeat === 3 ? ' is-side' : '');
      ph.setAttribute('aria-hidden', 'true');
      wrap.appendChild(ph);
    }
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
      const opts = (replayModel && replayModelV2 && window.YihuangPolicyV2 && typeof window.YihuangPolicyV2.replayOptions === 'function')
        ? window.YihuangPolicyV2.replayOptions(replayModelV2, replayModel, snapshot)
        : window.YihuangPolicy.replayOptions(replayModel, snapshot);
      replayOptionsCache.set(step, opts);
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

  function rateToGrade(s) {
    if (!s || !s.total) return '—';
    const pct = 100 * s.matched / s.total;
    if (pct >= 90) return 'S+';
    if (pct >= 82) return 'S';
    if (pct >= 74) return 'A+';
    if (pct >= 66) return 'A';
    if (pct >= 58) return 'B+';
    if (pct >= 50) return 'B';
    if (pct >= 40) return 'C+';
    if (pct >= 30) return 'C';
    return 'D';
  }

  function renderReplayRatings(review) {
    const round = review.rounds[replayRoundIdx];
    const rate = s => s.total ? (100 * s.matched / s.total).toFixed(1) + '%' : '—';
    const count = s => s.total ? s.matched + '/' + s.total : '无有效出牌';
    const gMatch = rateToGrade(review);
    const gRound = rateToGrade(round);
    el.repMatchRate.textContent = gMatch;
    el.repRoundRate.textContent = gRound;
    el.repRatings.title = `AI 出牌一致率 · 全场 ${gMatch}（${rate(review)}，${count(review)}）· 本局 ${gRound}（${rate(round)}，${count(round)}）`;
    el.repRatings.setAttribute('aria-label', `全场评级 ${gMatch}，本局评级 ${gRound}，${el.repRatings.title}`);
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
    if (el.repCallWeights) {
      el.repCallWeights.classList.add('hidden');
      el.repCallWeights.textContent = '';
      el.repCallWeights.removeAttribute('title');
    }
  }

  // 根据回放历史推算当前视角在该帧是否处于临时振听（同局自上次摸/碰/出牌后若跳过荣和）。
  function isReplayTempFuriten(record, stepIdx, seat) {
    const steps = record?.steps;
    if (!Array.isArray(steps) || !window.YihuangMahjong) return false;
    const { evaluateWin } = window.YihuangMahjong;
    for (let i = stepIdx - 1; i >= 0; i--) {
      const s = steps[i];
      if (!s) continue;
      if (s.seat === seat && (s.kind === 'draw' || s.kind === 'pon' || s.kind === 'kan' || s.kind === 'discard')) {
        return false;
      }
      if (s.kind === 'discard' && s.lastDiscard && s.lastDiscard.seat !== seat) {
        const sp = s.players?.[seat];
        if (!sp || !Array.isArray(sp.h)) continue;
        const handIds = sp.h.map(u => uidToObj(u).id);
        const melds = (sp.m || []).map(m => ({ kind: m.k, open: !!m.o, kanType: m.kt, tiles: (m.t || []).map(uidToObj) }));
        const tileId = uidToObj(s.lastDiscard.uid).id;
        if (evaluateWin(handIds, melds, tileId, { tsumo: false, ruleVariant: record?.ruleVariant || 'yihuang' })) return true;
      }
    }
    return false;
  }

  function replayOptionsForCall(state, waiter, pendingCall) {
    if (!replayModel || !window.YihuangPolicy || typeof window.YihuangPolicy.replayOptions !== 'function') return [];
    if (replayModelV2 && window.YihuangPolicyV2 && typeof window.YihuangPolicyV2.replayOptions === 'function') {
      return window.YihuangPolicyV2.replayOptions(replayModelV2, replayModel, state, waiter, pendingCall);
    }
    return window.YihuangPolicy.replayOptions(replayModel, state, waiter, pendingCall);
  }

  // 检测当前回放帧下 replayViewSeat 是否存在碰 / 杠 / 荣和（含抢杠）鸣牌机会。
  function buildReplayCallContext(record, stepIdx, state, seat) {
    const step = record?.steps?.[stepIdx];
    if (!step || state.phase === 'ROUND_END' || !window.YihuangMahjong) return null;
    const { evaluateWin, tileName } = window.YihuangMahjong;
    const p = state.players?.[seat];
    if (!p || !Array.isArray(p.hand) || !p.hand.length) return null;

    if (step.kind === 'discard' && step.lastDiscard && step.lastDiscard.seat !== seat) {
      const fromSeat = step.lastDiscard.seat;
      const tile = uidToObj(step.lastDiscard.uid);
      const isChiihou = step.totalDiscards === 1 && fromSeat === (record.dealerSeat || 0);
      const tempFuriten = isReplayTempFuriten(record, stepIdx, seat);
      const ruleVariant = record?.ruleVariant || 'yihuang';
      const canRon = !tempFuriten && !!evaluateWin(p.hand.map(t => t.id), p.melds, tile.id, { tsumo: false, chiihou: isChiihou, ruleVariant });
      const canCallMeld = Number.isFinite(step.wallRemain) && step.wallRemain > 0;
      const same = p.hand.filter(t => t.id === tile.id).length;
      const canPon = canCallMeld && same >= 2;
      const canDaiminkan = canCallMeld && same >= 3;
      if (!canRon && !canPon && !canDaiminkan) return null;
      return {
        mode: 'call',
        title: `${tileName ? tileName(tile.id) : ''}鸣牌`,
        tileId: tile.id,
        waiter: { seat, canRon, canPon, canDaiminkan, chiOptions: [] },
        pendingCall: { kind: 'discard', fromSeat, tile },
        stateWithFuriten: Object.assign({}, state, {
          players: state.players.map((pl, idx) => idx === seat ? Object.assign({}, pl, { tempFuriten }) : pl)
        })
      };
    }

    if (step.kind === 'kan' && step.seat !== seat && step.tileId !== null && step.tileId !== undefined) {
      const actor = state.players?.[step.seat];
      const addedMeld = actor?.melds?.find(m => m.kanType === 'kakan' && m.tiles?.[0]?.id === step.tileId);
      if (!addedMeld) return null;
      const tempFuriten = isReplayTempFuriten(record, stepIdx, seat);
      const canRon = !tempFuriten && !!evaluateWin(p.hand.map(t => t.id), p.melds, step.tileId, { tsumo: false, chankan: true, ruleVariant: record?.ruleVariant || 'yihuang' });
      if (!canRon) return null;
      return {
        mode: 'chankan',
        title: `抢杠 ${tileName ? tileName(step.tileId) : ''}`,
        tileId: step.tileId,
        waiter: { seat, canRon: true, canPon: false, canDaiminkan: false, chiOptions: [] },
        pendingCall: { kind: 'chankan', fromSeat: step.seat, tile: uidToObj(addedMeld.tiles[addedMeld.tiles.length - 1].uid) },
        stateWithFuriten: Object.assign({}, state, {
          players: state.players.map((pl, idx) => idx === seat ? Object.assign({}, pl, { tempFuriten }) : pl)
        })
      };
    }

    return null;
  }

  function inferActualCallChoice(record, stepIdx, seat, mode, tileId) {
    const next = record?.steps?.[stepIdx + 1];
    if (!next) return null;
    const viewName = record?.names?.[seat] || '';
    if (mode === 'turn') {
      if (next.kind === 'win' && next.seat === seat) return 'tsumo';
      if (next.kind === 'kan' && next.seat === seat) {
        const meld = next.players?.[seat]?.m?.find(m => m.t?.length === 4 && uidToObj(m.t[0]).id === next.tileId);
        return (meld?.kt === 'kakan' ? 'kakan' : 'ankan') + ':' + next.tileId;
      }
      if (next.kind === 'discard' && next.seat === seat) return 'skip';
      return null;
    }
    if (next.kind === 'win') {
      if (next.seat === seat) return 'ron';
      if (viewName && typeof next.label === 'string' && next.label.includes(viewName)) return 'ron';
      return null;
    }
    if (next.kind === 'pon' && next.seat === seat) return 'pon';
    if (next.kind === 'kan' && next.seat === seat && next.tileId === tileId) return 'kan';
    if (next.kind === 'draw' || next.kind === 'draw_end' || next.kind === 'burn') return 'skip';
    return null;
  }

  function formatCallActionLabel(action) {
    if (action.type === 'pon') return '碰';
    if (action.type === 'kan') return '杠';
    if (action.type === 'ron') return '胡';
    if (action.type === 'tsumo') return '自摸';
    if (action.type === 'ankan') return '暗杠';
    if (action.type === 'kakan') return '补杠';
    return '跳过';
  }

  function callActionTileCount(action) {
    if (action.type === 'pon') return 2;
    if (action.type === 'kan' || action.type === 'kakan') return 3;
    if (action.type === 'ankan') return 4;
    if (action.type === 'ron' || action.type === 'tsumo') return 1;
    return 0;
  }

  function renderReplayCallChips(title, items, actualKey, noteText) {
    const bar = el.repCallWeights;
    if (!bar || !items.length) return;
    bar.textContent = '';

    const bestProb = Math.max(...items.map(it => it.probability));
    // 非跳过选项在前，跳过按钮放最右（符合雀魂 MAKA 视觉顺序）。
    const ordered = items.slice().sort((a, b) => Number(a.isSkip) - Number(b.isSkip) || b.probability - a.probability);
    for (const item of ordered) {
      const chip = document.createElement('div');
      const isBest = item.probability === bestProb && bestProb > 0;
      const pctNum = Math.round(item.probability * 100);
      chip.className = 'rep-call-chip'
        + (item.isSkip ? ' is-skip' : '')
        + (isBest ? ' is-best' : '')
        + (item.shortCircuit ? ' is-fixed' : '');
      chip.title = `${item.label} ${pctNum}%` + (actualKey && item.key === actualKey ? '（实际选择）' : '') + (noteText ? ` · ${noteText}` : '');
      chip.setAttribute('aria-label', chip.title);

      if (actualKey && item.key === actualKey) {
        const picked = document.createElement('span');
        picked.className = 'rep-call-picked';
        picked.textContent = '我';
        chip.appendChild(picked);
      }

      const inner = document.createElement('span');
      inner.className = 'rep-call-inner';

      const lbl = document.createElement('span');
      lbl.className = 'rep-call-lbl';
      lbl.textContent = item.label;
      inner.appendChild(lbl);

      const pct = document.createElement('span');
      pct.className = 'rep-call-pct';
      pct.textContent = String(pctNum);
      inner.appendChild(pct);

      if (item.tileCount > 0 && Number.isInteger(item.tileId)) {
        const tilesWrap = document.createElement('span');
        tilesWrap.className = 'rep-call-tiles';
        const src = tileSvgSrc(item.tileId);
        for (let k = 0; k < item.tileCount; k++) {
          const box = document.createElement('span');
          box.className = 'rep-call-tile';
          const img = document.createElement('img');
          img.src = src;
          img.alt = '';
          box.appendChild(img);
          tilesWrap.appendChild(box);
        }
        inner.appendChild(tilesWrap);
      }

      chip.appendChild(inner);
      bar.appendChild(chip);
    }

    bar.title = noteText ? `${title} · ${noteText}` : `${title} · 金色为 AI 首选，橙色「我」为实际选择`;
    bar.classList.remove('hidden');
  }

  function renderReplayCallWeights(state, step, turnOptions) {
    if (!el.repCallWeights || !replayAdviceOn || !replayModel || !window.YihuangPolicy || state.phase === 'ROUND_END') return;

    // 1. 自己回合内有自摸 / 暗杠 / 补杠可选时，显示对应权重与“跳过”合计权重。
    if (Array.isArray(turnOptions) && turnOptions.length && state.currentSeat === replayViewSeat) {
      const special = turnOptions.filter(o => o.action.type === 'tsumo' || o.action.type === 'ankan' || o.action.type === 'kakan');
      if (special.length) {
        const discardProb = turnOptions
          .filter(o => o.action.type === 'discard')
          .reduce((sum, o) => sum + o.probability, 0);
        const hasShortCircuit = turnOptions.some(o => o.shortCircuit);
        const items = special.map(o => ({
          key: o.action.type === 'tsumo' ? 'tsumo' : `${o.action.type}:${o.action.tileId}`,
          label: formatCallActionLabel(o.action),
          probability: o.probability,
          tileId: Number.isInteger(o.action.tileId) ? o.action.tileId : null,
          tileCount: callActionTileCount(o.action),
          isSkip: false,
          shortCircuit: !!o.shortCircuit
        }));
        const explicitSkip = turnOptions.find(o => o.action.type === 'skip');
        const skipProb = explicitSkip ? explicitSkip.probability : discardProb;
        items.push({
          key: 'skip',
          label: '跳过',
          probability: skipProb,
          tileId: null,
          tileCount: 0,
          isSkip: true,
          shortCircuit: hasShortCircuit
        });
        const actualKey = inferActualCallChoice(replayRecord, replayStepIdx, replayViewSeat, 'turn', null);
        const note = hasShortCircuit ? 'V2 默认必和' : '';
        renderReplayCallChips('回合选项', items, actualKey, note);
      }
      return;
    }

    // 2. 他人出牌 / 补杠后，检测当前视角可碰 / 直杠 / 荣和（含抢杠）并展示鸣牌 vs 跳过权重。
    const ctx = buildReplayCallContext(replayRecord, replayStepIdx, state, replayViewSeat);
    if (!ctx) return;
    const opts = replayOptionsForCall(ctx.stateWithFuriten, ctx.waiter, ctx.pendingCall);
    if (!opts.length) return;
    const hasShortCircuit = opts.some(o => o.shortCircuit);
    const items = opts.map(o => ({
      key: o.action.type,
      label: formatCallActionLabel(o.action),
      probability: o.probability,
      tileId: o.action.type === 'skip' ? null : ctx.tileId,
      tileCount: callActionTileCount(o.action),
      isSkip: o.action.type === 'skip',
      shortCircuit: !!o.shortCircuit
    }));
    if (!items.some(it => it.key === 'skip')) {
      items.push({ key: 'skip', label: '跳过', probability: 0, tileId: null, tileCount: 0, isSkip: true, shortCircuit: hasShortCircuit });
    }
    const actualKey = inferActualCallChoice(replayRecord, replayStepIdx, replayViewSeat, ctx.mode, ctx.tileId);
    const note = hasShortCircuit ? 'V2 默认必和' : '';
    renderReplayCallChips(ctx.title, items, actualKey, note);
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
    if (!replayAdviceOn || !replayModel || !window.YihuangPolicy || state.phase === 'ROUND_END') return;
    const seat = state.currentSeat;
    const rel = (seat - replayViewSeat + 4) % 4;
    if (['draw', 'pon'].includes(step.kind) && (!rel || replayOpenHands)) {
      const options = optionsForStep(replayRecord, step, state);
      const action = options[0]?.action;
      if (action) {
        const handNodes = el.hands[rel].querySelectorAll('.hand-tile, .opp-open-tile');
        if (rel === 0) {
          markReplayDiscards(handNodes, options, replayRecord.steps[replayStepIdx + 1]);
          renderReplayCallWeights(state, step, options);
        }
        if (action.type === 'discard' && rel !== 0) {
          const pos = state.players[seat].hand.findIndex(t => t.uid === action.tileUid);
          if (handNodes[pos]) handNodes[pos].classList.add('is-ai-choice');
        } else if (action.type === 'ankan' || action.type === 'kakan') {
          state.players[seat].hand.forEach((t, idx) => {
            if (t.id === action.tileId && handNodes[idx]) handNodes[idx].classList.add('is-ai-choice');
          });
        }
      }
      return;
    }
    if (step.kind === 'discard' || step.kind === 'kan') {
      renderReplayCallWeights(state, step, null);
    }
  }

  function buildReplayState(record, step) {
    const names = Array.isArray(record.names) ? record.names : ['东家', '南家', '西家', '北家'];
    const avatars = Array.isArray(record.avatars) ? record.avatars
      : (Array.isArray(replayMatch?.avatars) ? replayMatch.avatars : null);
    const fallbackPool = AI_DEFAULT_AVATARS.filter(a => a !== profile.avatar);
    return {
      viewerSeat: replayViewSeat,
      ruleVariant: record.ruleVariant || 'yihuang',
      roundLabel: record.roundLabel || '回放',
      wallRemain: step.wallRemain,
      dealerSeat: record.dealerSeat || 0,
      currentSeat: step.currentSeat,
      mustDiscardAfterPon: step.kind === 'pon',
      phase: step.phase === 'ROUND_END' ? 'ROUND_END' : 'TURN',
      lastDiscardInfo: step.lastDiscard ? { seat: step.lastDiscard.seat, tile: uidToObj(step.lastDiscard.uid), tsumogiri: !!step.lastDiscard.tsumogiri } : null,
      players: step.players.map((sp, s) => {
        const fallbackIdx = ((s - replayViewSeat + 4) % 4) - 1;
        const av = (avatars && avatars[s])
          ? avatars[s]
          : (s === replayViewSeat
              ? profile.avatar
              : (fallbackPool.length ? fallbackPool[fallbackIdx % fallbackPool.length] : AI_DEFAULT_AVATARS[s % AI_DEFAULT_AVATARS.length]));
        return {
          seat: s,
          name: names[s] || `玩家${s + 1}`,
          avatar: av,
          micOn: false,
          score: sp.s,
          isHuman: false,
          hand: sp.h.map(uidToObj),
          handCount: sp.h.length,
          discards: sp.d.map(([u, c, tg]) => ({ tile: uidToObj(u), called: !!c, tsumogiri: !!tg })),
          melds: sp.m.map(m => ({
            kind: m.k,
            open: !!m.o,
            kanType: m.kt,
            tiles: m.t.map(uidToObj),
            calledTile: m.c !== null && m.c !== undefined ? uidToObj(m.c) : null,
            fromSeat: m.f
          }))
        };
      }),
      turnActions: null,
      callOptions: null
    };
  }

  function renderReplayStep(idx) {
    if (!replayRecord || !Array.isArray(replayRecord.steps) || !replayRecord.steps.length) return;
    const maxIdx = replayRecord.steps.length - 1;
    const prevIdx = lastReplayRenderedStep;
    replayStepIdx = Math.max(0, Math.min(maxIdx, idx));
    const step = replayRecord.steps[replayStepIdx];
    const fakeState = buildReplayState(replayRecord, step);
    const isSeqDiscard = replayAnim && prevIdx >= 0 && replayStepIdx === prevIdx + 1 && step.kind === 'discard' && !!fakeState.lastDiscardInfo;

    // 顺序播放到出牌步时，先记录当前手牌中那张牌的精确坐标，供出牌飞行动画使用
    pendingDiscardOrigin = null;
    if (isSeqDiscard && el.fxLayer) {
      const dSeat = fakeState.lastDiscardInfo.seat;
      const dUid = fakeState.lastDiscardInfo.tile.uid;
      const dRel = (dSeat - replayViewSeat + 4) % 4;
      const selector = dRel === 0
        ? `#hand0 .hand-tile[data-tile-uid="${dUid}"]`
        : `#hand${dRel} .opp-open-tile[data-tile-uid="${dUid}"]`;
      const srcEl = el.mahjongTable ? el.mahjongTable.querySelector(selector) : null;
      if (srcEl) {
        const fxRect = el.fxLayer.getBoundingClientRect();
        const sr = rectInStage(srcEl.getBoundingClientRect(), fxRect);
        pendingDiscardOrigin = {
          tileUid: dUid,
          x: sr.left + sr.width / 2,
          y: sr.top + sr.height / 2,
          width: sr.width,
          height: sr.height,
          stageW: sr.stageW,
          stageH: sr.stageH
        };
      }
    } else {
      finishAllDiscardAnims(true);
    }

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
          renderOpenOpponentHand(el.hands[rel], p.hand, rel, false);
        } else {
          renderOpponentHand(el.hands[rel], p.handCount, rel, `${fakeState.roundLabel}_rep_${replayStepIdx}`, false);
        }
      }
      const meldStrip = el.melds[rel];
      meldStrip.innerHTML = '';
      for (const m of (p.melds || [])) {
        meldStrip.appendChild(buildMeldGroupEl(m, abs, replayViewSeat));
      }
      renderRiver(el.rivers[rel], p.discards || [], rel, latestDiscardUid);
    }

    if (isSeqDiscard) {
      startDiscardAnim(fakeState, fakeState.lastDiscardInfo);
    }
    lastReplayRenderedStep = replayStepIdx;

    const ronSet = (replayRonHint && fakeState.phase !== 'ROUND_END')
      ? computeAllTenpaiWaitIds(fakeState.players)
      : new Set();
    applyReplayRonDangerTint(ronSet);
    syncTable3D(fakeState, { openHands: !!replayOpenHands, ronDangerIds: ronSet, isReplay: true });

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
    const totalRounds = replayMatch.rounds.length;
    const totalSteps = replayMatch.rounds.reduce((sum, r) => sum + ((r && Array.isArray(r.steps)) ? r.steps.length : 0), 0);
    el.btnRepPrevRound.disabled = totalRounds <= 1;
    el.btnRepNextRound.disabled = totalRounds <= 1;
    el.btnRepPrevJun.disabled = totalSteps <= 1;
    el.btnRepNextJun.disabled = totalSteps <= 1;
    el.btnRepPrev.disabled = totalSteps <= 1;
    el.btnRepNext.disabled = totalSteps <= 1;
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
    lastReplayRenderedStep = -1;
    resetTableAnimState();
    renderReplayStep(stepIdx);
  }

  function jumpReplayJun(delta) {
    if (!replayMatch || !Array.isArray(replayMatch.rounds) || !replayMatch.rounds.length) return;
    if (!replayRecord || !Array.isArray(replayRecord.steps) || !replayRecord.steps.length) return;
    stopReplayPlayback();
    const targetIdx = findAdjacentViewTurn(replayRecord.steps, replayStepIdx, replayViewSeat, delta);
    if (targetIdx >= 0) {
      renderReplayStep(targetIdx);
      return;
    }
    const total = replayMatch.rounds.length;
    if (total <= 1) {
      const fallback = delta < 0 ? findLastViewTurn(replayRecord.steps, replayViewSeat) : findFirstViewTurn(replayRecord.steps, replayViewSeat);
      if (fallback !== replayStepIdx) renderReplayStep(fallback);
      return;
    }
    const nextRoundIdx = (replayRoundIdx + (delta > 0 ? 1 : -1) + total) % total;
    const targetSteps = (replayMatch.rounds[nextRoundIdx] && replayMatch.rounds[nextRoundIdx].steps) || [];
    const targetStep = delta < 0 ? findLastViewTurn(targetSteps, replayViewSeat) : findFirstViewTurn(targetSteps, replayViewSeat);
    selectReplayRound(nextRoundIdx, targetStep);
  }

  function stepReplayUnit(delta) {
    if (!replayMatch || !Array.isArray(replayMatch.rounds) || !replayMatch.rounds.length) return;
    if (!replayRecord || !Array.isArray(replayRecord.steps) || !replayRecord.steps.length) return;
    stopReplayPlayback();
    const targetIdx = findAdjacentUnitStep(replayRecord.steps, replayStepIdx, delta);
    if (targetIdx >= 0) {
      renderReplayStep(targetIdx);
      return;
    }
    const total = replayMatch.rounds.length;
    if (total <= 1) {
      const fallback = delta < 0 ? Math.max(0, replayRecord.steps.length - 1) : 0;
      if (fallback !== replayStepIdx) renderReplayStep(fallback);
      return;
    }
    const nextRoundIdx = (replayRoundIdx + (delta > 0 ? 1 : -1) + total) % total;
    const targetSteps = (replayMatch.rounds[nextRoundIdx] && replayMatch.rounds[nextRoundIdx].steps) || [];
    const targetStep = delta < 0 ? Math.max(0, targetSteps.length - 1) : 0;
    selectReplayRound(nextRoundIdx, targetStep);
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
    lastReplayRenderedStep = -1;
    // 默认以当前登录玩家自己的座位作为回放视角（兼容旧牌谱按昵称匹配，找不到时回退 0 号位）
    replayViewSeat = (() => {
      const cids = Array.isArray(replayRecord?.clientIds) ? replayRecord.clientIds
        : (Array.isArray(match.clientIds) ? match.clientIds : null);
      if (cids && onlineClientId) {
        const idx = cids.indexOf(onlineClientId);
        if (idx >= 0 && idx < 4) return idx;
      }
      const parts = Array.isArray(replayRecord?.participants) ? replayRecord.participants
        : (Array.isArray(match.participants) ? match.participants : null);
      if (parts) {
        const idx = parts.findIndex(p => p && (
          (currentAuthUser?.id && p.accountId === currentAuthUser.id) ||
          (onlineClientId && p.clientId === onlineClientId)
        ));
        if (idx >= 0 && idx < 4) return idx;
      }
      const names = Array.isArray(replayRecord?.names) ? replayRecord.names
        : (Array.isArray(match.names) ? match.names : []);
      const myName = (currentAuthUser?.nickname || profile?.nickname || '').trim();
      if (myName) {
        const idx = names.findIndex(n => String(n || '').trim() === myName);
        if (idx >= 0 && idx < 4) return idx;
      }
      return 0;
    })();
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
  if (el.btnRepPrevRound) el.btnRepPrevRound.addEventListener('click', () => {
    if (!replayMatch || !Array.isArray(replayMatch.rounds) || replayMatch.rounds.length <= 1) return;
    const total = replayMatch.rounds.length;
    selectReplayRound((replayRoundIdx - 1 + total) % total);
  });
  if (el.btnRepNextRound) el.btnRepNextRound.addEventListener('click', () => {
    if (!replayMatch || !Array.isArray(replayMatch.rounds) || replayMatch.rounds.length <= 1) return;
    const total = replayMatch.rounds.length;
    selectReplayRound((replayRoundIdx + 1) % total);
  });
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

  /* ------------------------ 账号登录 / 注册与云端同步 ------------------------ */

  const authEl = {
    modal: document.getElementById('authModal'),
    tabLogin: document.getElementById('tabAuthLogin'),
    tabRegister: document.getElementById('tabAuthRegister'),
    loginPane: document.getElementById('authLoginPane'),
    registerPane: document.getElementById('authRegisterPane'),
    username: document.getElementById('authUsernameInput'),
    password: document.getElementById('authPasswordInput'),
    autoLogin: document.getElementById('authAutoLogin'),
    submit: document.getElementById('btnAuthSubmit'),
    error: document.getElementById('authErrorMsg'),
    regNick: document.getElementById('authRegNickInput'),
    regPassword: document.getElementById('authRegPasswordInput'),
    regAutoLogin: document.getElementById('authRegAutoLogin'),
    regSubmit: document.getElementById('btnAuthRegisterSubmit'),
    regError: document.getElementById('authRegErrorMsg'),
    regAvatarPreviewBtn: document.getElementById('authAvatarPreviewBtn'),
    regAvatarPreviewImg: document.getElementById('authAvatarPreviewImg'),
    regAvatarGrid: document.getElementById('authAvatarPresetGrid'),
    regUploadBtn: document.getElementById('btnAuthUploadAvatar'),
    regAvatarInput: document.getElementById('authAvatarFileInput'),
    profileStrip: document.getElementById('profileAccountStrip'),
    profileAccName: document.getElementById('profileAccountName'),
    profileLogout: document.getElementById('btnProfileLogout')
  };

  let authRegAvatar = './img/avatars/av1.svg';

  function renderAuthPresetAvatars() {
    if (!authEl.regAvatarGrid) return;
    authEl.regAvatarGrid.innerHTML = '';
    for (const {src, image, label} of PRESET_AVATARS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'auth-avatar-preset' + (authRegAvatar === src ? ' active' : '');
      const img = document.createElement('img');
      img.src = image;
      img.alt = label;
      btn.title = label;
      btn.appendChild(img);
      btn.addEventListener('click', () => {
        authRegAvatar = src;
        if (authEl.regAvatarPreviewImg) authEl.regAvatarPreviewImg.src = image;
        authEl.regAvatarGrid.querySelectorAll('.auth-avatar-preset').forEach(n => n.classList.remove('active'));
        btn.classList.add('active');
      });
      authEl.regAvatarGrid.appendChild(btn);
    }
  }

  function handleAuthAvatarUpload(file) {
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
        ctx.drawImage(img, (img.width - minSide) / 2, (img.height - minSide) / 2, minSide, minSide, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        authRegAvatar = dataUrl;
        if (authEl.regAvatarPreviewImg) authEl.regAvatarPreviewImg.src = dataUrl;
        if (authEl.regAvatarGrid) {
          authEl.regAvatarGrid.querySelectorAll('.auth-avatar-preset').forEach(n => n.classList.remove('active'));
        }
      };
      img.onerror = () => showToast('图片读取失败');
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function authHeaders() {
    const h = { 'Content-Type': 'application/json' };
    if (authToken) h.Authorization = `Bearer ${authToken}`;
    return h;
  }

  function showAuthMsg(elNode, msg) {
    if (!elNode) return;
    if (!msg) {
      elNode.classList.add('hidden');
      elNode.textContent = '';
    } else {
      elNode.textContent = msg;
      elNode.classList.remove('hidden');
    }
  }

  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';
    if (authEl.tabLogin) authEl.tabLogin.classList.toggle('active', authMode === 'login');
    if (authEl.tabRegister) authEl.tabRegister.classList.toggle('active', authMode === 'register');
    if (authEl.loginPane) authEl.loginPane.classList.toggle('hidden', authMode !== 'login');
    if (authEl.registerPane) authEl.registerPane.classList.toggle('hidden', authMode !== 'register');
    showAuthMsg(authEl.error, '');
    showAuthMsg(authEl.regError, '');
  }

  function openAuthModal(mode = 'login') {
    setAuthMode(mode);
    if (authEl.modal) authEl.modal.classList.remove('hidden');
  }

  function closeAuthModal() {
    if (authEl.modal) authEl.modal.classList.add('hidden');
  }

  function syncAccountUI() {
    const loggedIn = !!(authToken && currentAuthUser);
    if (authEl.profileStrip) authEl.profileStrip.classList.toggle('hidden', !loggedIn);
    if (loggedIn && authEl.profileAccName) {
      authEl.profileAccName.textContent = `@${currentAuthUser.username}`;
    }
  }

  function persistAuthToken(token, autoLogin) {
    authToken = token || '';
    authAutoLoginPref = !!autoLogin;
    try {
      localStorage.removeItem(AUTH_TOKEN_KEY);
      sessionStorage.removeItem(AUTH_TOKEN_KEY);
      if (authToken) {
        if (autoLogin) localStorage.setItem(AUTH_TOKEN_KEY, authToken);
        else sessionStorage.setItem(AUTH_TOKEN_KEY, authToken);
      }
    } catch (_) {}
  }

  function applyAuthUser(user, token, autoLogin = authAutoLoginPref) {
    currentAuthUser = user || null;
    if (token !== undefined) persistAuthToken(token, autoLogin);
    onlineClientId = currentAuthUser && currentAuthUser.userId ? currentAuthUser.userId : guestClientId;
    if (currentAuthUser) {
      if (currentAuthUser.name) profile.nickname = currentAuthUser.name;
      if (currentAuthUser.avatar) profile.avatar = currentAuthUser.avatar;
      saveProfileToStorage();
      applyProfileToUI();
      if (el.profileNickInput) el.profileNickInput.value = profile.nickname;
      if (el.profilePreviewImg) el.profilePreviewImg.src = resolveAvatarUrl(profile.avatar);
      closeAuthModal();
    }
    syncAccountUI();
  }

  async function syncCloudProfile() {
    if (!authToken || !currentAuthUser) return;
    try {
      const resp = await fetch(apiUrl('/api/auth/profile'), {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ name: profile.nickname, avatar: profile.avatar })
      });
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && data.user) {
        currentAuthUser = data.user;
        if (data.user.avatar) {
          profile.avatar = data.user.avatar;
          saveProfileToStorage();
          applyProfileToUI();
        }
      }
    } catch (_) {}
  }

  async function syncCloudReplayUpload(matchObj) {
    if (!authToken || !currentAuthUser || !matchObj) return;
    try {
      await fetch(apiUrl('/api/user/replays'), {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ match: matchObj })
      });
    } catch (_) {}
  }

  async function syncCloudReplaysMerge() {
    if (!authToken || !currentAuthUser) return;
    try {
      const resp = await fetch(apiUrl('/api/user/replays'), {
        headers: authHeaders(),
        cache: 'no-store'
      });
      if (!resp.ok) return;
      const data = await resp.json();
      const remoteList = Array.isArray(data && data.replays) ? data.replays : [];
      if (!remoteList.length) return;
      await replayHydrated;
      const localList = loadMatchesFromStorage();
      const byId = new Map();
      for (const m of localList) if (m && m.id) byId.set(m.id, m);
      let added = 0;
      for (const rm of remoteList) {
        if (rm && rm.id && Array.isArray(rm.rounds) && rm.rounds.length) {
          const local = byId.get(rm.id);
          const rounds = mergeRounds(rm.rounds, local?.rounds || []);
          if (local && rounds.length === local.rounds.length) continue;
          byId.set(rm.id, {...rm, rounds});
          added++;
        }
      }
      if (added > 0) {
        const merged = Array.from(byId.values()).sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
        saveMatchesToStorage(merged);
      }
    } catch (_) {}
  }

  async function submitLoginForm() {
    if (!authEl.username || !authEl.password || !authEl.submit) return;
    const username = authEl.username.value.trim();
    const password = authEl.password.value;
    const autoLogin = !!(authEl.autoLogin ? authEl.autoLogin.checked : true);
    if (!username || !password) {
      showAuthMsg(authEl.error, '请输入账号名和密码');
      return;
    }
    showAuthMsg(authEl.error, '');
    authEl.submit.disabled = true;
    try {
      const resp = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, guestClientId })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.token || !data.user) {
        showAuthMsg(authEl.error, data.error || '账号名或密码错误');
        return;
      }
      authEl.password.value = '';
      applyAuthUser(data.user, data.token, autoLogin);
      showToast(`欢迎回来，${data.user.name}`);
      syncCloudReplaysMerge();
      for (const m of loadMatchesFromStorage().slice(0, 3)) syncCloudReplayUpload(m);
    } catch (_) {
      showAuthMsg(authEl.error, '网络异常，请检查服务器连接');
    } finally {
      authEl.submit.disabled = false;
    }
  }

  async function submitRegisterForm() {
    if (!authEl.regNick || !authEl.regPassword || !authEl.regSubmit) return;
    const nick = authEl.regNick.value.trim();
    const password = authEl.regPassword.value;
    const autoLogin = !!(authEl.regAutoLogin ? authEl.regAutoLogin.checked : true);
    if (!nick || nick.length < 2) {
      showAuthMsg(authEl.regError, '昵称至少 2 位字符');
      return;
    }
    if (!password || password.length < 6) {
      showAuthMsg(authEl.regError, '密码至少 6 位字符');
      return;
    }
    showAuthMsg(authEl.regError, '');
    authEl.regSubmit.disabled = true;
    try {
      const resp = await fetch(apiUrl('/api/auth/register'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: nick,
          password,
          name: nick,
          avatar: authRegAvatar,
          guestClientId
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.token || !data.user) {
        showAuthMsg(authEl.regError, data.error || '注册失败，请更换昵称重试');
        return;
      }
      authEl.regPassword.value = '';
      applyAuthUser(data.user, data.token, autoLogin);
      showToast(`注册成功，欢迎 ${data.user.name}`);
      for (const m of loadMatchesFromStorage().slice(0, 3)) syncCloudReplayUpload(m);
    } catch (_) {
      showAuthMsg(authEl.regError, '网络异常，请检查服务器连接');
    } finally {
      authEl.regSubmit.disabled = false;
    }
  }

  async function restoreAuthSession() {
    if (!authToken) {
      syncAccountUI();
      openAuthModal('login');
      return;
    }
    try {
      const resp = await fetch(apiUrl('/api/auth/me'), {
        headers: authHeaders(),
        cache: 'no-store'
      });
      if (!resp.ok) {
        if (resp.status === 401) {
          applyAuthUser(null, '', false);
          openAuthModal('login');
        }
        return;
      }
      const data = await resp.json();
      if (data && data.user) {
        applyAuthUser(data.user, authToken, authAutoLoginPref);
        syncCloudReplaysMerge();
      } else {
        openAuthModal('login');
      }
    } catch (_) {
      syncAccountUI();
    }
  }

  renderAuthPresetAvatars();
  if (authEl.tabLogin) authEl.tabLogin.addEventListener('click', () => setAuthMode('login'));
  if (authEl.tabRegister) authEl.tabRegister.addEventListener('click', () => setAuthMode('register'));
  if (authEl.submit) authEl.submit.addEventListener('click', submitLoginForm);
  if (authEl.regSubmit) authEl.regSubmit.addEventListener('click', submitRegisterForm);
  if (authEl.password) authEl.password.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submitLoginForm(); } });
  if (authEl.regPassword) authEl.regPassword.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submitRegisterForm(); } });
  if (authEl.regAvatarPreviewBtn && authEl.regAvatarInput) authEl.regAvatarPreviewBtn.addEventListener('click', () => authEl.regAvatarInput.click());
  if (authEl.regUploadBtn && authEl.regAvatarInput) authEl.regUploadBtn.addEventListener('click', () => authEl.regAvatarInput.click());
  if (authEl.regAvatarInput) {
    authEl.regAvatarInput.addEventListener('change', e => {
      if (e.target.files && e.target.files[0]) handleAuthAvatarUpload(e.target.files[0]);
      e.target.value = '';
    });
  }
  if (authEl.profileLogout) {
    authEl.profileLogout.addEventListener('click', () => {
      if (el.profileModal) el.profileModal.classList.add('hidden');
      applyAuthUser(null, '', false);
      showToast('已退出登录');
      openAuthModal('login');
    });
  }

  /* ------------------------ 局内精简设置同步 ------------------------ */
  const ingameSetEl = {
    discardGroup: document.getElementById('ingameDiscardModeGroup'),
    bgmRange: document.getElementById('ingameBgmVolRange'),
    bgmVal: document.getElementById('ingameBgmVolVal'),
    sfxRange: document.getElementById('ingameSfxVolRange'),
    sfxVal: document.getElementById('ingameSfxVolVal'),
    bgmToggle: document.getElementById('ingameBgmToggle'),
    sfxToggle: document.getElementById('ingameSfxToggle'),
    ttsToggle: document.getElementById('ingameTtsToggle'),
    voiceToggle: document.getElementById('ingameVoiceToggle')
  };

  function syncInGameSettingsUI() {
    if (ingameSetEl.discardGroup) {
      ingameSetEl.discardGroup.querySelectorAll('.mat-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === profile.discardMode);
      });
    }
    const bv = Math.min(100, Math.max(0, Math.round(Number(profile.bgmVolume ?? 70))));
    const sv = Math.min(100, Math.max(0, Math.round(Number(profile.sfxVolume ?? 85))));
    if (ingameSetEl.bgmRange) { ingameSetEl.bgmRange.value = String(bv); paintVolume(ingameSetEl.bgmRange); }
    if (ingameSetEl.bgmVal) ingameSetEl.bgmVal.textContent = `${bv}%`;
    if (ingameSetEl.sfxRange) { ingameSetEl.sfxRange.value = String(sv); paintVolume(ingameSetEl.sfxRange); }
    if (ingameSetEl.sfxVal) ingameSetEl.sfxVal.textContent = `${sv}%`;
    if (ingameSetEl.bgmToggle) ingameSetEl.bgmToggle.checked = !!profile.bgmEnabled;
    if (ingameSetEl.sfxToggle) ingameSetEl.sfxToggle.checked = !!profile.sfxEnabled;
    if (ingameSetEl.ttsToggle) ingameSetEl.ttsToggle.checked = !!profile.ttsEnabled;
    if (ingameSetEl.voiceToggle) ingameSetEl.voiceToggle.checked = profile.voicePlaybackEnabled !== false;
  }

  if (ingameSetEl.discardGroup) {
    ingameSetEl.discardGroup.querySelectorAll('.mat-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        profile.discardMode = btn.dataset.mode === 'double' ? 'double' : 'single';
        saveProfileToStorage();
        syncInGameSettingsUI();
      });
    });
  }
  if (ingameSetEl.bgmRange) {
    ingameSetEl.bgmRange.addEventListener('input', () => {
      const v = Math.min(100, Math.max(0, Math.round(Number(ingameSetEl.bgmRange.value) || 0)));
      profile.bgmVolume = v;
      if (ingameSetEl.bgmVal) ingameSetEl.bgmVal.textContent = `${v}%`;
      if (AudioAPI && typeof AudioAPI.setBgmVolume === 'function') AudioAPI.setBgmVolume(v / 100);
      saveProfileToStorage();
    });
  }
  if (ingameSetEl.sfxRange) {
    ingameSetEl.sfxRange.addEventListener('input', () => {
      const v = Math.min(100, Math.max(0, Math.round(Number(ingameSetEl.sfxRange.value) || 0)));
      profile.sfxVolume = v;
      if (ingameSetEl.sfxVal) ingameSetEl.sfxVal.textContent = `${v}%`;
      if (AudioAPI && typeof AudioAPI.setSfxVolume === 'function') AudioAPI.setSfxVolume(v / 100);
      playSfxPreview();
      saveProfileToStorage();
    });
  }
  if (ingameSetEl.bgmToggle) {
    ingameSetEl.bgmToggle.addEventListener('change', () => {
      profile.bgmEnabled = !!ingameSetEl.bgmToggle.checked;
      saveProfileToStorage();
      applyProfileToUI();
    });
  }
  if (ingameSetEl.sfxToggle) {
    ingameSetEl.sfxToggle.addEventListener('change', () => {
      profile.sfxEnabled = !!ingameSetEl.sfxToggle.checked;
      saveProfileToStorage();
      applyProfileToUI();
    });
  }
  if (ingameSetEl.ttsToggle) {
    ingameSetEl.ttsToggle.addEventListener('change', () => {
      profile.ttsEnabled = !!ingameSetEl.ttsToggle.checked;
      saveProfileToStorage();
    });
  }
  if (ingameSetEl.voiceToggle) {
    ingameSetEl.voiceToggle.addEventListener('change', () => {
      profile.voicePlaybackEnabled = !!ingameSetEl.voiceToggle.checked;
      if (el.profileVoiceToggle) el.profileVoiceToggle.checked = profile.voicePlaybackEnabled;
      saveProfileToStorage();
      syncVoiceButtons();
      if (typeof syncAllRemoteAudio === 'function') syncAllRemoteAudio('toggle');
    });
  }

  /* ------------------------ 精简版规则 SVG 牌例 ------------------------ */
  let rulesExamplesRendered = false;
  function renderRulesExamples() {
    const grid = document.getElementById('rulesHandsGrid');
    if (!grid || rulesExamplesRendered) return;
    rulesExamplesRendered = true;
    const RULES_EXAMPLES = [
      {
        name: '平胡', pts: '2 分',
        desc: '4 组顺子/刻子 + 1 对将',
        hand: ['Man1','Man2','Man3','Pin4','Pin5','Pin6','Sou7','Sou8','Sou9','Ton','Ton','Ton','Nan','Nan']
      },
      {
        name: '十三烂', pts: '3 分',
        desc: '门清无碰杠，字牌不重，同花色至少隔 2 张（如 1-4-7）',
        hand: ['Man1','Man4','Man7','Pin2','Pin5','Pin8','Sou3','Sou6','Sou9','Ton','Nan','Shaa','Pei','Chun']
      },
      {
        name: '清一色（假胡）', pts: '4 分',
        desc: '全为同一花色即可（允许碰杠，不要求顺刻成型）',
        hand: ['Man1','Man1','Man2','Man3','Man3','Man3','Man4','Man6','Man7','Man7','Man7','Man8','Man9','Man9']
      },
      {
        name: '七星十三烂', pts: '5 分',
        desc: '十三烂且凑齐全部 7 张字牌',
        hand: ['Man1','Man4','Man7','Pin2','Pin6','Sou3','Sou9','Ton','Nan','Shaa','Pei','Haku','Hatsu','Chun']
      },
      {
        name: '对对（碰碰胡）', pts: '5 分',
        desc: '4 组刻子/杠 + 1 对将',
        hand: ['Man1','Man1','Man1','Pin3','Pin3','Pin3','Sou5','Sou5','Sou5','Hatsu','Hatsu','Hatsu','Ton','Ton']
      },
      {
        name: '七对', pts: '6 分',
        desc: '门清无碰杠，7 个对子',
        hand: ['Man1','Man1','Man3','Man3','Pin5','Pin5','Pin8','Pin8','Sou2','Sou2','Sou6','Sou6','Chun','Chun']
      },
      {
        name: '清一色真胡', pts: '7 分',
        desc: '同一花色 + 4 组顺子/刻子 + 1 对将',
        hand: ['Man1','Man2','Man3','Man2','Man2','Man2','Man4','Man5','Man6','Man7','Man8','Man9','Man5','Man5']
      },
      {
        name: '清一色大碰碰', pts: '9 分',
        desc: '同一花色 + 4 组刻子/杠 + 1 对将',
        hand: ['Man1','Man1','Man1','Man3','Man3','Man3','Man5','Man5','Man5','Man7','Man7','Man7','Man9','Man9']
      },
      {
        name: '豪七', pts: '10 分',
        desc: '门清七对，且含至少 1 组 4 张相同牌',
        hand: ['Man1','Man1','Man1','Man1','Pin3','Pin3','Pin5','Pin5','Sou7','Sou7','Sou9','Sou9','Pei','Pei']
      },
      {
        name: '清一色·七对', pts: '10 分',
        desc: '清一色（4）+ 七对（6），门清全为同一花色 7 个对子',
        hand: ['Man1','Man1','Man2','Man2','Man4','Man4','Man5','Man5','Man7','Man7','Man8','Man8','Man9','Man9']
      },
      {
        name: '字一色', pts: '11 分',
        desc: '全是字牌即可（可假胡，允许碰杠）',
        hand: ['Ton','Ton','Ton','Nan','Nan','Nan','Shaa','Shaa','Shaa','Pei','Haku','Hatsu','Hatsu','Chun']
      },
      {
        name: '清一色·豪七', pts: '14 分',
        desc: '清一色（4）+ 豪七（10），同花色七对且含 4 张相同牌',
        hand: ['Man1','Man1','Man1','Man1','Man3','Man3','Man5','Man5','Man7','Man7','Man8','Man8','Man9','Man9']
      },
      {
        name: '字一色·对对', pts: '16 分',
        desc: '字一色（11）+ 对对（5），全字牌 4 组刻子/杠 + 1 对将',
        hand: ['Ton','Ton','Ton','Nan','Nan','Nan','Shaa','Shaa','Shaa','Hatsu','Hatsu','Hatsu','Chun','Chun']
      },
      {
        name: '字一色·七对', pts: '17 分',
        desc: '字一色（11）+ 七对（6），门清全字牌 7 个对子',
        hand: ['Ton','Ton','Nan','Nan','Shaa','Shaa','Pei','Pei','Haku','Haku','Hatsu','Hatsu','Chun','Chun']
      },
      {
        name: '字一色·豪七', pts: '21 分',
        desc: '字一色（11）+ 豪七（10），门清全字牌七对且含 4 张相同牌',
        hand: ['Ton','Ton','Ton','Ton','Nan','Nan','Shaa','Shaa','Pei','Pei','Haku','Haku','Chun','Chun']
      },
      {
        name: '天胡', pts: '每家 10',
        desc: '庄家限定 · 配牌时 14 张牌直接和牌（只算天胡，共 +30 分）',
        hand: ['Man1','Man2','Man3','Pin4','Pin4','Pin4','Sou7','Sou8','Sou9','Ton','Ton','Ton','Nan','Nan']
      },
      {
        name: '地和', pts: '庄10 闲5',
        desc: '闲家限定 · 胡庄家打出的第 1 张牌（只算地和，共 +20 分）',
        hand: ['Man1','Man2','Man3','Pin4','Pin4','Pin4','Sou7','Sou8','Sou9','Ton','Ton','Ton','Nan','Nan'],
        lastGap: true
      },
      {
        name: '杠上开花', pts: '×2 − 1',
        desc: '暗杠/直杠/补杠后岭上摸牌自摸，原分值 ×2 − 1（例：平胡 3、十三烂 5、七对 11）；无杠上炮',
        scene: '杠后岭上自摸 · 仅加倍一次'
      },
      {
        name: '抢杠胡', pts: '×2 − 1',
        desc: '他家补杠时荣和该张牌，原分值 ×2 − 1（例：平胡 3、对对 9、清一色真胡 13）；被抢杠者不收补杠分',
        scene: '补杠瞬间荣和 · 截胡补杠分'
      }
    ];
    const mkTile = code => {
      const s = document.createElement('span');
      s.className = 'rule-mini-tile';
      const img = document.createElement('img');
      img.src = `./img/tiles/${code}.svg`;
      img.alt = '';
      img.loading = 'lazy';
      s.appendChild(img);
      return s;
    };
    grid.innerHTML = '';
    for (const item of RULES_EXAMPLES) {
      const card = document.createElement('div');
      card.className = 'rule-hand-card';
      const head = document.createElement('div');
      head.className = 'rule-hand-head';
      const nm = document.createElement('span');
      nm.className = 'rule-hand-name';
      nm.textContent = item.name;
      const pts = document.createElement('span');
      pts.className = 'rule-hand-pts';
      pts.textContent = item.pts;
      head.append(nm, pts);
      const desc = document.createElement('div');
      desc.className = 'rule-hand-desc';
      desc.textContent = item.desc;
      card.append(head, desc);

      const row = document.createElement('div');
      row.className = 'rule-hand-tiles';
      if (item.scene) {
        const badge = document.createElement('span');
        badge.className = 'rule-scene-badge';
        badge.textContent = item.scene;
        row.appendChild(badge);
      } else {
        if (item.melds) {
          for (const g of item.melds) {
            for (const c of g) row.appendChild(mkTile(c));
          }
        }
        item.hand.forEach((c, i) => {
          const t = mkTile(c);
          if (item.lastGap && i === item.hand.length - 1) t.classList.add('is-win-gap');
          row.appendChild(t);
        });
      }
      card.appendChild(row);
      grid.appendChild(card);
    }
  }

  /* ------------------------ 个人中心 Tab / 密码 / 桌布重置 / 个人战绩 ------------------------ */
  const profileTabButtons = Array.from(document.querySelectorAll('.profile-tab[data-profile-tab]'));
  const profileTabPanes = {
    account: document.getElementById('profileTabAccount'),
    mat: document.getElementById('profileTabMat'),
    audio: document.getElementById('profileTabAudio'),
    stats: document.getElementById('profileTabStats')
  };
  const editProfile = document.getElementById('profileEdit');
  const editPassword = document.getElementById('profilePassword');
  function updateProfileSummary() {
    document.getElementById('profileSummaryAvatar').src = el.profilePreviewImg.src;
    document.getElementById('profileSummaryName').textContent = el.profileNickInput.value.trim() || '雀士';
  }
  function toggleProfileSection(button, open) {
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    button.setAttribute('aria-expanded', String(open));
    panel.classList.toggle('hidden', !open);
    if (button === editProfile) {
      button.textContent = open ? '收起' : '编辑资料';
      updateProfileSummary();
    } else if (!open) {
      panel.querySelectorAll('input').forEach(input => { input.value = ''; });
      showPwdMsg('');
    }
  }
  function resetProfileSections() {
    toggleProfileSection(editProfile, false);
    toggleProfileSection(editPassword, false);
  }
  for (const button of [editProfile, editPassword]) {
    button.addEventListener('click', () => {
      const open = button.getAttribute('aria-expanded') !== 'true';
      toggleProfileSection(button === editProfile ? editPassword : editProfile, false);
      toggleProfileSection(button, open);
      if (open) document.getElementById(button.getAttribute('aria-controls')).scrollIntoView({block:'nearest'});
    });
  }
  el.profileNickInput.addEventListener('input', updateProfileSummary);
  el.profilePreviewImg.addEventListener('load', () => {
    document.getElementById('profileSummaryAvatar').src = el.profilePreviewImg.src;
  });
  function setProfileTab(tabName) {
    const active = profileTabPanes[tabName] ? tabName : 'account';
    for (const btn of profileTabButtons) {
      const on = btn.dataset.profileTab === active;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    for (const [k, pane] of Object.entries(profileTabPanes)) {
      if (pane) pane.classList.toggle('hidden', k !== active);
    }
    el.btnSaveProfile.textContent = active === 'account' ? '完成' : '保存设置';
    profileTabPanes[active].parentElement.scrollTop = 0;
    if (active === 'stats') loadProfileStats();
  }
  for (const btn of profileTabButtons) {
    btn.addEventListener('click', () => setProfileTab(btn.dataset.profileTab));
  }

  const btnResetMatDefault = document.getElementById('btnResetMatDefault');
  if (btnResetMatDefault) {
    btnResetMatDefault.addEventListener('click', () => {
      draftProfile.matStyle = 'indigo';
      draftProfile.matFit = 'cover';
      draftProfile.matPos = 'center';
      draftProfile.matDim = 18;
      draftProfile.matBlur = 0;
      draftCustomMat = null;
      syncMatSwatches();
      showToast('已恢复默认桌布，点击保存设置生效');
    });
  }

  const pwdEl = {
    oldInput: document.getElementById('oldPasswordInput'),
    newInput: document.getElementById('newPasswordInput'),
    confirmInput: document.getElementById('confirmPasswordInput'),
    err: document.getElementById('pwdErrorMsg'),
    btn: document.getElementById('btnChangePassword')
  };
  function showPwdMsg(text) {
    if (!pwdEl.err) return;
    pwdEl.err.textContent = text || '';
    pwdEl.err.classList.toggle('hidden', !text);
  }
  if (pwdEl.btn) {
    pwdEl.btn.addEventListener('click', async () => {
      if (!authToken) {
        showPwdMsg('请先登录账号');
        return;
      }
      const oldPassword = pwdEl.oldInput ? pwdEl.oldInput.value : '';
      const newPassword = pwdEl.newInput ? pwdEl.newInput.value : '';
      const confirmPassword = pwdEl.confirmInput ? pwdEl.confirmInput.value : '';
      if (!oldPassword || !newPassword) {
        showPwdMsg('请输入原密码和新密码');
        return;
      }
      if (newPassword.length < 6) {
        showPwdMsg('新密码至少 6 位字符');
        return;
      }
      if (newPassword !== confirmPassword) {
        showPwdMsg('两次输入的新密码不一致');
        return;
      }
      showPwdMsg('');
      pwdEl.btn.disabled = true;
      try {
        const resp = await fetch(apiUrl('/api/auth/password'), {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ oldPassword, newPassword })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          showPwdMsg(data.error || '修改密码失败');
          return;
        }
        if (data.token) persistAuthToken(data.token, authAutoLoginPref);
        if (pwdEl.oldInput) pwdEl.oldInput.value = '';
        if (pwdEl.newInput) pwdEl.newInput.value = '';
        if (pwdEl.confirmInput) pwdEl.confirmInput.value = '';
        showToast('密码已修改');
      } catch (_) {
        showPwdMsg('网络异常，请稍后重试');
      } finally {
        pwdEl.btn.disabled = false;
      }
    });
  }

  async function loadProfileStats() {
    const grid = document.getElementById('profileStatsGrid');
    if (!grid) return;
    if (!authToken) {
      grid.innerHTML = '<div class="lb-empty">登录后可查看个人战绩统计。</div>';
      return;
    }
    grid.innerHTML = '<div class="lb-empty">正在加载战绩…</div>';
    try {
      const resp = await fetch(apiUrl('/api/user/stats'), { headers: authHeaders(), cache: 'no-store' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      const s = (data && data.stats) || {};
      const fmtPct = v => `${(Number(v || 0) * 100).toFixed(1)}%`;
      const scoreClass = s.totalScore > 0 ? 'is-pos' : (s.totalScore < 0 ? 'is-neg' : '');
      const bestClass = s.bestRoundDelta > 0 ? 'is-pos' : (s.bestRoundDelta < 0 ? 'is-neg' : '');
      const tiles = [
        { label: '联机场次', val: `${s.totalMatches || 0} 场`, cls: '' },
        { label: '场次胜率', val: fmtPct(s.winRate), cls: '' },
        { label: '累计积分', val: `${s.totalScore > 0 ? '+' : ''}${s.totalScore || 0}`, cls: scoreClass },
        { label: '统计小局', val: `${s.totalRounds || 0} 局`, cls: '' },
        { label: '胡牌率', val: fmtPct(s.winRoundRate), cls: '' },
        { label: '自摸率', val: fmtPct(s.tsumoRate), cls: '' },
        { label: '单局最高', val: `${s.bestRoundDelta > 0 ? '+' : ''}${s.bestRoundDelta || 0}`, cls: bestClass },
        { label: '胜场 / 总场', val: `${s.winMatches || 0}/${s.totalMatches || 0}`, cls: '' },
        { label: '点炮小局', val: `${s.dealInRounds || 0} 局`, cls: '' }
      ];
      grid.innerHTML = '';
      for (const t of tiles) {
        const box = document.createElement('div');
        box.className = 'stat-tile';
        const valEl = document.createElement('div');
        valEl.className = 'stat-tile-val' + (t.cls ? ' ' + t.cls : '');
        valEl.textContent = t.val;
        const lblEl = document.createElement('div');
        lblEl.className = 'stat-tile-label';
        lblEl.textContent = t.label;
        box.append(valEl, lblEl);
        grid.appendChild(box);
      }
      const yakuBox = document.createElement('div');
      yakuBox.className = 'stat-yaku-card';
      const yTitle = document.createElement('strong');
      yTitle.textContent = '常胡牌型：';
      yakuBox.appendChild(yTitle);
      if (Array.isArray(s.topYakus) && s.topYakus.length) {
        for (const y of s.topYakus) {
          const pill = document.createElement('span');
          pill.className = 'stat-yaku-pill';
          pill.textContent = `${y.name} ×${y.count}`;
          yakuBox.appendChild(pill);
        }
      } else {
        const none = document.createElement('span');
        none.textContent = '暂无胡牌记录';
        yakuBox.appendChild(none);
      }
      grid.appendChild(yakuBox);
      const note = document.createElement('div');
      note.className = 'stat-note';
      note.textContent = '仅统计四名真人联机对局，不含电脑补位。';
      grid.appendChild(note);
    } catch (_) {
      grid.innerHTML = '<div class="lb-empty">暂无法获取战绩，请稍后重试。</div>';
    }
  }

  /* ------------------------ 局内左上角退出按钮（人机二次确认）& 全员同意返回房间投票 ------------------------ */
  const tableExitBtn = document.getElementById('btnTableExit');
  const exitConfirmEl = {
    modal: document.getElementById('exitConfirmModal'),
    cancel: document.getElementById('btnCancelExitConfirm'),
    confirm: document.getElementById('btnConfirmExitLocal')
  };
  function performLocalExit() {
    clearTimeout(localAiTimer);
    clearTimeout(roundModalDelayTimer);
    clearTimeout(splashTimer);
    stopTurnClock();
    closeChatPanel();
    closePropMenu();
    el.roundModal.classList.add('hidden');
    el.callSplash.classList.add('hidden');
    el.matchSummaryModal.classList.add('hidden');
    if (exitConfirmEl.modal) exitConfirmEl.modal.classList.add('hidden');
    resetTableAnimState();
    resetAssistState();
    localGame = null;
    latestTableState = null;
    latestRawState = null;
    setActiveView('hall');
    showToast('已退出人机对局');
  }
  if (exitConfirmEl.cancel) exitConfirmEl.cancel.addEventListener('click', () => exitConfirmEl.modal.classList.add('hidden'));
  if (exitConfirmEl.confirm) exitConfirmEl.confirm.addEventListener('click', performLocalExit);
  if (exitConfirmEl.modal) {
    exitConfirmEl.modal.addEventListener('click', e => {
      if (e.target === exitConfirmEl.modal) exitConfirmEl.modal.classList.add('hidden');
    });
  }

  const btnResumeControl = document.getElementById('btnResumeControl');
  if (btnResumeControl) {
    btnResumeControl.addEventListener('click', () => {
      if (appMode === 'online' && onlineRoomId) {
        sendAction({ type: 'auto', enabled: false });
      }
    });
  }

  /* ------------------------ 桌面端键盘快捷键 ------------------------ */
  document.addEventListener('keydown', e => {
    const tag = e.target && e.target.tagName;
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (e.key === 'Escape') {
      if (exitConfirmEl.modal && !exitConfirmEl.modal.classList.contains('hidden')) {
        exitConfirmEl.modal.classList.add('hidden');
        return;
      }
      if (el.rulesModal && !el.rulesModal.classList.contains('hidden')) {
        el.rulesModal.classList.add('hidden');
        return;
      }
      if (el.profileModal && !el.profileModal.classList.contains('hidden')) {
        closeProfileModalCancel();
        return;
      }
      if (el.joinModal && !el.joinModal.classList.contains('hidden')) {
        el.joinModal.classList.add('hidden');
        return;
      }
      if (el.wallOverlay && !el.wallOverlay.classList.contains('hidden')) {
        el.wallOverlay.classList.add('hidden');
        return;
      }
      if (typeof isChatPanelOpen === 'function' && isChatPanelOpen()) {
        closeChatPanel();
        return;
      }
      return;
    }
    if (inInput) return;
    if (inReplayMode && el.wallOverlay && el.wallOverlay.classList.contains('hidden')) {
      const anyModalOpen = [el.rulesModal, el.profileModal, el.joinModal, el.roundModal, el.matchSummaryModal]
        .some(m => m && !m.classList.contains('hidden'));
      if (anyModalOpen) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) jumpReplayJun(-1);
        else stepReplayUnit(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) jumpReplayJun(1);
        else stepReplayUnit(1);
      } else if (e.key === ' ') {
        e.preventDefault();
        if (replayPlaying) stopReplayPlayback();
        else startReplayPlayback();
      }
    }
  });

  const returnVoteEl = {
    modal: document.getElementById('returnVoteModal'),
    desc: document.getElementById('returnVoteDesc'),
    list: document.getElementById('returnVoteList'),
    agree: document.getElementById('btnReturnVoteAgree'),
    reject: document.getElementById('btnReturnVoteReject')
  };

  function syncReturnVoteUI(meta) {
    const rv = meta && meta.returnVote ? meta.returnVote : null;
    if (!returnVoteEl.modal) return;
    if (!rv || !meta || meta.status !== 'PLAYING') {
      returnVoteEl.modal.classList.add('hidden');
      return;
    }
    returnVoteEl.modal.classList.remove('hidden');
    if (returnVoteEl.desc) {
      returnVoteEl.desc.textContent = `${rv.initiatorName || '有玩家'} 请求结束本场并回到房间，需所有在线真人同意`;
    }
    if (returnVoteEl.list) {
      returnVoteEl.list.innerHTML = '';
      for (const s of (rv.requiredSeats || [])) {
        const seatMeta = meta.seats && meta.seats[s];
        const row = document.createElement('div');
        row.className = 'return-vote-row';
        const nm = document.createElement('span');
        nm.textContent = (seatMeta && seatMeta.name) || `玩家${s + 1}`;
        const st = document.createElement('span');
        const agreed = rv.votes && rv.votes[s] === 'agree';
        st.className = 'return-vote-status ' + (agreed ? 'is-agree' : 'is-wait');
        st.textContent = agreed ? '已同意' : '等待中';
        row.append(nm, st);
        returnVoteEl.list.appendChild(row);
      }
    }
    const myAgreed = !!(rv.votes && rv.votes[onlineSeat] === 'agree');
    if (returnVoteEl.agree) returnVoteEl.agree.disabled = myAgreed || watching;
    if (returnVoteEl.reject) returnVoteEl.reject.disabled = watching;
  }

  async function sendReturnVote(vote) {
    if (appMode !== 'online' || !onlineRoomId || !streamReady) return;
    try {
      const resp = await apiPost('/api/room/return-vote', { vote });
      if (resp && resp.returned) {
        if (returnVoteEl.modal) returnVoteEl.modal.classList.add('hidden');
      }
    } catch (err) {
      showToast((err && err.message) || '操作失败');
    }
  }

  if (tableExitBtn) {
    tableExitBtn.addEventListener('click', () => {
      if (inReplayMode) {
        exitReplayMode();
        return;
      }
      if (appMode === 'local') {
        if (exitConfirmEl.modal) exitConfirmEl.modal.classList.remove('hidden');
        else performLocalExit();
        return;
      }
      if (appMode === 'online') {
        if (watching) {
          resetRoom();
          return;
        }
        sendReturnVote('agree');
      }
    });
  }
  if (returnVoteEl.agree) returnVoteEl.agree.addEventListener('click', () => sendReturnVote('agree'));
  if (returnVoteEl.reject) returnVoteEl.reject.addEventListener('click', () => sendReturnVote('reject'));

  syncAccountUI();
  syncInGameSettingsUI();
  restoreAuthSession();

  setActiveView('hall');

  if (!hasRoomParam) {
    try {
      const savedCode = (sessionStorage.getItem(ACTIVE_ROOM_KEY) || '').replace(/\D/g, '').slice(0, 6);
      if (savedCode.length === 6) {
        joinOnlineRoom(savedCode, true, sessionStorage.getItem(ACTIVE_ROOM_KEY)?.startsWith('watch:'));
      }
    } catch (_) {}
  }
})();
