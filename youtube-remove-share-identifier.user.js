// ==UserScript==
// @name        YouTube Clean Share Links
// @namespace   Violentmonkey Scripts
// @icon        https://www.youtube.com/favicon.ico
// @version     2.0.0
//
// @match       https://*.youtube.com/*
// @grant       none
// @inject-into page
// @run-at      document-start
// @noframes
//
// @author      AlexisKerib
// @license     MIT
// @description 移除 YouTube 分享連結中的 si 識別碼，保留播放時間和其他參數。
// ==/UserScript==

(() => {
  'use strict';

  function cleanShareLink(link) {
    if (!/[?&]si(?:=|&|#|$)/.test(link) || !/^https?:\/\/(?:youtu\.be|(?:[\w-]+\.)*youtube\.com)\//i.test(link)) return link;
    const query = link.indexOf('?');
    const hash = link.indexOf('#');
    const end = hash === -1 ? link.length : hash;
    if (query < 0 || query >= end) return link;
    const params = link.slice(query + 1, end).split('&').filter(part => part !== 'si' && !part.startsWith('si='));
    return link.slice(0, query) + (params.length ? '?' + params.join('&') : '') + link.slice(end);
  }

  function bindShareField() {
    const field = document.getElementById('share-url');
    if (!(field instanceof HTMLInputElement) || Object.hasOwn(field, 'value')) return;
    const initial = cleanShareLink(field.value);
    if (initial !== field.value) field.value = initial;
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(field, 'value', {
      ...value,
      set(link) { value.set.call(this, cleanShareLink(link)); },
    });
  }

  new MutationObserver(bindShareField).observe(document, { childList: true, subtree: true });
  bindShareField();
})();
