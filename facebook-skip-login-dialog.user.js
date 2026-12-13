// ==UserScript==
// @name        Facebook 免登入 — 登入彈窗自動關閉
// @namespace   Violentmonkey Scripts
// @icon        https://www.google.com/s2/favicons?sz=64&domain=www.facebook.com
// @version     0.2.0
// @license     MIT
//
// @match       https://www.facebook.com/*
// @noframes
// @grant       none
// @inject-into content
// @run-at      document-start
//
// @author      AlexisKerib
// @description 自動關閉 Facebook 訪客頁面的登入彈窗，並開啟公開相片、留言與站內連結。
// ==/UserScript==

(() => {
  'use strict';

  const closeButtonSelector = ':is(button, [role="button"]):is([aria-label="關閉"], [aria-label="关闭"], [aria-label="Close" i])';
  const guestFormSelector = 'form#login_form input[type="password"]';
  const contentSelector = '[role="dialog"], main, [role="main"], aside, [role="complementary"]';
  const accountPath = /^\/(?:login|logout|recover|reg|checkpoint)(?:\.php)?(?:\/|$)/i;
  let clickedButton;

  function dismissLoginDialog() {
    // The post can be a separate modal with its own Close button.
    const form = document.getElementById('login_popup_cta_form');
    const dialog = form?.closest('[role="dialog"][aria-modal="true"]');
    const button = dialog?.querySelector(closeButtonSelector);
    if (!button || button.closest('[aria-hidden="true"]') || !button.getClientRects().length) {
      clickedButton = undefined;
      return;
    }

    if (button === clickedButton || button.matches(':disabled, [aria-disabled="true"]')) return;
    clickedButton = button;
    button.click();
  }

  function followGuestLink(event) {
    if (event.button !== 0 || !(event.target instanceof Element)) return;

    const link = event.target.closest('a[href]');
    if (!link?.closest(contentSelector) || !document.querySelector(guestFormSelector)) return;
    if (link.matches('[role="button"], [download]') || link.closest('form') || !link.getAttribute('href').trim()) return;

    const url = new URL(link.href);
    if (url.origin !== location.origin || url.pathname === '/' || url.hash || accountPath.test(url.pathname)) return;
    if (url.pathname === location.pathname && url.search === location.search) return;

    // Open the public URL before Facebook's in-page handler can prompt for login.
    event.stopImmediatePropagation();
    // Keep browser defaults for modified clicks and links with a target.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || link.target) return;
    event.preventDefault();
    location.assign(url.href);
  }

  window.addEventListener('click', followGuestLink, true);
  new MutationObserver(dismissLoginDialog).observe(document, {
    childList: true,
    subtree: true,
    attributeFilter: ['aria-disabled', 'aria-hidden', 'aria-label', 'aria-modal', 'disabled', 'hidden', 'id', 'role'],
  });
  dismissLoginDialog();
})();
