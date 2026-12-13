// ==UserScript==
// @name        Threads 免登入 — 登入彈窗自動關閉
// @namespace   Violentmonkey Scripts
// @icon        https://www.google.com/s2/favicons?sz=64&domain=www.threads.com
// @version     0.4.1
// @license     MIT
//
// @match       https://www.threads.com/*
// @match       https://www.threads.net/*
// @noframes
// @grant       none
// @run-at      document-start
//
// @author      AlexisKerib
// @description 自動關閉未登入時跳出的 Threads 登入 dialog。
// ==/UserScript==

(() => {
  'use strict';

  const modalSelector = '[role="dialog"][aria-modal="true"]';
  const loginDialogs = new Map();

  function isLoginDialog(dialog) {
    const text = dialog.textContent.replace(/\s+/g, ' ');
    return [
      /Continue with Instagram|Log in with username|Say more with Threads/i,
      /透過 Threads 暢所欲言|使用 Instagram 帳號繼續|加入 Threads 即可/,
    ].some((re) => re.test(text));
  }

  function findModalLayer(dialog) {
    // Threads puts the backdrop beside the dialog's focus wrapper.
    const wrapper = dialog.closest('[tabindex="-1"]');
    const backdrop = wrapper?.previousElementSibling;
    if (!backdrop?.matches('div:empty')) return null;

    const { position, top, right, bottom, left } = getComputedStyle(backdrop);
    if (position !== 'fixed' || [top, right, bottom, left].some((inset) => inset !== '0px')) return null;

    const layer = wrapper.parentElement;
    return layer.querySelectorAll('[role="dialog"]').length === 1 ? layer : null;
  }

  function restorePostAccessibility() {
    const hasHiddenLayer = [...loginDialogs].some(([dialog, { hidden }]) => hidden && hidden !== dialog);
    if (!hasHiddenLayer) return;
    const hasVisibleModal = [...document.querySelectorAll(modalSelector)]
      .some((dialog) => dialog.getClientRects().length > 0);
    if (!hasVisibleModal) document.querySelector('#scrollview[aria-hidden="true"]')?.removeAttribute('aria-hidden');
  }

  function dismissLoginDialog(dialog) {
    const state = { timer: null, hidden: null, display: '', priority: '' };
    loginDialogs.set(dialog, state);
    const options = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
    dialog.dispatchEvent(new KeyboardEvent('keydown', options));

    // The scroll-triggered dialog can ignore Escape. Hide the layer so its
    // backdrop and full-screen focus wrapper also stop blocking the post.
    state.timer = setTimeout(() => {
      if (!dialog.isConnected || !dialog.matches(modalSelector) || !isLoginDialog(dialog)) return;
      const layer = findModalLayer(dialog) || dialog;
      if (!layer.getClientRects().length) return;
      state.hidden = layer;
      state.display = layer.style.getPropertyValue('display');
      state.priority = layer.style.getPropertyPriority('display');
      layer.style.setProperty('display', 'none', 'important');
      restorePostAccessibility();
    }, 300);
  }

  function scanDialogs() {
    const matches = new Set([...document.querySelectorAll(modalSelector)].filter(isLoginDialog));
    for (const [dialog, { timer, hidden, display, priority }] of loginDialogs) {
      if (matches.has(dialog)) continue;
      clearTimeout(timer);
      if (hidden?.style.getPropertyValue('display') === 'none' &&
          hidden.style.getPropertyPriority('display') === 'important') {
        hidden.style.setProperty('display', display, priority);
      }
      loginDialogs.delete(dialog);
    }
    for (const dialog of matches) {
      if (!loginDialogs.has(dialog)) dismissLoginDialog(dialog);
    }
    restorePostAccessibility();
  }

  const start = () => {
    // A modal can open by changing the attributes or text of an existing node.
    new MutationObserver(scanDialogs).observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ['role', 'aria-modal', 'aria-hidden'],
    });
    scanDialogs();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
