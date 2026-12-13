// ==UserScript==
// @name PTT Floor Numbers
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

  // Everything we inject carries the `pttf-` prefix (ADR-0003 discipline:
  // never mutate native text; only add classes/data-* and insert our own
  // namespaced overlay elements), so sibling scripts (pttl-, ptt-…) can
  // annotate the same rows without collisions.
  const PREFIX = 'pttf';
  const OVERLAY_CLASS = `${PREFIX}-overlay`;
  const BADGE_CLASS = `${PREFIX}-floor-badge`;
  const HUD_ID = `${PREFIX}-floor-hud`;
  const CANVAS_LAYER_ID = `${PREFIX}-canvas-layer`;

  const log = (...args) => console.log('[ptt-floor]', ...args);
  const warn = (...args) => console.warn('[ptt-floor]', ...args);

  // All terminal consumers use the bridge recognition rules.
  const parseComment = (text) => canvasApi.parseComment(text);

  // ── Status row parsing (ported from core/reading/status-row.ts) ──────────
  // Article-reading bottom status line:
  //   瀏覽 第 A/B 頁 (P%)　目前顯示: 第 X~Y 行 …
  // 「第 X~Y 行」 maps the visible rows back to absolute article line
  // numbers — the continuity signal the certain-or-silent rule needs.
  const ROW_RANGE_RE = /目前顯示:\s*第\s*0*(\d+)~0*(\d+)\s*行/;
  const PAGE_RE = /瀏覽\s*第\s*(\d{1,3})(?:\/(\d{1,3}))?\s*頁\s*\(\s*(\d{1,3})%\)/;

  const parseStatusRow = (text) => {
    const range = ROW_RANGE_RE.exec(text);
    if (!range) return null;
    const rowStart = parseInt(range[1], 10);
    const rowEnd = parseInt(range[2], 10);

    let pageIndex;
    let pageTotal;
    let percent;
    const page = PAGE_RE.exec(text);
    if (page) {
      pageIndex = parseInt(page[1], 10);
      pageTotal = page[2] !== undefined ? parseInt(page[2], 10) : undefined;
      percent = parseInt(page[3], 10);
    }
    const atEnd =
      percent === 100 || (pageTotal !== undefined && pageIndex === pageTotal);
    return { rowStart, rowEnd, pageIndex, pageTotal, percent, atEnd };
  };

  // ── FloorTracker (ported from core/reading/floor.ts) ────────────────────
  // Certain-or-silent rule: a comment on article line L has a certain floor
  // ONLY when lines 1..L have been continuously covered (no gap) — that
  // guarantees no comment above it was skipped. When continuity cannot be
  // proven (page jumps, scrolling back), report uncertain and let the badge
  // layer show 「?」. Never guess.
  class FloorTracker {
    constructor() {
      // articleLine → type; re-observing the same line overwrites, no double count.
      this.comments = new Map();
      // Disjoint covered intervals, sorted by start; adjacent (gap ≤1) merge.
      this.intervals = [];
      // Once the article end has been seen, remember the end line (max).
      this.endLine = null;
    }

    observe(lines, coverage, opts = {}) {
      for (const { articleLine, type } of lines) {
        this.comments.set(articleLine, type);
      }
      this.addInterval(coverage.start, coverage.end);
      if (opts.atEnd) {
        this.endLine =
          this.endLine === null ? coverage.end : Math.max(this.endLine, coverage.end);
      }
    }

    floorOf(articleLine) {
      const type = this.comments.get(articleLine);
      if (type === undefined) return null;
      if (!this.coversFrom1To(articleLine)) {
        return { type, certain: false, floor: null, typeIndex: null };
      }
      let floor = 0;
      let typeIndex = 0;
      for (const [line, t] of this.comments) {
        if (line <= articleLine) {
          floor++;
          if (t === type) typeIndex++;
        }
      }
      return { type, certain: true, floor, typeIndex };
    }

    totals() {
      let push = 0;
      let boo = 0;
      let arrow = 0;
      for (const t of this.comments.values()) {
        if (t === 'push') push++;
        else if (t === 'boo') boo++;
        else arrow++;
      }
      const seenFrom = this.intervals.length ? this.intervals[0][0] : null;
      const seenTo = this.intervals.length
        ? this.intervals[this.intervals.length - 1][1]
        : null;
      const complete = this.endLine !== null && this.coversFrom1To(this.endLine);
      return { push, boo, arrow, total: push + boo + arrow, complete, seenFrom, seenTo };
    }

    reset() {
      this.comments.clear();
      this.intervals = [];
      this.endLine = null;
    }

    // [1..line] fully covered by a single merged interval?
    coversFrom1To(line) {
      for (const [start, end] of this.intervals) {
        if (start <= 1 && end >= line) return true;
      }
      return false;
    }

    addInterval(start, end) {
      const all = [...this.intervals, [start, end]].sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const [s, e] of all) {
        const last = merged[merged.length - 1];
        if (last && s <= last[1] + 1) {
          last[1] = Math.max(last[1], e);
        } else {
          merged.push([s, e]);
        }
      }
      this.intervals = merged;
    }
  }

  // ── Overlay helpers (ADR-0003) ──────────────────────────────────────────
  const createOverlay = (tag = 'span') => {
    const el = document.createElement(tag);
    el.classList.add(OVERLAY_CLASS);
    return el;
  };

  const mountFloorOverlay = (element) => {
    // Body-level badges paint over the native preview inside #TermWindow.
    (canvasApi.canvas()?.closest('#TermWindow') ?? document.body).appendChild(element);
  };

  const TYPE_LABEL = { push: '推', boo: '噓', arrow: '→' };

  const renderFloorHud = (totals) => {
    let hud = document.getElementById(HUD_ID);
    if (!hud) {
      hud = createOverlay('div');
      hud.id = HUD_ID;
      mountFloorOverlay(hud);
    }
    const base = `推 ${totals.push}　噓 ${totals.boo}　→ ${totals.arrow}`;
    if (totals.complete) {
      hud.textContent = base;
      hud.title = '統計完整';
    } else {
      const range =
        totals.seenFrom !== null && totals.seenTo !== null
          ? `已見 ${totals.seenFrom}~${totals.seenTo} 行`
          : '尚未讀取';
      hud.textContent = `${base}（${range}）`;
      hud.title = '統計不完整：僅計入已連續閱讀的範圍';
    }
  };

  const removeFloorHud = () => {
    document.getElementById(HUD_ID)?.remove();
  };

  const injectCss = () => {
    if (document.getElementById(`${HUD_ID}-style`)) return;
    const style = document.createElement('style');
    style.id = `${HUD_ID}-style`;
    style.textContent = `
#${HUD_ID} {
  position: fixed; right: 8px; bottom: 8px; z-index: 2;
  background: rgba(0,0,0,0.72); color: #fff;
  padding: 4px 10px; border-radius: 4px;
  font: 12px/1.4 monospace; pointer-events: none; white-space: nowrap;
}
/* Use the gutter outside the canvas so badges never cover comment markers.
   Keep the badge layer below the native context menu. */
#${CANVAS_LAYER_ID} {
  position: fixed; left: 0; pointer-events: none; z-index: 2;
}
#${CANVAS_LAYER_ID} .${BADGE_CLASS} {
  position: absolute; right: 0; width: max-content;
  color: #f90; font-size: 12px; font-family: monospace;
}
#${CANVAS_LAYER_ID} .${BADGE_CLASS}-uncertain { color: #999; }
`;
    document.head.appendChild(style);
  };

  // ── Settings (Violentmonkey menu) ───────────────────────────────────────
  const SETTINGS_KEY = 'ptt-floor';
  const DEFAULTS = { badges: true, hud: true };

  const loadSettings = () => {
    try {
      const raw = GM_getValue(SETTINGS_KEY, null);
      if (raw === null || raw === undefined) return { ...DEFAULTS };
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (typeof parsed !== 'object' || parsed === null) return { ...DEFAULTS };
      return {
        badges: typeof parsed.badges === 'boolean' ? parsed.badges : DEFAULTS.badges,
        hud: typeof parsed.hud === 'boolean' ? parsed.hud : DEFAULTS.hud,
      };
    } catch {
      return { ...DEFAULTS };
    }
  };

  const saveSettings = (s) => {
    GM_setValue(SETTINGS_KEY, JSON.stringify(s));
  };

  // ── Controller (wiring ported from core/reading/reading.ts onScreen) ────
  const floor = new FloorTracker();
  // Row-0 text while viewing the article's first page: identity of the
  // article. A different header means the user switched articles → reset.
  let anchorHeader = null;

  const findStatusRow = (rows) => {
    for (const row of rows) {
      const status = parseStatusRow(row.text);
      if (status) return status;
    }
    return null;
  };

  // Shared row-processing core: article lifecycle (reset/anchor), comment
  // parsing, coverage observation and the HUD. rows: [{ index, text }]
  // come from the pttc bridge snapshot; badge rendering is mode-specific
  // and stays with the caller (handleCanvasSnapshot).
  const processRows = (rows) => {
    const status = findStatusRow(rows);

    // Floor lifecycle: reset when leaving an article (no status row) or
    // when switching articles (page 1 shows a different header).
    let justReset = false;
    if (!status) {
      floor.reset();
      anchorHeader = null;
      justReset = true;
    } else if (status.rowStart === 1) {
      const header = rows[0]?.text ?? '';
      if (header !== anchorHeader) {
        floor.reset();
        anchorHeader = header;
        justReset = true;
      }
    }

    const observations = [];
    const commentRows = [];

    for (const row of rows) {
      const c = parseComment(row.text);
      if (!c) continue;
      let line = null;
      if (status) {
        // Screen row N maps to article line rowStart + N (status line itself
        // sits at the bottom and is not part of the article numbering).
        line = status.rowStart + row.index;
        observations.push({ articleLine: line, type: c.type });
      }
      commentRows.push({ row, line });
    }

    if (status) {
      floor.observe(
        observations,
        { start: status.rowStart, end: status.rowEnd },
        { atEnd: status.atEnd },
      );
    }

    // Resolve floors AFTER observe(): the freshly merged coverage decides
    // certainty, and comments seen for the first time this snapshot shift
    // the floor numbers of rows below them.
    for (const cr of commentRows) {
      cr.info = cr.line === null ? null : floor.floorOf(cr.line);
    }

    if (settings.hud && status) {
      renderFloorHud(floor.totals());
    } else {
      removeFloorHud();
    }

    return { commentRows, justReset };
  };

  // ── Canvas adapter (window.pttc bridge) ─────────────────────────────────
  // The canvas engine paints the terminal into a <canvas> and produces no
  // row spans, so this script REQUIRES the ptt-lib-canvas bridge: when it
  // is ACTIVE it exposes reconstructed row texts and row geometry, and we
  // run the pipeline (processRows) drawing badges in the canvas gutter.
  // There is no DOM-engine fallback.
  // Bound by tryInit(); null until the bridge reports active.
  let canvasApi = null;
  // Latest snapshot rows: a settings toggle must re-render immediately, but
  // no snapshot arrives until the screen content changes again.
  let lastCanvasRows = null;

  const removeCanvasLayer = () => {
    document.getElementById(CANVAS_LAYER_ID)?.remove();
  };

  const positionCanvasLayer = (layer, rect) => {
    const gutterWidth = Math.max(0, rect.left - 4);
    layer.style.top = `${rect.top}px`;
    layer.style.width = `${gutterWidth}px`;

    // A clipped number could be mistaken for a different floor. Measure all
    // badge widths before updating visibility to keep layout reads together.
    const badges = Array.from(layer.children);
    const widths = badges.map((badge) => badge.getBoundingClientRect().width);
    badges.forEach((badge, index) => {
      badge.style.visibility = widths[index] > gutterWidth ? 'hidden' : '';
    });
  };

  const renderCanvasBadge = (layer, view, row, info) => {
    const badge = createOverlay('span');
    badge.classList.add(BADGE_CLASS);
    const pitch = view.rowHeight;
    badge.style.top = `${view.rowTop(row.index)}px`;
    badge.style.height = `${pitch}px`;
    badge.style.lineHeight = `${pitch}px`;
    if (info.certain) {
      badge.textContent = String(info.floor);
      badge.title = `第 ${info.typeIndex} ${TYPE_LABEL[info.type]}（樓層 ${info.floor}）`;
    } else {
      badge.textContent = '?';
      badge.title = '樓層不確定：未從文章開頭連續閱讀';
      badge.classList.add(`${BADGE_CLASS}-uncertain`);
    }
    layer.appendChild(badge);
  };

  const handleCanvasSnapshot = (rows) => {
    const { commentRows } = processRows(rows.map((text, index) => ({ index, text })));
    const view = canvasApi.viewport();
    if (!view) {
      removeCanvasLayer();
      return;
    }
    if (!settings.badges) return; // the layer exists only to carry badges

    // Rebuild the whole badge layer on EVERY snapshot: rows move, appear
    // and vanish as the app repaints the canvas, and stale overlays would
    // linger over the wrong rows. Remove-all/re-add is simple and correct —
    // position diffing buys nothing at ~24 rows per screen.
    let layer = document.getElementById(CANVAS_LAYER_ID);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = CANVAS_LAYER_ID;
      layer.classList.add(OVERLAY_CLASS);
      mountFloorOverlay(layer);
    }
    layer.textContent = ''; // drop stale badges from the previous snapshot

    for (const { row, line, info } of commentRows) {
      if (line === null || !info) continue;
      renderCanvasBadge(layer, view, row, info);
    }
    positionCanvasLayer(layer, view);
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
        settings.badges ? '樓層徽章：開' : '樓層徽章：關',
        () => toggleFeature('badges'),
      ),
      GM_registerMenuCommand(
        settings.hud ? '統計 HUD：開' : '統計 HUD：關',
        () => toggleFeature('hud'),
      ),
    );
  };

  const toggleFeature = (key) => {
    settings[key] = !settings[key];
    saveSettings(settings);
    if (key === 'badges' && !settings.badges) {
      removeCanvasLayer();
    }
    if (key === 'hud' && !settings.hud) removeFloorHud();
    // Re-render is unconditional, so the freshly re-enabled feature appears
    // even if the screen text has not changed. With the bridge there is no
    // DOM observer to flush — re-render from the last bridge snapshot.
    registerMenus();
    if (canvasApi && lastCanvasRows !== null) {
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
    log('started in canvas mode via pttc bridge (badges=%s hud=%s)',
      settings.badges, settings.hud);
    return true;
  };

  // ── Boot ────────────────────────────────────────────────────────────────
  const settings = loadSettings();
  injectCss();
  // Menus register regardless of bridge state: storage and the panel still
  // work; they just have nothing to act on until the bridge exists.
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
