'use strict';

// 仅用于满足 HTTPS 下 PWA「添加到桌面」安装条件，不拦截缓存业务资源，避免旧版本滞留。
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
  // 直走网络，不做离线缓存拦截
});
