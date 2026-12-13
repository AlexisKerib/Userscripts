// ==UserScript==
// @name        Google AI Studio Wide Chat
// @namespace   Violentmonkey Scripts
// @version     0.1.0
// @icon        https://www.google.com/s2/favicons?sz=64&domain=aistudio.google.com
//
// @match       https://aistudio.google.com/*
// @noframes
// @grant       GM_getValue
// @grant       GM_setValue
// @grant       GM_deleteValue
// @run-at      document-idle
//
// @author      AlexisKerib
// @description Widen the AI Studio transcript column and prompt box to a width you pick (50-100%), or restore the app default.
// ==/UserScript==

/*
 * The current build caps both content columns at 1000px, centred: the transcript
 * is `.chat-session-content` (a child of ms-chat-session) and the prompt box is
 * capped by the `ms-prompt-box` host rule itself. Both caps were read out of the
 * saved captures in tmp/, and both ship with `_ngcontent-ng-cXXXX` hashes that
 * rotate on every deploy, so the override hangs off the component tags plus the
 * two class names that have survived previous reshuffles.
 *
 * The override is one class on <html> plus a custom property, so a width change
 * never rewrites the stylesheet, and a stylesheet rule keeps applying to
 * elements Angular renders after us - no MutationObserver needed. The class is
 * only a switch: dropping it puts the app's own 1000px caps back untouched.
 *
 *   「寬度」 button (bottom right)   面板: 50-100% slider, 跟隨視窗, 還原預設
 *   Alt+W                           切換 預設 <-> 跟隨視窗
 *
 * Read first, and where the two capped elements came from: "Google AI Studio
 * Width Fix" (https://greasyfork.org/scripts/553879) and "AI Studio Style
 * Enhancer" (https://greasyfork.org/scripts/542712). Neither has a width
 * control, and the former patches every `.ng-star-inserted` node in the app.
 */

(() => {
  'use strict';

  if (window.top !== window) return;
  if (location.hostname !== 'aistudio.google.com') return;

  // ---------------------------------------------------------------- logging
  const LOG = '[aistudio-wide-chat]';
  const log = (...args) => console.log(LOG, ...args);
  const warn = (...args) => console.warn(LOG, ...args);

  // ---------------------------------------------------------------- storage
  const hasGM =
    typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const store = {
    get(key, fallback) {
      try {
        if (hasGM) return GM_getValue(key, fallback);
        const raw = localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (e) {
        warn('storage read failed for', key, e);
        return fallback;
      }
    },
    set(key, value) {
      try {
        if (hasGM) GM_setValue(key, value);
        else localStorage.setItem(key, JSON.stringify(value));
      } catch (e) {
        warn('storage write failed for', key, e);
      }
    },
    remove(key) {
      try {
        if (typeof GM_deleteValue === 'function') GM_deleteValue(key);
        else if (hasGM) GM_setValue(key, null);
        else localStorage.removeItem(key);
      } catch (e) {
        warn('storage delete failed for', key, e);
      }
    },
  };

  const WIDTH_KEY = 'aistudio-wide-chat.width'; // number 50-100; absent = app default
  const MIN = 50;
  const MAX = 100;
  const STEP = 5;
  const FILL = 100; // “跟隨視窗”

  const STYLE_ID = 'aistudio-wide-chat-style';
  const ON_CLASS = 'aistudio-wide-chat-on'; // switch, set on <html>
  const VAR = '--aistudio-wide-chat-width';
  const UI_ID = 'aistudio-wide-chat-ui';

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      /* 1000px caps in the current build. footer/.prompt-input-wrapper-container
         is styled by the same stylesheet, so that wrapper exists in states we
         have no capture of (the paid-API-key variant), and is covered here. */
      html.${ON_CLASS} .chat-session-content,
      html.${ON_CLASS} ms-prompt-box,
      html.${ON_CLASS} footer .prompt-input-wrapper-container {
        max-width: var(${VAR}, ${MAX}%) !important;
      }`;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------ toast
  let toastEl = null;
  function toast(message, ms = 1800) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText =
        'position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:2147483000;' +
        'padding:8px 16px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;color:#fff;' +
        'background:rgba(32,33,36,.92);box-shadow:0 2px 8px rgba(0,0,0,.3);' +
        'pointer-events:none;opacity:0;transition:opacity .15s';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.style.opacity = '1';
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { toastEl.style.opacity = '0'; }, ms);
  }

  // ----------------------------------------------------------------- state
  const readStoredWidth = () => {
    const v = store.get(WIDTH_KEY, null);
    return typeof v === 'number' && v >= MIN && v <= MAX ? Math.round(v) : null;
  };

  let width = readStoredWidth(); // null = app default

  /** Make the DOM match `width`, and say so in the panel. */
  function applyWidth() {
    const root = document.documentElement;
    if (width === null) {
      root.classList.remove(ON_CLASS);
      root.style.removeProperty(VAR);
    } else {
      root.style.setProperty(VAR, width + '%');
      root.classList.add(ON_CLASS);
    }
    if (ui) {
      // The slider stays live while the app default is in force: dragging it is
      // the shortest way back to a chosen width.
      ui.range.value = String(width === null ? MAX : width);
      ui.output.textContent = width === null ? '預設' : width + '%';
    }
  }

  function setWidth(next, { persist = true } = {}) {
    width = next;
    if (persist) {
      if (next === null) store.remove(WIDTH_KEY);
      else store.set(WIDTH_KEY, next);
    }
    applyWidth();
  }

  // -------------------------------------------------------------------- UI
  let ui = null;

  function buildUI() {
    if (document.getElementById(UI_ID)) return;
    const wrap = document.createElement('div');
    wrap.id = UI_ID;
    wrap.style.cssText =
      'position:fixed;right:20px;bottom:20px;z-index:2147482000;' +
      'font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;';

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '寬度';
    button.setAttribute('aria-label', '對話框寬度');
    button.setAttribute('aria-expanded', 'false');
    button.style.cssText =
      'display:block;margin-left:auto;padding:6px 14px;border:0;border-radius:16px;cursor:pointer;' +
      'font:inherit;color:#fff;background:rgba(32,33,36,.9);box-shadow:0 2px 8px rgba(0,0,0,.3)';

    const panel = document.createElement('div');
    panel.hidden = true;
    panel.style.cssText =
      'margin-bottom:8px;padding:12px;border-radius:12px;min-width:220px;color:#fff;' +
      'background:rgba(32,33,36,.96);box-shadow:0 2px 12px rgba(0,0,0,.4)';

    const title = document.createElement('div');
    title.textContent = '對話框寬度';
    title.style.cssText = 'margin-bottom:8px;font-weight:600';

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px';

    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(MIN);
    range.max = String(MAX);
    range.step = String(STEP);
    range.setAttribute('aria-label', '寬度百分比');
    range.style.cssText = 'flex:1;min-width:120px';

    const output = document.createElement('span');
    output.style.cssText = 'min-width:44px;text-align:right';

    row.append(range, output);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;margin-top:10px';

    const fillBtn = document.createElement('button');
    fillBtn.type = 'button';
    fillBtn.textContent = '跟隨視窗';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.textContent = '還原預設';
    for (const b of [fillBtn, resetBtn]) {
      b.style.cssText =
        'flex:1;padding:5px 8px;border:1px solid rgba(255,255,255,.28);border-radius:8px;' +
        'font:inherit;color:#fff;background:transparent;cursor:pointer';
    }

    actions.append(fillBtn, resetBtn);

    const hint = document.createElement('div');
    hint.textContent = 'Alt+W 切換 預設 / 跟隨視窗';
    hint.style.cssText = 'margin-top:8px;opacity:.7';

    panel.append(title, row, actions, hint);
    wrap.append(panel, button);
    document.body.appendChild(wrap);

    // Dragging previews every step; only the released value is written to
    // storage, so a slider sweep does not turn into a burst of writes.
    range.addEventListener('input', () => setWidth(Number(range.value), { persist: false }));
    range.addEventListener('change', () => setWidth(Number(range.value)));
    fillBtn.addEventListener('click', () => setWidth(FILL));
    resetBtn.addEventListener('click', () => setWidth(null));

    const setOpen = (open) => {
      panel.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    };
    button.addEventListener('click', () => setOpen(panel.hidden));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden) setOpen(false);
    });

    ui = { range, output };
  }

  // Alt+W is the whole-width switch: app default in, 100% out. Anything the
  // panel picked in between is left alone.
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.code !== 'KeyW' && String(e.key || '').toLowerCase() !== 'w') return;
    const target = e.target;
    if (target && target.closest && target.closest('input, textarea, [contenteditable="true"]')) return;
    e.preventDefault();
    if (width === null) {
      setWidth(FILL);
      toast('對話框寬度：跟隨視窗');
    } else {
      setWidth(null);
      toast('對話框寬度：預設');
    }
  });

  // ------------------------------------------------------------- boot
  injectStyle();
  const boot = () => {
    buildUI();
    applyWidth();
    log('ready', width === null ? 'app default' : width + '%');
  };
  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
