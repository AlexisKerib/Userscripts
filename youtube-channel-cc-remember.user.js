// ==UserScript==
// @name        YouTube Channel CC Remember
// @name:zh-TW  YouTube 頻道字幕記憶
// @namespace   Violentmonkey Scripts
// @icon        https://www.youtube.com/s/desktop/e60429bd/img/favicon.ico
// @version     0.5.0
//
// @match       https://www.youtube.com/*
// @noframes
// @grant       GM_getValue
// @grant       GM_setValue
// @grant       GM_registerMenuCommand
// @grant       unsafeWindow
// @run-at      document-idle
//
// @author      AlexisKerib
// @description 依頻道記住字幕開關與字幕語言，之後在同頻道其他影片自動套用。
// ==/UserScript==

/*
 * Remember caption visibility and native caption language per channel on
 * desktop watch pages. Match the current URL, player, and channel metadata
 * before reading or changing captions. Once tracks are available, restore
 * the saved on/off flag and, when on, the saved language or the first track.
 * Retry until the player confirms both settings or the restore window ends.
 * Use the confirmed result as the baseline for learning user changes.
 */

(function () {
  'use strict';

  const STORE_KEY = 'channelPrefs';
  const POLL_MS = 1000;
  const APPLY_TIMEOUT_MS = 15000;
  const LEARN_DELAY_MS = 150;
  const CC_BUTTON = 'button[aria-pressed][aria-keyshortcuts="c" i], '
    + 'button[aria-pressed][aria-label$="(c)" i], '
    + 'button[aria-pressed][aria-label$="（c）" i]';
  const pageWindow = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
  let watch = null;
  let overviewDialog = null;

  // --- storage -------------------------------------------------------------

  function loadPrefs() {
    const raw = GM_getValue(STORE_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  function savePrefs(prefs) {
    GM_setValue(STORE_KEY, prefs);
  }

  function getChannelPref(channelId) {
    return loadPrefs()[channelId] || null;
  }

  function patchChannelPref(channelId, patch) {
    const prefs = loadPrefs();
    const prev = prefs[channelId] || {};
    prefs[channelId] = Object.assign({}, prev, patch, {
      name: patch.name || prev.name || '',
    });
    savePrefs(prefs);
  }

  // --- page context --------------------------------------------------------

  function extractBalancedJson(text, name) {
    const idx = text.indexOf(name);
    if (idx === -1) return null;
    const start = text.indexOf('{', idx);
    if (start === -1) return null;
    let depth = 0;
    let inStr = false;
    let quote = '';
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (c === '\\') i++;
        else if (c === quote) inStr = false;
        continue;
      }
      if (c === '"' || c === "'") { inStr = true; quote = c; continue; }
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(text.slice(start, i + 1)); } catch (e) { return null; }
        }
      }
    }
    return null;
  }

  function getInitialDetails(videoId) {
    const details = pageWindow.ytInitialPlayerResponse?.videoDetails;
    if (details?.videoId === videoId && details.channelId) return details;
    for (const script of document.querySelectorAll('script')) {
      const parsed = extractBalancedJson(script.textContent || '', 'ytInitialPlayerResponse');
      const candidate = parsed?.videoDetails;
      if (candidate?.videoId === videoId && candidate.channelId) return candidate;
    }
    return null;
  }

  function getWatch() {
    const videoId = location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;
    if (videoId !== (watch?.videoId ?? null)) {
      watch = videoId ? {
        videoId, deadline: Date.now() + APPLY_TIMEOUT_MS, channel: null,
        player: null, baseline: null, restored: false, retryAt: 0, input: null,
      } : null;
    }
    if (!watch) return null;

    for (const video of pageWindow.document.querySelectorAll('ytd-player video')) {
      let player = video.parentElement;
      while (player && player.localName !== 'ytd-player' && typeof player.getOption !== 'function') {
        player = player.parentElement;
      }
      if (typeof player?.getOption !== 'function') continue;

      const activeId = safeCall(() => player.getVideoData?.()?.video_id);
      if (activeId && activeId !== videoId) continue;
      const details = safeCall(() => player.getPlayerResponse?.()?.videoDetails);
      if (details?.videoId && details.videoId !== videoId) continue;
      const matchingDetails = details?.videoId === videoId ? details : null;
      if (!matchingDetails && activeId !== videoId) continue;
      if (!watch.channel) {
        const source = matchingDetails?.channelId ? matchingDetails : getInitialDetails(videoId);
        if (!source) continue;
        watch.channel = { id: source.channelId, name: source.author || '' };
      }
      if (watch.player !== player) {
        watch.player = player;
        watch.baseline = null;
        watch.input = null;
      }
      return watch;
    }
    return null;
  }

  // --- caption state -------------------------------------------------------

  function safeCall(fn) {
    try { return fn(); } catch (e) { console.info('[cc-remember] player API failed:', e); return undefined; }
  }

  function getTracklist(player) {
    const list = safeCall(() => player.getOption('captions', 'tracklist'));
    return Array.isArray(list) ? list : [];
  }

  function captionState(player) {
    const button = player.querySelector(CC_BUTTON);
    const pressed = button?.getAttribute('aria-pressed');
    const uiOn = pressed === 'true' ? true : pressed === 'false' ? false : null;
    const flag = safeCall(() => player.isSubtitlesOn?.());
    const apiOn = typeof flag === 'boolean' ? flag : null;
    const track = safeCall(() => player.getOption('captions', 'track'));
    const lang = isNativeTrack(track) ? { code: track.languageCode || '', name: trackName(track) } : null;
    return { button, uiOn, apiOn, on: uiOn ?? apiOn, track, lang };
  }

  function isNativeTrack(track) {
    return Boolean(trackKeyOf(track)) && !isAutoGenerated(track)
      && !track.translationLanguage && !track.translatedLanguage;
  }

  function isAutoGenerated(track) {
    const id = track.vssId || track.vss_id;
    return track.kind === 'asr' || (typeof id === 'string' && id.startsWith('a.'));
  }

  function trackName(track) {
    const n = track?.displayName || track?.languageName || track?.name;
    if (!n) return '';
    if (typeof n === 'string') return n;
    return n.simpleText || (Array.isArray(n.runs) ? n.runs.map(r => r.text || '').join('') : '') || '';
  }

  function findTrack(tracklist, lang) {
    if (!lang) return null;
    if (lang.code) {
      const byCode = tracklist.find(t => t?.languageCode === lang.code && isNativeTrack(t));
      if (byCode) return byCode;
    }
    if (lang.name) {
      const byName = tracklist.find(t => trackName(t) === lang.name && isNativeTrack(t));
      if (byName) return byName;
    }
    return null;
  }

  function trackKeyOf(track) {
    return track?.languageCode || trackName(track);
  }

  function matchesTrack(current, wanted) {
    return Boolean(trackKeyOf(wanted)) && trackKeyOf(current) === trackKeyOf(wanted)
      && isAutoGenerated(current) === isAutoGenerated(wanted)
      && !current.translationLanguage && !current.translatedLanguage;
  }

  function setCaptionVisibility(player, wanted, state) {
    const current = state.apiOn ?? state.uiOn;
    if (current === wanted) return;
    const setVisibility = wanted ? player.toggleSubtitlesOn : player.toggleSubtitlesOff;
    if (typeof setVisibility === 'function') {
      safeCall(() => setVisibility.call(player));
    } else if (current !== null && typeof player.toggleSubtitles === 'function') {
      safeCall(() => player.toggleSubtitles());
    } else if (state.uiOn !== null && state.uiOn !== wanted) {
      state.button.click();
    }
  }

  // --- restoring and learning ---------------------------------------------

  function restoreCaptions(entry, state, tracklist, now) {
    const pref = getChannelPref(entry.channel.id);
    if (typeof pref?.on !== 'boolean') return true;

    const track = pref.on ? findTrack(tracklist, pref.lang) || tracklist[0] : null;
    const trackMatches = !track || matchesTrack(state.track, track);
    const visibilityMatches = state.on === pref.on && (state.apiOn === null || state.apiOn === pref.on);
    if (visibilityMatches && trackMatches) return true;
    if (now >= entry.deadline) return true;
    if (now < entry.retryAt) return false;

    entry.retryAt = now + POLL_MS;
    if (!trackMatches) {
      safeCall(() => entry.player.setOption('captions', 'track', track));
      state = captionState(entry.player);
    }
    setCaptionVisibility(entry.player, pref.on, state);
    return false;
  }

  function learnChanges(channel, previous, state, input) {
    if (!previous || state.on === null) return false;
    const patch = { name: channel.name };
    if (previous.on !== null && previous.on !== state.on) patch.on = state.on;
    if (state.on && state.lang) {
      const changedLanguage = state.lang.code !== previous.lang?.code || state.lang.name !== previous.lang?.name;
      const selectedWhileOff = input === 'track' && patch.on === true;
      const keepSavedLanguage = input === 'toggle' && getChannelPref(channel.id)?.lang;
      if ((changedLanguage || selectedWhileOff) && !keepSavedLanguage) patch.lang = state.lang;
    }
    if (patch.on === undefined && !patch.lang) return false;
    patchChannelPref(channel.id, patch);
    return true;
  }

  function updateCaptions(entry = getWatch()) {
    if (!entry) return;
    const tracklist = getTracklist(entry.player);
    if (tracklist.length === 0) {
      entry.baseline = null;
      return;
    }
    const state = captionState(entry.player);
    const now = Date.now();

    if (entry.input) {
      if (learnChanges(entry.channel, entry.input.before, state, entry.input.kind)) {
        entry.restored = true;
        entry.input = null;
        entry.baseline = state;
        return;
      }
      if (now < entry.input.until) return;
      entry.input = null;
    }
    if (entry.restored) learnChanges(entry.channel, entry.baseline, state);
    else entry.restored = restoreCaptions(entry, state, tracklist, now);
    if (entry.restored && state.on !== null) entry.baseline = state;
  }

  function watchInput(entry, kind) {
    const before = captionState(entry.player);
    const input = { before, kind, until: Date.now() + POLL_MS };
    entry.input = input;
    setTimeout(() => {
      // Navigation or a new input invalidates this sample.
      if (getWatch() === entry && entry.input === input) updateCaptions(entry);
    }, LEARN_DELAY_MS);
  }

  document.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    const control = event.target?.closest?.(`${CC_BUTTON}, [role="menuitemradio"]`);
    if (!control) return;
    const entry = getWatch();
    if (entry?.player.contains(control)) watchInput(entry, control.matches(CC_BUTTON) ? 'toggle' : 'track');
  }, true);

  document.addEventListener('keydown', (event) => {
    if (overviewDialog?.open || !event.isTrusted || event.key?.toLowerCase() !== 'c'
      || event.ctrlKey || event.altKey || event.metaKey
      || event.isComposing || event.target?.isContentEditable || event.target?.closest?.('input, select, textarea')) return;
    const entry = getWatch();
    if (entry) watchInput(entry, 'toggle');
  }, true);

  // --- menu ----------------------------------------------------------------

  function showToast(text) {
    const old = document.getElementById('ycr-toast');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    const el = document.createElement('div');
    el.id = 'ycr-toast';
    el.textContent = text;
    el.style.cssText = 'position:fixed;z-index:2147483647;bottom:48px;left:50%;'
      + 'transform:translateX(-50%);padding:10px 16px;border-radius:8px;'
      + 'background:rgba(20,20,20,.92);color:#fff;'
      + 'font:500 14px/1.4 Roboto,Arial,sans-serif;pointer-events:none;max-width:80vw;';
    (document.body || document.documentElement).appendChild(el);
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 4000);
  }

  function showToastNoChannel() {
    showToast('目前頁面不是影片頁');
  }

  function describePref(pref) {
    if (!pref) return '無記錄';
    const on = pref.on === true ? '開' : pref.on === false ? '關' : '未設定';
    const lang = pref.lang
      ? (pref.lang.name || '?') + ' (' + (pref.lang.code || '?') + ')'
      : '未設定';
    return '字幕' + on + ' · 語言:' + lang;
  }

  function menuShow() {
    const channel = getWatch()?.channel;
    if (!channel) return showToastNoChannel();
    showToast((channel.name || channel.id) + ' — ' + describePref(getChannelPref(channel.id)));
  }

  function appendElement(parent, tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    parent.append(element);
    return element;
  }

  function overviewRecords() {
    const records = [];
    for (const [channelId, pref] of Object.entries(loadPrefs())) {
      if (!pref || typeof pref !== 'object' || Array.isArray(pref)) continue;
      const name = typeof pref.name === 'string' ? pref.name.trim() || channelId : channelId;
      const status = pref.on === true ? 'on' : pref.on === false ? 'off' : 'unset';
      const languageName = typeof pref.lang?.name === 'string' ? pref.lang.name.trim() : '';
      const languageCode = typeof pref.lang?.code === 'string' ? pref.lang.code.trim() : '';
      records.push({ name, status, language: languageName || languageCode || '未設定' });
    }
    const collator = new Intl.Collator('zh-Hant', { numeric: true });
    return records.sort((left, right) => collator.compare(left.name, right.name));
  }

  function showOverview() {
    if (overviewDialog?.open) return;

    const labels = { all: '全部', on: '開啟', off: '關閉', unset: '未設定' };
    const records = overviewRecords();
    const dialog = document.createElement('dialog');
    dialog.id = 'ycr-channel-overview';
    dialog.setAttribute('aria-labelledby', 'ycr-overview-title');
    appendElement(dialog, 'style', OVERVIEW_STYLE);

    const header = appendElement(dialog, 'header');
    const heading = appendElement(header, 'div');
    const title = appendElement(heading, 'h2', '全部頻道字幕設定');
    title.id = 'ycr-overview-title';
    const count = appendElement(heading, 'p');
    count.setAttribute('role', 'status');
    const close = appendElement(header, 'button', '×', 'ycr-close');
    close.type = 'button';
    close.setAttribute('aria-label', '關閉彈窗');
    close.addEventListener('click', () => dialog.close());

    const controls = appendElement(dialog, 'div', '', 'ycr-controls');
    const searchField = appendElement(controls, 'label', '', 'ycr-search');
    const search = appendElement(searchField, 'input');
    search.type = 'search';
    search.placeholder = '搜尋頻道名稱';
    search.setAttribute('aria-label', search.placeholder);
    search.autofocus = true;
    const filters = appendElement(controls, 'div', '', 'ycr-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', '字幕開關篩選');
    for (const [status, label] of Object.entries(labels)) {
      const button = appendElement(filters, 'button', label);
      button.type = 'button';
      button.value = status;
      button.setAttribute('aria-pressed', String(status === 'all'));
    }

    const results = appendElement(dialog, 'div', '', 'ycr-results');
    const table = appendElement(results, 'table');
    const columns = table.createTHead().insertRow();
    for (const label of ['頻道', '字幕開關', '字幕語言']) {
      appendElement(columns, 'th', label).scope = 'col';
    }
    const body = table.createTBody();
    const rows = records.map(({ name, status, language }) => {
      const row = body.insertRow();
      appendElement(row, 'th', name).scope = 'row';
      const badge = appendElement(row.insertCell(), 'span', labels[status], 'ycr-status');
      badge.dataset.status = status;
      row.insertCell().textContent = language;
      return { row, status, searchName: name.normalize('NFKC').toLocaleLowerCase() };
    });
    const empty = appendElement(results, 'p', records.length ? '找不到符合的頻道' : '目前沒有已記錄的頻道', 'ycr-empty');

    let selected = 'all';
    function updateResults() {
      const term = search.value.trim().normalize('NFKC').toLocaleLowerCase();
      let visible = 0;
      for (const { row, status, searchName } of rows) {
        row.hidden = (selected !== 'all' && selected !== status) || !searchName.includes(term);
        if (!row.hidden) visible++;
      }
      table.hidden = visible === 0;
      empty.hidden = visible !== 0;
      count.textContent = visible === records.length
        ? `共 ${records.length} 個頻道`
        : `顯示 ${visible} / ${records.length} 個頻道`;
      for (const button of filters.children) {
        button.setAttribute('aria-pressed', String(button.value === selected));
      }
    }
    filters.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      selected = button.value;
      updateResults();
    });
    search.addEventListener('input', updateResults);
    updateResults();

    // Keep YouTube's keyboard shortcuts out of the modal without blocking native keys.
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('keyup', event => event.stopPropagation());
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (overviewDialog === dialog) overviewDialog = null;
    }, { once: true });
    (document.body || document.documentElement).append(dialog);
    overviewDialog = dialog;
    dialog.showModal();
  }

  const OVERVIEW_STYLE = `
    #ycr-channel-overview {
      color-scheme: light dark;
      --panel: light-dark(#fff, #212124);
      --surface: light-dark(#f5f5f7, #2a2a2e);
      --text: light-dark(#17171a, #f5f4f6);
      --muted: light-dark(#575760, #bcbac4);
      --border: light-dark(#e5e4e9, #3e3d45);
      --accent: light-dark(#a42430, #ffadb5);
      --selected: light-dark(#fff0f1, #4b292f);
      box-sizing: border-box;
      width: min(560px, calc(100% - 32px));
      max-height: min(80vh, 680px);
      margin: auto;
      padding: 0;
      overflow: hidden;
      border: 1px solid var(--border);
      border-radius: 18px;
      background: var(--panel);
      color: var(--text);
      font: 14px/1.45 system-ui, sans-serif;
      box-shadow: 0 15px 50px #0004;
    }
    :root[dark] #ycr-channel-overview { color-scheme: dark; }
    :root[light] #ycr-channel-overview { color-scheme: light; }
    #ycr-channel-overview[open] { display: flex; flex-direction: column; }
    #ycr-channel-overview::backdrop { background: #0008; }
    #ycr-channel-overview [hidden] { display: none; }
    #ycr-channel-overview header {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 16px 20px 12px; border-bottom: 1px solid var(--border);
    }
    #ycr-channel-overview h2 { margin: 0; font: 650 19px/1.35 system-ui, sans-serif; }
    #ycr-channel-overview [role="status"] { margin: 3px 0 0; color: var(--muted); font-size: 13px; }
    #ycr-channel-overview button {
      border: 1px solid transparent; background: var(--surface); color: var(--text);
      font: inherit; cursor: pointer;
    }
    #ycr-channel-overview .ycr-close { border-radius: 8px; min-width: 34px; min-height: 34px; font-size: 22px; }
    #ycr-channel-overview .ycr-controls { padding: 14px 20px 8px; }
    #ycr-channel-overview .ycr-search { display: block; position: relative; }
    #ycr-channel-overview .ycr-search::before, #ycr-channel-overview .ycr-search::after {
      content: ""; position: absolute; color: var(--muted); pointer-events: none;
    }
    #ycr-channel-overview .ycr-search::before {
      left: 12px; top: calc(50% - 7px); width: 9px; height: 9px;
      border: 1.5px solid currentColor; border-radius: 50%;
    }
    #ycr-channel-overview .ycr-search::after {
      left: 21px; top: calc(50% + 3px); width: 6px; height: 1.5px;
      transform: rotate(45deg); background: currentColor;
    }
    #ycr-channel-overview input {
      box-sizing: border-box; width: 100%; padding: 8px 11px 8px 34px;
      border: 1px solid var(--border); border-radius: 8px; background: var(--surface);
      color: var(--text); font: inherit; font-size: 16px;
    }
    #ycr-channel-overview input::placeholder { color: var(--muted); }
    #ycr-channel-overview .ycr-filters { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    #ycr-channel-overview .ycr-filters button { padding: 4px 10px; border-radius: 100px; }
    #ycr-channel-overview [aria-pressed="true"] {
      border-color: var(--accent); background: var(--selected); color: var(--accent);
    }
    #ycr-channel-overview .ycr-results { min-height: 0; overflow: auto; padding: 0 20px 12px; }
    #ycr-channel-overview table { width: 100%; border-collapse: separate; border-spacing: 0; text-align: left; }
    #ycr-channel-overview th, #ycr-channel-overview td { padding: 9px 6px; overflow-wrap: anywhere; }
    #ycr-channel-overview th:first-child { padding-left: 0; }
    #ycr-channel-overview th:last-child, #ycr-channel-overview td:last-child { padding-right: 0; }
    #ycr-channel-overview thead th {
      position: sticky; top: 0; z-index: 1; background: var(--panel);
      font-weight: 500; color: var(--muted); font-size: 13px; white-space: nowrap;
    }
    #ycr-channel-overview tbody th, #ycr-channel-overview tbody td { border-top: 1px solid var(--border); }
    #ycr-channel-overview tbody th { font-weight: 550; width: 50%; }
    #ycr-channel-overview tbody td:last-child { color: var(--muted); }
    #ycr-channel-overview .ycr-status {
      display: inline-flex; align-items: center; gap: 5px;
      white-space: nowrap; padding: 2px 8px; border-radius: 100px;
      font-size: 12px; background: var(--surface); color: var(--muted);
    }
    #ycr-channel-overview .ycr-status::before {
      content: ""; width: 5px; height: 5px; border-radius: 50%; background: currentColor;
    }
    #ycr-channel-overview [data-status="on"] {
      background: light-dark(#e7f6ee, #263c31); color: light-dark(#1b6742, #96dfb7);
    }
    #ycr-channel-overview [data-status="off"] {
      background: light-dark(#f4ecf4, #3c303f); color: light-dark(#584358, #e1c2df);
    }
    #ycr-channel-overview .ycr-empty { margin: 0; padding: 16px 0; color: var(--muted); }
    @media (max-width: 420px) {
      #ycr-channel-overview header, #ycr-channel-overview .ycr-controls,
      #ycr-channel-overview .ycr-results { padding-inline: 12px; }
    }
    @media (pointer: coarse) {
      #ycr-channel-overview button { min-height: 44px; }
    }
  `;

  function menuRegister() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    GM_registerMenuCommand('顯示本頻道字幕設定', menuShow);
    GM_registerMenuCommand('顯示全部頻道字幕設定', showOverview);
  }

  // --- boot ----------------------------------------------------------------

  document.addEventListener('yt-navigate-finish', () => updateCaptions());
  document.addEventListener('yt-page-data-updated', () => updateCaptions());
  setInterval(updateCaptions, POLL_MS);
  updateCaptions();
  menuRegister();
})();
