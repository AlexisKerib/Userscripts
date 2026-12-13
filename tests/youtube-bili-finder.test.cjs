'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '..', 'youtube-bili-finder.user.js'), 'utf8');
const YT = 'J1cZ0-heB8Q';
const CHANNEL = 'UC' + 'a'.repeat(22);
const MATCH = 'BV16vV66mEPa';
const OTHER = 'BV1PJLuzxE6r';
const PUB = Date.parse('2026-10-03T12:00:00Z') / 1000;
const WORDS = '住在日本的一戶建要按月繳納房貸及保險費。今天公開實際帳單並說明每月支出的差異。就算房屋已經買得起，也要考慮往後的修繕預算。最後把冬季的暖氣費跟夏天的電費拿出來比較。';
const YT_TITLE = '日本一戶建買得起，養得起嗎？公開我的每月帳單【No.311】';

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.events = {}; }
  set textContent(text) { this.children = [String(text)]; }
  get textContent() { return this.children.map((x) => typeof x === 'string' ? x : x.textContent).join(''); }
  appendChild(child) { if (typeof child !== 'string') child.parent = this; this.children.push(child); }
  replaceChildren(...children) { this.children = []; for (const child of children) this.appendChild(child); }
  remove() { this.parent.children = this.parent.children.filter((child) => child !== this); }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener(type, listener) { this.events[type] = listener; }
  get open() { return Object.hasOwn(this.attrs, 'open'); }
  set open(value) { if (value) this.attrs.open = ''; else delete this.attrs.open; }
  get dataset() {
    return Object.fromEntries(Object.entries(this.attrs).filter(([key]) => key.startsWith('data-'))
      .map(([key, value]) => [key.slice(5), value]));
  }
  get value() {
    return this.inputValue ?? (this.tag === 'select' ? this.children.find((el) => 'selected' in el.attrs)?.value : this.attrs.value) ?? '';
  }
  set value(value) { this.inputValue = value; }
  get checked() { return this.inputChecked ?? Object.hasOwn(this.attrs, 'checked'); }
  set checked(value) { this.inputChecked = value; }
  get elements() { return { namedItem: (name) => this.find((el) => el.attrs.name === name) }; }
  focus() { this.focused = true; }

  find(matches) {
    if (matches(this)) return this;
    for (const child of this.children) {
      if (typeof child !== 'string') {
        const found = child.find(matches);
        if (found) return found;
      }
    }
    return null;
  }

  querySelector(selector) {
    return this.find((el) => !selector.startsWith('.') && !selector.startsWith('#') ? el.tag === selector : selector.startsWith('.')
      ? (el.attrs.class || '').split(' ').includes(selector.slice(1))
      : (el.id || el.attrs.id) === selector.slice(1));
  }

  querySelectorAll(selector) {
    const results = [];
    const matches = selector === 'input[name="source"]:checked'
      ? (el) => el.tag === 'input' && el.attrs.name === 'source' && el.checked
      : (el) => el.tag === 'button' && el.attrs['data-action'] === 'source';
    this.find((el) => { if (matches(el)) results.push(el); return false; });
    return results;
  }
}

function load({ description = WORDS, decision = MATCH, mirrored = false, vuePlayer = false, crowdedSearch = false,
  auto = true, confirm = () => false, accepts = true, showing = true, missingDetails = false,
  archiveError = false, matchMid = '123456', noJev = false, delayedMount = false } = {}) {
  const root = new Element('html');
  const storage = new Map(crowdedSearch ? [] : [['ybf:channel:' + CHANNEL, { mids: ['123456'], src: 'confirm' }]]);
  if (auto) storage.set('ybf:settings', { auto });
  const requests = [];
  const imports = [];
  const modelInputs = [];
  const siteHits = Array.from({ length: 16 }, (_, i) => 'BV' + String(i).padStart(10, '0'));
  const binded = new Map();
  binded.list = () => [...binded];
  const playerPanel = new Element('div');
  playerPanel.id = 'dmplayer-ctl-panel';
  const playerInput = new Element('input');
  const player = { showing, toggles: 0, toggle() { this.showing = !this.showing; this.toggles++; } };
  const uiState = { showSearch: false, showing };
  let mounted = !delayedMount;
  playerPanel.querySelector = (selector) => selector === '.dm-search-overlay input[type="text"]' && uiState.showSearch && mounted
    ? playerInput : null;
  playerInput.dispatchEvent = (event) => {
    if (event.key === 'Enter' && accepts) { imports.push(playerInput.value); uiState.showSearch = false; }
  };
  if (vuePlayer) root.appendChild(playerPanel);
  const document = {
    documentElement: root,
    createTextNode: (s) => s,
    createElement: (tag) => {
      const el = new Element(tag);
      if (tag === 'canvas') el.getContext = () => {
        let offset = 0;
        return {
          drawImage(bitmap) { offset = bitmap.invert ? 1 : 0; },
          getImageData: () => ({ data: Uint8Array.from({ length: 256 }, (_, i) => (Math.floor(i / 4) + offset) % 2 * 255) }),
        };
      };
      return el;
    },
    getElementById: (id) => root.querySelector('#' + id),
    querySelector: (selector) => selector === '#dmplayer-ctl-panel .dm-search-overlay input[type="text"]'
      ? playerInput : root.querySelector(selector),
    querySelectorAll: () => [],
  };
  const window = {
    confirm,
    ytInitialPlayerResponse: {
      videoDetails: {
        videoId: YT, title: YT_TITLE,
        author: crowdedSearch ? '' : '測試頻道', channelId: crowdedSearch ? '' : CHANNEL,
        shortDescription: description, lengthSeconds: '600',
        thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/sample.jpg', width: 640 }] },
      },
      microformat: { playerMicroformatRenderer: { publishDate: '2026-10-03T12:00:00Z' } },
      captions: crowdedSearch ? {} : { playerCaptionsTracklistRenderer: { captionTracks: [
        { languageCode: 'zh-Hant', baseUrl: 'https://www.youtube.com/api/timedtext?v=' + YT },
      ] } },
    },
    dmPlayerCtl: vuePlayer ? { dmPlayer: player, dmStore: { binded }, panelApp: {}, uiState, panelId: playerPanel.id } : {
      dmPlayer: player, dmStore: { binded }, data: {},
      loadData({ source: match }) {
        if (accepts) { imports.push(match.id); this.data[YT] = { info: { id: match.id } }; }
      },
    },
  };
  const json = (data) => ({ responseText: JSON.stringify(data) });
  const bili = (data) => json({ code: 0, data });
  const title = (bv) => siteHits.includes(bv) ? YT_TITLE : bv === MATCH
    ? '在日本住一户建，一个月到底要花多少钱？【No.311】'
    : '日本一戶建買得起，養得起嗎？公開我的每月帳單【No.310】';
  function respond(url, request) {
    if (request.responseType === 'blob') {
      return { response: { invert: crowdedSearch && siteHits.some((bv) => url.pathname === '/' + bv + '.jpg') } };
    }
    if (['127.0.0.1', 'decision.example'].includes(url.hostname)) {
      if (url.pathname === '/v1/models') {
        assert.equal(request.headers['X-Magpie-Deciders'], '1');
        assert.equal(request.headers.Authorization, 'Bearer magpie-youtube-bili-finder');
        return json({ data: noJev ? [] : [{ id: 'typesafe/jev-latest', kind: 'decision' }] });
      }
      if (url.hostname === 'decision.example') {
        assert.equal(request.headers.Authorization, 'Bearer test-remote-key');
        assert.equal(url.pathname, '/decision/v1/systemone');
        assert.equal(JSON.parse(request.data).model, 'test-model');
        assert.equal(request.data.includes(WORDS), false);
        return json({ answers: { match: { choice: 'insufficient' } } });
      }
      assert.equal(url.pathname, '/v1/systemone');
      const payload = JSON.parse(request.data);
      assert.ok(['typesafe/jev-latest', 'legacy-jev'].includes(payload.model));
      const { candidates } = JSON.parse(payload.state.metadata);
      modelInputs.push(candidates);
      if (crowdedSearch) return json({ answers: { match: { choice: 'insufficient' } } });
      assert.equal(candidates.length, 2);
      const matched = candidates.find((c) => c.id === MATCH);
      assert.equal(matched.coverDistanceOutOf64, 0);
      assert.equal(matched.durationDifferenceSeconds, 1);
      assert.equal(matched.publicationDifferenceSeconds, 3600);
      assert.equal(matched.sameConfirmedUploader, matchMid === '123456');
      assert.equal(matched.descriptionSimilarity, 1);
      assert.equal(matched.captionSimilarity, 1);
      assert.equal(candidates.find((c) => c.id === OTHER).conflictingEpisode, true);
      assert.equal(request.data.includes(WORDS), false);
      return json({ answers: {
        match: { choice: decision, probabilities: { [decision]: 0.95, insufficient: 0.05 } },
        reason: { choice: 'cover' },
      } });
    }
    if (url.hostname === 'www.youtube.com' && url.pathname === '/api/timedtext') {
      assert.equal(url.searchParams.get('fmt'), 'json3');
      return json({ events: [{ segs: [{ utf8: WORDS }] }] });
    }
    if (url.hostname === 'subtitle.hdslb.com') return json({ body: [{ content: WORDS }] });
    if (crowdedSearch && url.hostname === 'search.brave.com') {
      return { responseText: '<a href="https://www.bilibili.com/video/' + MATCH + '">' + title(MATCH) + '</a>' };
    }
    if (url.hostname === 'html.duckduckgo.com') return { responseText: '', status: 503 };
    if (!crowdedSearch && url.hostname === 'www.google.com') {
      return { responseText: '<a href="https://www.bilibili.com/video/' + OTHER + '"><h3>' + title(OTHER) + '</h3></a>' };
    }
    if (url.hostname !== 'api.bilibili.com') return { responseText: '' };
    switch (url.pathname) {
      case '/x/web-interface/view': {
        const bvid = url.searchParams.get('bvid');
        const duration = crowdedSearch && bvid !== MATCH ? 613 : 599;
        if (bvid === MATCH && missingDetails) return json({ code: -404 });
        return bili({
          bvid, title: title(bvid), owner: { mid: bvid === MATCH ? matchMid : '123456', name: '測試頻道' },
          pic: '//i0.hdslb.com/' + bvid + '.jpg', duration,
          pubdate: PUB + 3600, pages: [{ cid: 123, duration }],
          stat: bvid === MATCH ? { danmaku: 0, reply: 128 } : {},
          desc: mirrored && bvid === MATCH ? WORDS + '\nYouTube 版：https://youtu.be/' + YT : WORDS,
        });
      }
      case '/x/web-interface/nav':
        return json({ code: -101, data: { wbi_img: {
          img_url: 'https://i0.hdslb.com/' + 'a'.repeat(32) + '.png',
          sub_url: 'https://i0.hdslb.com/' + 'b'.repeat(32) + '.png',
        } } });
      case '/x/space/wbi/arc/search':
        assert.equal(url.searchParams.get('order'), 'pubdate');
        assert.match(url.searchParams.get('w_rid'), /^[0-9a-f]{32}$/);
        if (archiveError) return json({ code: -403 });
        return bili({ page: { count: 1 }, list: { vlist: [{
          bvid: MATCH, title: title(MATCH), created: PUB + 3600, length: '9:59',
        }] } });
      case '/x/series/recArchivesByKeywords': return archiveError ? json({ code: -403 }) : bili({ archives: [] });
      case '/x/web-interface/search/type': return bili({ result: crowdedSearch ? siteHits.map((bvid) => ({
        type: 'video', bvid, title: title(bvid), mid: 123456, duration: '9:59', pubdate: PUB + 3600,
      })) : [] });
      case '/x/player/wbi/v2': return bili({ subtitle: { subtitles: [
        { lan: 'zh-CN', subtitle_url: '//subtitle.hdslb.com/subtitle.json' },
      ] } });
      default: throw new Error('Unexpected network request: ' + url);
    }
  }

  const location = { search: '?v=' + YT };
  const pending = [];
  vm.runInNewContext(source.replace(/\}\)\(\);\s*$/, [
    'window.test = { normalizeTitle, parseWebLinks, videoLink, findArchivesByPublicationWindow, signWbi,',
    '  textSimilarity, descriptionLinks, onPanelClick, onPanelChange, ownerBackup, mergeOwnerBackup,',
    '  fillLocalModel, changeDecisionKey };',
    '})();',
  ].join('\n')), {
    window, location, document, URL, URLSearchParams, console, Event,
    KeyboardEvent: class { constructor(type, options) { this.type = type; this.key = options.key; } },
    GM_getValue: (key, fallback) => storage.get(key) ?? fallback,
    GM_setValue: (key, value) => storage.set(key, value),
    GM_listValues: () => [...storage.keys()],
    GM_deleteValue: (key) => storage.delete(key),
    GM_registerMenuCommand() {},
    GM_xmlhttpRequest(request) {
      const url = new URL(request.url);
      requests.push(url);
      pending.push(() => request.onload({ status: 200, ...respond(url, request) }));
      queueMicrotask(() => pending.shift()());
    },
    createImageBitmap: async (blob) => blob,
    setTimeout() {},
    clearTimeout() {},
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(node) { if (node === playerPanel && delayedMount) queueMicrotask(() => { mounted = true; this.callback(); }); }
      disconnect() {}
    },
  });
  return { api: window.test, run: window.__ybf.run, document, storage, binded, imports, requests, modelInputs, location, window, player };
}

test('regional terms, plain text, and external links have distinct semantics', async () => {
  const { api } = load();
  assert.equal(api.normalizeTitle('滑鼠與軟體、應用程式'), api.normalizeTitle('鼠标与软件、应用程序'));
  assert.equal(api.textSimilarity('相同', '相同', 24), null);
  assert.equal(api.textSimilarity(WORDS + ' https://example.com/a', WORDS, 24), 1);
  const results = api.parseWebLinks([
    '<a href="/url?source=test&amp;q=https%3A%2F%2Fwww.bilibili.com%2Fvideo%2F' + MATCH + '">title</a>',
    '<a href="https://evilbilibili.com/video/' + OTHER + '">bad host</a>',
    '<a href="https://space.bilibili.com/123456/upload/video">UP</a>',
  ].join(''), 'https://www.google.com/search');
  assert.equal(results.length, 2);
  assert.equal(results[0].bvid, MATCH);
  assert.equal(results[1].mid, '123456');
  assert.equal((await api.descriptionLinks('推薦影片：https://www.bilibili.com/video/' + MATCH))[0].direct, false);
  assert.equal((await api.descriptionLinks('不是同片：https://www.bilibili.com/video/' + MATCH))[0].direct, false);
  assert.equal((await api.descriptionLinks('B 站版：https://www.bilibili.com/video/' + MATCH))[0].direct, true);
});

test('signed upload listing locates older pages without walking through every page', async () => {
  const { api } = load();
  const query = 'mid=123456&order=pubdate&wts=' + PUB;
  const key = '0123456789abcdef'.repeat(2);
  assert.equal(api.signWbi({ order: 'pubdate', mid: '123456' }, key, PUB),
    query + '&w_rid=' + createHash('md5').update(query + key).digest('hex'));
  const pages = [];
  const items = await api.findArchivesByPublicationWindow(async (page) => {
    pages.push(page);
    const created = PUB + (54 - page) * 86400;
    return { total: 100, list: [{ bvid: 'BV' + String(page).padStart(10, '0'), created }] };
  }, PUB);
  assert.equal(items[0].created, PUB);
  assert.ok(pages.length < 12);
});

test('promotes an archive hit over a weak web hit and imports the confirmed BV', async () => {
  const { run, document, storage, imports, binded, requests } = load();
  await run();
  assert.deepEqual(imports, [MATCH]);
  assert.equal(binded.get(YT).source.id, MATCH);
  assert.equal(storage.get('ybf:video:' + YT).bvid, MATCH);
  assert.match(document.getElementById('ybf-panel').textContent, /已配對/);
  assert.equal(requests.filter((url) => url.pathname === '/api/timedtext').length, 1);
  assert.equal(requests.filter((url) => url.pathname === '/v1/systemone').length, 1);
  assert.equal(requests.some((url) => /playurl|\.m4s|\.mp4/.test(url.pathname)), false);
});

test('a sparse Brave hit reaches cover comparison and the model despite a full Bilibili result page', async () => {
  const app = load({ crowdedSearch: true });
  await app.run();
  assert.ok(app.requests.some((url) => url.pathname === '/x/web-interface/view' && url.searchParams.get('bvid') === MATCH),
    'the correct candidate was cut before its Bilibili metadata was requested');
  const match = app.modelInputs[0]?.find((row) => row.id === MATCH);
  assert.equal(match?.coverDistanceOutOf64, 0, 'the correct candidate must reach the model with its cover evidence');
  assert.equal(match?.durationDifferenceSeconds, 1);
  assert.equal(app.requests.filter((url) => url.pathname === '/x/web-interface/view').length, 16);
  assert.deepEqual(app.imports, []);
});

function click(app, button) {
  return app.api.onPanelClick({ target: { closest: () => button } });
}

test('a model rejection is visible and does not bind; reviewing ignores an old match', async () => {
  const app = load({ decision: 'no_match' });
  await app.run();
  assert.deepEqual(app.imports, []);
  app.storage.set('ybf:video:' + YT, { bvid: OTHER, title: 'Previous result' });
  app.binded.set(YT, { source: { id: OTHER } });
  await app.run({ review: true });
  assert.match(app.document.getElementById('ybf-panel').textContent, /Magpie：不同片/);
  assert.match(app.document.getElementById('ybf-compare').textContent, /字幕100%/);
  app.api.onPanelChange({ target: { id: 'ybf-candidate', value: '1' } });
  assert.match(app.document.getElementById('ybf-compare').textContent, /集數不符/);
  app.api.onPanelChange({ target: { id: 'ybf-candidate', value: '0' } });
  assert.deepEqual(app.imports, []);
  assert.equal(app.binded.get(YT).source.id, OTHER);
  const button = app.document.getElementById('ybf-panel').find((el) => el.attrs['data-action'] === 'pick');
  await click(app, button);
  assert.deepEqual(app.imports, [MATCH]);
  assert.equal(app.binded.get(YT).source.id, MATCH);
});

test('explicit same-video link does not require a model; a stale SPA response cannot bind', async () => {
  const app = load({ mirrored: true });
  await app.run();
  assert.deepEqual(app.imports, [MATCH]);
  assert.equal(app.requests.some((url) => url.hostname === '127.0.0.1'), false);
  app.location.search = '?v=dDBeDru42qY';
  await app.run();
  assert.deepEqual(app.imports, [MATCH]);
  assert.match(app.document.getElementById('ybf-panel').textContent, /無法讀取目前的 YouTube 影片資料/);
});

test('hands off to the 2.x player URL input and persists the binding', async () => {
  const app = load({ mirrored: true, vuePlayer: true });
  await app.run();
  assert.deepEqual(app.imports, ['url=https://www.bilibili.com/video/' + MATCH]);
  assert.equal(app.window.dmPlayerCtl.uiState.showSearch, false);
  assert.equal(app.binded.get(YT).source.id, MATCH);
});

test('the layered panel defaults to manual confirmation, compares both real cover URLs, and retries only the selected finder', async () => {
  const app = load({ crowdedSearch: true, auto: false });
  await app.run();
  const panel = app.document.getElementById('ybf-panel');
  const compare = app.document.getElementById('ybf-compare');
  const workbench = app.document.getElementById('ybf-workbench');
  const settings = app.document.getElementById('ybf-settings');
  assert.deepEqual(panel.children.filter((el) => el.tag === 'details').slice(0, 3), [compare, workbench, settings]);
  assert.equal(compare.open, true);
  assert.equal(workbench.open, false);
  assert.equal(settings.open, false);
  assert.equal(compare.find((el) => el.attrs.src === 'https://i.ytimg.com/sample.jpg')?.attrs.referrerpolicy, 'no-referrer');
  const cover = compare.find((el) => el.attrs.src === 'https://i0.hdslb.com/' + MATCH + '.jpg');
  assert.ok(cover, 'first candidate shows its own Bilibili cover');
  cover.events.error();
  assert.equal(cover.hidden, true);
  assert.match(panel.textContent, /來自 Brave 影片/);
  assert.match(app.document.getElementById('ybf-trace').textContent, /這支在此來源排第 1/);
  const source = (id) => workbench.find((el) => el.dataset.action === 'source' && el.dataset.source === id);
  await click(app, source('ddg'));
  assert.match(app.document.getElementById('ybf-trace').textContent, /查詢未完成/);
  await click(app, source('brave'));

  const before = app.requests.length;
  await click(app, panel.find((el) => el.attrs['data-action'] === 'retry-source'));
  const fresh = app.requests.slice(before);
  assert.ok(fresh.some((url) => url.hostname === 'search.brave.com'));
  assert.ok(!fresh.some((url) => /google|duckduckgo/.test(url.hostname) || url.pathname.endsWith('/search/type')));
  assert.equal(app.document.getElementById('ybf-workbench').open, true);
  assert.deepEqual(app.imports, []);
  await click(app, panel.find((el) => el.attrs['data-action'] === 'pick'));
  assert.deepEqual(app.imports, [MATCH]);
});

test('saved settings change actual searches and text/model requests and survive clearing cache', async () => {
  const app = load({ crowdedSearch: true, auto: false });
  await app.run();
  const settings = app.document.getElementById('ybf-settings');
  const form = settings.querySelector('form');
  const submit = () => form.events.submit({ preventDefault() {} });
  form.elements.namedItem('baseURL').value = 'http://decision.example';
  submit();
  assert.equal(app.storage.get('ybf:settings'), undefined);
  assert.match(form.querySelector('#ybf-settings-status').textContent, /遠端 HTTPS/);
  for (const input of form.querySelectorAll('input[name="source"]:checked')) input.checked = input.value === 'brave';
  const jev = form.elements.namedItem('jev');
  jev.checked = false;
  form.events.change({ target: { name: 'jev', checked: false } });
  assert.equal(form.querySelector('#ybf-magpie-fields').disabled, true);
  form.elements.namedItem('text').checked = false;
  submit();
  assert.equal(app.storage.get('ybf:magpie').disabled, true);
  assert.deepEqual(Array.from(app.storage.get('ybf:settings').sources), ['brave']);
  const before = app.requests.length;
  await app.run();
  const fresh = app.requests.slice(before);
  assert.ok(fresh.some((url) => url.hostname === 'search.brave.com'));
  assert.ok(fresh.every((url) => !/google|duckduckgo|127\.0\.0\.1/.test(url.hostname)
    && !/timedtext|\/x\/player\/|\/search\/type/.test(url.pathname)));
  assert.match(app.document.getElementById('ybf-compare').textContent, /字幕已停用/);
  app.storage.set('ybf:video:' + YT, { bvid: MATCH });
  app.window.__ybf.clearCache();
  assert.equal(app.storage.has('ybf:video:' + YT), false);
  assert.equal(app.storage.get('ybf:settings').text, false);
  assert.equal(app.storage.get('ybf:magpie').disabled, true);
});

test('a BV bound to another video is not applied automatically or without confirmation', async () => {
  const app = load({ mirrored: true });
  const otherVideo = '0E-U_blQYAg';
  app.binded.set(otherVideo, { source: { id: MATCH } });
  await app.run();
  const panel = app.document.getElementById('ybf-panel');
  assert.match(panel.textContent, /已綁到其他 YouTube 影片/);
  await click(app, panel.find((el) => el.attrs['data-action'] === 'pick'));
  assert.equal(app.binded.get(YT), undefined);
  app.window.confirm = () => true;
  await click(app, panel.find((el) => el.attrs['data-action'] === 'pick'));
  assert.equal(app.binded.get(YT).source.id, MATCH);
  assert.equal(app.binded.get(otherVideo).source.id, MATCH);
});

test('a stale Finder entry does not import over the current player binding', async () => {
  const app = load({ mirrored: true });
  app.storage.set('ybf:video:' + YT, { bvid: MATCH });
  app.binded.set(YT, { source: { id: OTHER } });
  await app.run();
  assert.match(app.document.getElementById('ybf-panel').textContent, /目前綁定：BV1PJLuzxE6r/);
  assert.deepEqual(app.imports, []);
  assert.equal(app.binded.get(YT).source.id, OTHER);
});

test('UP 主投稿 shows mapping and canonical UID independently of the archive result, and displays distinct public counts', async () => {
  for (const [options, expected] of [
    [{ archiveError: true, mirrored: true, description: 'B 站版：https://www.bilibili.com/video/' + MATCH }, 'UID 相符'],
    [{ matchMid: '987654', mirrored: true }, 'UID 不符'],
    [{ missingDetails: true, description: 'B 站版：https://www.bilibili.com/video/' + MATCH }, '無法核對'],
  ]) {
    const app = load({ ...options, auto: false });
    app.storage.set('ybf:magpie', { disabled: true });
    await app.run();
    const report = app.document.getElementById('ybf-workbench');
    const up = report.find((el) => el.dataset.action === 'source' && el.dataset.source === 'up');
    await click(app, up);
    const trace = app.document.getElementById('ybf-trace');
    assert.match(trace.textContent, /頻道配對：已確認/);
    assert.ok(trace.find((el) => el.attrs.href === 'https://space.bilibili.com/123456'));
    assert.match(trace.textContent, new RegExp(expected));
    if (options.archiveError) assert.match(trace.textContent, /查詢未完成/);
    if (options.archiveError) {
      const compare = app.document.getElementById('ybf-compare');
      assert.match(compare.textContent, /B 站彈幕（整支）0 條/);
      assert.match(compare.textContent, /B 站留言（整支）128 則/);
    }
    if (options.missingDetails) assert.match(app.document.getElementById('ybf-compare').textContent, /B 站彈幕（整支）未取得/);
  }
});

test('explicit confirmation enables danmaku exactly once and closes Finder on both player versions', async () => {
  for (const vuePlayer of [false, true]) {
    for (const showing of [false, true]) {
      const app = load({ auto: false, mirrored: true, vuePlayer, showing, delayedMount: vuePlayer });
      await app.run();
      await click(app, app.document.getElementById('ybf-pick'));
      assert.equal(app.player.showing, true);
      assert.equal(app.player.toggles, showing ? 0 : 1);
      assert.equal(app.document.getElementById('ybf-panel'), null);
      assert.match(app.document.getElementById('ybf-toast').textContent, /公開彈幕 0 條/);
      assert.equal(app.binded.get(YT).source.id, MATCH);
    }
  }
});

test('failed handoff keeps both the original binding and the actionable panel', async () => {
  for (const mode of ['legacy', 'vue', 'missing']) {
    const app = load({ auto: false, mirrored: true, vuePlayer: mode === 'vue', accepts: false, showing: false });
    if (mode === 'missing') delete app.window.dmPlayerCtl;
    const original = { source: { id: OTHER } };
    app.binded.set(YT, original);
    app.storage.set('ybf:video:' + YT, { bvid: OTHER });
    await app.run({ review: true });
    const pick = app.document.getElementById('ybf-pick');
    await click(app, pick);
    assert.equal(app.binded.get(YT), original);
    assert.equal(app.storage.get('ybf:video:' + YT).bvid, OTHER);
    assert.equal(app.document.getElementById('ybf-pick'), pick);
    assert.equal(pick.disabled, false);
    assert.match(app.document.getElementById('ybf-handoff-status').textContent, /請確認播放器已載入/);
    assert.equal(app.player.toggles, 0);
  }
});

test('owner backups round trip only confirmed mappings, validate before writing, and preserve conflicts', () => {
  const app = load();
  const second = 'UC' + 'b'.repeat(22);
  const third = 'UC' + 'c'.repeat(22);
  app.storage.set('ybf:channel:' + second, { src: 'guess', mids: ['999'] });
  app.storage.set('ybf:video:' + YT, { bvid: MATCH });
  app.storage.set('ybf:magpie', { apiKey: 'do-not-export' });
  const roundTrip = JSON.parse(JSON.stringify(app.api.ownerBackup()));
  assert.deepEqual(roundTrip, { version: 1, mappings: [{ channelId: CHANNEL, mids: ['123456'] }] });
  const rows = [{ channelId: second, mids: ['9007199254740993'] }, { channelId: third, mids: [1] }];
  assert.throws(() => app.api.mergeOwnerBackup({ version: 1, mappings: rows }), /Invalid owner mapping/);
  assert.equal(app.storage.get('ybf:channel:' + second).src, 'guess');
  const merge = (mappings) => ({ ...app.api.mergeOwnerBackup({ version: 1, mappings }) });
  assert.deepEqual(merge([...roundTrip.mappings, rows[0]]), { added: 1, duplicate: 1, conflict: 0 });
  assert.deepEqual(merge([{ channelId: second, mids: ['2'] }]), { added: 0, duplicate: 0, conflict: 1 });
  assert.equal(app.storage.get('ybf:channel:' + second).mids[0], '9007199254740993');
});

test('decision settings seed local Magpie, retain legacy fields, and require trusted opt-in for remote', async () => {
  const app = load({ auto: false });
  await app.run();
  const form = app.document.getElementById('ybf-settings').querySelector('form');
  const field = (name) => form.elements.namedItem(name);
  assert.equal(field('baseURL').value, 'http://127.0.0.1:3425/v1');
  assert.match(form.querySelector('#ybf-decision-key').textContent, /magpie-youtube-bili-finder/);
  await app.api.fillLocalModel(form);
  assert.equal(field('model_id').value, 'typesafe/jev-latest');
  const apiKey = 'test-remote-key';
  field('baseURL').value = 'https://decision.example/decision/v1';
  field('model_id').value = 'test-model';
  app.window.prompt = () => apiKey;
  app.api.changeDecisionKey(form);
  const submit = (isTrusted) => form.events.submit({ preventDefault() {}, isTrusted });
  const prompts = [];
  app.window.confirm = (message) => { prompts.push(message); return false; };
  submit(false);
  assert.equal(prompts.length, 0);
  submit(true);
  assert.match(prompts[0], /https:\/\/decision\.example\/decision\/v1.*影片標題/);
  assert.equal(app.storage.get('ybf:magpie'), undefined);
  assert.equal(app.requests.some((url) => url.hostname === 'decision.example'), false);
  app.window.confirm = () => true;
  submit(true);
  assert.equal(app.storage.get('ybf:magpie').approvedBase, 'https://decision.example/decision/v1');
  assert.equal(form.textContent.includes(apiKey), false);
  await app.run();
  assert.match(app.document.getElementById('ybf-panel').textContent, /決策模型：證據不足/);
  field('baseURL').value = 'https://other.example/v1';
  submit(true);
  assert.equal(app.storage.get('ybf:magpie').baseURL, 'https://decision.example/decision/v1');
  assert.match(form.querySelector('#ybf-settings-status').textContent, /請設定遠端 apiKey/);
  app.storage.set('ybf:magpie', { port: 3842, model: 'legacy-jev' });
  await app.run();
  assert.ok(app.requests.some((url) => url.port === '3842' && url.pathname === '/v1/systemone'));
  const offline = load({ auto: false, noJev: true });
  await offline.run();
  const offlineForm = offline.document.getElementById('ybf-settings').querySelector('form');
  await offline.api.fillLocalModel(offlineForm);
  assert.match(offlineForm.querySelector('#ybf-decision-model-status').textContent, /可手動填寫/);
});
