// ==UserScript==
// @name        Google AI Studio Tab Title
// @namespace   Violentmonkey Scripts
// @version     0.1.0
// @icon        https://www.google.com/s2/favicons?sz=64&domain=aistudio.google.com
//
// @match       https://aistudio.google.com/*
// @noframes
// @grant        none
// @run-at      document-idle
//
// @author      AlexisKerib
// @description Puts the current prompt name in the tab title: "<name> - AI Studio".
// ==/UserScript==

/*
 * AI Studio keeps every tab titled "AI Studio", so a dozen open chats look
 * identical. This mirrors the prompt name into the tab title.
 *
 * The name lives in two different places: an input while the prompt is being
 * renamed, an h1 once it is displayed. AI Studio re-creates both on every
 * render, so the title is re-synced from three cheap triggers (toolbar input,
 * DOM mutations, URL change) instead of binding to the elements once.
 *
 * Inspired by "Google AI Studio - 分頁標題同步工具" by wei9133 & AI
 * (https://greasyfork.org/zh-TW/scripts/561586) - the prompt-name selectors
 * and the three-trigger sync came from reading it.
 */

(() => {
  'use strict';

  if (window.top !== window) return;

  const SUFFIX = ' - AI Studio';
  const isStudio = () => location.hostname === 'aistudio.google.com';
  let lastName = null;

  const log = (...args) => console.log('[aistudio-tab-title]', ...args);

  /** The prompt's name, or null when the page has none (e.g. a new chat). */
  function promptName() {
    // While renaming, only the input holds the name.
    const input =
      document.querySelector('ms-toolbar input') ||
      document.querySelector('input[placeholder="Untitled prompt"]');
    if (input) {
      const v = (input.value || '').trim();
      if (v) return v;
    }
    const h1 =
      document.querySelector('h1.mode-title') ||
      document.querySelector('ms-toolbar h1');
    if (h1) {
      const v = (h1.textContent || '').trim();
      if (v) return v;
    }
    return null;
  }

  function sync(source) {
    if (!isStudio()) return;
    const name = promptName();
    if (!name || name === lastName) return;
    lastName = name;
    const title = name + SUFFIX;
    if (document.title !== title) {
      document.title = title;
      log('title <- ' + title + ' (' + source + ')');
    }
  }

  // 1. renaming in the toolbar
  document.addEventListener(
    'input',
    (e) => {
      if (e.target && e.target.closest && e.target.closest('ms-toolbar')) sync('input');
    },
    true,
  );

  // 2. the name showing up or changing in the DOM (render, rename commit,
  //    navigation). Sync is a no-op unless the name actually changed.
  const debounced = (fn, ms) => {
    let t = null;
    return () => {
      clearTimeout(t);
      t = setTimeout(fn, ms);
    };
  };
  new MutationObserver(debounced(() => sync('mutation'), 150)).observe(
    document.documentElement,
    { childList: true, subtree: true, characterData: true },
  );

  // 3. SPA navigation, including pages where the toolbar renders late
  let lastHref = location.href;
  setInterval(() => {
    if (location.href === lastHref) return;
    lastHref = location.href;
    lastName = null;
    sync('navigation');
    // the toolbar may still be rendering right after a route change
    setTimeout(() => sync('navigation'), 500);
    setTimeout(() => sync('navigation'), 1500);
  }, 1000);

  sync('init');
})();
