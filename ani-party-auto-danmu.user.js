// ==UserScript==
// @name        動畫瘋動畫派對自動開啟節目既存彈幕
// @namespace   Violentmonkey Scripts
// @icon        https://i2.bahamut.com.tw/favicon.svg?v=1689129528
// @version     1.0.0
//
// @match       https://ani.gamer.com.tw/party.php*
// @grant       none
//
// @author      AlexisKerib
// @description 進入動畫派對房間後，自動勾選「開啟節目既存彈幕」
// ==/UserScript==

(function () {
  'use strict';

  function tryEnable(root) {
    // 切換開關為 #danmu-show；handler 綁在 onclick 上，必須用 click() 觸發
    const box = root.querySelector('#danmu-show');
    if (box && !box.checked && !box.disabled) {
      box.click();
    }
  }
  // 站方 init 會晚一步用 JS property 寫回 checked（不觸發 mutation），Observer 看不到；
  // 用短暫重試迴圈覆蓋這段 race（約 10 秒）
  let retries = 20;
  const retryTimer = setInterval(() => {
    const box = document.getElementById('danmu-show');
    if (box && box.checked) {
      clearInterval(retryTimer);
      return;
    }
    tryEnable(document);
    if (--retries <= 0) clearInterval(retryTimer);
  }, 500);

  function watch(target) {
    if (!target) return;
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          // 面板被重新渲染時，重新嘗試勾選
          if (node.matches('#danmu-show') || node.querySelector('#danmu-show')) {
            tryEnable(node.parentNode || document);
            retries = 20; // 重新渲染後再給一段重試
          }
        }
      }
    });
    mo.observe(target, { childList: true, subtree: true });
    tryEnable(document);
  }

  // body 可能尚未就緒，先等 body 出現
  if (document.body) {
    watch(document.body);
  } else {
    new MutationObserver((_, mo) => {
      if (document.body) {
        mo.disconnect();
        watch(document.body);
      }
    }).observe(document.documentElement, { childList: true });
  }
})();
