'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '..', 'google-maps-dark-map.user.js'), 'utf8');
const uiSource = readFileSync(path.join(__dirname, '..', 'google-maps-dark-ui.user.js'), 'utf8');
const darkRoad = 'ROADMAP_DARK';
const darkTransit = 'TRANSIT_FOCUSED_DARK';
const darkColor = [24 / 255, 37 / 255, 55 / 255, 1];
const road = { getType: () => 10 };
const transit = { getType: () => 2 };
const terrain = { getType: () => 4 };
const camera = { field: 8 };

function field(request, index, rgba) {
  Object.assign(request, { field: index, rgba: [...rgba] });
  return request;
}

function boot({ delayed = false, readOnly = false, rejectsPaint = false, build = '20261207.0',
  configure = () => {},
  inspect = (request, field) => request.field === field } = {}) {
  const events = new Map();
  const calls = [];
  const styles = [];
  const options = Object.freeze({ 1: build, 81: 0 });
  const key = 'qsXHac';

  // Mirror the current Maps bundle's entry points and request shape.
  class Factory {
    constructor(id, build) { this.Kw = id; this.Ta = build; }
    get(a) { this.H ||= (0,this.Ta)(a); return this.Kw && this.H; }
  }
  const api = {
    Qu: key, fv: Factory, A: inspect,
    w8b(options, satellite, dark) { return satellite ? "RoadmapSatellite" : dark ? "RoadmapDark" : "Roadmap"; },
    dAb(layer, dark) {
      switch (layer.getType()) { case 2: return dark ? 'TransitFocusedDark' : 'TransitFocused'; case 10: return dark ? 'RoadmapDark' : 'Roadmap';
        case 4: return dark ? 'TerrainDark' : 'Terrain';
        default: return null;
      }
    },
    Lyc() { return options[81] ? "ROADMAP_DARK" : "ROADMAP"; },
  };
  configure(api);
  const window = { _: delayed ? undefined : api, APP_OPTIONS: options, addEventListener() {} };
  const document = {
    head: { append(style) { styles.push(style.textContent); } },
    createElement() { return {}; },
    addEventListener(name, callback) { events.set(name, callback); },
    removeEventListener(name) { events.delete(name); },
  };
  vm.runInNewContext(source, {
    window, document, self: window, top: window, URL, URLSearchParams,
    location: new URL('https://www.google.com/maps'), console: { info() {} },
  });
  if (delayed) {
    window._ = api;
    events.get('load')({ target: { localName: 'script', src: 'https://www.google.com/maps/_/js/main' } });
  }
  const originalBackground = { clone() { return { ...this }; } };
  const native = {
    NV: 'ROADMAP',
    UKa: originalBackground,
    callMethod(request, callback) {
      assert.equal(this, native);
      calls.push(request);
      callback?.('ack');
      return 'result';
    },
    Si(rgba) { if (rejectsPaint) throw Error('Paint failed'); this.callMethod(field(this.UKa,37,rgba)); },
  };
  if (readOnly) Object.defineProperty(native, 'callMethod', { writable: false });
  const renderer = { Bh: native };
  const factory = new Factory(key, () => renderer);

  function changeStyle(style, callback) {
    native.NV = style;
    return native.callMethod({ field: 20, style }, callback);
  }
  return { window, options, api, calls, native, renderer, factory, styles, originalBackground, changeStyle };
}

test('uses dark road entries without changing the app theme or other modes', () => {
  const { api, options, window, styles } = boot({ delayed: true });
  assert.equal(window.APP_OPTIONS, options);
  assert.equal(window.APP_OPTIONS[81], 0);
  assert.equal(api.w8b(null, false, false), 'RoadmapDark');
  assert.equal(api.w8b(null, true, false), 'RoadmapSatellite');
  assert.equal(api.dAb(road, false), 'RoadmapDark');
  assert.equal(api.dAb(terrain, false), 'Terrain');
  assert.equal(api.dAb(terrain, true), 'TerrainDark');
  assert.equal(api.Lyc(), darkRoad);
  assert.match(styles[0], /html:not\(:has\(\.Qyw4Zb\)\)/);
  assert.match(styles[1], /\.R1jM9c > \.Xq6CCb/);
  assert.doesNotMatch(styles[1], /canvas|filter|pointer-events/);
});

test('picks native dark tiles with the public transport layer on', () => {
  const { api, options } = boot();
  assert.equal(api.dAb(transit, false), 'TransitFocusedDark');
  assert.equal(options[81], 0);
});

function loadDecember9(api) {
  api.m9b = api.w8b;
  api.Czc = api.Lyc;
  api.SAb = function (a, b) {
    switch (a.getType()) {
      case 11: return b ? 'AirQualityHeatmapDark' : 'AirQualityHeatmap';
      case 2: return b ? 'TransitFocusedDark' : 'TransitFocused';
      case 4: return b ? 'TerrainDark' : 'Terrain';
      case 10: return b ? 'RoadmapDark' : 'Roadmap';
      default: return null;
    }
  };
  api.dAb = a => ({ latitude: a.lat, longitude: a.lng });
  api.Su = { toString: () => 'qsXHac' };
  api.lv = class {
    constructor(key, build) { this.Hw = key; this.Ua = build; }
    get(a) {
      if (this.H) return this.H;
      this.H = (0,this.Ua)(a);
      assert.ok(this.Hw);
      return this.H;
    }
  };
  delete api.w8b;
  delete api.Lyc;
  delete api.Qu;
  delete api.fv;
}

test('finds road and transit styles after Maps reassigns the exported names', () => {
  const { api, options } = boot({ delayed: true, build: '20261209.0', configure: loadDecember9 });
  assert.equal(api.m9b(null, false, false), 'RoadmapDark');
  assert.equal(api.m9b(null, true, false), 'RoadmapSatellite');
  assert.equal(api.SAb(road, false), 'RoadmapDark');
  assert.equal(api.SAb(transit, false), 'TransitFocusedDark');
  assert.equal(api.SAb(terrain, false), 'Terrain');
  assert.equal(api.SAb({ getType: () => 11 }, false), 'AirQualityHeatmap');
  assert.equal(api.Czc(), darkRoad);
  assert.equal(options[81], 0);
  assert.deepEqual(api.dAb({ lat: 25, lng: 121 }), { latitude: 25, longitude: 121 });
});

test('repaints the December 9 renderer only for dark road and transit styles', () => {
  const { api, calls, originalBackground } = boot({ build: '20261209.0', configure: loadDecember9 });
  const native = {
    HV: darkTransit,
    HKa: originalBackground,
    callMethod(request) { calls.push(request); },
    aj(rgba) {
      const message = this.HKa;
      this.callMethod(field(message, 37, rgba));
    },
  };
  const factory = new api.lv(api.Su, () => ({ Bh: native }));
  factory.get();
  native.HV = 'ROADMAP_SATELLITE';
  native.callMethod({ field: 20 });
  native.HV = darkRoad;
  native.callMethod({ field: 20 });
  assert.deepEqual(calls.map(call => call.field), [37, 20, 20, 37]);
  assert.deepEqual(calls[0].rgba, darkColor);
  assert.equal(native.HKa, originalBackground);
  assert.equal(originalBackground.field, undefined);
});

test('leaves all styles untouched when the layer selector is ambiguous', () => {
  const { api, styles } = boot({ configure(api) {
    api.otherSelector = api.dAb;
  } });
  assert.equal(api.w8b(null, false, false), 'Roadmap');
  assert.equal(api.dAb(road, false), 'Roadmap');
  assert.equal(api.Lyc(), 'ROADMAP');
  assert.equal(styles.length, 1);
});

test('sets the dark loading color when opening or switching to the transit style', () => {
  const { native, factory, calls, changeStyle } = boot();
  native.NV = darkTransit;
  factory.get();
  changeStyle('TERRAIN_VECTOR_CLIENT');
  changeStyle(darkRoad);
  changeStyle(darkTransit);
  assert.deepEqual(calls.filter(call => call.field === 37).map(call => call.rgba),
    [darkColor, darkColor, darkColor]);
  assert.deepEqual(calls.map(call => call.field), [37, 20, 20, 37, 20, 37]);
});

test('keeps non-Maps pages, embedded routes and child frames untouched', () => {
  const cases = [
    ['https://www.google.com/', true],
    ['https://www.google.com/maps/about/', true],
    ['https://www.google.com/maps/embed?pb=example', true],
    ['https://www.google.com/maps?q=Taipei&output=embed', true],
    ['https://www.google.com/maps/d/viewer', true],
    ['https://www.google.com/maps/_/js/main', true],
    ['https://www.google.com/maps', false],
  ];
  for (const script of [source, uiSource]) {
    for (const [url, topFrame] of cases) {
      const self = {};
      // A matched script would need the DOM. Excluded pages must exit before touching it.
      vm.runInNewContext(script, { location: new URL(url), URLSearchParams, self, top: topFrame ? self : {} });
    }
  }
});

test('applies dark loading color only after native dark road style and preserves its cache', () => {
  const { api, native, renderer, factory, calls, originalBackground, changeStyle } = boot();
  new api.fv('other service', () => renderer).get();
  changeStyle(darkRoad);
  assert.equal(calls.length, 1);
  calls.length = 0;

  assert.equal(factory.get(), renderer);
  factory.get(); // Existing renderer must not acquire another wrapper.
  assert.deepEqual(calls.map(call => call.field), [37]);
  assert.deepEqual(calls[0].rgba, darkColor);
  calls.length = 0;

  let reply;
  assert.equal(changeStyle(darkRoad, value => { reply = value; }), 'result');
  assert.equal(reply, 'ack');
  native.callMethod(camera);
  changeStyle('ROADMAP_SATELLITE');
  changeStyle(darkRoad);

  assert.deepEqual(calls.map(call => call.field), [20, 37, 8, 20, 20, 37]);
  assert.deepEqual(calls[1].rgba, darkColor);
  assert.equal(native.UKa, originalBackground);
  assert.equal(originalBackground.field, undefined);
});

test('returns the native renderer if its bridge cannot be wrapped', () => {
  const { factory, renderer, native, calls } = boot({ readOnly: true });
  assert.equal(factory.get(), renderer);
  assert.equal(native.callMethod(camera), 'result');
  assert.deepEqual(calls, [camera]);
});

test('a failed background paint does not interrupt native map operations', () => {
  const { factory, native, calls, originalBackground, changeStyle } = boot({ rejectsPaint: true });
  factory.get();
  assert.equal(changeStyle(darkRoad), 'result');
  assert.equal(native.callMethod(camera), 'result');
  assert.deepEqual(calls.map(call => call.field), [20, 8]);
  assert.equal(native.UKa, originalBackground);
});

test('a failed style probe still delivers the native request and callback', () => {
  const { factory, native, calls, changeStyle } = boot({
    inspect(request, field) {
      if (request === camera) throw TypeError('Unknown request kind');
      return request.field === field;
    },
  });
  factory.get();
  changeStyle(darkRoad);
  calls.length = 0;
  let reply;
  assert.equal(native.callMethod(camera, value => { reply = value; }), 'result');
  assert.equal(reply, 'ack');
  changeStyle(darkRoad);
  assert.deepEqual(calls.map(call => call.field), [8, 20]);
});
