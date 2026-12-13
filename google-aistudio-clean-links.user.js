// ==UserScript==
// @name        Google AI Studio Clean Links
// @namespace   Violentmonkey Scripts
// @version     0.1.0
// @icon        https://www.google.com/s2/favicons?sz=64&domain=aistudio.google.com
//
// @match       https://aistudio.google.com/*
// @noframes
// @grant        GM_xmlhttpRequest
// @connect      vertexaisearch.cloud.google.com
// @run-at      document-idle
//
// @author      AlexisKerib
// @description Rewrites Google redirect links in AI Studio answers to the real destination URL.
// ==/UserScript==

/*
 * Two kinds of redirect show up in AI Studio answers:
 *
 *   1. google.com/url?q=<encoded>         - the destination is right there
 *   2. vertexaisearch.cloud.google.com/... - a HEAD request reveals the final
 *                                             URL in `finalUrl`
 *
 * Both are unwrapped in place, so copying a citation link yields the real
 * target. Answers render lazily, so the sweep re-runs (debounced) whenever
 * the DOM changes. Anchors already handled are remembered, and each opaque
 * href is resolved with a single request no matter how many anchors use it.
 *
 * Inspired by "Replace Google AI Studio redirect links with actual links
 * (Link Auto-cleaner)" by ReporterX
 * (https://greasyfork.org/zh-TW/scripts/547584).
 */

(() => {
  'use strict';

  if (window.top !== window) return;
  if (location.hostname !== 'aistudio.google.com') return;

  const LOG = '[aistudio-clean-links]';
  const log = (...args) => console.log(LOG, ...args);
  const warn = (...args) => console.warn(LOG, ...args);

  const handled = new WeakSet(); // anchors already swept
  const resolved = new Map(); // href -> destination, for reuse
  const inFlight = new Map(); // href -> anchors waiting for that response
  const isHttp = (url) => /^https?:\/\//i.test(url);

  /** google.com/url?q=... -> the wrapped destination. */
  function unwrapGoogleRedirect(href) {
    try {
      const dest = new URL(href).searchParams.get('q');
      return dest && isHttp(dest) ? dest : null;
    } catch (e) {
      return null;
    }
  }

  /** Resolve an opaque vertexaisearch link: once per href, reused after. */
  function unwrapVertexRedirect(href, anchor) {
    if (resolved.has(href)) {
      anchor.href = resolved.get(href);
      return;
    }
    if (inFlight.has(href)) {
      inFlight.get(href).add(anchor);
      return;
    }
    inFlight.set(href, new Set([anchor]));
    GM_xmlhttpRequest({
      method: 'HEAD',
      url: href,
      onload(res) {
        const anchors = inFlight.get(href) || new Set();
        inFlight.delete(href);
        const finalUrl = res.finalUrl;
        if (!finalUrl || !isHttp(finalUrl) || finalUrl === href) return;
        resolved.set(href, finalUrl);
        for (const a of anchors) a.href = finalUrl;
        log('resolved ->', finalUrl);
      },
      onerror(err) {
        inFlight.delete(href);
        warn('could not resolve', href, err && err.error);
      },
    });
  }

  function sweep() {
    for (const a of document.querySelectorAll(
      'a[href*="google.com/url?"], a[href*="vertexaisearch.cloud.google.com"]',
    )) {
      if (handled.has(a)) continue;
      handled.add(a);
      const href = a.getAttribute('href') || '';
      if (href.includes('google.com/url?')) {
        const dest = unwrapGoogleRedirect(a.href);
        if (dest) {
          a.href = dest;
          log('unwrapped ->', dest);
        }
      } else if (href.includes('vertexaisearch.cloud.google.com')) {
        unwrapVertexRedirect(a.href, a);
      }
    }
  }

  let queued = false;
  const scheduleSweep = () => {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      sweep();
    }, 200);
  };

  sweep();
  new MutationObserver(scheduleSweep).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
})();
