'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '..', 'ptt-userlist.user.js'), 'utf8');

function harness(request, settings = {}) {
  const storage = new Map([['pttl:magpie', settings]]);
  const context = {
    window: {}, document: { addEventListener() {} }, location: { hostname: 'www.ptt.cc' }, URL,
    GM_getValue: (key, fallback) => storage.get(key) ?? fallback,
    GM_setValue: (key, value) => storage.set(key, value),
    GM_xmlhttpRequest: request,
  };
  vm.runInNewContext(source.slice(0, source.lastIndexOf('  injectCss();')) + `
    Object.assign(globalThis, { decisionBase, modelConfig, discoverJev, decisionFetch, questions,
      readScore, groupPushes, historyFor, reviews, reviewTier, runReview, stopReview,
      setup(ui) { reviewUI = ui; window.confirm = () => true; document.getElementById = () => null; } });
  })();`, context);
  return context;
}

function answers(value, enough = 0.9) {
  const keys = ['value', 'context', 'logic', 'critical', 'respect', 'constructive', 'enough'];
  return { answers: Object.fromEntries(keys.map(key =>
    [key, { type: 'noul', noul: key === 'enough' ? enough : value }])) };
}

test('Magpie discovers only decision models and prefers jev-latest', async () => {
  const api = harness(options => {
    assert.equal(options.url, 'http://127.0.0.1:3425/v1/models');
    assert.equal(options.headers.Authorization, 'Bearer magpie-ptt-userlist');
    assert.equal(options.headers['X-Magpie-Deciders'], '1');
    assert.equal(options.anonymous, true);
    options.onload({ status: 200, responseText: JSON.stringify({ data: [
      { id: 'jev-latest', kind: 'chat' }, { id: 'test/jev-1.16.0', kind: 'decision' },
      { id: 'test~jev-latest', kind: 'decision' },
    ] }) });
  });
  assert.equal(await api.discoverJev(api.modelConfig()), 'test~jev-latest');
});

test('remote approval is bound to a normalized endpoint and pinned model skips discovery', async () => {
  const saved = { baseURL: 'https://example.org', apiKey: 'demo', model_id: 'jev' };
  const api = harness(null, saved);
  for (const value of ['http://example.org/v1', 'https://user@example.org', 'https://example.org/?q', 'file:///tmp']) {
    assert.equal(api.decisionBase(value), null);
  }
  assert.equal(api.modelConfig(), null);
  saved.approvedBase = 'https://example.org/v1';
  assert.equal(await api.discoverJev(api.modelConfig()), 'jev');
  saved.baseURL = 'https://example.org/other';
  assert.equal(api.modelConfig(), null);
});

test('rejects redirects, HTTP errors, invalid JSON, and timeouts', async () => {
  for (const response of [{ status: 200, finalUrl: 'https://other.test/' }, { status: 401 },
    { status: 200, responseText: 'oops' }, null]) {
    const api = harness(o => response ? o.onload(response) : o.ontimeout());
    await assert.rejects(api.decisionFetch(api.modelConfig(), '/systemone', {}));
  }
});

test('preserves consecutive lines, separates intervening statements and omits metadata', () => {
  const groups = harness().groupPushes([
    { id: 'Alice', content: 'One', ip: '1.2.3.4' }, { id: 'ALICE', content: 'Two' },
    { id: 'Bob', content: 'Reply 1.2.3.4' }, { id: 'Alice', content: 'Three' },
    { id: 'bad!', content: 'skip' },
  ]);
  assert.equal(groups.size, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(groups.get('alice').target)), [
    { previous: '', text: 'One\nTwo' }, { previous: 'Reply [IP]', text: 'Three' },
  ]);
});

test('weighted score abstains on unclear context and rejects incomplete or invalid answers', () => {
  const api = harness();
  const result = answers(0);
  result.answers.value.noul = 1;
  result.answers.logic.noul = 1;
  assert.equal(api.readScore(result).score, 45);
  assert.equal(api.readScore(answers(0, 0.79)).score, null);
  for (const value of [null, -1, 2, '0', NaN]) assert.throws(() => api.readScore(answers(value)));
  delete result.answers.logic;
  assert.throws(() => api.readScore(result));
});

test('history counts distinct articles, ignores terminal fragments and keeps the latest twenty', () => {
  const api = harness();
  const record = (path, score) => api.historyFor('alice', path, score);
  record('first', 0);
  assert.equal(record('first', 30).average, 30);
  assert.equal(record('second', null).count, 1);
  assert.equal(record('', 50).count, 1);
  for (let i = 0; i < 20; i++) record('new' + i, 10);
  assert.equal(record('', null).count, 20);
  assert.equal(record('', null).average, 10);
});

test('filter thresholds apply only to reviewed pushes, never to newly arriving rows', () => {
  const api = harness();
  const row = {};
  for (const [score, tier] of [[null, null], [0, 'black'], [39, 'black'], [40, 'gray'], [59, 'gray'], [60, null]]) {
    api.reviews.set('alice', { score, rows: new WeakSet([row]) });
    assert.equal(api.reviewTier('Alice', row), tier);
    assert.equal(api.reviewTier('Alice', {}), null);
  }
});

test('stopping the batch discards the in-flight decision and prevents further requests', async () => {
  const requests = [];
  const api = harness(options => requests.push(options), { model_id: 'jev' });
  const status = {};
  api.setup({ status, render() {}, busy() {} });
  api.location.pathname = '/bbs/Test/M.123.A.456.html';
  api.document.getElementById = () => ({
    childNodes: [],
    querySelectorAll(selector) {
      if (selector !== '.push') return [];
      return ['ReaderA', 'ReaderB'].map(id => ({
        matches: sel => sel === '.push',
        querySelector: sel => ({ textContent: sel === '.push-userid' ? id : ': test' }),
      }));
    },
  });
  const running = api.runReview();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request.url, 'http://127.0.0.1:3425/v1/systemone');
  assert.equal(request.method, 'POST');
  assert.equal(JSON.parse(request.data).model, 'jev');
  assert.equal(request.data.includes('ReaderA'), false);
  api.stopReview();
  request.onload({ status: 200, responseText: JSON.stringify(answers(0.05)) });
  await running;
  assert.equal(api.reviews.size, 0);
  assert.equal(requests.length, 1);
  assert.match(status.textContent, /已停止/);
});
