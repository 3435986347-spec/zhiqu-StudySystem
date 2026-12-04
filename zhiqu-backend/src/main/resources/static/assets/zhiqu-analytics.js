/* Pinglet 0.2.2 网页适配：只记匿名 pageview。协议与启停见 deploy/ubuntu/README.md。 */
export function bootVisitorAnalytics() {
  'use strict';

  var ID_KEY = 'zq.analytics.clientId';
  var DISABLED_KEY = 'zq.analytics.disabled';
  var PUBLIC_PAGES = /^\/(?:index|dashboard|tasks|routines|statistics|shared-plans|knowledge-wiki|ai-assistant)\.html$/;

  function allowed() {
    try {
      if (location.origin !== 'https://zhiqustudy.com' || window.top !== window.self) return false;
      if (location.pathname !== '/' && !PUBLIC_PAGES.test(location.pathname)) return false;
      if (window.__ZQ_DISABLE_ANALYTICS__ || navigator.webdriver || navigator.globalPrivacyControl) return false;
      var dnt = navigator.doNotTrack || window.doNotTrack || navigator.msDoNotTrack;
      if (dnt === '1' || dnt === 'yes') return false;
      if (/bot\b|crawler|spider|headless|lighthouse|pagespeed|preview|curl|wget/i.test(navigator.userAgent || '')) return false;
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.zqNotify) return false;
      return localStorage.getItem(DISABLED_KEY) !== '1';
    } catch (e) { return false; }
  }

  function visitorId() {
    try {
      var id = localStorage.getItem(ID_KEY);
      if (/^[a-f0-9]{64}$/.test(id || '')) return id;
      if (!window.crypto || typeof window.crypto.getRandomValues !== 'function') return '';
      var bytes = new Uint8Array(32);
      window.crypto.getRandomValues(bytes);
      id = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      localStorage.setItem(ID_KEY, id);
      // 不可持久化时不发：每次刷新生成新 ID 会虚增独立访客。
      return localStorage.getItem(ID_KEY) === id ? id : '';
    } catch (e) { return ''; }
  }

  function report(id) {
    if (!id || !allowed()) return;
    try {
      // 独立于业务 request()：不带登录凭证、Cookie、Referer，不自动重试，不影响页面启动。
      window.fetch('/_pinglet/ping', {
        method: 'POST', mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer',
        cache: 'no-store', keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pkg: 'zhiqu-web', pkgVersion: '1', event: 'pageview', clientId: id,
          nodeVersion: '', platform: 'web', ci: false })
      }).catch(function () {});
    } catch (e) { /* 统计离线或被拦截不影响任何业务。 */ }
  }

  function whenVisible() {
    if (document.visibilityState !== 'visible' || document.prerendering) return;
    document.removeEventListener('visibilitychange', whenVisible);
    document.removeEventListener('prerenderingchange', whenVisible);
    if (!allowed()) return;
    try {
      // 支持 Web Locks 的浏览器首次多标签页共用一份 ID；旧浏览器仍可正常统计。
      var id = navigator.locks && typeof navigator.locks.request === 'function'
        ? navigator.locks.request('zq-visitor-id', visitorId) : Promise.resolve(visitorId());
      Promise.resolve(id).then(report).catch(function () {});
    } catch (e) { /* 不为统计阻塞或打断页面。 */ }
  }

  try {
    if (window.__zqVisitorAnalyticsStarted || !allowed()) return;
    window.__zqVisitorAnalyticsStarted = true;
    document.addEventListener('visibilitychange', whenVisible);
    document.addEventListener('prerenderingchange', whenVisible);
    whenVisible();
  } catch (e) { /* 隐私模式和不完整 WebView 都可以跳过统计。 */ }
}
