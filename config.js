'use strict';

/* =========================================================================
 * 宜黄麻将前端运行时配置（前后端分离）
 *  - 本地开发（localhost / 127.0.0.1）：自动留空 ''，直连本地同源后端
 *  - 线上托管（Firebase Hosting）：指向 Render Free 后端服务
 * ========================================================================= */
const isFirebaseHosting = typeof location !== 'undefined' && /\.(web\.app|firebaseapp\.com)$/i.test(location.hostname);

window.YIHUANG_CONFIG = {
  API_BASE_URL: isFirebaseHosting ? 'https://yihuang-mahjong-server.onrender.com' : ''
};
