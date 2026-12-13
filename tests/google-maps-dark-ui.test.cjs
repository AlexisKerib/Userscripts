'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '..', 'google-maps-dark-ui.user.js'), 'utf8');
const token = n => '--t' + n.toString(16).padStart(16, '0');
const sheetId = 'gm-dark-ui-colours-v1';

function boot({ supported = true, hasHead = true, colors = [] } = {}) {
  let palette = colors;
  const root = {};
  const sheets = [];
  const observers = [];
  const timers = [];
  const documentEvents = new Map();
  const windowEvents = new Map();
  const head = { append(sheet) { sheets.push(sheet); } };
  const document = {
    head: hasHead ? head : null,
    documentElement: root,
    getElementById(id) { return sheets.find(sheet => sheet.id === id); },
    createElement(tag) { assert.equal(tag, 'style'); return { nodeType: 1 }; },
    addEventListener(name, callback) { documentEvents.set(name, callback); },
  };
  const window = { addEventListener(name, callback) { windowEvents.set(name, callback); } };
  class MutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
  }
  const sandbox = vm.createContext({
    window, self: window, top: window, document, MutationObserver, URL, URLSearchParams,
    location: new URL('https://www.google.com/maps'),
    CSS: { supports(selector) { return supported && selector === 'selector(:has(*))'; } },
    getComputedStyle(element) {
      assert.equal(element, root);
      const names = palette.map(([name]) => name);
      const values = new Map(palette);
      return Object.assign(names, { getPropertyValue: name => values.get(name) });
    },
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
  });
  const run = () => vm.runInContext(source, sandbox);
  run();
  return {
    document, root, head, sheets, observers, timers, documentEvents, windowEvents, run,
    setPalette(next) { palette = next; },
    css() { return sheets[0]?.textContent || ''; },
    flushRefresh() {
      const i = timers.findIndex(timer => timer.delay === 60);
      assert.notEqual(i, -1);
      timers.splice(i, 1)[0].callback();
    },
  };
}

const complete = [
  [token(1), '#fff'], [token(2), '#ffffff'], [token(3), 'rgb(255, 255, 255)'],
  [token(4), '#202124'], [token(5), '#1f1f1f'], [token(6), 'rgba(32, 33, 36, 1)'],
];

test('does not modify the page when selector support is unavailable', () => {
  const state = boot({ supported: false, colors: complete });
  assert.equal(state.sheets.length, 0);
  assert.equal(state.observers.length, 0);
  assert.equal(state.timers.length, 0);
});

test('requires recognized surface and ink colors before applying the theme', () => {
  const state = boot({ colors: complete.slice(0, 5) });
  assert.equal(state.css(), '');
  state.setPalette(complete);
  state.documentEvents.get('DOMContentLoaded')();
  state.flushRefresh();
  assert.match(state.css(), /color-scheme:dark/);
  state.setPalette(complete.slice(0, 2));
  state.windowEvents.get('pageshow')();
  state.flushRefresh();
  assert.equal(state.css(), '');
});

test('maps recognized opaque color roles without touching unknown or translucent tokens', () => {
  const state = boot({ colors: [...complete,
    [token(7), '#1a73e8'], [token(8), '#137333'],
    [token(9), 'rgba(255, 255, 255, 0.5)'],
    [token(10), '#abcdef'], ['--unrelated', '#ffffff'],
    [token(11), 'linear-gradient(white, black)'],
    [token(12), '#ffffff80'], [token(13), '#ffffffFF'],
  ] });
  const css = state.css();
  for (const [n, color] of [[1, '#202427'], [2, '#202427'], [3, '#202427'],
    [4, '#e9edef'], [5, '#e9edef'], [6, '#e9edef'], [7, '#a8c7fa'],
    [8, '#8bd3a0'], [13, '#202427']]) {
    assert.ok(css.includes(token(n) + ':' + color + ' !important;'));
  }
  for (const n of [9, 10, 11, 12]) assert.ok(!css.includes(token(n) + ':'));
  assert.ok(!css.includes('--unrelated'));
});

test('generates locally scoped rules and respects forced colors', () => {
  const state = boot({ colors: complete });
  const css = state.css();
  assert.match(css, /@media screen and \(forced-colors: none\)/);
  assert.match(css, /:not\(\[role="application"\], \[role="application"\] \*, :has\(\[role="application"\]\)\)/);
  assert.match(css, /:not\(:has\(canvas\)\)/);
  assert.doesNotMatch(css, /:root\s*\{|(?:^|\n)body\s*\{|filter\s*:/);
  assert.match(css, /\.ZuFBwf:is\(\.isElevated, :not\(\.SBvR7d\)\)/);
  assert.match(css, /color: rgba\(43,127,63,1\.00\)/);
  assert.match(css, /color:#8bd3a0/);
});

test('injects only one sheet and waits for head when needed', () => {
  const state = boot({ hasHead: false, colors: complete });
  assert.equal(state.sheets.length, 0);
  assert.equal(state.observers[0].target, state.document);
  state.document.head = state.head;
  state.observers[0].callback([]);
  assert.equal(state.observers[0].disconnected, true);
  assert.equal(state.sheets.length, 1);
  assert.equal(state.sheets[0].id, sheetId);
  state.run();
  assert.equal(state.sheets.length, 1);
});

test('observes stylesheet changes only and coalesces refresh requests', () => {
  const state = boot({ colors: complete });
  const observer = state.observers[0];
  assert.equal(observer.target, state.head);
  const node = { nodeType: 1, matches: () => false };
  observer.callback([{ target: node, addedNodes: [], removedNodes: [] }]);
  observer.callback([{ target: state.sheets[0], addedNodes: [], removedNodes: [] }]);
  assert.equal(state.timers.filter(timer => timer.delay === 60).length, 0);
  const style = { nodeType: 1, matches: selector => selector.includes('style') };
  const record = { target: style, addedNodes: [], removedNodes: [] };
  observer.callback([record]);
  observer.callback([record]);
  assert.equal(state.timers.filter(timer => timer.delay === 60).length, 1);
  state.setPalette([...complete, [token(7), '#0b57d0']]);
  state.flushRefresh();
  assert.ok(state.css().includes(token(7) + ':#a8c7fa !important;'));
});
