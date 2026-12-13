// ==UserScript==
// @name PTT OP Highlight
// @namespace Violentmonkey Scripts
// @icon https://www.google.com/s2/favicons?sz=64&domain=term.ptt.cc
// @author AlexisKerib
// @version 0.4.2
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

  // Everything we inject carries the `ptto-` prefix (annotation discipline:
  // never mutate native text; only add classes/data-* and insert our own
  // namespaced overlay elements), so sibling scripts (pttf-, pttl-, ptts-)
  // can annotate the same rows without collisions. The cool-blue tint is
  // deliberately distinct from the same-author script's gold.
  const PREFIX = 'ptto';
  const CANVAS_LAYER_ID = `${PREFIX}-canvas-layer`;
  const STRIP_OP_CLASS = `${PREFIX}-strip-op`;

  const log = (...args) => console.log('[ptt-op]', ...args);
  const warn = (...args) => console.warn('[ptt-op]', ...args);

  // All terminal consumers use the bridge recognition rules.
  const parseComment = (text) => canvasApi.parseComment(text);
  const parseHeaderAuthor = (text) => canvasApi.parseHeaderAuthor(text);

  // ── Overlay CSS ─────────────────────────────────────────────────────────
  const STYLE_ID = `${PREFIX}-op-style`;

  const injectCss = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    // Cool blue tint + inset left edge bar — deliberately different from
    // the same-author script's gold, so the two highlights never read as
    // the same feature.
    style.textContent = `
#${CANVAS_LAYER_ID} {
  position: fixed; pointer-events: none; z-index: 2;
}
#${CANVAS_LAYER_ID} .${STRIP_OP_CLASS} {
  position: absolute; left: 0; width: 100%; pointer-events: none;
  background: rgba(0, 160, 255, 0.16);
  border-left: 2px solid rgba(0, 120, 220, 0.9);
}
`;
    document.head.appendChild(style);
  };

  // ── Settings (Violentmonkey menu) ───────────────────────────────────────
  const SETTINGS_KEY = 'ptt-op';
  const DEFAULTS = { enabled: true };

  const loadSettings = () => {
    try {
      const raw = GM_getValue(SETTINGS_KEY, null);
      if (raw === null || raw === undefined) return { ...DEFAULTS };
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (typeof parsed !== 'object' || parsed === null) return { ...DEFAULTS };
      return {
        enabled:
          typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULTS.enabled,
      };
    } catch {
      return { ...DEFAULTS };
    }
  };

  const saveSettings = (s) => {
    GM_setValue(SETTINGS_KEY, JSON.stringify(s));
  };

  // ── Shared row-processing core ─────────────────────────────────────────
  // rows: [{ index, text }] from the pttc bridge snapshot. Re-derive the OP
  // from EVERY snapshot — first header 作者 row wins — then match comments
  // case-insensitively. A headerless snapshot (board list, article page 2,
  // help screens…) simply yields op = null → empty layer; there is no
  // persistent target state to fix up, so article switches retarget for
  // free.
  const processRows = (rows) => {
    let op = null; // { index, id } or null (headerless screen)
    for (const row of rows) {
      const id = parseHeaderAuthor(row.text);
      if (id) {
        op = { index: row.index, id: id.toLowerCase() };
        break;
      }
    }
    const opCommentRows = [];
    if (op) {
      for (const row of rows) {
        if (row.index === op.index) continue;
        const c = parseComment(row.text);
        if (c && c.id.toLowerCase() === op.id) opCommentRows.push(row);
      }
    }
    return { op, opCommentRows };
  };

  // ── Canvas adapter (window.pttc bridge) ─────────────────────────────────
  // The canvas engine paints the terminal into a <canvas> and produces no
  // row spans, so this script REQUIRES the ptt-lib-canvas bridge: when it
  // is ACTIVE it exposes reconstructed row texts and row geometry, and we
  // run the pipeline (processRows) drawing cool-blue strips in our own
  // overlay layer above the canvas. There is no DOM-engine fallback.
  // Bound by tryInit(); null until the bridge reports active.
  let canvasApi = null;
  // Latest snapshot rows: a settings toggle must re-render immediately, but
  // no snapshot arrives until the screen content changes again.
  let lastCanvasRows = null;

  const findTerminalCanvas = () =>
    canvasApi?.canvas();

  const removeCanvasLayer = () => {
    document.getElementById(CANVAS_LAYER_ID)?.remove();
  };

  // One strip = one absolutely-positioned div covering the row band
  // (rowTop..rowTop+rowHeight, full canvas width). Pointer-transparent:
  // this feature has no interactions.
  const renderCanvasStrip = (layer, view, index) => {
    const strip = document.createElement('div');
    strip.classList.add(STRIP_OP_CLASS);
    strip.style.top = `${view.rowTop(index)}px`;
    strip.style.height = `${view.rowHeight}px`;
    strip.dataset[`${PREFIX}Row`] = String(index);
    layer.appendChild(strip);
  };

  const handleCanvasSnapshot = (rows) => {
    if (!settings.enabled) return; // nothing to paint while off
    // Bridge snapshots are plain strings; processRows walks {index, text}
    // objects (the pipeline's shared shape). Map once per snapshot.
    const rowObjs = rows.map((text, index) => ({ index, text }));
    const { op, opCommentRows } = processRows(rowObjs);
    if (!op) {
      // No header on screen: board list, article page 2, help screens…
      // Spec: OP marks only exist while the header row is visible.
      removeCanvasLayer();
      return;
    }
    const canvas = findTerminalCanvas();
    if (!canvas) return; // nothing to position against (yet)

    // Rebuild the whole strip layer on EVERY snapshot (no dedup/skip):
    // remove-all/re-add is simple, idempotent and survives same-text
    // re-emits; retargeting and headerless clearing come free because the
    // OP is re-derived per snapshot.
    let layer = document.getElementById(CANVAS_LAYER_ID);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = CANVAS_LAYER_ID;
      // A body-level strip would paint over previews inside #TermWindow.
      (canvas.closest('#TermWindow') ?? document.body).appendChild(layer);
    }
    layer.textContent = ''; // drop stale strips from the previous snapshot

    // The terminal can resize/move between snapshots; recompute the canvas
    // rect every time so the layer keeps tracking the canvas.
    const rect = canvasApi.viewport();
    if (!rect) return;
    layer.style.left = `${rect.left}px`;
    layer.style.top = `${rect.top}px`;
    layer.style.width = `${rect.width}px`;
    layer.style.height = `${rect.height}px`;

    renderCanvasStrip(layer, rect, op.index);
    for (const row of opCommentRows) {
      renderCanvasStrip(layer, rect, row.index);
    }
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
    menuIds.push(
      GM_registerMenuCommand(
        settings.enabled ? '樓主標示：開' : '樓主標示：關',
        toggleEnabled,
      ),
    );
  };

  const toggleEnabled = () => {
    settings.enabled = !settings.enabled;
    saveSettings(settings);
    if (!settings.enabled) {
      // Off: drop the overlay layer entirely; handleCanvasSnapshot gates on
      // settings.enabled, so nothing is re-painted while off.
      removeCanvasLayer();
    }
    // Re-render is unconditional, so the freshly re-enabled feature appears
    // even if the screen text has not changed. With the bridge there is no
    // DOM observer to flush — re-render from the last bridge snapshot.
    registerMenus();
    if (canvasApi && settings.enabled && lastCanvasRows !== null) {
      handleCanvasSnapshot(lastCanvasRows);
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
  // Bind the pttc adapter if the bridge is already active.
  const tryInit = () => {
    if ((pageWindow.pttc?.api ?? 0) < PTTC_API_MIN) return false;
    if (!pageWindow.pttc?.active?.()) return false;
    canvasApi = pageWindow.pttc;
    canvasApi.onLayout(() => { if (lastCanvasRows !== null) handleCanvasSnapshot(lastCanvasRows); });
    canvasApi.onScreen((snap) => {
      lastCanvasRows = snap.rows;
      handleCanvasSnapshot(snap.rows);
    });
    // One immediate check at startup: the screen may already be rendered.
    const initial = canvasApi.rows();
    if (initial !== null) {
      lastCanvasRows = initial;
      handleCanvasSnapshot(initial);
    }
    log('started in canvas mode via pttc bridge (enabled=%s)',
      settings.enabled);
    return true;
  };

  // ── Boot ────────────────────────────────────────────────────────────────
  const settings = loadSettings();
  injectCss();
  // Menus register regardless of bridge state: storage still works; the
  // toggle just has nothing to act on until the bridge exists.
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
