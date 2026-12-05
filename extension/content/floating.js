/* ===========================================================================
 * floating.js —— Chrome 插件内容脚本（悬浮球注入器）
 * ---------------------------------------------------------------------------
 * 自动在**每一个** http(s) 页面挂载悬浮球，页面一打开就能看到凭据数量，
 * 不需要任何点击。扩展环境下额外向后台申请 HttpOnly Cookie 并同步工具栏徽标。
 *
 * ⚠️ 内核直接跑在**隔离世界**里（不注入页面主世界），原因：
 *    隔离世界才能访问 chrome.cookies / chrome.storage 等扩展 API；
 *    页面脚本读不到悬浮球内部状态，隐私更好。
 *    与页面的交互只通过 Shadow DOM（样式与页面完全隔离）。
 * =========================================================================== */
(function () {
  'use strict';

  /* 内核已作为同目录的 floating-ball.js 由 manifest 先行加载；
     若不存在（例如被单独引用），则退化为动态注入页面主世界。 */
  function boot() {
    if (window.SessionHarvestBall && window.SessionHarvestBall.mount) {
      try {
        window.SessionHarvestBall.mount({ force: false });
      } catch (e) {
        console.warn('[SessionHarvest] 悬浮球挂载失败:', e && e.message);
      }
      return;
    }
    /* 退化路径：注入页面主世界（无扩展 API 增强） */
    try {
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL('content/floating-ball.js');
      s.onload = () => s.remove();
      s.onerror = () => s.remove();
      (document.head || document.documentElement).appendChild(s);
    } catch (e) { /* ignore */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
