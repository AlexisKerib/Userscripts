// ==UserScript==
// @name PTT Search History
// @namespace Violentmonkey Scripts
// @icon https://www.google.com/s2/favicons?sz=64&domain=term.ptt.cc
// @author AlexisKerib
// @version 0.4.1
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

  // Namespace discipline (repo contract): every element/class/id we create
  // carries the `ptth-` prefix so sibling scripts never collide.
  const PREFIX = 'ptth';
  const OVERLAY_CLASS = `${PREFIX}-overlay`;
  const PANEL_ID = `${PREFIX}-panel`;
  const PANEL_STYLE_ID = `${PREFIX}-panel-style`;
  const TOAST_ID = `${PREFIX}-toast`;

  const INPUT_ID = 't'; // the app's key channel: keydown + paste listener

  // Board-list screens show a header row `看板《BoardName》`; this is both the
  // capture gate (only record searches started from a board list) and the
  // replay precondition (the key sequence only means the same thing from the
  // same board's list screen).
  const BOARD_RE = /(?:看板|系列)《\s*([0-9A-Za-z_.\-]+)\s*》/;

  // Keys that STACK search modes inside the `/` prompt (TermPlus PLAN §8).
  // They MUST be recorded as their own items exactly where they occurred so
  // replay can resend them as individual keystrokes (pasting the query text
  // would insert it as characters instead of toggling modes).
  const TOGGLE_KEYS = ['a', 'Z', '!'];
  const TOGGLE_LABEL = { a: '作者' }; // only 'a' has a stable zh-TW name

  // Replay pacing (TermPlus M3 safety spec): ≥300ms between keystrokes,
  // and every key must change the screen text within 3s or we abort.
  const KEY_SPACING_MS = 300;
  const SCREEN_CHANGE_TIMEOUT_MS = 3000;
  const POLL_MS = 100;

  const log = (...args) => console.log('[ptt-search-history]', ...args);
  const warn = (...args) => console.warn('[ptt-search-history]', ...args);

  // ── Screen reading (window.pttc bridge) ─────────────────────────────────
  // Canvas-only: the ptt-lib-canvas bridge reconstructs row texts from the
  // canvas while the terminal yields no row spans, so it is the ONLY screen
  // text source here. Reading pttc.rows() live keeps the capture
  // precondition and the replay waitForScreenChange loop fresh without any
  // DOM reads; there is no DOM-engine fallback.
  const currentScreenText = () => (pageWindow.pttc?.rows() ?? []).join('\n');

  const detectBoard = (text) => {
    const m = BOARD_RE.exec(text);
    return m ? m[1] : null;
  };

  // Cached board of the current screen, refreshed by the pttc.onScreen
  // subscription (bound in tryInit) so an open panel re-groups entries as
  // the user navigates.
  let currentBoard = null;

  const onScreen = () => {
    currentBoard = detectBoard(currentScreenText());
    renderPanel(); // keep board grouping / button states fresh while open
  };

  // ── Storage ─────────────────────────────────────────────────────────────
  // GM key holds the whole history as JSON. Corrupt/missing JSON falls back
  // to empty so a bad write can never brick the feature.
  const STORAGE_KEY = 'ptt-search-history';
  const MAX_PER_BOARD = 20;
  const MAX_GLOBAL = 200;

  const isValidEntry = (e) =>
    e && typeof e === 'object' &&
    typeof e.id === 'string' && typeof e.board === 'string' &&
    Array.isArray(e.keys) && e.keys.every((k) => typeof k === 'string') &&
    typeof e.ts === 'number' && typeof e.pinned === 'boolean';

  const loadHistory = () => {
    try {
      const raw = GM_getValue(STORAGE_KEY, null);
      if (raw === null || raw === undefined) return [];
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (typeof parsed !== 'object' || parsed === null) return [];
      const entries = Array.isArray(parsed.entries)
        ? parsed.entries.filter(isValidEntry)
        : [];
      return entries;
    } catch {
      return [];
    }
  };

  let history = loadHistory();

  const saveHistory = () => {
    GM_setValue(STORAGE_KEY, JSON.stringify({ entries: history }));
  };

  // Prune oldest UNPINNED first, per-board then globally. Pinned entries
  // always survive; an all-pinned board above the cap is kept as-is.
  const prune = () => {
    const dropOldestUnpinned = (list, excess) => {
      // ts ascending = oldest first; only unpinned rows are candidates.
      const candidates = list
        .map((e, i) => ({ e, i }))
        .filter(({ e }) => !e.pinned)
        .sort((a, b) => a.e.ts - b.e.ts);
      const dropIdx = new Set(
        candidates.slice(0, excess).map(({ i }) => i),
      );
      return list.filter((_, i) => !dropIdx.has(i));
    };
    const boards = new Map();
    for (const e of history) {
      if (!boards.has(e.board)) boards.set(e.board, []);
      boards.get(e.board).push(e);
    }
    let next = [];
    for (const list of boards.values()) {
      if (list.length > MAX_PER_BOARD) {
        next = next.concat(dropOldestUnpinned(list, list.length - MAX_PER_BOARD));
      } else {
        next = next.concat(list);
      }
    }
    if (next.length > MAX_GLOBAL) {
      next = dropOldestUnpinned(next, next.length - MAX_GLOBAL);
    }
    history = next;
  };

  const commitHistory = () => {
    prune();
    saveHistory();
    renderPanel();
  };

  // ── Entry helpers ───────────────────────────────────────────────────────
  let idCounter = 0;
  const newId = () =>
    `${Date.now().toString(36)}-${(idCounter++).toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;

  // The query text = printable keys AFTER the leading run of mode toggles
  // (toggles stack at the start of the sequence, then the user types text).
  const entryBody = (entry) =>
    entry.keys.filter((k) => k !== '/' && k !== 'Enter');

  const entryToggles = (entry) => {
    const body = entryBody(entry);
    let i = 0;
    while (i < body.length && TOGGLE_KEYS.includes(body[i])) i++;
    return body.slice(0, i);
  };

  const entryLabel = (entry) => {
    const body = entryBody(entry);
    let i = 0;
    while (i < body.length && TOGGLE_KEYS.includes(body[i])) i++;
    return body.slice(i).join('');
  };

  const toggleBadge = (k) =>
    TOGGLE_LABEL[k] ? `${k}→${TOGGLE_LABEL[k]}` : `[${k}]`;

  const formatTs = (ts) => {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  const sameSearch = (a, b) =>
    a.board === b.board && JSON.stringify(a.keys) === JSON.stringify(b.keys);

  // Add one captured search. Consecutive duplicates move the existing entry
  // to the top (freshened timestamp) instead of piling up copies.
  const addEntry = (board, keys) => {
    const existing = history.find((e) => sameSearch(e, { board, keys }));
    if (existing) {
      existing.ts = Date.now();
      history = [existing, ...history.filter((e) => e !== existing)];
      log('dedup: moved to top (%s/%s)', board, entryLabel(existing));
    } else {
      history.unshift({ id: newId(), board, keys, ts: Date.now(), pinned: false });
      log('captured search on %s: %j', board, keys);
    }
    commitHistory();
  };

  // ── Capture (automatic, from real keystrokes) ────────────────────────────
  // #t is the app's key channel; user keystrokes land on it as trusted
  // keydown events. We listen on document (bubble) and filter by target.
  let capturing = null; // { board, keys } once '/' was pressed on a board list
  let replaying = false; // suppresses capture: never record our own replay

  document.addEventListener('keydown', (e) => {
    if (replaying) return; // keys came from the replay engine
    const target = e.target;
    if (!(target instanceof Element) || target.id !== INPUT_ID) return;

    if (e.key === 'Escape') {
      capturing = null; // user aborted the prompt
      return;
    }

    if (!capturing) {
      if (e.key !== '/') return;
      // Only start on a board-list screen: the key sequence is only
      // reproducible from the same board's list.
      const board = detectBoard(currentScreenText());
      if (!board) return;
      capturing = { board, keys: ['/'] };
      return;
    }

    if (e.key === 'Enter') {
      capturing.keys.push('Enter');
      addEntry(capturing.board, capturing.keys);
      capturing = null;
      return;
    }
    if (e.key === 'Backspace') {
      if (capturing.keys.length > 1 + entryToggles(capturing).length) capturing.keys.pop();
      return;
    }
    // Record printable characters (incl. toggle keys a/Z/! exactly where
    // they occurred). Other named keys (arrows, modifiers…) are ignored —
    // they are not part of the reproducible query.
    if (typeof e.key === 'string' && e.key.length === 1) {
      capturing.keys.push(e.key);
    }
  });

  // ── Replay engine ───────────────────────────────────────────────────────
  // #t handles synthesized (untrusted) keydown events, so dispatching on it
  // is the send channel. A matching keyup is also sent: the app may rely on
  // either. Keys go ONE AT A TIME — toggles must be keystrokes, not paste.
  const sendKey = (key) => {
    const t = document.getElementById(INPUT_ID);
    if (!t) {
      warn('replay: #%s not found', INPUT_ID);
      return;
    }
    const init = { key, bubbles: true, cancelable: true };
    t.dispatchEvent(new KeyboardEvent('keydown', init));
    t.dispatchEvent(new KeyboardEvent('keyup', init));
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Poll the live screen text until it differs from `before` or the deadline
  // passes. The prompt echo / mode-toggle header SHOULD change the text for
  // every key we send — that is our only feedback that PTT kept up.
  const waitForScreenChange = async (before, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      if (currentScreenText() !== before) return true;
    }
    return currentScreenText() !== before;
  };

  // Linear guarded sequence (no state machine, per M3 spec):
  // precondition → send each key with ≥300ms spacing → verify each key
  // changed the screen within 3s → abort on silence → no abort after the
  // final Enter (a search may legitimately find nothing and redraw).
  const replay = async (entry) => {
    if (replaying) {
      showToast('重放進行中', 2000);
      return;
    }
    const board = detectBoard(currentScreenText());
    if (board !== entry.board) {
      showToast('請先進入該看板列表', 2000);
      return;
    }

    replaying = true;
    capturing = null; // cancel any half-typed capture
    closePanel();
    showToast('重放中…'); // persistent until finish/abort
    let aborted = false;

    try {
      let lastSendTs = 0;
      for (let i = 0; i < entry.keys.length; i++) {
        // Pacing: never send two keystrokes within 300ms (M3 safety).
        const wait = KEY_SPACING_MS - (Date.now() - lastSendTs);
        if (wait > 0) await sleep(wait);

        const before = currentScreenText();
        lastSendTs = Date.now();
        sendKey(entry.keys[i]);

        const isLast = i === entry.keys.length - 1;
        const changed = await waitForScreenChange(
          before, SCREEN_CHANGE_TIMEOUT_MS,
        );
        if (!changed && !isLast) {
          // Screen went quiet mid-sequence: wrong screen or PTT stopped
          // echoing — sending more keys could type into an article.
          aborted = true;
          warn('replay aborted: screen unchanged after key %j', entry.keys[i]);
          break;
        }
        // After the final Enter, no change is fine: the search may have
        // no results; we simply end without an abort toast.
      }
    } finally {
      replaying = false;
      hideToast();
      if (aborted) showToast('重放中止：畫面不符', 2500);
      else log('replay finished (%s)', entry.board);
    }
  };

  // ── Toast ───────────────────────────────────────────────────────────────
  // Single fixed zh-TW toast; the replay engine owns it while running.
  let toastTimer = null;

  const showToast = (text, autoHideMs) => {
    let el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      el.classList.add(OVERLAY_CLASS);
      document.body.appendChild(el);
    }
    el.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = null;
    if (autoHideMs) {
      toastTimer = setTimeout(() => hideToast(), autoHideMs);
    }
  };

  const hideToast = () => {
    clearTimeout(toastTimer);
    toastTimer = null;
    document.getElementById(TOAST_ID)?.remove();
  };

  // ── History panel (entry point: Violentmonkey menu) ──────────────────────
  let panel = null;

  const renderPanel = () => {
    if (!panel) return; // not open — nothing to refresh

    const list = panel.querySelector(`#${PANEL_ID}-list`);
    list.textContent = '';

    // Current board's searches first, then everything else, newest first.
    const board = currentBoard;
    const sorted = [
      ...history.filter((e) => e.board === board),
      ...history.filter((e) => e.board !== board),
    ];

    if (sorted.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = '尚無搜尋記錄';
      list.appendChild(empty);
      return;
    }

    for (const entry of sorted) {
      const row = document.createElement('div');
      row.className = `${PREFIX}-entry`;
      if (entry.pinned) row.classList.add(`${PREFIX}-entry-pinned`);
      row.dataset[`${PREFIX}Id`] = entry.id;

      const info = document.createElement('span');
      info.className = `${PREFIX}-entry-info`;
      const label = document.createElement('span');
      label.className = `${PREFIX}-entry-label`;
      label.textContent = entryLabel(entry) || '（無關鍵字）';
      info.appendChild(label);
      for (const k of entryToggles(entry)) {
        const badge = document.createElement('span');
        badge.className = `${PREFIX}-entry-badge`;
        badge.textContent = toggleBadge(k);
        info.appendChild(badge);
      }
      const meta = document.createElement('span');
      meta.className = `${PREFIX}-entry-meta`;
      meta.textContent = `${entry.board} · ${formatTs(entry.ts)}`;
      info.appendChild(meta);
      row.appendChild(info);

      const actions = document.createElement('span');
      actions.className = `${PREFIX}-entry-actions`;

      // 重放 only works from this entry's own board list; otherwise show
      // an in-panel hint and disable the row's button.
      const replayBtn = document.createElement('button');
      replayBtn.textContent = '重放';
      if (entry.board !== board) {
        replayBtn.disabled = true;
        replayBtn.title = '請先進入該看板列表';
        const hint = document.createElement('span');
        hint.className = `${PREFIX}-entry-hint`;
        hint.textContent = '請先進入該看板列表';
        actions.appendChild(hint);
      } else {
        replayBtn.addEventListener('click', () => replay(entry));
      }
      actions.appendChild(replayBtn);

      const pinBtn = document.createElement('button');
      pinBtn.textContent = entry.pinned ? '取消釘選' : '釘選';
      pinBtn.addEventListener('click', () => {
        entry.pinned = !entry.pinned;
        commitHistory();
      });
      actions.appendChild(pinBtn);

      const delBtn = document.createElement('button');
      delBtn.textContent = '刪除';
      delBtn.addEventListener('click', () => {
        history = history.filter((e) => e !== entry);
        commitHistory();
      });
      actions.appendChild(delBtn);

      row.appendChild(actions);
      list.appendChild(row);
    }
  };

  const openPanel = () => {
    if (panel) {
      onScreen(); // refresh board grouping in place
      return;
    }
    panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.classList.add(OVERLAY_CLASS);

    const h = document.createElement('h2');
    h.textContent = '搜尋歷史';
    panel.appendChild(h);

    const list = document.createElement('div');
    list.id = `${PANEL_ID}-list`;
    panel.appendChild(list);

    const closeRow = document.createElement('div');
    closeRow.className = `${PREFIX}-panel-row`;
    const closeBtn = document.createElement('button');
    closeBtn.textContent = '關閉';
    closeBtn.addEventListener('click', closePanel);
    closeRow.appendChild(closeBtn);
    panel.appendChild(closeRow);

    document.body.appendChild(panel);
    onScreen(); // initial render with a fresh board detection
  };

  const closePanel = () => {
    if (panel) {
      panel.remove();
      panel = null;
    }
  };

  // ── CSS ─────────────────────────────────────────────────────────────────
  const injectCss = () => {
    if (document.getElementById(PANEL_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PANEL_STYLE_ID;
    style.textContent = `
#${PANEL_ID} {
  position: fixed; top: 60px; right: 16px; z-index: 2147483600;
  background: #1e1e1e; color: #eee; border: 1px solid #555; border-radius: 6px;
  padding: 12px 14px; font: 13px/1.5 system-ui, sans-serif;
  box-shadow: 0 4px 16px rgba(0,0,0,0.5); max-width: 480px; max-height: 70vh;
  overflow-y: auto;
}
#${PANEL_ID} h2 { font-size: 14px; margin: 0 0 8px; }
#${PANEL_ID} .${PREFIX}-entry {
  display: flex; align-items: center; gap: 6px;
  padding: 3px 0; border-bottom: 1px solid #333;
}
#${PANEL_ID} .${PREFIX}-entry-pinned .${PREFIX}-entry-label { color: #ffd700; }
#${PANEL_ID} .${PREFIX}-entry-info { flex: 1; min-width: 0; }
#${PANEL_ID} .${PREFIX}-entry-label { font-weight: bold; }
#${PANEL_ID} .${PREFIX}-entry-badge {
  margin-left: 6px; padding: 0 4px; border: 1px solid #666;
  border-radius: 3px; font-size: 11px; color: #8fd;
}
#${PANEL_ID} .${PREFIX}-entry-meta { margin-left: 6px; color: #999; font-size: 11px; }
#${PANEL_ID} .${PREFIX}-entry-hint { color: #f90; font-size: 11px; }
#${PANEL_ID} .${PREFIX}-entry-actions { white-space: nowrap; }
#${PANEL_ID} button {
  font: inherit; color: inherit; background: #2a2a2a;
  border: 1px solid #555; border-radius: 3px; padding: 1px 6px;
  cursor: pointer; margin-left: 4px;
}
#${PANEL_ID} button:disabled { opacity: 0.4; cursor: not-allowed; }
#${PANEL_ID} .${PREFIX}-panel-row { margin-top: 8px; text-align: right; }
#${TOAST_ID} {
  position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
  z-index: 2147483600; background: #1e1e1e; color: #eee;
  border: 1px solid #555; border-radius: 6px; padding: 6px 14px;
  font: 13px/1.4 system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,0.5);
}
`;
    document.head.appendChild(style);
  };

  // Minimum pttc interface version this script binds against. The bridge
  // publishes pttc.api; the script manager updates each script
  // independently, so a stale bridge is the normal mismatch case — the
  // gate below turns that from a silent no-op into a visible toast.
  const PTTC_API_MIN = 1;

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
  // Bind the pttc snapshot feed once the bridge reports active.
  const tryInit = () => {
    if ((pageWindow.pttc?.api ?? 0) < PTTC_API_MIN) return false;
    if (!pageWindow.pttc?.active?.()) return false;
    pageWindow.pttc.onScreen(() => onScreen());
    onScreen(); // immediate check: the screen may already be rendered
    log('started in canvas mode via pttc bridge (entries=%d)', history.length);
    return true;
  };

  // ── Boot ────────────────────────────────────────────────────────────────
  // Menus and the panel register regardless of the bridge state: the panel
  // is a plain DOM overlay and only board detection needs live screen text.
  injectCss();
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('搜尋歷史', openPanel);
  }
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
