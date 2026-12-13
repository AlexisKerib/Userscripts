// ==UserScript==
// @name        Google Maps Dark UI
// @namespace   Violentmonkey Scripts
// @icon        https://www.google.com/images/branding/product/ico/web_maps_icon_32dp.ico
// @version     1.0.2
//
// @match       https://www.google.com/maps*
// @match       https://www.google.com.tw/maps*
// @match       https://maps.google.com/*
// @match       https://maps.google.com.tw/*
// @grant       none
// @run-at      document-start
// @noframes
//
// @author      AlexisKerib
// @description 僅將 Google 地圖的搜尋框、側欄、地點卡片及操作按鈕改為深色。可單獨使用，不改底圖或影像。
// @license     MIT
// ==/UserScript==

(() => {
  'use strict';
  if (self !== top) return;
  const path = location.pathname;
  if (!(path === '/' && location.hostname.startsWith('maps.')) && !/^\/maps(?:\/|$)/.test(path)) return;
  if (/^\/maps\/(?:about|api|embed|preview|vt|d|_)\b/.test(path) ||
      new URLSearchParams(location.search).get('output') === 'embed') return;

  // Do not guess the scene boundary on older browsers. No changes is better
  // than a theme that also recolours the map. No network or renderer hooks.
  if (!globalThis.CSS?.supports('selector(:has(*))')) return;
  const sheetId = 'gm-dark-ui-colours-v1';
  const map = '[role="application"]';
  const outside = `:where(:not(${map}, ${map} *, :has(${map})))`;
  // Theme the *siblings* on the path from body to the map viewport. Never
  // apply our variables to the viewport, its ancestors, :root, or body.
  // This covers unlabelled card backdrops as well as newly mounted panels.
  const siblings = `:where(body:has(${map}), body :has(${map})) > ${outside}`;
  const regions = ':where(aside, nav, dialog, [role="search"], [role="main"], [role="navigation"], [role="region"], [role="listbox"], [role="toolbar"], [role="menu"], [role="dialog"])';
  const scope = `${siblings}, ${regions}${outside}:not(:has(canvas))`;
  // The place panel header uses literal colors, not the root palette. Leave
  // its transparent state alone when it sits over the place's hero photo.
  const placeHeader = `[role="main"]${outside} .ZuFBwf:is(.isElevated, :not(.SBvR7d))`;
  const surface = '#202427', inkColor = '#e9edef';

  // One-way colour roles, not a pixel inversion. Unknown values, shadows,
  // gradients, translucent washes and photographic content are left alone.
  const palette = new Map();
  for (const [dark, light] of [
    [surface, 'ffffff fafafa f8f9fa f7fdff f7fcff'],                   // surfaces
    ['#272c30', 'f2f2f2 f4fbfc eff5f6 f0f4f9 e9eff0 e9eef6 f1f3f4'], // raised surfaces
    ['#30373b', 'e3e9ea dee3e4 dde3ea d7e4ef d5e6ea d5dbdc'],
    ['#40474b', 'e3e3e3 e0e0e0 dadce0'], ['#5b6469', 'c7c7c7 ababab'],
    [inkColor, '000000 1f1f1f 202124 212121 303030'],                 // text & icons
    ['#bcc4c9', '5e5e5e 5f6368 444746 474747 3c4043'], ['#a0aaaf', '8f8f8f 80868b'],
    ['#83d7e3', '007b8b 006876 028394'],                              // Maps teal
    ['#b2eaf1', '002025 00363e 00424b 004e59 014f5a 266772'],
    ['#23454d', 'c0eaf4 d3f7ff d2f7ff 9fefff'], ['#295560', 'a9dde9 b5e5ef'],
    ['#a8c7fa', '0b57d0 1a73e8 1967d2 174ea6 345bf1'], ['#263e60', 'd3e3fd c2e7ff dff3ff'],
    ['#f5b1ab', 'b3261e d32f28 c5221f d93025'], ['#542d2c', 'ffdad8 fff0ef'],
    ['#8bd3a0', '146c2e 137333 188038 2b7f3f'], ['#254534', 'c4eed0'],
    ['#efbc75', '945700 9f6108 421f00 c54105'], ['#503e27', 'fef2e2 ffdf99']
  ]) for (const key of light.split(' ')) palette.set(key, dark);

  // Search cards put status ink inline rather than using the theme variables.
  // Match the site's three opaque status colors only in UI text regions.
  const statusScope = `:where([role="feed"], [role="main"])${outside} span`;
  const statusRules = ['2b7f3f', '9f6108', 'b3261e'].map(key => {
    const rgb = key.match(/../g).map(channel => parseInt(channel, 16)).join(',');
    return `${statusScope}[style*="color: rgba(${rgb},1.00)"] {color:${palette.get(key)} !important;}`;
  }).join('\n');

  // getComputedStyle's custom properties normally keep the author's hex
  // syntax. Also accept opaque CSSOM rgb() without normalising on a canvas.
  function keyFor(s) {
    s = s.trim().toLowerCase();
    if (/^#[\da-f]{3}$/.test(s)) return [...s.slice(1)].map(c => c+c).join('');
    if (/^#[\da-f]{6}(?:ff)?$/.test(s)) return s.slice(1, 7);
    const m = /^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)(?:\s*[,/]\s*1(?:\.0+)?)?\s*\)$/.exec(s);
    if (m && m.slice(1).every(x => +x <= 255)) return m.slice(1).map(x => (+x).toString(16).padStart(2,'0')).join('');
    return '';
  }

  function init() {
    if (document.getElementById(sheetId)) return;
    const own = document.createElement('style');
    own.id = sheetId;
    document.head.append(own);
    let last = '', timer = 0;

    function refresh() {
      timer = 0;
      // Our declarations are never on :root. A later pass therefore always
      // reads Google's original colours, never its own already-dark output.
      const cs = getComputedStyle(document.documentElement);
      const props = [];
      let paper = 0, ink = 0;
      for (let i = 0; i < cs.length; i++) {
        const name = cs[i];
        if (!/^--t[\da-f]{16}$/.test(name)) continue;
        const key = keyFor(cs.getPropertyValue(name));
        const value = palette.get(key);
        if (!value) continue;
        if (key === 'ffffff') paper++;
        if (key === '1f1f1f' || key === '202124') ink++;
        props.push(`${name}:${value} !important;`);
      }
      // Incomplete or unrecognised palette: keep Google's UI rather than
      // applying a dark foreground without its matching background.
      let css = '';
      if (paper >= 3 && ink >= 3) {
        props.sort();
        css = `@media screen and (forced-colors: none) {\n${scope} {\ncolor-scheme:dark;\n${props.join('\n')}\n}\n` +
          `${placeHeader} {background-color:${surface};}\n` +
          `${placeHeader} .iD2gKb {color:${inkColor};}\n${statusRules}\n}`;
      }
      if (css !== last) { own.textContent = css; last = css; }
    }
    function schedule() { if (!timer) timer = setTimeout(refresh, 60); }
    function isSheet(el) { return el?.nodeType === 1 && el !== own && el.matches('style,link[rel~="stylesheet"]'); }
    // Observe stylesheet changes, not pan/zoom or the thousands of elements
    // in the body. CSS inheritance handles late search results and dialogs.
    new MutationObserver(records => {
      for (const r of records) {
        if (r.target === own) continue;
        if (isSheet(r.target) || isSheet(r.target.parentElement) ||
            Array.from(r.addedNodes).some(isSheet) || Array.from(r.removedNodes).some(isSheet)) {
          schedule(); break;
        }
      }
    }).observe(document.head, { subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:['href','rel','media','disabled'] });
    document.addEventListener('load', e => { if (isSheet(e.target)) schedule(); }, true);
    document.addEventListener('DOMContentLoaded', schedule, { once:true });
    window.addEventListener('pageshow', schedule);
    refresh();
    for (const ms of [200, 900, 3000]) setTimeout(schedule, ms);
  }
  if (document.head) init();
  else {
    const early = new MutationObserver(() => {
      if (document.head) { early.disconnect(); init(); }
    });
    early.observe(document, { childList: true, subtree: true });
  }
})();
