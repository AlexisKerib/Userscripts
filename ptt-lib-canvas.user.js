// ==UserScript==
// @name PTT Lib Canvas
// @namespace Violentmonkey Scripts
// @icon https://www.google.com/s2/favicons?sz=64&domain=term.ptt.cc
// @author AlexisKerib
// @version 0.4.0
// @license MIT
// @match https://term.ptt.cc/*
// @grant GM_registerMenuCommand
// @grant unsafeWindow
// @noframes
// Hook before the first frame so the initial article and its author are captured.
// @run-at document-start
// ==/UserScript==

(() => {
  'use strict';

  // Violentmonkey gives each granted script a private window proxy.
  // The hook and the shared API belong to the terminal page itself.
  const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // ── What this is ────────────────────────────────────────────────────────
  // Library only, no annotations: term.ptt.cc's Canvas engine draws glyphs
  // straight to <canvas>, so the DOM-side feature scripts see nothing. This
  // script reconstructs the terminal screen by instrumenting canvas paints
  // into a virtual buffer and publishes it on window.pttc plus a
  // 'pttc:screen' CustomEvent. Feature scripts require this canvas bridge.

  const TAG = 'ptt-lib-canvas';
  const HOOK_MARKER = '__pttcFrameBridge';
  if (pageWindow.HTMLCanvasElement?.prototype.getContext?.[HOOK_MARKER]) return;
  // Raw paint events are replayed into the buffer once geometry locks, but a
  // page that never produces lockable geometry must not accumulate forever.
  const MAX_RAW_SAMPLES = 50000;

  // ── Paint-sample state (before geometry locks) ──────────────────────────
  const rawSamples = []; // ordered {k:'t'|'r', …} — order preserves the
  // background-then-glyph burst sequence, which the blank semantics rely on.
  const baselines = new Set(); // distinct fillText y (baselines)
  let minTextY = Infinity;

  // ── Locked geometry (all derived from the paint stream; the terminal is
  // user-configurable via termSize, so nothing is hardcoded) ──────────────
  let locked = false;
  let rowPitch = 0; // px per row band (40 live)
  let charPitch = 0; // px per halfwidth cell (20 live)
  let originX = 0; // x of column 0
  let firstRowTop = 0; // px y of row 0's top edge
  let firstBaseline = 0; // px y of row 0's alphabetic baseline
  let cols = 0;
  let rowsCount = 0;
  let termCanvas = null;
  let frameSource = null;
  const pendingFrames = new WeakMap();
  let buffer = null; // rowsCount × cols char arrays, ' ' = blank

  // ── Emission state ─────────────────────────────────────────────────────
  let settleTimer = 0;
  let resizeTimer = 0;
  let lastEmitText = null;
  let snapshot = null; // {rows: string[], ts}
  const subscribers = new Set();

  // ── Stats for the status menu command ───────────────────────────────────
  let textPaints = 0;
  let rectPaints = 0;
  let clearPaints = 0;
  let wrappedContexts = 0;
  let hookErrors = 0;
  let emits = 0;

  // ── Context hooking ─────────────────────────────────────────────────────
  // Wrapping getContext (not the methods on the prototype) is what makes the
  // hook survive the app's method caching: the per-context overrides are in
  // place before getContext returns, so whatever the app caches right after
  // init IS our recording wrapper. The per-context marker keeps re-gets of
  // the same context (the app may re-get) from double-recording.

  function wrapContext(ctx, canvas) {
    if (ctx[HOOK_MARKER]) return;
    try {
      ctx[HOOK_MARKER] = true;
    } catch (err) {
      return; // frozen context: cannot guarantee idempotency, stay out
    }
    wrappedContexts++;
    for (const name of ['fillText', 'fillRect', 'clearRect', 'drawImage']) {
      const orig = ctx[name];
      if (typeof orig !== 'function') continue;
      try {
        Object.defineProperty(ctx, name, {
          value(...args) {
            // Delegate first, record second: a recorder bug must never eat
            // the app's paint — a lost paint corrupts the visible screen.
            orig.apply(ctx, args);
            try {
              capturePaint(ctx, canvas, name, args);
            } catch (err) {
              hookErrors++;
            }
          },
          writable: true,
          configurable: true,
        });
      } catch (err) {
        hookErrors++;
      }
    }
  }

  function installGetContextHook() {
    const proto = pageWindow.HTMLCanvasElement?.prototype;
    if (!proto || typeof proto.getContext !== 'function') return;
    const origGetContext = proto.getContext;
    if (origGetContext[HOOK_MARKER]) return; // double injection (two copies)
    const hooked = function (...args) {
      const ctx = origGetContext.apply(this, args);
      if (ctx && String(args[0]).toLowerCase() === '2d' &&
          typeof ctx.fillText === 'function') {
        wrapContext(ctx, this);
      }
      return ctx;
    };
    try {
      hooked[HOOK_MARKER] = true;
      Object.defineProperty(proto, 'getContext', {
        value: hooked,
        writable: true,
        configurable: true,
      });
      console.info(`[${TAG}] canvas paint bridge installed`);
    } catch (err) {
      console.warn(`[${TAG}] could not hook getContext`, err);
    }
  }

  // ── Recording ───────────────────────────────────────────────────────────

  function isTerminalCanvas(canvas) {
    if (!canvas.isConnected) return false;
    if (canvas === termCanvas) return true;
    if (canvas !== document.querySelector('#TermWindow canvas')) return false;
    resetGeometry();
    if (termCanvas) layoutObserver?.unobserve(termCanvas);
    termCanvas = canvas;
    frameSource = null;
    return true;
  }

  function capturePaint(ctx, canvas, name, args) {
    if (name === 'drawImage') {
      const [source, x, y] = args;
      if (args.length !== 3 || x !== 0 || y !== 0 ||
          !(source instanceof HTMLCanvasElement) || source.isConnected ||
          source.width !== canvas.width || source.height !== canvas.height ||
          !isTerminalCanvas(canvas)) return;
      if (source !== frameSource || (locked &&
          (Math.round(canvas.width / charPitch) !== cols || Math.round(canvas.height / rowPitch) !== rowsCount))) {
        resetGeometry();
        frameSource = source;
      }
      const frame = pendingFrames.get(source);
      if (frame) {
        pendingFrames.delete(source);
        for (const [method, values, centered] of frame) {
          recordPaint(canvas, method, values, centered);
        }
        // The blit commits the detached buffer. Publish now so overlays can
        // update before the browser presents the new screen.
        settle();
      }
      return;
    }
    const direct = canvas.isConnected;
    if (direct && (!isTerminalCanvas(canvas) || frameSource)) return;
    let frame;
    if (!direct) {
      frame = pendingFrames.get(canvas);
      if (!frame) {
        const visible = termCanvas?.isConnected ? termCanvas : document.querySelector('#TermWindow canvas');
        if (!visible || canvas.width !== visible.width || canvas.height !== visible.height) return;
        frame = [];
        pendingFrames.set(canvas, frame);
      }
    }
    let centered = false;
    if (name === 'fillText') {
      const [glyph, x, y] = args;
      const matrix = ctx.getTransform?.();
      if (matrix) args = [glyph, matrix.a * x + matrix.c * y + matrix.e,
        matrix.b * x + matrix.d * y + matrix.f];
      centered = ctx.textAlign === 'center';
    }
    if (direct) {
      recordPaint(canvas, name, args, centered);
      scheduleSettle();
    }
    // PTT 3.0.3 draws text on a detached buffer. Only a subsequent full-size
    // blit to the terminal identifies its source; other canvases stay private.
    else {
      if (name !== 'fillText' && args[0] === 0 && args[1] === 0 &&
          args[2] === canvas.width && args[3] === canvas.height) frame.length = 0;
      if (frame.length < MAX_RAW_SAMPLES) frame.push([name, args, centered]);
    }
  }

  function recordPaint(canvas, name, args, centered) {
    if (name === 'fillText') recordText(canvas, args, centered);
    else recordRect(canvas, args, name === 'clearRect');
  }

  function recordText(canvas, args, centered) {
    textPaints++;
    const text = args[0];
    // The live app paints at FRACTIONAL coordinates (sub-pixel kerning /
    // DPR scaling: 560.00289, 220.01501 — verified live). Every raw y would
    // be a unique Set key, so the pitch derivation would see noise diffs
    // only and never lock. Quantize to integers at ingestion: the jitter
    // (±0.03px) rounds to the same cell value.
    const x = Math.round(+args[1]);
    const y = Math.round(+args[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (locked) {
      applyText(text, x, y, centered);
    } else {
      rawSamples.push({ k: 't', t: String(text), x, y, centered });
      if (rawSamples.length > MAX_RAW_SAMPLES) {
        rawSamples.splice(0, rawSamples.length - MAX_RAW_SAMPLES);
      }
      baselines.add(y);
      if (y < minTextY) minTextY = y;
    }
  }

  function recordRect(canvas, args, clear) {
    if (clear) clearPaints++;
    else rectPaints++;
    // Same fractional-coordinate quantization as recordText; also keeps
    // `h === rowPitch` band detection exact on the live site.
    const x = Math.round(+args[0]);
    const y = Math.round(+args[1]);
    const w = Math.round(+args[2]);
    const h = Math.round(+args[3]);
    if (![x, y, w, h].every(Number.isFinite)) return;
    if (locked) {
      applyRect(canvas, x, y, w, h, clear);
    } else {
      rawSamples.push({ k: 'r', x, y, w, h, c: clear });
      if (rawSamples.length > MAX_RAW_SAMPLES) {
        rawSamples.splice(0, rawSamples.length - MAX_RAW_SAMPLES);
      }
    }
  }

  // ── Geometry derivation ─────────────────────────────────────────────────
  // Most common positive diff between consecutive sorted values; ties go to
  // the smaller diff because the smaller one is the fundamental pitch —
  // multiples of it appear whenever cells/rows are skipped.
  function modeDiff(sorted) {
    const counts = new Map();
    for (let i = 1; i < sorted.length; i++) {
      const d = sorted[i] - sorted[i - 1];
      if (d > 0) counts.set(d, (counts.get(d) || 0) + 1);
    }
    let best = 0;
    let n = 0;
    for (const [d, c] of counts) {
      if (c > n || (c === n && d < best)) {
        best = d;
        n = c;
      }
    }
    return best;
  }

  function gcd(a, b) {
    while (b) [a, b] = [b, a % b];
    return a;
  }

  function tryLock() {
    if (locked) return;
    // < 2 distinct baselines: not enough evidence for a pitch, keep
    // buffering raw samples and do not emit anything yet.
    if (baselines.size < 2) return;
    const ys = [...baselines].sort((a, b) => a - b);
    // Sparse screens can paint only nonadjacent rows. Their baseline gaps
    // are multiples of the pitch, and the renderer centers text in each band.
    const sharedPitch = ys.reduce((pitch, y) => gcd(pitch, y - ys[0]),
      gcd(termCanvas.height, 2 * ys[0]));
    const rp = sharedPitch >= 8 && termCanvas.width % (sharedPitch / 2) === 0
      ? sharedPitch : modeDiff(ys);
    if (!rp) return;
    // charPitch comes from the FONT GEOMETRY INVARIANT, not from glyph
    // x-gaps: the app's terminal cell is 1:2 (halfwidth pitch = rowPitch/2
    // — verified live: 40/20), and glyph x positions CARRY proportional
    // advance drift (live gaps of 50/30 between cell-aligned runs), which
    // makes gap statistics unreliable (a login-art screen once derived
    // 720px). Band-fill widths were tried as a source but text screens
    // paint NO band fills at all. Validate divisibility against the
    // canvas; a mismatch means our 1:2 assumption is wrong for this app —
    // better to stay unlocked than to misplace every glyph.
    let cp = Math.round(rp / 2);
    if (cp < 4 || termCanvas.width % cp !== 0) return;

    // Absolute column mapping is still needed (feature scripts map screen
    // text to rows); the drift only shifts glyphs by ±half a column at
    // worst, which shows up as occasional extra spaces inside long ASCII
    // runs — harmless for the row-text parsing the family relies on.
    const rc = Math.round(termCanvas.height / rp);
    const cc = Math.round(termCanvas.width / cp);
    // Sanity cap: a pitch mis-derived from noise must not allocate a giant
    // buffer before real evidence arrives.
    if (rc < 1 || cc < 1 || rc > 4096 || cc > 4096) return;

    // Row grid anchors at the CANVAS TOP, not at the first painted row:
    // the live app has zero margin (canvas is exactly cols×rows cells,
    // band fills observed at y=0,40,80…), and row 0 is often EMPTY
    // (login-screen art leaves row 0 blank — the smallest baseline seen
    // was 60 = row 1). Deriving firstRowTop from the first painted
    // baseline would shift every row number by one on such screens.
    firstRowTop = 0;

    // The alphabetic baseline sits strictly inside the row band; a mod of 0
    // would clip every glyph, so fall back to half a pitch in that
    // degenerate case to keep the row math monotonic.
    let offset = ((minTextY % rp) + rp) % rp;
    if (offset <= 0 || offset >= rp) offset = rp / 2;

    rowPitch = rp;
    charPitch = cp;
    cols = cc;
    rowsCount = rc;
    // Column grid anchors at the CANVAS LEFT for the same reason: locking
    // mid-burst captured minTextX ≈ 280 (the art's leftmost stroke), which
    // silently dropped every glyph further left (「目前有【28167】」 vanished).
    // x=0 IS column 0.
    originX = 0;
    firstBaseline = firstRowTop + offset;
    buffer = blankBuffer();
    locked = true;

    // Replay everything buffered while geometry was unknown so the first
    // screen is not lost; raw order preserves background→glyph per burst,
    // which the blank semantics depend on.
    const pending = rawSamples.splice(0);
    baselines.clear();
    for (const s of pending) {
      if (s.k === 't') applyText(s.t, s.x, s.y, s.centered);
      else applyRect(termCanvas, s.x, s.y, s.w, s.h, s.c);
    }

    watchTermCanvas();
    layoutObserver?.observe(termCanvas);
    notifyLayout();
    publishGeometry();
  }

  // ── Buffer application (post-lock) ──────────────────────────────────────
  // Pragmatic East-Asian width guess: PTT screens are CJK + ASCII, so
  // everything above the CJK-radicals block (0x2E7F) is 2 cells, plus Hangul
  // Jamo (W). A wrong guess only misaligns the columns of that one row, it
  // can never corrupt the geometry.
  function isFullwidth(cp) {
    return cp > 0x2E7F || (cp >= 0x1100 && cp <= 0x115F);
  }

  function blankBuffer() {
    return Array.from({ length: rowsCount }, () => new Array(cols).fill(' '));
  }

  function applyText(text, x, y, centered) {
    const row = Math.round((y - firstBaseline) / rowPitch);
    if (row < 0 || row >= rowsCount) return;
    const str = String(text);
    // The renderer centers each glyph in its terminal cell or cell pair.
    const centerOffset = centered ? (isFullwidth(str.codePointAt(0)) ? 1 : 0.5) : 0;
    let col = Math.round((x - originX) / charPitch - centerOffset);
    // Glyphs arrive one char per fillText (verified live), but walk
    // code-point-wise anyway so astral-plane CJK does not split in half.
    for (let i = 0; i < str.length;) {
      const cp = str.codePointAt(i);
      const size = cp > 0xffff ? 2 : 1;
      if (col >= 0 && col < cols) {
        const ch = str.slice(i, i + size);
        buffer[row][col] = ch;
        // The second cell of a fullwidth glyph is a continuation, not a
        // space: keeping it '' makes the joined row string gap-free
        // (「作者」, not 「作 者」). Cell blanks (applyRect) write real
        // spaces, so only glyph continuations are ever ''.
        if (isFullwidth(cp) && col + 1 < cols) buffer[row][col + 1] = '';
      }
      col += isFullwidth(cp) ? 2 : 1;
      i += size;
    }
  }

  function applyRect(canvas, x, y, w, h, clear) {
    // Whole-canvas erase: the live app clears with fillRect(0, 0, W, H);
    // clearRect was never observed but is handled identically for safety.
    const byArea = canvas && w * h >= canvas.width * canvas.height;
    const byGeometry = x <= originX && y <= firstRowTop &&
      x + w >= originX + cols * charPitch &&
      y + h >= firstRowTop + rowsCount * rowPitch;
    if (byArea || byGeometry) {
      buffer = blankBuffer();
      return;
    }
    // Only single-row-band fills are cell blanks; other rects (cursor,
    // selection highlights, decorations) must not erase text.
    if (h !== rowPitch) return;
    const row = Math.round((y - firstRowTop) / rowPitch);
    if (row < 0 || row >= rowsCount) return;
    const start = Math.round((x - originX) / charPitch);
    const end = Math.min(cols, start + Math.max(1, Math.round(w / charPitch)));
    for (let c = Math.max(0, start); c < end; c++) buffer[row][c] = ' ';
  }

  // ── Canvas resize handling ──────────────────────────────────────────────
  // termSize changes rewrite canvas.width/height, and an attribute write
  // does not necessarily move layout, so a ResizeObserver is unreliable —
  // shadow the accessors instead.

  function watchTermCanvas() {
    const canvas = termCanvas;
    if (!canvas || canvas[HOOK_MARKER + 'Watched']) return;
    try {
      canvas[HOOK_MARKER + 'Watched'] = true;
    } catch (err) {
      return;
    }
    for (const prop of ['width', 'height']) {
      const desc = Object.getOwnPropertyDescriptor(
        HTMLCanvasElement.prototype, prop);
      if (!desc || typeof desc.get !== 'function' ||
          typeof desc.set !== 'function') continue;
      try {
        Object.defineProperty(canvas, prop, {
          configurable: true,
          get() {
            return desc.get.call(canvas);
          },
          set(value) {
            desc.set.call(canvas, value);
            scheduleResizeCheck();
          },
        });
      } catch (err) {
        hookErrors++;
      }
    }
  }

  function scheduleResizeCheck() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = 0;
      if (!locked || !termCanvas) return;
      if (Math.round(termCanvas.width / charPitch) !== cols ||
          Math.round(termCanvas.height / rowPitch) !== rowsCount) {
        // Re-derive from the next paint burst rather than patch: the font
        // pitch could change too (zoom), and partial patching would only
        // misalign cells.
        resetGeometry();
      }
    }, 0);
  }

  function resetGeometry() {
    locked = false;
    buffer = null;
    snapshot = null;
    lastEmitText = null;
    rawSamples.length = 0;
    baselines.clear();
    minTextY = Infinity;
    unpublishGeometry();
  }

  function scheduleSettle() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle, 50);
  }

  function settle() {
    clearTimeout(settleTimer);
    settleTimer = 0;
    // Colors are drawn in batches, so the first two baselines may be far apart.
    if (!locked) tryLock();
    if (!locked) return;
    // Trailing spaces are cell padding, not content — trim so feature
    // scripts parse clean row text.
    const rows = buffer.map((r) => r.join('').replace(/ +$/, ''));
    const text = rows.join('\n');
    // Duplicate repaints (multiple contexts re-paint the same screen) make
    // buffer writes idempotent; only a genuinely changed screen is emitted.
    if (text === lastEmitText) return;
    lastEmitText = text;
    snapshot = { rows, ts: Date.now() };
    emits++;
    try {
      window.dispatchEvent(new CustomEvent('pttc:screen', {
        detail: { rows: snapshot.rows, ts: snapshot.ts },
      }));
    } catch (err) {
      hookErrors++;
    }
    for (const cb of [...subscribers]) {
      try {
        cb(snapshot);
      } catch (err) {
        console.warn(`[${TAG}] screen subscriber threw`, err);
      }
    }
  }

  // Terminal recognition belongs to the paint bridge so every consumer accepts
  // the same blank-cell padding without changing each feature's eligibility.
  function parseComment(text) {
    const head = /^ *(推|噓|→) +([A-Za-z0-9]{1,12}) *: ?/.exec(text);
    if (!head) return null;
    const rest = text.slice(head[0].length);
    const tail = /\s+(?:(\d{1,3}(?:\.\d{1,3}){3}) )?(\d{2}\/\d{2}(?: \d{2}:\d{2})?)\s*$/.exec(rest);
    return { type: { '推': 'push', '噓': 'boo', '→': 'arrow' }[head[1]],
      id: head[2], content: (tail ? rest.slice(0, tail.index) : rest).replace(/\s+$/, ''),
      ip: tail?.[1], time: tail?.[2] };
  }

  function parseHeaderAuthor(text) {
    return /^ *作者\s+([A-Za-z0-9]{1,12})\b/.exec(text)?.[1] ?? null;
  }

  function viewport() {
    if (!locked || !termCanvas?.isConnected) return null;
    const rect = termCanvas.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0 && termCanvas.width > 0 && termCanvas.height > 0)) return null;
    const scaleY = rect.height / termCanvas.height;
    const pitch = rowPitch * scaleY;
    const top = firstRowTop * scaleY;
    const count = rowsCount;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height,
      rowHeight: pitch,
      rowTop: index => Number.isInteger(index) && index >= 0 && index < count
        ? top + index * pitch : null };
  }

  const layoutSubscribers = new Set();
  let layoutFrame = 0;
  function notifyLayout() {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      for (const cb of [...layoutSubscribers]) {
        try { cb(); } catch (err) { console.warn(`[${TAG}] layout subscriber threw`, err); }
      }
    });
  }
  const layoutObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(notifyLayout) : null;
  window.addEventListener('resize', notifyLayout);
  window.addEventListener('scroll', notifyLayout, true);

  // Each provider owns only its returned nodes. Disconnect during bridge writes
  // and compare node identity so old independently updated features cannot form
  // an observer feedback loop with this bridge.
  const menuProviders = new Map();
  let menuContext = null;
  let menuScheduled = false;
  const menuObserver = new MutationObserver(() => scheduleMenu());
  function observeMenus() {
    if (!menuProviders.size) return;
    const mount = document.getElementById('cmenuReact');
    if (!mount) {
      menuObserver.observe(document.documentElement, { childList: true, subtree: true });
      return;
    }
    menuObserver.observe(mount, { childList: true, subtree: true });
    // Ancestor child lists detect a replaced mount without watching unrelated UI.
    for (let parent = mount.parentElement; parent; parent = parent.parentElement) {
      menuObserver.observe(parent, { childList: true });
    }
  }
  function scheduleMenu() {
    if (menuScheduled) return;
    menuScheduled = true;
    queueMicrotask(() => { menuScheduled = false; reconcileMenu(); });
  }
  function reconcileMenu() {
    const menu = document.querySelector('#cmenuReact ul.dropdown-menu');
    menuObserver.disconnect();
    try {
      for (const entry of menuProviders.values()) {
        if (entry.dirty || entry.menu !== menu) {
          for (const node of entry.nodes) node.remove();
          try {
            entry.nodes = menuContext ? entry.provider(menuContext) ?? [] : [];
          } catch (err) {
            entry.nodes = [];
            console.warn(`[${TAG}] context-menu provider threw`, err);
          }
          entry.menu = menu;
          entry.dirty = false;
        }
        if (menu) for (const node of entry.nodes) {
          if (node.parentNode !== menu) menu.appendChild(node);
        }
      }
    } finally { observeMenus(); }
  }
  document.addEventListener('contextmenu', event => {
    if (!menuProviders.size) return;
    const cell = api.cellFromClientPoint(event.clientX, event.clientY);
    // Overlays and invisible link anchors intercept native canvas events. Use
    // viewport geometry plus the terminal host, never another feature's markers.
    const host = termCanvas?.closest('#TermWindow');
    const target = event.target;
    const inTerminal = target === termCanvas || host?.contains(target) ||
      target?.closest?.('#mainContainer a[href]');
    const text = cell && inTerminal ? api.rows()?.[cell.row] ?? '' : '';
    menuContext = cell && inTerminal ? { cell, text, comment: parseComment(text),
      headerAuthor: parseHeaderAuthor(text),
      close: () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) } : null;
    for (const entry of menuProviders.values()) entry.dirty = true;
    reconcileMenu();
  }, true);

  // ── Public API ──────────────────────────────────────────────────────────
  const api = {
    // Interface version of the whole pttc surface. Feature scripts compare
    // it against their PTTC_API_MIN before binding; bump when the published
    // shape changes (member added, semantics changed, member removed).
    // Separate from @version, which describes file changes, not the
    // contract: the script manager updates each script independently, so
    // stale-bridge mismatches are the normal failure mode, not the exception.
    api: 2,
    cols: null,
    rowsCount: null,
    rowPitch: null,
    charPitch: null,

    parseComment,
    parseHeaderAuthor,
    canvas() { return termCanvas?.isConnected ? termCanvas : null; },
    viewport,
    cellFromClientPoint(x, y) {
      const view = viewport();
      if (!view || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      return this.cellFromPoint((x - view.left) * termCanvas.width / view.width,
        (y - view.top) * termCanvas.height / view.height);
    },
    onLayout(cb) {
      if (typeof cb !== 'function') return () => {};
      layoutSubscribers.add(cb);
      return () => layoutSubscribers.delete(cb);
    },
    registerContextMenu(key, provider) {
      const old = menuProviders.get(key);
      if (old) for (const node of old.nodes) node.remove();
      const entry = { provider, nodes: [], menu: null, dirty: true };
      menuProviders.set(key, entry);
      observeMenus();
      scheduleMenu();
      return {
        refresh() { entry.dirty = true; reconcileMenu(); },
        unregister() {
          for (const node of entry.nodes) node.remove();
          if (menuProviders.get(key) === entry) menuProviders.delete(key);
          menuObserver.disconnect();
          observeMenus();
        },
      };
    },

    // Canvas mode reconstructed.
    active() {
      return locked && snapshot !== null;
    },

    // Current snapshot (array of row strings); null while inactive.
    rows() {
      return this.active() ? snapshot.rows.slice() : null;
    },

    // px y of a row's top edge — for overlay positioning.
    rowTop(index) {
      if (!locked || !Number.isInteger(index) ||
          index < 0 || index >= rowsCount) return null;
      return firstRowTop + index * rowPitch;
    },

    rowHeight() {
      return locked ? rowPitch : null;
    },

    // Canvas-space px (y measured from canvas top; the caller adds the
    // canvas offset) → cell. Half-open cells: a point must land inside the
    // grid, so exact bottom/right edges report null, not an off-screen cell.
    cellFromPoint(x, y) {
      if (!locked || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      const col = Math.floor((x - originX) / charPitch);
      const row = Math.floor((y - firstRowTop) / rowPitch);
      if (row < 0 || row >= rowsCount || col < 0 || col >= cols) return null;
      return { row, col };
    },

    // Subscribe to screen snapshots ({rows, ts}); returns unsubscribe.
    onScreen(cb) {
      if (typeof cb !== 'function') return () => {};
      subscribers.add(cb);
      return () => {
        subscribers.delete(cb);
      };
    },
  };

  function publishGeometry() {
    api.cols = cols;
    api.rowsCount = rowsCount;
    api.rowPitch = rowPitch;
    api.charPitch = charPitch;
  }

  function unpublishGeometry() {
    api.cols = null;
    api.rowsCount = null;
    api.rowPitch = null;
    api.charPitch = null;
  }

  // ── Boot ────────────────────────────────────────────────────────────────
  installGetContextHook();
  pageWindow.pttc = api;

  if (typeof GM_registerMenuCommand === 'function') {
    // Expose the status probe when the script manager supplies a menu.
    GM_registerMenuCommand('ptt-lib-canvas 狀態', () => {
      console.info(`[${TAG}]`, {
        mode: !locked ? 'canvas (geometry deriving)'
          : 'canvas',
        geometry: locked ? {
          cols, rowsCount, rowPitch, charPitch, originX, firstRowTop,
        } : null,
        paints: {
          text: textPaints,
          rect: rectPaints,
          clear: clearPaints,
          contexts: wrappedContexts,
          hookErrors,
        },
        emissions: emits,
        lastSnapshot: snapshot ? snapshot.rows.slice(0, 5) : null,
      });
    });
  }
})();
