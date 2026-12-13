// ==UserScript==
// @name        Google Maps Dark Map
// @namespace   Violentmonkey Scripts
// @icon        https://www.google.com/images/branding/product/ico/web_maps_icon_32dp.ico
// @version     1.0.6
//
// @match       https://www.google.com/maps*
// @match       https://www.google.com.tw/maps*
// @match       https://maps.google.com/*
// @match       https://maps.google.com.tw/*
// @grant       none
// @run-at      document-start
// @sandbox     raw
// @inject-into page
// @noframes
//
// @author      AlexisKerib
// @description 啟用 Google 地圖的原生深色底圖與載入底色，不修改介面或套用濾鏡。
// @license     MIT
// ==/UserScript==

(() => {
  'use strict';
  if (self !== top) return;
  const p = location.pathname;
  if (!(p === '/' && location.hostname.startsWith('maps.')) && !/^\/maps(?:\/|$)/.test(p)) return;
  if (/^\/maps\/(?:about|api|embed|preview|vt|d|_)\b/.test(p) ||
      new URLSearchParams(location.search).get('output') === 'embed') return;

  const DARK_ROAD = 'ROADMAP_DARK';
  const DARK_TRANSIT = 'TRANSIT_FOCUSED_DARK';
  const ROAD_LAYER_TYPE = 10;
  const TRANSIT_LAYER_TYPE = 2;
  const darkBackground = [24 / 255, 37 / 255, 55 / 255, 1];
  const log = msg => console.info('[gmaps-native] ' + msg);
  const matches = (fn, signature) => typeof fn === 'function' && signature.test(Function.prototype.toString.call(fn));
  const usesDarkLoadingBackground = style => style === DARK_ROAD || style === DARK_TRANSIT;

  function darkenEmptyDocument() {
    // The document can paint before the Maps bundle creates the viewport.
    // Replace only the empty canvas; the rule stops matching at handoff.
    const style = document.createElement('style');
    style.textContent = 'html:not(:has(.Qyw4Zb)) {background-color: #182537 !important;}';
    const root = document.head || document.documentElement;
    if (root) root.append(style);
    else {
      const early = new MutationObserver(() => {
        if (!document.documentElement) return;
        early.disconnect();
        document.documentElement.append(style);
      });
      early.observe(document, { childList: true });
    }
    window.addEventListener('load', () => style.remove(), { once: true });
  }

  function coverRoadPreview() {
    // Maps removes this inline tile host as the live renderer takes over.
    // Mask its light preview without hiding the real canvas or any controls.
    const style = document.createElement('style');
    style.textContent = `
      .Qyw4Zb:has(> .R1jM9c > .Xq6CCb) { background-color: #182537; }
      .Qyw4Zb > .R1jM9c > .Xq6CCb { visibility: hidden; }
    `;
    document.head.append(style);
  }

  function hookBackground(api) {
    const bridge = [
      { key: api.Su, prototype: api.lv?.prototype, factory: /\.Ua\)\(.*?\.Hw/s, service: 'Hw',
        style: 'HV', setter: 'aj', cache: 'HKa', color: /this\.HKa.*?,\s*37,/s },
      { key: api.Qu, prototype: api.fv?.prototype, factory: /\.Ta\)\(.*?\.Kw/s, service: 'Kw',
        style: 'NV', setter: 'Si', cache: 'UKa', color: /this\.UKa.*?,\s*37,/s },
    ].find(({ key, prototype, factory }) => matches(prototype?.get, factory) && String(key) === 'qsXHac');
    if (!bridge || typeof api.A !== 'function') {
      log('Native loading-background factory unavailable.');
      return;
    }

    const { key, prototype, service, style, setter, cache, color } = bridge;
    const create = prototype.get;
    const attached = new WeakSet();
    function attach(native) {
      if (attached.has(native)) return;
      const call = native?.callMethod;
      const setColor = native?.[setter];
      if (typeof call !== 'function' || !matches(setColor, color) ||
          typeof native[cache]?.clone !== 'function') {
        log('Native loading-background setter not recognised.');
        return;
      }

      let active = true;
      let painted = false;
      function paint() {
        const saved = native[cache];
        active = false;
        native[cache] = saved.clone();
        try {
          setColor.call(native, darkBackground);
          if (!painted) log('Native roadway background set to #182537.');
          painted = true;
        } finally {
          native[cache] = saved;
        }
        active = true;
      }

      native.callMethod = function (request, ...args) {
        const result = Reflect.apply(call, this, [request, ...args]);
        if (active && this === native && usesDarkLoadingBackground(native[style])) {
          try {
            if (api.A(request, 20)) paint();
          } catch (_) {
            active = false;
            log('Native loading background disabled for this renderer.');
          }
        }
        return result;
      };
      attached.add(native);
      if (usesDarkLoadingBackground(native[style])) paint();
    }

    prototype.get = function (...args) {
      const renderer = Reflect.apply(create, this, args);
      if (this[service] === key) {
        try { attach(renderer?.Bh); }
        catch (_) { log('Native loading-background setup failed for this renderer.'); }
      }
      return renderer;
    };
  }

  function findRoadStyles(api) {
    const keys = {};
    for (const key of Object.keys(api)) {
      const { value: fn, writable } = Object.getOwnPropertyDescriptor(api, key);
      if (!writable || typeof fn !== 'function') continue;
      let role;
      if (fn.length >= 3 && matches(fn, /"RoadmapSatellite".*?"RoadmapDark"\s*:\s*"Roadmap"/s)) {
        role = 'tiles';
      } else if (fn.length === 2 && matches(fn,
        /switch\s*\([\w$]+\.getType\(\)\)\s*\{[^}]*case 2:\s*return ([\w$]+)\s*\?[^}]*case 10:\s*return \1\s*\?/)) {
        role = 'layer';
      } else if (fn.length === 0 && matches(fn, /\?\s*"ROADMAP_DARK"\s*:\s*"ROADMAP"/)) {
        role = 'palette';
      } else continue;
      if (keys[role]) return;
      keys[role] = key;
    }
    if (keys.tiles && keys.layer && keys.palette) return keys;
  }

  function install() {
    const api = window._;
    const keys = api && findRoadStyles(api);
    if (!keys) return false;
    const makeRoadTiles = api[keys.tiles];
    const layerStyle = api[keys.layer];

    // Leave APP_OPTIONS and the app theme alone. Select Google's dark style
    // only in the two road tile paths and in mapcore's default road palette.
    api[keys.tiles] = function (options, satellite, dark, ...args) {
      return Reflect.apply(makeRoadTiles, this, [options, satellite, satellite ? dark : true, ...args]);
    };
    api[keys.layer] = function (layer, dark, ...args) {
      const type = layer.getType();
      return Reflect.apply(layerStyle, this, [layer, type === ROAD_LAYER_TYPE || type === TRANSIT_LAYER_TYPE || dark, ...args]);
    };
    api[keys.palette] = () => DARK_ROAD;

    coverRoadPreview();
    try { hookBackground(api); }
    catch (_) { log('Native loading-background setup failed.'); }
    log('Native road style hooks ready (Maps ' + window.APP_OPTIONS?.[1] + '); app theme unchanged.');
    return true;
  }

  darkenEmptyDocument();
  if (install()) return;
  // The base bundle publishes the road functions before the mapcore module
  // creates the renderer. Accept its load event, not the later window load.
  let installed = false;
  function onScriptLoad(event) {
    const script = event.target;
    if (script?.localName !== 'script' || !script.src ||
        !new URL(script.src).pathname.startsWith('/maps/_/js/')) return;
    installed = install();
    if (installed) document.removeEventListener('load', onScriptLoad, true);
  }
  document.addEventListener('load', onScriptLoad, true);
  window.addEventListener('load', () => {
    document.removeEventListener('load', onScriptLoad, true);
    if (!installed) log('Native road style entry points not recognised.');
  }, { once: true });
})();
