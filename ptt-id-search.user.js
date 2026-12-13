// ==UserScript==
// @name PTT ID Search
// @namespace Violentmonkey Scripts
// @icon https://www.google.com/s2/favicons?sz=64&domain=term.ptt.cc
// @author AlexisKerib
// @version 0.5.1
// @license MIT
// @match https://term.ptt.cc/*
// @grant GM_getValue
// @grant GM_setValue
// @grant GM_registerMenuCommand
// @grant unsafeWindow
// @noframes
// @run-at document-idle
// ==/UserScript==

(() => {
  'use strict';

  const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // Everything we inject carries the `ptti-` prefix (ADR-0003 discipline:
  // only classes/data-* and our own namespaced elements; never mutate native
  // text), so sibling scripts (pttf-, pttl-, ptts-, ptto-) stay collision-free.
  const PREFIX = 'ptti';
  const instance = Symbol.for('ptt-id-search.installed');
  if (document[instance]) return;
  document[instance] = true;
  const CMENU_ITEM_CLASS = `${PREFIX}-cmenu-item`;

  const log = (...args) => console.log('[ptt-id-search]', ...args);
  const warn = (...args) => console.warn('[ptt-id-search]', ...args);

  // ── Board detection (ported from core/reading/screen-context.ts) ───────
  // Article header: `作者 … 看板 BoardName`; board-list header:
  // `看板《BoardName》`. Body text can also mention a board.
  const ARTICLE_BOARD_RE = /^\s*作者\s+.+?\s+看板\s+([0-9A-Za-z_.\-]+)/;
  const LIST_BOARD_RE = /(?:看板|系列)《\s*([0-9A-Za-z_.\-]+)\s*》/;

  // ── Search URL builders (ported from core/reading/author-search.ts) ────
  // Pure functions: opening tabs is this script's business; TermPlus kept
  // URL construction separate for testability, we keep it for clarity.
  const PTT_BASE = 'https://www.ptt.cc/bbs';

  const pttAuthorSearchUrl = (board, id) =>
    `${PTT_BASE}/${encodeURIComponent(board)}/search?q=${encodeURIComponent(`author:${id}`)}`;

  const boardAuthorSearchUrl = (board, id) => pttAuthorSearchUrl(board, id);

  const allpostAuthorSearchUrl = (id) => pttAuthorSearchUrl('ALLPOST', id);

  const googleSearchUrl = (id) =>
    `https://www.google.com/search?q=${encodeURIComponent(id)}`;

  // Open in a NEW TAB; noopener isolates PTT's window object from the target
  // page (no reverse tabnabbing).
  const openUrl = (url) => {
    window.open(url, '_blank', 'noopener');
  };

  // ── Settings (Violentmonkey menu) ───────────────────────────────────────
  // GM key holds JSON {board, allpost, google}; corrupt/missing JSON falls
  // back to defaults so a bad write can never brick the feature.
  const SETTINGS_KEY = 'ptt-id-search';
  const DEFAULTS = { board: true, allpost: true, google: true };
  const TOGGLE_KEYS = ['board', 'allpost', 'google'];
  const TOGGLE_LABEL = {
    board: '此板搜尋',
    allpost: 'ALLPOST 搜尋',
    google: 'Google 搜尋',
  };

  const loadSettings = () => {
    try {
      const raw = GM_getValue(SETTINGS_KEY, null);
      if (raw === null || raw === undefined) return { ...DEFAULTS };
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (typeof parsed !== 'object' || parsed === null) return { ...DEFAULTS };
      const out = {};
      for (const k of TOGGLE_KEYS) {
        out[k] = typeof parsed[k] === 'boolean' ? parsed[k] : DEFAULTS[k];
      }
      return out;
    } catch {
      return { ...DEFAULTS };
    }
  };

  let settings = loadSettings();

  const saveSettings = () => {
    GM_setValue(SETTINGS_KEY, JSON.stringify(settings));
  };

  // ── Canvas adapter (window.pttc bridge) ────────────────────────────────
  // The canvas engine paints the terminal into a <canvas> and produces no
  // row spans, so this script REQUIRES the ptt-lib-canvas bridge: when it
  // is ACTIVE it exposes reconstructed row texts and cell geometry. There
  // is no DOM-engine fallback. Bound by tryInit(); null until the bridge
  // reports active.
  let canvasApi = null;

  // Only the first article page has an author/board header.
  let currentBoard = null;

  const handleCanvasSnapshot = (rows) => {
    const article = /^\s*瀏覽\s*第\s*\d+/.test(rows.at(-1) ?? '');
    const header = rows[0] ?? '';
    const board = ARTICLE_BOARD_RE.exec(header)?.[1] ??
      (article ? null : LIST_BOARD_RE.exec(header)?.[1] ?? null);
    if (board || !article) {
      currentBoard = board;
      return;
    }
    // A late injection can first see the article's canonical URL on a later page.
    const urlRow = rows.find(text => /^\s*※\s*文章網址\s*[:：]/.test(text));
    currentBoard = urlRow?.match(/https:\/\/www\.ptt\.cc\/bbs\/([\w.-]+)\/M\./)?.[1] ?? currentBoard;
  };

  // Remember {id, board} of the last right-clicked comment row; the menu
  // items read this once #cmenuReact appears. Board is snapshotted at
  // contextmenu time from the latest snapshot cache (not re-detected at
  // click time) so the items act on the screen the user saw.
  let lastContext = null;

  // ── Menu item definitions (visibility ported from reading.ts) ──────────
  // The 此板 item is visible only when a board was detectable AND the user
  // toggled it on; the other two only need a right-click target + toggle.
  const menuDefs = () => [
    {
      key: 'board',
      label: '搜尋此板作者',
      visible: () => Boolean(lastContext?.id && lastContext?.board),
      onClick: () => {
        const t = lastContext;
        if (t?.board) openUrl(boardAuthorSearchUrl(t.board, t.id));
      },
    },
    {
      key: 'allpost',
      label: '搜尋 ALLPOST 作者',
      visible: () => Boolean(lastContext?.id),
      onClick: () => {
        if (lastContext) openUrl(allpostAuthorSearchUrl(lastContext.id));
      },
    },
    {
      key: 'google',
      label: 'Google 搜尋作者',
      visible: () => Boolean(lastContext?.id),
      onClick: () => {
        if (lastContext) openUrl(googleSearchUrl(lastContext.id));
      },
    },
  ];

  // ── Native context-menu injection (ported from ptt-userlist) ────────────
  // The native right-click menu is a React component; never touch its
  // innerHTML — APPEND our own prefixed items once it has content, and
  // re-append idempotently after React re-renders wipe them. The menu
  // itself exists in canvas mode (#cmenuReact), so this stays.
  const buildMenuItem = (label, onClick, closeMenu) => {
    const item = document.createElement('li');
    item.setAttribute('role', 'presentation');
    const el = document.createElement('a');
    el.href = '#';
    el.tabIndex = -1;
    el.className = CMENU_ITEM_CLASS;
    el.setAttribute('role', 'menuitem');
    el.dataset[`${PREFIX}Label`] = label;
    el.textContent = label;
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
      closeMenu();
    });
    item.appendChild(el);
    return item;
  };

  let nativeMenu = null;
  let lastMenuContext = null;
  const reconcileMenuItems = () => nativeMenu?.refresh();
  const bindCanvasMenu = () => {
    nativeMenu = canvasApi.registerContextMenu('ptt-id-search', context => {
      // Capture the board at the right-click, not when React later replaces UI.
      if (context !== lastMenuContext) {
        lastMenuContext = context;
        lastContext = context.comment ? { id: context.comment.id, board: currentBoard } : null;
      }
      return menuDefs().filter(def => settings[def.key] && def.visible())
        .map(def => buildMenuItem(def.label, def.onClick, context.close));
    });
  };

  // ── Menu commands ───────────────────────────────────────────────────────
  // Re-register on toggle so labels always reflect the CURRENT state.
  // GM_unregisterMenuCommand is used when available (Violentmonkey supports
  // it) to avoid duplicates.
  const hasMenu = typeof GM_registerMenuCommand === 'function';
  const canUnregister = typeof GM_unregisterMenuCommand === 'function';
  let menuIds = [];

  const registerMenus = () => {
    if (!hasMenu) return;
    if (canUnregister) {
      for (const id of menuIds) GM_unregisterMenuCommand(id);
      menuIds = [];
    }
    for (const key of TOGGLE_KEYS) {
      menuIds.push(
        GM_registerMenuCommand(
          settings[key]
            ? `${TOGGLE_LABEL[key]}：開`
            : `${TOGGLE_LABEL[key]}：關`,
          () => {
            settings[key] = !settings[key];
            saveSettings();
            // If the native menu is currently open, reconcile it right now
            // so the toggled item appears/disappears immediately instead of
            // on the next menu open.
            reconcileMenuItems();
            registerMenus();
          },
        ),
      );
    }
  };

  // Minimum pttc interface version this script binds against. The bridge
  // publishes pttc.api; the script manager updates each script
  // independently, so a stale bridge is the normal mismatch case — the
  // gate below turns that from a silent no-op into a visible toast.
  const PTTC_API_MIN = 2;

  // One-shot zh-TW toast for the stale-bridge case; it auto-hides because
  // the condition recurs on every page load until the bridge is updated.
  const showBridgeToast = () => {
    const el = document.createElement('div');
    el.id = `${PREFIX}-bridge-toast`;
    el.textContent = 'ptt-lib-canvas 版本過舊，請更新橋接腳本';
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);'
      + 'z-index:2147483647;padding:8px 14px;border-radius:6px;'
      + 'background:#1f2937;color:#fff;font-size:13px;'
      + 'box-shadow:0 2px 8px rgba(0,0,0,.4)';
    (document.body ?? document.documentElement).appendChild(el);
    setTimeout(() => el.remove(), 6000);
  };

  // ── Canvas-only boot ────────────────────────────────────────────────────
  // Bind the pttc adapter (snapshot board cache + canvas contextmenu
  // capture) if the bridge is already active.
  const tryInit = () => {
    if ((pageWindow.pttc?.api ?? 0) < PTTC_API_MIN) return false;
    if (!pageWindow.pttc?.active?.()) return false;
    canvasApi = pageWindow.pttc;
    canvasApi.onScreen((snap) => {
      handleCanvasSnapshot(snap.rows);
    });
    // One immediate check at startup: the screen may already be rendered.
    const initial = canvasApi.rows();
    if (initial !== null) handleCanvasSnapshot(initial);
    bindCanvasMenu();
    log(
      'started in canvas mode via pttc bridge (board=%s allpost=%s google=%s)',
      settings.board, settings.allpost, settings.google,
    );
    return true;
  };

  // ── Boot ────────────────────────────────────────────────────────────────
  // Menus register regardless of bridge state: the toggles still persist
  // to storage; they just have nothing to act on until the bridge exists.
  registerMenus();
  if (tryInit()) {
    // Bound immediately.
  } else if (pageWindow.pttc && (pageWindow.pttc.api ?? 0) < PTTC_API_MIN) {
    // Bridge present but predates this script's api usage. Console line is
    // English (house rule) and carries the numbers; the toast is zh-TW so
    // the failure is user-visible instead of a silent no-op.
    warn(`pttc bridge api ${pageWindow.pttc.api ?? 0} < ${PTTC_API_MIN} — update ptt-lib-canvas.`);
    showBridgeToast();
  } else if (pageWindow.pttc) {
    // Bridge present but not active yet: it may still be deriving row
    // geometry when this script loads at document-idle. Retry ONCE on the
    // first 'pttc:screen' snapshot event, then stop listening.
    const onFirstScreen = () => {
      window.removeEventListener('pttc:screen', onFirstScreen);
      tryInit();
    };
    window.addEventListener('pttc:screen', onFirstScreen);
  } else {
    warn('canvas bridge (ptt-lib-canvas) not found — this script requires it.');
  }
})();
