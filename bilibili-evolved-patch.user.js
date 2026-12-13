// ==UserScript==
// @name         Bilibili Evolved · 登入錯誤吐司過濾
// @namespace    Violentmonkey Scripts
// @version      0.1.0
// @icon         https://www.google.com/s2/favicons?sz=64&domain=bilibili.com
// @description  補丁：吐司文字命中規則就按下 Bilibili-Evolved 自己的關閉鈕，消除「獲取稍後再看列表失敗: 账号未登录」「undefined: code = -101, message = 账号未登录」這類永遠不會自動消失的登入錯誤吐司（規則可自訂）。獨立腳本，不改原版。
// @match        *://*.bilibili.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @run-at       document-start
//
// @author       AlexisKerib
// ==/UserScript==

// Upstream contract this relies on (checked against Bilibili-Evolved v2.11.4,
// dist/bilibili-evolved.user.js — the strings below are in the shipped bundle):
//   src/core/toast/ToastCard.vue → `.toast-card` contains `.toast-card-close`
//     (title="关闭") whose @click is `card.close()`.
//   src/core/toast/index.ts → `Toast.error(message, title, duration)`; `close()`
//     splices the card out of the container's Vue list.
//   src/core/utils/log.ts → `logError()` calls `Toast.error(msg, '错误')` with no
//     duration, so `closeTime` stays 0 and those cards never auto-close: they are
//     the sticky ones. `bilibiliApi()` prefixed messages ("undefined: code = …")
//     and the watchlater/history login errors all arrive through this path.
//   src/core/toast/ToastCardContainer.vue → every card lives in the single
//     light-DOM `.toast-card-container` that `createToastContainer()` appends to
//     `<body>` (BE ships no @noframes, so a frame's own container is filtered by
//     the copy of this script running inside that frame).
//
// Filtering happens on the DOM rather than by monkey-patching
// `unsafeWindow.bilibiliEvolved.Toast`: that object is what plugins consume, the
// statics can be renamed, only `Toast.error` would be covered, and a patch cannot
// clear cards that are already on screen. The DOM is what the user reacts to, and
// the classes are the ones BE itself ships.
//
// Suppression is silent by design: the only trace is one `console.debug` line,
// which BE's own scoped console drops unless 開發者模式 is on (src/core/utils/log.ts
// gates `debug` on devMode). The console noise these same failures print — BE's
// `console.error` from logError — is untouched: only the toast is removed.

(function () {
  'use strict';

  const STORE = 'be-toast-filter-v1';
  const CARD_SELECTOR = '.toast-card';
  const CLOSE_SELECTOR = '.toast-card-close';

  // Bilibili-Evolved prints Simplified Chinese, so the defaults have to use its
  // exact wording. `未登录` covers 账号未登录 / 尚未登录; `-101` is
  // not-logged-in for every bilibili API. These match the *toast text*, which is
  // title + message, so a rule may also target the title (错误) if wanted.
  const DEFAULT_PATTERNS = ['未登录', 'code\\s*=\\s*-101'];

  const defaults = { enabled: true, patterns: [] }; // patterns = user additions only

  // ---------- Settings ----------
  function storeGet(key, def) {
    try {
      const raw = GM_getValue(STORE, null);
      if (raw === null) return def;
      const obj = JSON.parse(raw);
      return obj[key] !== undefined ? obj[key] : def;
    } catch {
      return def;
    }
  }
  function storeSet(key, val) {
    try {
      const raw = GM_getValue(STORE, null);
      const obj = raw ? JSON.parse(raw) : {};
      obj[key] = val;
      GM_setValue(STORE, JSON.stringify(obj));
    } catch {}
  }

  const settings = {
    enabled: storeGet('enabled', defaults.enabled),
    patterns: storeGet('patterns', defaults.patterns),
  };

  let rules = [];
  function compileRules() {
    rules = [];
    const bad = [];
    for (const src of [...DEFAULT_PATTERNS, ...settings.patterns]) {
      try {
        rules.push(new RegExp(src));
      } catch {
        bad.push(src);
      }
    }
    if (bad.length) console.warn('[be-toast-filter] invalid rules ignored:', bad);
  }

  function toast(text) {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = [
      'position:fixed', 'top:12%', 'left:50%', 'transform:translate(-50%,-50%)',
      'z-index:900000', 'padding:10px 24px', 'border-radius:10px',
      'background:rgba(0,0,0,.78)', 'color:#fff', 'font:14px/1.5 system-ui,sans-serif',
      'pointer-events:none', 'box-shadow:0 4px 20px rgba(0,0,0,.35)', 'transition:opacity .3s', 'opacity:1',
    ].join(';');
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 400); }, 2200);
  }

  // ---------- Filtering ----------
  let suppressed = 0;
  let warnedNoClose = false;

  // Dismiss through BE's own control: the @click calls card.close(), which
  // splices the entry out of the container's Vue list, so the next v-for patch
  // stays consistent. Ripping the node out would leave a phantom card behind and
  // Vue's insertBefore would then throw on a detached node.
  function dismiss(card) {
    const close = card.querySelector(CLOSE_SELECTOR);
    if (close) {
      close.click();
      return;
    }
    // Upstream changed the markup. Hiding cannot desync the Vue list, so it is
    // the safe degradation; without the control there is no way to close it.
    card.style.display = 'none';
    if (!warnedNoClose) {
      warnedNoClose = true;
      console.warn('[be-toast-filter] no close control found, hiding card instead');
    }
  }

  function inspect(card) {
    if (card.dataset.beToastFiltered) return; // the transition-group can re-insert a node
    if (!settings.enabled || !rules.length) return;
    const text = card.textContent || '';
    if (!rules.some(re => re.test(text))) return;
    card.dataset.beToastFiltered = '1';
    suppressed += 1;
    console.debug('[be-toast-filter] suppressed:', text.trim());
    dismiss(card);
  }

  const scan = (node) => {
    if (node.matches?.(CARD_SELECTOR)) inspect(node);
    else if (node.querySelectorAll) node.querySelectorAll(CARD_SELECTOR).forEach(inspect);
  };

  // MutationObserver callbacks run in the same task as the insertion, before
  // Vue's enter transition raises the card's opacity above 0 (its enter/leave-to
  // state is `opacity: 0`), so a matching card is closed without ever being
  // visibly painted.
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType === 1) scan(node);
      }
    }
  });

  const sweep = () => document.querySelectorAll(CARD_SELECTOR).forEach(inspect);

  // ---------- Menu commands ----------
  // Re-register on every change so each label reflects the current state;
  // GM_unregisterMenuCommand (Violentmonkey) avoids duplicates when present.
  const hasMenu = typeof GM_registerMenuCommand === 'function';
  const canUnregister = typeof GM_unregisterMenuCommand === 'function';
  let menuIds = [];

  function registerMenus() {
    if (!hasMenu) return;
    if (canUnregister) {
      for (const id of menuIds) GM_unregisterMenuCommand(id);
      menuIds = [];
    }
    menuIds.push(
      GM_registerMenuCommand(
        settings.enabled ? '🚫 吐司過濾：開' : '🚫 吐司過濾：關',
        toggleFilter,
      ),
      GM_registerMenuCommand('➕ 新增過濾規則…', addRule),
      GM_registerMenuCommand('♻️ 還原預設規則', resetRules),
    );
  }

  function toggleFilter() {
    settings.enabled = !settings.enabled;
    storeSet('enabled', settings.enabled);
    registerMenus();
    toast(settings.enabled
      ? `🚫 過濾已開啟（本次已攔下 ${suppressed} 則）`
      : '⏸ 過濾已暫停，BE 吐司恢復顯示');
  }

  function addRule() {
    const current = [...DEFAULT_PATTERNS, ...settings.patterns].join(' ／ ');
    let input;
    try {
      input = window.prompt(`新增過濾規則（正則表達式，符合吐司文字即關閉）\n目前規則：${current}`, '');
    } catch {
      return toast('⚠ 此環境不支援輸入框');
    }
    if (input === null) return;
    const src = input.trim();
    if (!src) return;
    try {
      new RegExp(src);
    } catch {
      return toast('❌ 不是有效的正則表達式');
    }
    settings.patterns.push(src);
    storeSet('patterns', settings.patterns);
    compileRules();
    registerMenus();
    toast(`✅ 已新增規則：${src}`);
  }

  function resetRules() {
    settings.patterns = [];
    storeSet('patterns', []);
    compileRules();
    registerMenus();
    toast('♻️ 已還原預設規則');
  }

  // ---------- Boot ----------
  compileRules();
  observer.observe(document, { childList: true, subtree: true });
  // Cards shown before this script's observer attached (e.g. the script was just
  // enabled in a tab where BE already popped one) still have to go.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', sweep, { once: true });
  } else {
    sweep();
  }
  registerMenus();
})();
