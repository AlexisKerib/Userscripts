// ==UserScript==
// @name PTT Same Author Highlight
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
// @grant GM_unregisterMenuCommand
// @noframes
// @run-at document-idle
// ==/UserScript==

(() => {
  'use strict';

  const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // Everything we inject carries the `ptts-` prefix (annotation
  // discipline: never touch the canvas or native DOM text; only add our own
  // namespaced overlay elements), so sibling scripts (pttf-, pttl-) can
  // annotate the same rows without collisions.
  const PREFIX = 'ptts';
  const STYLE_ID = `${PREFIX}-same-author-style`;
  const CANVAS_LAYER_ID = `${PREFIX}-canvas-layer`;
  const STRIP_HOVER_CLASS = `${PREFIX}-strip-hover`;
  const STRIP_PIN_CLASS = `${PREFIX}-strip-pin`;

  const log = (...args) => console.log('[ptt-same-author]', ...args);
  const warn = (...args) => console.warn('[ptt-same-author]', ...args);

  // All terminal consumers use the bridge recognition rules.
  const parseComment = (text) => canvasApi.parseComment(text);

  const injectCss = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    // Canvas strips are translucent gold bands over the painted canvas
    // text; the layer and strips stay pointer-transparent (hover follows
    // the mouse on the canvas itself, not on the strip).
    style.textContent = `
#${CANVAS_LAYER_ID} {
  position: fixed; pointer-events: none; z-index: 2;
}
#${CANVAS_LAYER_ID} .${STRIP_HOVER_CLASS},
#${CANVAS_LAYER_ID} .${STRIP_PIN_CLASS} {
  position: absolute; left: 0; width: 100%; pointer-events: none;
}
#${CANVAS_LAYER_ID} .${STRIP_HOVER_CLASS} {
  background: rgba(255, 214, 0, 0.18);
}
#${CANVAS_LAYER_ID} .${STRIP_PIN_CLASS} {
  background: rgba(255, 214, 0, 0.30);
  border-left: 2px solid rgba(255, 180, 0, 0.9);
}
`;
    document.head.appendChild(style);
  };

  // ── Settings (Violentmonkey menu) ───────────────────────────────────────
  const SETTINGS_KEY = 'ptt-same-author';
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

  // ── Controller (wiring ported from core/reading/reading.ts) ─────────────
  // Currently pinned author (lowercased id), or null.
  let pinnedAuthor = null;
  // Author currently under the mouse (lowercased id), or null; used to skip
  // redundant clears/re-highlights while the pointer stays on one author.
  let hoveredAuthor = null;

  // ── Canvas adapter (window.pttc bridge) ─────────────────────────────────
  // The canvas engine paints the terminal into a <canvas> and produces no
  // row spans, so this script REQUIRES the ptt-lib-canvas bridge: when it
  // is ACTIVE it exposes reconstructed row texts and row geometry, and we
  // run the pipeline (parseComment) drawing gold strips in our own overlay
  // layer above the canvas. There is no DOM-engine fallback.
  // Bound by tryInit(); null until the bridge reports active.
  let canvasApi = null;
  // Parsed comments of the latest snapshot: [{index, id}] with id
  // lowercased. Recomputed only on snapshots; hover/pin re-renders reuse it.
  let lastCanvasComments = [];
  // Latest snapshot rows: a settings toggle must re-render immediately, but
  // no snapshot arrives until the screen content changes again.
  let lastCanvasRows = null;
  let boundCanvas = null;

  const findTerminalCanvas = () =>
    canvasApi?.canvas();

  const removeCanvasLayer = () => {
    document.getElementById(CANVAS_LAYER_ID)?.remove();
  };

  // One strip = one absolutely-positioned div covering the row band
  // (rowTop..rowTop+rowHeight, full canvas width). Pointer-transparent:
  // hover/click are resolved through the bridge viewport geometry.
  const renderCanvasStrip = (layer, view, index, className) => {
    const strip = document.createElement('div');
    strip.classList.add(className);
    strip.style.top = `${view.rowTop(index)}px`;
    strip.style.height = `${view.rowHeight}px`;
    strip.dataset[`${PREFIX}Row`] = String(index);
    layer.appendChild(strip);
  };

  // Rebuild the whole strip layer on EVERY change (snapshot, hover move,
  // pin toggle): remove-all/re-add is simple and correct at ~24 rows per
  // screen, and guarantees no stale strips linger over the wrong rows.
  // Pin strips are appended AFTER hover strips so a row that is both shows
  // the pin on top (stacking order).
  const renderCanvasStrips = () => {
    if (!canvasApi) return;
    if (!settings.enabled || lastCanvasRows === null) return;
    const canvas = findTerminalCanvas();
    if (!canvas) return; // nothing to position against (yet)

    let layer = document.getElementById(CANVAS_LAYER_ID);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = CANVAS_LAYER_ID;
      // A body-level strip would paint over previews inside #TermWindow.
      (canvas.closest('#TermWindow') ?? document.body).appendChild(layer);
    }
    layer.textContent = ''; // drop stale strips from the previous render

    // The terminal can resize/move between renders; recompute the canvas
    // rect every time so the layer keeps tracking the canvas.
    const rect = canvasApi.viewport();
    if (!rect) return;
    layer.style.left = `${rect.left}px`;
    layer.style.top = `${rect.top}px`;
    layer.style.width = `${rect.width}px`;
    layer.style.height = `${rect.height}px`;
    // First time we can see the canvas: hook hover/click (idempotent).
    bindCanvasEvents(canvas);

    if (hoveredAuthor) {
      for (const c of lastCanvasComments) {
        if (c.id === hoveredAuthor) {
          renderCanvasStrip(layer, rect, c.index, STRIP_HOVER_CLASS);
        }
      }
    }
    if (pinnedAuthor) {
      for (const c of lastCanvasComments) {
        if (c.id === pinnedAuthor) {
          renderCanvasStrip(layer, rect, c.index, STRIP_PIN_CLASS);
        }
      }
    }
  };

  // Snapshot: re-parse every row, then repaint (pinned-author strips must
  // survive every new screen).
  const handleCanvasSnapshot = (rows) => {
    lastCanvasRows = rows;
    lastCanvasComments = [];
    for (let i = 0; i < rows.length; i++) {
      const c = parseComment(rows[i]);
      if (c) lastCanvasComments.push({ index: i, id: c.id.toLowerCase() });
    }
    renderCanvasStrips();
  };

  // Resolve a canvas-relative mouse event to a comment author (lowercased),
  // or null when the cell misses / the row is not a comment row.
  const authorFromCanvasEvent = (e) => {
    const canvas = findTerminalCanvas();
    if (!canvas) return null;
    const cell = canvasApi.cellFromClientPoint(e.clientX, e.clientY);
    const text = cell ? lastCanvasRows?.[cell.row] ?? null : null;
    const c = text !== null ? parseComment(text) : null;
    return c ? c.id.toLowerCase() : null;
  };

  // Hover follows the mouse on the canvas itself (strips are inert), so we
  // repaint immediately instead of waiting for the next bridge snapshot.
  const onCanvasMouseMove = (e) => {
    if (!settings.enabled) return;
    const id = authorFromCanvasEvent(e);
    if (id === hoveredAuthor) return;
    hoveredAuthor = id;
    renderCanvasStrips();
  };

  // Toggle semantics: clicking any row of the pinned author unpins;
  // clicking a row of another author switches the pin to that author.
  const onCanvasClick = (e) => {
    if (!settings.enabled) return;
    const id = authorFromCanvasEvent(e);
    if (!id) return;
    pinnedAuthor = pinnedAuthor === id ? null : id;
    renderCanvasStrips();
  };

  const bindCanvasEvents = (canvas) => {
    if (boundCanvas === canvas) return;
    boundCanvas?.removeEventListener('mousemove', onCanvasMouseMove);
    boundCanvas?.removeEventListener('click', onCanvasClick);
    boundCanvas = canvas;
    canvas.addEventListener('mousemove', onCanvasMouseMove);
    canvas.addEventListener('click', onCanvasClick);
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
        settings.enabled ? '同作者標示：開' : '同作者標示：關',
        () => toggleFeature(),
      ),
    );
  };

  const toggleFeature = () => {
    settings.enabled = !settings.enabled;
    saveSettings(settings);
    if (!settings.enabled) {
      // Off: drop the overlay layer and forget hover/pin state. The canvas
      // mousemove/click handlers gate on settings.enabled, so interactions
      // are disabled until re-enabled.
      removeCanvasLayer();
      hoveredAuthor = null;
      pinnedAuthor = null;
    }
    // Re-render is unconditional, so the freshly re-enabled feature
    // resumes from the last bridge snapshot even if the screen text has
    // not changed.
    registerMenus();
    if (canvasApi && lastCanvasRows !== null) {
      renderCanvasStrips();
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
    canvasApi.onScreen((snap) => handleCanvasSnapshot(snap.rows));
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
  // feature just has nothing to act on until the bridge exists.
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
