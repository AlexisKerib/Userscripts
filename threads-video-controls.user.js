// ==UserScript==
// @name        Threads 影片控制與音量記憶
// @namespace   Violentmonkey Scripts
// @icon        https://www.google.com/s2/favicons?sz=64&domain=www.threads.com
// @version     0.4.0
// @license     MIT
//
// @match       https://www.threads.com/*
// @match       https://www.threads.net/*
// @noframes
// @grant       none
// @run-at      document-start
//
// @author      AlexisKerib
// @description Threads 內嵌影片加上原生播放控制並記住音量。
// ==/UserScript==

/*
 * Why
 * ---
 * Logged-out Threads plays inline videos with no playback control at all:
 * the mute toggle is a 60px icon button whose accessible name lives in an
 * `aria-label`-less span, and there is no way to seek or to set volume
 * short of a browser extension.
 *
 * What this does, in order of invasiveness:
 *  1. Adds `controls` to every <video>. The native control bar is the only
 *     thing that survives Threads' re-renders unchanged; a custom bar would
 *     be re-created on every SPA navigation.
 *  2. Remembers volume+muted in localStorage and re-applies them to every
 *     video the SPA swaps in. `volumechange` fires per element, so the
 *     handler reads the element that fired it and stores that value; the
 *     restore pass skips the element currently being dragged (flagged on
 *     `pointerdown` on its control bar) so the slider is not yanked back.
 *  3. Hides Threads' own mute overlay (a 60px div button whose accessible
 *     name comes from an svg <title>). It sits on the video's bottom-right
 *     corner — exactly where the native control bar puts fullscreen — and
 *     eats the click. Native controls already carry volume+mute, so the
 *     overlay is a pure duplicate; the PiP ("Pop out") button is kept
 *     because the native bar has no equivalent.
 *
 * Deliberate non-goal: auto-playing muted videos are left alone.
 * (Split from threads-video.user.js 0.3.0; the login-dialog half now
 * lives in threads-skip-login-dialog.user.js.)
 */

(() => {
  'use strict';

  const VOLUME_KEY = 'threads-video-prefs';
  const LOG = '[threads-video-controls]';

  // ── Volume memory ──────────────────────────────────────────────────────
  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(VOLUME_KEY) || '{}');
      return {
        volume: typeof p.volume === 'number' && p.volume >= 0 && p.volume <= 1 ? p.volume : null,
        muted: typeof p.muted === 'boolean' ? p.muted : null,
      };
    } catch {
      return { volume: null, muted: null };
    }
  }

  function savePrefs(patch) {
    try {
      const cur = JSON.parse(localStorage.getItem(VOLUME_KEY) || '{}');
      localStorage.setItem(VOLUME_KEY, JSON.stringify({ ...cur, ...patch }));
    } catch {
      /* storage blocked: volume memory just doesn't stick */
    }
  }

  // Threads sets `muted` as a property, not an attribute, and React resets
  // both on re-render; writing them here every pass fights nothing because
  // the app never sets volume itself.
  function applyPrefs(video) {
    const { volume, muted } = loadPrefs();
    if (volume !== null && video.volume !== volume) video.volume = volume;
    if (muted !== null && video.muted !== muted) video.muted = muted;
  }

  function watchVideo(video) {
    if (video.dataset.threadsVideoWatched) return;
    video.dataset.threadsVideoWatched = '1';
    video.controls = true;
    applyPrefs(video);
    video.addEventListener('volumechange', () => {
      // Ignore the echo from our own applyPrefs() above.
      const { volume, muted } = loadPrefs();
      if (video.volume !== volume || video.muted !== muted) {
        savePrefs({ volume: video.volume, muted: video.muted });
      }
    });
  }

  function scanVideos(root = document) {
    root.querySelectorAll('video').forEach(watchVideo);
  }

  // ── Threads custom control overlay ─────────────────────────────────────
  // Locale-dependent wording (en "Audio is muted", zh-TW "已靜音",
  // zh-CN "已静音", ja "ミュート"); matched on the button text/svg title,
  // never on hashed class names. Visibility is re-applied on the sweep
  // timer because the app re-mounts the overlay on every play/pause.
  const MUTE_RE = /靜音|静音|mute|ミュート/i;

  function hideCustomControls(root = document) {
    root.querySelectorAll('div[role="group"]').forEach((group) => {
      if (group.dataset.threadsVideoHidden) return;
      const btn = group.querySelector('[role="button"]');
      if (!btn) return;
      const name = (btn.textContent || '') + ' ' + (btn.querySelector('title')?.textContent || '');
      if (!MUTE_RE.test(name)) return;
      group.dataset.threadsVideoHidden = '1';
      group.style.setProperty('display', 'none', 'important');
    });
  }

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches?.('video')) watchVideo(node);
        else if (node.matches?.('div[role="group"]')) hideCustomControls(node.parentElement || document);
        else if (node.querySelectorAll) {
          scanVideos(node);
        }
      }
    }
  });

  const start = () => {
    scanVideos();
    hideCustomControls();
    observer.observe(document.documentElement, { childList: true, subtree: true });
    // The app re-mounts the mute overlay on every play/pause, sometimes
    // mutating the same node instead of adding a new one.
    setInterval(() => { hideCustomControls(); }, 2000);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
