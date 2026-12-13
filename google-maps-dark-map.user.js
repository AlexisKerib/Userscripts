// ==UserScript==
// @name        Google Maps Dark Map
// @namespace   Violentmonkey Scripts
// @icon        https://www.google.com/images/branding/product/ico/web_maps_icon_32dp.ico
// @version     1.0.5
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
    // In Maps 20261207.0, qsXHac owns the mapcore renderer with the
    // SetBackgroundColor RPC (field 37). Leave the other factories alone.
    const key = api.Qu;
    const prototype = api.fv?.prototype;
    const create = prototype?.get;
    if (String(key) !== 'qsXHac' || !matches(create, /\.Ta\)\(.*\.Kw/) || typeof api.A !== 'function') {
      log('Native loading-background factory unavailable.');
      return;
    }

    const attached = new WeakSet();
    function attach(native) {
      if (attached.has(native)) return;
      const call = native?.callMethod;
      const setColor = native?.Si;
      if (typeof call !== 'function' || !matches(setColor, /this\.UKa.*?,37,/) ||
          typeof native.UKa?.clone !== 'function') {
        log('Native loading-background setter not recognised.');
        return;
      }

      let active = true;
      let painted = false;
      function paint() {
        // Si retains its protobuf for renderer recovery. Use a copy so a later
        // satellite or terrain renderer still recovers with Google's color.
        const saved = native.UKa;
        active = false;
        native.UKa = saved.clone();
        try {
          setColor.call(native, darkBackground);
          if (!painted) log('Native roadway background set to #182537.');
          painted = true;
        } finally {
          native.UKa = saved;
        }
        active = true;
      }

      native.callMethod = function (request, ...args) {
        const result = Reflect.apply(call, this, [request, ...args]);
        if (active && this === native && usesDarkLoadingBackground(native.NV)) {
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
      if (usesDarkLoadingBackground(native.NV)) paint();
    }

    prototype.get = function (...args) {
      const renderer = Reflect.apply(create, this, args);
      if (this.Kw === key) {
        try { attach(renderer?.Bh); }
        catch (_) { log('Native loading-background setup failed for this renderer.'); }
      }
      return renderer;
    };
  }

  function install() {
    const api = window._;
    const makeRoadTiles = api?.w8b;
    const layerStyle = api?.dAb;
    const defaultPalette = api?.Lyc;
    if (!matches(makeRoadTiles, /"RoadmapSatellite".*"RoadmapDark".*"Roadmap"/) ||
        !matches(layerStyle, /getType\(\).*case 2:.*case 10:/) ||
        !matches(defaultPalette, /"ROADMAP_DARK".*"ROADMAP"/)) return false;

    // Leave APP_OPTIONS and the app theme alone. Select Google's dark style
    // only in the two road tile paths and in mapcore's default road palette.
    api.w8b = function (options, satellite, dark, ...args) {
      return Reflect.apply(makeRoadTiles, this, [options, satellite, satellite ? dark : true, ...args]);
    };
    api.dAb = function (layer, dark) {
      const type = layer.getType();
      return Reflect.apply(layerStyle, this, [layer, type === ROAD_LAYER_TYPE || type === TRANSIT_LAYER_TYPE || dark]);
    };
    api.Lyc = () => DARK_ROAD;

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
