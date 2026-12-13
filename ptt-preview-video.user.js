// ==UserScript==
// @name PTT Video Preview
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
// @grant GM_unregisterMenuCommand
// @noframes
// @run-at document-idle
// ==/UserScript==

(() => {
  'use strict';

  const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // CANVAS-ONLY: term.ptt.cc's default canvas engine is the sole supported
  // mode; the ptt-lib-canvas bridge (window.pttc) is a hard dependency.
  // Over a canvas there are no row spans and inline embeds cannot exist
  // (the terminal cannot reflow), so the hover float is the ONLY preview
  // mode. The old DOM-engine paths (ScreenObserver inline boxes, native
  // anchors, easy-reading gating) are gone.

  // Annotation discipline: our float carries the `pttv-` prefix (siblings
  // use pttf-/pttl-/ptts-/ptto-/ptti-/pttp-) so the scripts never collide.
  const PREFIX = 'pttv';
  const OVERLAY_CLASS = `${PREFIX}-overlay`;
  const HOVER_CLASS = `${PREFIX}-media-hover`;
  const STYLE_ID = `${PREFIX}-media-style`;

  const log = (...args) => console.log('[ptt-preview-video]', ...args);
  const warn = (...args) => console.warn('[ptt-preview-video]', ...args);

  // ── Media link resolution (ported from core/media/resolve.ts) ───────────
  // Pure functions: URL string → media descriptor. ONLY YouTube and Twitch
  // clips are handled here; images belong to the ptt-preview-image sibling
  // and are deliberately NOT resolved. Unrecognized or non-http(s) URLs
  // return null (conservative: never mis-open).
  const YT_ID_RE = /^[A-Za-z0-9_-]{6,}$/;
  const TWITCH_SLUG_RE = /^[A-Za-z0-9_-]+$/;

  const resolveYouTube = (u, host, href) => {
    let id = null;
    if (host === 'youtu.be') {
      id = u.pathname.split('/').filter(Boolean)[0] ?? null;
    } else if (
      host === 'www.youtube.com' ||
      host === 'youtube.com' ||
      host === 'm.youtube.com'
    ) {
      const parts = u.pathname.split('/').filter(Boolean);
      if (u.pathname === '/watch') id = u.searchParams.get('v');
      else if (parts[0] === 'shorts' || parts[0] === 'embed') id = parts[1] ?? null;
    }
    if (!id || !YT_ID_RE.test(id)) return null;

    // t=42s / t=42 → embed start seconds. Only positive values apply.
    // The start param only matters for the (removed) embed player; the
    // thumb is the same either way, but keep the descriptor complete.
    const t = u.searchParams.get('t');
    const seconds = t ? Number.parseInt(t, 10) : NaN;
    const start =
      Number.isFinite(seconds) && seconds > 0 ? `?start=${seconds}` : '';
    return {
      kind: 'embed',
      src: `https://www.youtube.com/embed/${id}${start}`,
      href,
      thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    };
  };

  const resolveTwitch = (u, host, href) => {
    let slug = null;
    if (host === 'clips.twitch.tv') {
      slug = u.pathname.split('/').filter(Boolean)[0] ?? null;
    } else if (host === 'www.twitch.tv' || host === 'twitch.tv') {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length === 3 && parts[1] === 'clip') slug = parts[2];
    }
    if (!slug || !TWITCH_SLUG_RE.test(slug)) return null;
    // Twitch embeds REQUIRE the parent domain or the embed player refuses
    // load. Kept for descriptor completeness: hover mode shows nothing for
    // Twitch (no thumbnail endpoint exists), so the src is never rendered.
    return {
      kind: 'embed',
      src: `https://clips.twitch.tv/embed?clip=${slug}&parent=${location.hostname}`,
      href,
    };
  };

  const resolveMediaUrl = (url) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

    const host = u.hostname.toLowerCase();

    const yt = resolveYouTube(u, host, url);
    if (yt) return yt;

    const twitch = resolveTwitch(u, host, url);
    if (twitch) return twitch;

    return null;
  };

  // ── Settings ────────────────────────────────────────────────────────────
  // GM storage key `ptt-preview-video`: {enabled}.
  const settings = (() => {
    const KEY = 'ptt-preview-video';
    const DEFAULTS = { enabled: true };
    const load = () => {
      try {
        const raw = GM_getValue(KEY, null);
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
    const save = (s) => GM_setValue(KEY, JSON.stringify(s));
    return { ...load(), save };
  })();

  const failed = new Set(); // load-failed hrefs: never retried, so a dead
  // thumbnail doesn't get re-attempted on every mouse move.
  let hoverBox = null;
  let stopPositioningHover = null;

  const injectCss = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.${HOVER_CLASS} {
  position: fixed; width: max-content; z-index: 2147483500; pointer-events: none;
  background: rgba(0,0,0,0.75); padding: 4px; border-radius: 3px;
}
.${HOVER_CLASS} img { display: block; max-width: 40vw; max-height: 40vh; }
`;
    document.head.appendChild(style);
  };

  const removeHover = () => {
    stopPositioningHover?.();
    stopPositioningHover = null;
    if (hoverBox) hoverBox.remove();
    hoverBox = null;
  };

  const fitHoverAxis = (point, size, viewport) => {
    const gap = 12;
    const margin = 4;
    const limit = Math.max(margin, viewport - size - margin);
    const after = point + gap;
    const before = point - gap - size;
    return Math.min(limit, Math.max(margin, after > limit && before >= margin ? before : after));
  };

  // ── Hover float construction ────────────────────────────────────────────
  // The canvas hover path's ONLY output: one floating box under the cursor,
  // capped at 40vw/40vh, holding the YouTube thumbnail. Twitch has no
  // thumbnail endpoint, and an embed player cannot exist over a canvas —
  // nothing is shown for Twitch clips.
  const showHover = (ref, { clientX, clientY }) => {
    removeHover();
    if (!ref?.thumb || document.documentElement.dataset.pttlPreviewTier === 'black') return;
    if (failed.has(ref.href)) return;

    const box = document.createElement('div');
    box.classList.add(OVERLAY_CLASS, HOVER_CLASS);
    const img = document.createElement('img');
    const updatePosition = () => {
      if (hoverBox !== box) return;
      const { width, height } = box.getBoundingClientRect();
      box.style.left = `${fitHoverAxis(clientX, width, window.innerWidth)}px`;
      box.style.top = `${fitHoverAxis(clientY, height, window.innerHeight)}px`;
    };
    // The unloaded thumbnail is smaller than the final image.
    img.addEventListener('load', updatePosition, { once: true });
    img.addEventListener('error', () => {
      failed.add(ref.href);
      if (hoverBox === box) removeHover();
    });
    box.appendChild(img);
    document.body.appendChild(box);
    hoverBox = box;
    img.src = ref.thumb;
    updatePosition();
    window.addEventListener('resize', updatePosition);
    stopPositioningHover = () => window.removeEventListener('resize', updatePosition);
  };

  // ── Canvas hover mode (pttc bridge) ──────────────────────────────────────
  // Bare canvas cells have no link target. Fall back to the reconstructed row.
  const URL_RE = /https?:\/\/\S+/g;

  // The bridge reconstructs rows by accumulating per-glyph advances, so long
  // ASCII runs may contain occasional extra spaces ("drift") that split a URL
  // across the row text. URL characters never include spaces, so when the
  // plain match fails for the hovered column we retry on the space-stripped
  // text and map the match back to the ORIGINAL row span — the extracted href
  // is the original text with the drift spaces removed.
  const canvasUrlAt = (rowText, col) => {
    URL_RE.lastIndex = 0;
    let m;
    while ((m = URL_RE.exec(rowText)) !== null) {
      if (col >= m.index && col < m.index + m[0].length) return m[0];
    }
    if (!rowText.includes(' ')) return null;
    let stripped = '';
    const toOrig = []; // stripped index → original index
    for (let i = 0; i < rowText.length; i++) {
      if (rowText[i] !== ' ') {
        toOrig.push(i);
        stripped += rowText[i];
      }
    }
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(stripped)) !== null) {
      const origStart = toOrig[m.index];
      const origEnd = toOrig[m.index + m[0].length - 1] + 1; // exclusive
      if (col >= origStart && col < origEnd) {
        return rowText.slice(origStart, origEnd).replace(/ /g, '');
      }
    }
    return null;
  };

  // ── Canvas adapter (window.pttc bridge) ──────────────────────────────────
  // There is no DOM-engine fallback. Bound by tryInit(); null until the
  // bridge reports active.
  let canvasApi = null;
  let canvasHoverEl = null;

  const onCanvasMouseMove = (e) => {
    if (!settings.enabled) return;
    const cell = canvasApi.cellFromClientPoint(e.clientX, e.clientY);
    if (!cell) {
      removeHover();
      return;
    }
    const rows = canvasApi.rows();
    const rowText = rows ? rows[cell.row] : null;
    const url = typeof rowText === 'string' ? canvasUrlAt(rowText, cell.col) : null;
    // Drift fallback: a long ASCII run can carry a stray interior space, so
    // the plain match above may be a URL fragment that does not resolve
    // (live rows have come out clean, but be safe). Retry on the
    // space-stripped row, mapping the column through the same removal.
    const candidates = url ? [url] : [];
    if (typeof rowText === 'string' && rowText.includes(' ')) {
      const stripped = rowText.replace(/ /g, '');
      let mapped = 0;
      for (let i = 0; i < cell.col && i < rowText.length; i++) {
        if (rowText[i] !== ' ') mapped++;
      }
      const alt = canvasUrlAt(stripped, mapped);
      if (alt && alt !== url) candidates.push(alt);
    }
    const picked = candidates.find((u) => resolveMediaUrl(u) && !failed.has(u)) ?? null;
    if (!picked) {
      removeHover();
      return;
    }
    const ref = resolveMediaUrl(picked);
    // Hover-only under canvas: no inline embeds, no clicks (the float is
    // pointer-events: none). showHover drops Twitch clips (no thumbnail)
    // and yields nothing for image URLs (resolveMediaUrl returns null for
    // them — images belong to the ptt-preview-image sibling).
    showHover(ref, e);
  };

  const onCanvasMouseOut = () => removeHover();

  // ── Menu commands ───────────────────────────────────────────────────────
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
        settings.enabled ? '影片預覽：開' : '影片預覽：關',
        () => {
          settings.enabled = !settings.enabled;
          settings.save(settings);
          if (!settings.enabled) removeHover();
          registerMenus();
        },
      ),
    );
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
  // Bind the pttc adapter and the canvas hover listeners if the bridge is
  // already active.
  const tryInit = () => {
    if ((pageWindow.pttc?.api ?? 0) < PTTC_API_MIN) return false;
    if (!pageWindow.pttc?.active?.()) return false;
    canvasApi = pageWindow.pttc;
    canvasHoverEl =
      canvasApi.canvas();
    if (!canvasHoverEl) return false; // nothing to map events onto (yet)
    document.addEventListener('mousemove', event => {
      if (event.target === canvasApi.canvas()) onCanvasMouseMove(event);
    });
    document.addEventListener('mouseout', event => {
      if (event.target === canvasApi.canvas()) onCanvasMouseOut(event);
    });
    const root = document.querySelector('#mainContainer') ?? canvasHoverEl.closest('#TermWindow');
    const terminalLink = (event) => event.target.closest?.('a[href]');
    root?.addEventListener('mouseover', (event) => {
      const link = terminalLink(event);
      if (settings.enabled && link && !link.contains(event.relatedTarget)) {
        showHover(resolveMediaUrl(link.href), event);
      }
    });
    root?.addEventListener('mouseout', (event) => {
      const link = terminalLink(event);
      if (link && !link.contains(event.relatedTarget)) removeHover();
    });
    document.addEventListener('pttl:preview-blocked', removeHover);
    log('started in canvas hover mode via pttc bridge (enabled=%s)', settings.enabled);
    return true;
  };

  // ── Boot ────────────────────────────────────────────────────────────────
  injectCss();
  // Menus register regardless of bridge state: the storage toggle still
  // works; it just has nothing to act on until the bridge exists.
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
