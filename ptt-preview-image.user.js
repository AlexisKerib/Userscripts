// ==UserScript==
// @name PTT Image Preview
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
  // Over a canvas there are no row spans and inline previews cannot exist
  // (the terminal cannot reflow), so the hover float is the ONLY preview
  // mode. The float binds to the app's own per-link anchors and defers to
  // the app's built-in MediaPreviewer for hosts it already covers. The old
  // DOM-engine paths are gone.

  // Annotation discipline: our float carries the `pttp-` prefix (siblings
  // use pttf-/pttl-/ptts-/ptto-/ptti-) so the scripts never collide.
  const PREFIX = 'pttp';
  const OVERLAY_CLASS = `${PREFIX}-overlay`;
  const HOVER_CLASS = `${PREFIX}-media-hover`;
  const STYLE_ID = `${PREFIX}-media-style`;

  const log = (...args) => console.log('[ptt-preview]', ...args);
  const warn = (...args) => console.warn('[ptt-preview]', ...args);

  // ── Media link resolution (ported from core/media/resolve.ts) ───────────
  // Pure functions: URL string → media descriptor. Unrecognized or non-http(s)
  // URLs return null (conservative: never mis-open). imgur multi-image
  // gallery links are deliberately NOT resolved: hover mode is a single
  // float with no way to expand N images, so they stay as plain links.
  // YouTube/Twitch belong to a sibling script and are NOT ported here.
  const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif)$/i;
  const IMGUR_ID_RE = /^[A-Za-z0-9]+$/;

  // imgur single-image page link (no extension): known limit — without an
  // API call we cannot tell whether the id is an animated gif, so we always
  // preview it as a static .jpg. gif→mp4 is only guaranteed for direct
  // i.imgur.com/{id}.gif(v) links.
  const resolveImgur = (u, host, href) => {
    if (host === 'i.imgur.com') {
      // imgur gifs always have a much smaller mp4 rendition (gif→mp4).
      const m = /^\/([A-Za-z0-9]+)\.(gifv?|jpe?g|png|webp|avif)$/i.exec(u.pathname);
      if (!m) return null;
      if (/^gifv?$/i.test(m[2])) {
        return { kind: 'video', src: `https://i.imgur.com/${m[1]}.mp4`, href };
      }
      return { kind: 'image', src: href, href };
    }
    if (host === 'imgur.com' || host === 'www.imgur.com' || host === 'm.imgur.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      // Album/gallery links (…/a/{id}, …/gallery/{id}) intentionally return
      // null → no preview, no network call.
      if (parts.length === 1) {
        const id = parts[0].replace(IMAGE_EXT_RE, '');
        if (!IMGUR_ID_RE.test(id)) return null;
        return { kind: 'image', src: `https://i.imgur.com/${id}.jpg`, href };
      }
    }
    return null;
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

    const imgur = resolveImgur(u, host, url);
    if (imgur) return imgur;

    // Taiwan PTT image hosts whose EXTENSIONLESS short links redirect to an
    // HTML viewer page, not the image (probed 2026-10): i.verb.tw/{id} →
    // img.verb.tw/view/{id}, l|i.urusai.cc/{id} → HTML. The direct image is
    // served at {host}/{id}.jpg, so rewrite the short link to it. Extension
    // forms are already covered by the generic branch below. i.mopix.cc has
    // no extensionless form (404), nothing to rewrite there.
    const SHORTLINK_HOSTS = {
      'i.verb.tw': 'https://i.verb.tw',
      'l.urusai.cc': 'https://i.urusai.cc',
      'i.urusai.cc': 'https://i.urusai.cc',
    };
    if (host in SHORTLINK_HOSTS) {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length === 1 && IMGUR_ID_RE.test(parts[0])) {
        return { kind: 'image', src: `${SHORTLINK_HOSTS[host]}/${parts[0]}.jpg`, href: url };
      }
    }

    // pbs.twimg.com encodes the format in a query parameter, no extension.
    if (host === 'pbs.twimg.com' && u.searchParams.get('format')) {
      return { kind: 'image', src: url, href: url };
    }

    // Generic: path ends in an image extension (covers meee & any host).
    if (IMAGE_EXT_RE.test(u.pathname)) {
      return { kind: 'image', src: url, href: url };
    }

    return null;
  };

  // ── Hover float construction ────────────────────────────────────────────
  // The hover path's ONLY output: one floating box under the cursor, capped
  // at 40vw/40vh, holding an img or an autoplay muted mp4 video.
  const makeAutoplayVideo = (src) => {
    const video = document.createElement('video');
    // Image hosts commonly block hotlinks by Referer (imgur answers 403 to
    // term.ptt.cc); no-referrer is what makes the request look first-party
    // (verified live: imgur errors with the default policy, loads without).
    video.referrerPolicy = 'no-referrer';
    video.src = src;
    video.muted = true;
    video.loop = true;
    video.autoplay = true;
    video.playsInline = true;
    return video;
  };

  // ── Settings ────────────────────────────────────────────────────────────
  // GM storage key `ptt-preview-image`: {enabled, upstreamFirst}. Unknown keys
  // stored by older versions (the imgur API client id) are ignored, not
  // rejected.
  const settings = (() => {
    const KEY = 'ptt-preview-image';
    const DEFAULTS = { enabled: true, upstreamFirst: true };
    const load = () => {
      try {
        const raw = GM_getValue(KEY, null);
        if (raw === null || raw === undefined) return { ...DEFAULTS };
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (typeof parsed !== 'object' || parsed === null) return { ...DEFAULTS };
        return {
          enabled:
            typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULTS.enabled,
          upstreamFirst:
            typeof parsed.upstreamFirst === 'boolean'
              ? parsed.upstreamFirst
              : DEFAULTS.upstreamFirst,
        };
      } catch {
        return { ...DEFAULTS };
      }
    };
    const save = (s) => GM_setValue(KEY, JSON.stringify(s));
    return { ...load(), save };
  })();

  // Throttle failed hovers without suppressing a temporary failure until reload.
  const failedUntil = new Map();
  const RETRY_DELAY_MS = 10000;
  let hoverBox = null;
  let stopWatchingHover = null;

  const injectCss = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.${HOVER_CLASS} {
  position: fixed; width: max-content; z-index: 2147483500; pointer-events: none;
  background: rgba(0,0,0,0.75); padding: 4px; border-radius: 3px;
}
.${HOVER_CLASS} img, .${HOVER_CLASS} video { display: block; max-width: 40vw; max-height: 40vh; }
`;
    document.head.appendChild(style);
  };

  const removeHover = () => {
    stopWatchingHover?.();
    stopWatchingHover = null;
    const video = hoverBox?.querySelector('video');
    if (video && !video.paused) video.pause();
    if (hoverBox) hoverBox.remove();
    hoverBox = null;
  };

  const fitHoverAxis = (point, size, viewport) => {
    const gap = 12;
    const margin = 4;
    const limit = Math.max(margin, viewport - size - margin);
    const after = point + gap;
    const before = point - gap - size;
    const start = after > limit && before >= margin ? before : after;
    return Math.min(limit, Math.max(margin, start));
  };

  const showHover = (ref, { clientX, clientY }, anchor) => {
    removeHover();
    // Single float only: image or video directly. Album refs never reach
    // here (resolveMediaUrl returns null for them).
    if (ref.kind !== 'image' && ref.kind !== 'video') return;
    const src = ref.src;
    if (!src) return;

    const box = document.createElement('div');
    box.classList.add(OVERLAY_CLASS, HOVER_CLASS);
    if (ref.kind === 'video') {
      box.appendChild(makeAutoplayVideo(src));
    } else {
      const img = document.createElement('img');
      // Verb requires a Referer for embeds. Send only the terminal origin.
      // Imgur and other hosts can reject hotlinks that carry a Referer.
      img.referrerPolicy = new URL(src).hostname === 'i.verb.tw' ? 'strict-origin' : 'no-referrer';
      img.src = src;
      img.addEventListener('error', () => {
        failedUntil.set(ref.href, Date.now() + RETRY_DELAY_MS);
        if (hoverBox === box) removeHover();
      });
      box.appendChild(img);
    }
    document.body.appendChild(box);
    hoverBox = box;

    const updatePosition = () => {
      const { width, height } = box.getBoundingClientRect();
      box.style.left = `${fitHoverAxis(clientX, width, window.innerWidth)}px`;
      box.style.top = `${fitHoverAxis(clientY, height, window.innerHeight)}px`;
    };
    updatePosition();
    // The box can grow after image or video metadata arrives.
    const resizeObserver = new ResizeObserver(updatePosition);
    resizeObserver.observe(box, { box: 'border-box' });
    window.addEventListener('resize', updatePosition);

    // A terminal repaint can remove the hovered anchor without a mouseout.
    const linkObserver = new MutationObserver(() => {
      if (anchor.isConnected && delegateRoot.contains(anchor) && anchor.href === ref.href) return;
      if (currentAnchor === anchor) currentAnchor = null;
      removeHover();
    });
    linkObserver.observe(delegateRoot, { childList: true, subtree: true });
    linkObserver.observe(anchor, { attributes: true, attributeFilter: ['href'] });
    stopWatchingHover = () => {
      resizeObserver.disconnect();
      linkObserver.disconnect();
      window.removeEventListener('resize', updatePosition);
    };
  };

  // ── Upstream hover-preview deference ────────────────────────────────────
  // The app (pref `enableMediaPreviewer`, internal alias `enableLinkHoverPreview`,
  // legacy `enablePicPreview`) shows its OWN hover preview from the very same
  // anchors. Showing ours on top of it is the reported bug, so we read the
  // app's prefs READ-ONLY and skip our float for links it already covers. We
  // never write this key — the app owns it. Defaults mirror the app bundle
  // (v3.0.3): previewer ON, whitelist-only ON.
  const NATIVE_PREFS_KEY = 'pttchrome.pref.v1';
  // App bundle default (exact list); used when the pref or the whole key is
  // missing.
  const DEFAULT_TRUSTED_DOMAINS = [
    'imgur.com', 'imgtok.com', 'meee.com.tw', 'duk.tw', 'upload.cc',
    'ibb.co', 'imgbb.com', 'postimg.cc', 'twimg.com', 'gyazo.com',
  ];

  // The app stores booleans, or "true"/"false" strings depending on the
  // settings path; anything else falls back to the default.
  const asBool = (v, fallback) =>
    typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : fallback;

  // Cache the parsed prefs keyed on the raw string: live edits in the app's
  // settings still take effect (raw changes → reparse) without a JSON.parse
  // on every hover.
  let nativePrefsRaw;
  let nativePrefsValue = null;
  const readNativePrefs = () => {
    let raw = null;
    try {
      raw = localStorage.getItem(NATIVE_PREFS_KEY);
    } catch {
      raw = null; // storage disabled → defaults
    }
    if (raw === nativePrefsRaw && nativePrefsValue) return nativePrefsValue;
    let values = null;
    try {
      const parsed = raw ? JSON.parse(raw) : null;
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.values &&
        typeof parsed.values === 'object'
      ) {
        values = parsed.values;
      }
    } catch {
      values = null; // corrupt JSON → defaults
    }
    const v = values ?? {};
    nativePrefsValue = {
      enabled: asBool(
        v.enableMediaPreviewer ?? v.enableLinkHoverPreview ?? v.enablePicPreview,
        true,
      ),
      whitelistOnly: asBool(v.picPreviewWhitelistOnly, true),
      trusted: Array.isArray(v.picPreviewTrustedDomains)
        ? v.picPreviewTrustedDomains
            .filter((d) => typeof d === 'string' && d)
            .map((d) => d.toLowerCase())
        : DEFAULT_TRUSTED_DOMAINS,
    };
    nativePrefsRaw = raw;
    return nativePrefsValue;
  };

  const upstreamWouldPreview = (href) => {
    const prefs = readNativePrefs();
    if (!prefs.enabled) return false;
    if (!prefs.whitelistOnly) return true; // whitelist off → app previews any host
    let host;
    try {
      host = new URL(href).hostname.toLowerCase();
    } catch {
      return false;
    }
    return prefs.trusted.some((d) => host === d || host.endsWith(`.${d}`));
  };

  // ── Hover mode (delegated to the app's link anchors) ────────────────────
  // In canvas mode the app overlays an invisible <a> per terminal link inside
  // #mainContainer; those anchors sit above the canvas and inherit pointer
  // events, so a canvas mousemove NEVER fires over a link cell (measured: 0
  // canvas mousemove / 1 anchor mouseover on a real hover). We therefore
  // delegate mouseover/mouseout on a stable ancestor and read anchor.href
  // directly; the app recreates the anchors on every render, so delegation
  // (not per-anchor binding) is required. We never preventDefault or
  // stopPropagation here — the app's own click and hover behavior must survive.
  let delegateRoot = null;
  let currentAnchor = null;

  const anchorFrom = (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return null;
    const a = t.closest('a[href]');
    return a && delegateRoot.contains(a) ? a : null;
  };

  const onAnchorMouseOver = (e) => {
    const anchor = anchorFrom(e);
    if (!anchor || anchor === currentAnchor) return; // re-entering the same anchor
    currentAnchor = anchor;
    if (!settings.enabled || document.documentElement.dataset.pttlPreviewTier === 'black') return;
    const href = anchor.href;
    const ref = resolveMediaUrl(href);
    if (!ref || (failedUntil.get(href) ?? 0) > Date.now()) return;
    failedUntil.delete(href);
    // The app previews this host itself → showing ours too is the reported
    // double-preview bug. Defer to it (unless the user opted out).
    if (settings.upstreamFirst && upstreamWouldPreview(href)) return;
    showHover(ref, e, anchor);
  };

  const onAnchorMouseOut = (e) => {
    const anchor = anchorFrom(e);
    if (!anchor) return;
    if (anchor.contains(e.relatedTarget)) return; // still inside the same anchor
    if (anchor === currentAnchor) currentAnchor = null;
    removeHover();
  };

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
        settings.enabled ? '圖片預覽：開' : '圖片預覽：關',
        () => {
          settings.enabled = !settings.enabled;
          settings.save(settings);
          if (!settings.enabled) removeHover();
          registerMenus();
        },
      ),
    );
    menuIds.push(
      GM_registerMenuCommand(
        settings.upstreamFirst ? '上游預覽優先：開' : '上游預覽優先：關',
        () => {
          settings.upstreamFirst = !settings.upstreamFirst;
          settings.save(settings);
          registerMenus();
        },
      ),
    );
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
  // Bind the anchor delegation if the pttc bridge is already active.
  const tryInit = () => {
    if ((pageWindow.pttc?.api ?? 0) < PTTC_API_MIN) return false;
    if (!pageWindow.pttc?.active?.()) return false;
    delegateRoot =
      document.querySelector('#mainContainer') ??
      document.querySelector('#TermWindow') ??
      document;
    delegateRoot.addEventListener('mouseover', onAnchorMouseOver);
    delegateRoot.addEventListener('mouseout', onAnchorMouseOut);
    document.addEventListener('pttl:preview-blocked', () => {
      currentAnchor = null;
      removeHover();
    });
    log('started in canvas hover mode via pttc bridge (enabled=%s)', settings.enabled);
    return true;
  };

  // ── Boot ────────────────────────────────────────────────────────────────
  injectCss();
  // Menus register regardless of bridge state: the storage toggles still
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
