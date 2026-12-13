// ==UserScript==
// @name        Selection Search
// @namespace   Violentmonkey Scripts
// @version     0.1.0
//
// @match       *://*/*
// @noframes
// @grant       GM_openInTab
// @run-at      document-idle
//
// @author      AlexisKerib
// @description Shows nine search buttons pinned to the top-right corner whenever text is selected; each opens the query in a background tab. Hidden again once the selection collapses.
// ==/UserScript==

/*
 * Site-wide by design: the nine-button column is a fixed top-right panel,
 * not a popup near the cursor, so it works the same on every page including
 * ones with hostile stacking contexts.
 *
 * Visibility tracks `selectionchange`, not `mouseup`: keyboard selections,
 * touch selections, and double-click word picks all fire it, and a
 * collapsed selection hides the panel without a timer guessing at it.
 * `mousedown` on the buttons is preventDefaulted so pressing one does not
 * collapse the selection before the click handler reads it.
 */

(() => {
  'use strict';

  if (window.top !== window) return;

  const SEARCH_URLS = [
    { url: 'https://www.bing.com/search?q=site%3Aptt.cc+%s', name: 'PTT by Bing' },
    { url: 'https://www.google.com/search?q=site%3Aptt.cc+%s', name: 'PTT by Google' },
    { url: 'https://www.google.com/search?q=site%3Adcard.tw+%s', name: 'Dcard by Google' },
    { url: 'https://www.104.com.tw/company/search/?keyword=%s', name: '104' },
    { url: 'https://www.dcard.tw/search?query=%s', name: 'Dcard' },
    { url: 'https://salary.tw/search#gsc.q=%s', name: 'Salary' },
    { url: 'https://www.goodjob.life/search?q=%s', name: 'GoodJob' },
    { url: 'https://www.qollie.com/search?keyword=%s&kind=company&from=normal', name: 'Qollie' },
    { url: 'https://goodinfo.tw/tw/Salary.asp?STOCK_ID=%s', name: 'GoodInfo' },
  ];

  // The text at the moment the panel was last shown; read by the buttons.
  let pendingText = '';

  const container = document.createElement('div');
  container.id = 'text-selection-search-container';
  container.style.position = 'fixed';
  container.style.top = '10px';
  container.style.right = '10px';
  container.style.zIndex = '9999';
  container.style.display = 'none';
  container.style.flexDirection = 'column';
  container.style.gap = '5px';
  document.body.appendChild(container);

  // Built once: one button per engine, each reading pendingText at press time,
  // so re-selecting never rebuilds DOM or re-attaches listeners.
  for (const { url, name } of SEARCH_URLS) {
    const button = document.createElement('button');
    button.textContent = `搜尋 ${name}`;
    button.style.padding = '4px 8px';
    button.style.fontSize = '12px';
    button.style.border = 'none';
    button.style.borderRadius = '4px';
    button.style.background = '#007bff';
    button.style.color = '#fff';
    button.style.cursor = 'pointer';
    button.style.textAlign = 'left';
    button.addEventListener('mousedown', (e) => {
      // Pressing a button must not collapse the selection first.
      e.preventDefault();
      GM_openInTab(url.replace('%s', encodeURIComponent(pendingText)), { active: false });
    });
    container.appendChild(button);
  }

  const show = (text) => {
    pendingText = text;
    container.style.display = 'flex';
  };
  const hide = () => {
    pendingText = '';
    container.style.display = 'none';
  };

  // selectionchange fires per caret move; debounce so drag-select settles.
  let timer = null;
  document.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const selection = window.getSelection();
      const text = selection ? selection.toString().trim() : '';
      if (text.length > 0) show(text);
      else hide();
    }, 150);
  });
})();
