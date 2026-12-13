// ==UserScript==
// @name         B站彈幕播放器 · 補丁
// @namespace    Violentmonkey Scripts
// @version      1.1.0
// @icon         https://www.google.com/s2/favicons?sz=64&domain=bilibili.com
// @description  補丁：b/n 平移彈幕時間軸（±0.5s，toast 提示，可換鍵位）+ 修復「0 彈幕」B 站被風控時的 view 請求失敗（pagelist 回填 cid）。獨立腳本，不改原版。
// @match        *://*/*
// @grant        GM_registerMenuCommand
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @connect      api.bilibili.com
// @run-at       document-idle
//
// @author       AlexisKerib
// ==/UserScript==

// Provenance & maintenance context: bili-dm-player/.scratch/personal-branch/map.md
// Everything here dies if upstream drops unsafeWindow.dmPlayerCtl — grep the
// upstream dist first to confirm the hook still exists.

(function () {
  'use strict';

  const STEP_MS = 500;
  const STORE = 'dm-player-patch-v1';

  // ---------- Settings ----------
  const defaults = {
    hotkeys: { toggleDanmaku: 'd', openSearch: 's', shiftEarlier: 'b', shiftLater: 'n' },
  };

  function storeGet(key, def) {
    try {
      const raw = GM_getValue(STORE, null);
      if (raw === null) return def;
      const obj = JSON.parse(raw);
      return obj[key] !== undefined ? obj[key] : def;
    } catch {
      return def;
    }
  }
  function storeSet(key, val) {
    try {
      const raw = GM_getValue(STORE, null);
      const obj = raw ? JSON.parse(raw) : {};
      obj[key] = val;
      GM_setValue(STORE, JSON.stringify(obj));
    } catch {}
  }
  const settings = { hotkeys: storeGet('hotkeys', defaults.hotkeys) };
  const hotkey = (a) => (settings.hotkeys[a] || defaults.hotkeys[a] || '').toLowerCase();

  function toast(text) {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = [
      'position:fixed', 'top:12%', 'left:50%', 'transform:translate(-50%,-50%)',
      'z-index:900000', 'padding:10px 24px', 'border-radius:10px',
      'background:rgba(0,0,0,.78)', 'color:#fff', 'font:14px/1.5 system-ui,sans-serif',
      'pointer-events:none', 'box-shadow:0 4px 20px rgba(0,0,0,.35)', 'transition:opacity .3s', 'opacity:1',
    ].join(';');
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 400); }, 2200);
  }

  // ---------- Grab the controller (unsafe window) ----------
  function getCtl() {
    // The original script parks its controller on unsafeWindow.dmPlayerCtl once loaded
    return (typeof unsafeWindow !== 'undefined' && unsafeWindow.dmPlayerCtl)
      ? unsafeWindow.dmPlayerCtl
      : window.dmPlayerCtl;
  }
  function curData() {
    const ctl = getCtl();
    return ctl?.videoId ? ctl.data[ctl.videoId] : null;
  }

  // ---------- Danmaku offset (applied at load time) ----------
  // dmPlayer.load() clones the list it receives and never re-reads data.dmList,
  // so mutating dmList in place is invisible — the 1.0.0 b/n implementation
  // failed exactly there (toast + dmOffset moved, screen didn't). dmOffset (ms)
  // is the single source of truth; wrap dmPlayer.load so every upstream load
  // path (update / loadDanmakuSuccess / alignment save) gets it applied once.
  let loadWrapped = false;
  function wrapLoad(ctl) {
    if (loadWrapped) return;
    loadWrapped = true;
    const orig = ctl.dmPlayer.load.bind(ctl.dmPlayer);
    ctl.dmPlayer.load = (list, ...rest) => {
      const off = Number(curData()?.dmOffset) || 0;
      const shifted = off && Array.isArray(list)
        ? list.map((d) => ({ ...d, progress: Math.round((Number(d.progress) || 0) + off) }))
        : list;
      return orig(shifted, ...rest);
    };
  }

  function reloadCurrent() {
    const ctl = getCtl();
    const data = curData();
    if (!ctl || !data) return;
    // getDanmakuData() re-runs upstream alignment (rebuilds dmList from the
    // raw danmakuData) — the wrapper then adds the offset, so no double-apply.
    ctl.dmPlayer.load(data.getDanmakuData ? data.getDanmakuData() : data.dmList);
  }

  function persistOffset(ctl, data) {
    try {
      if (data.binded && data.info?.id) {
        const bind = ctl.dmStore.binded.get(data.info.id);
        if (bind && bind.target) {
          bind.target.dmOffset = data.dmOffset;
          ctl.dmStore.binded.set(data.info.id, bind);
        }
      }
    } catch (err) {
      console.warn('[dm-patch] bind persist failed', err);
    }
  }

  function shiftOffset(deltaMs) {
    const ctl = getCtl();
    if (!ctl) return toast('⚠ 原腳本未就緒');
    const data = curData();
    if (!data?.dmList?.length) return toast('⚠ 目前影片無彈幕資料');

    data.dmOffset = (Number(data.dmOffset) || 0) + deltaMs;
    persistOffset(ctl, data);
    reloadCurrent(); // the running player only sees lists that pass through load()

    const signed = (data.dmOffset / 1000).toFixed(1);
    toast(`彈幕偏移 ${data.dmOffset > 0 ? '+' : ''}${signed}s`);
  }

  // ---------- Bilibili zero-danmaku repair ----------
  const BV_TABLE = 'fZodR9XQDSUm21yCkr6zBqiveYah8bt4xsWpHnJE7jL5VG3guMTKNPAwcF';
  const BV_POS = [11, 10, 3, 8, 4, 6];
  const BV_XOR = 177451812, BV_ADD = 8728348608;
  let BV_REV = null;
  function bvidToAid(bvid) {
    if (typeof bvid !== 'string' || !/^BV[0-9A-Za-z]{10}$/.test(bvid)) return null;
    if (!BV_REV) {
      BV_REV = {};
      for (let i = 0; i < BV_TABLE.length; i++) BV_REV[BV_TABLE[i]] = i;
    }
    let r = 0;
    for (let i = 0; i < BV_POS.length; i++) {
      const v = BV_REV[bvid[BV_POS[i]]];
      if (v == null) return null;
      r += v * 58 ** i;
    }
    return Number(BigInt(r - BV_ADD) ^ BigInt(BV_XOR));
  }

  function gmGet(url, timeout = 8000) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        url, method: 'GET',
        headers: { Referer: 'https://www.bilibili.com/', 'User-Agent': navigator.userAgent },
        onload: (res) => resolve(res),
        onerror: (e) => reject(e),
        ontimeout: () => reject(new Error('timeout')),
        timeout,
      });
    });
  }

  async function tryRepair0() {
    const ctl = getCtl();
    if (!ctl) return false;
    const vid = ctl.videoId;
    const data = ctl.data[vid];
    // Danmaku present → nothing to repair
    if (data?.dmList?.length) return false;
    const info = data?.info || {};
    if (info.cid) return false; // cid already known; another path handles that (we shouldn't be here)

    const bvid = info.bvid || (vid && String(vid).match(/^BV[1-9A-HJ-NPQ-Za-km-z]{10}$/)?.[0]);
    if (!bvid) return false;

    toast('🔍 偵測到 0 條彈幕，嘗試修復…');
    try {
      const p = (data.data?.p || 1) - 1;
      const res = await gmGet(`https://api.bilibili.com/x/player/pagelist?bvid=${bvid}`);
      const json = JSON.parse(res.responseText);
      const page = json?.data?.[p];
      if (!page?.cid) throw new Error('pagelist 回應無 cid');

      info.cid = page.cid;
      info.bvid = info.bvid || bvid;
      if (page.duration != null) info.duration = page.duration;
      info.aid = info.aid ?? (bvidToAid(bvid) ?? undefined);

      toast(`✅ 已回填 cid=${page.cid}，請重新搜尋載入彈幕`);
    } catch (err) {
      toast('❌ 修復失敗：' + (err.message || '未知錯誤'));
    }
    return true;
  }

  // Intended trigger for the 0-danmaku repair: upstream never sets
  // uiState.dmCount (verified against dist 2.1.0 — dmCount lives on the
  // per-video data object), so this poll never fires and tryRepair0 stays
  // unreachable until the trigger is reworked.
  let observed = false;
  function watchZeroCount() {
    if (observed) return;
    const ctl = getCtl();
    if (!ctl?.uiState) return;
    observed = true;
    // Poll rather than a Vue watch, so we don't depend on the original's internals
    let last = ctl.uiState.dmCount;
    setInterval(() => {
      const cur = ctl.uiState.dmCount;
      if (cur === 0 && cur !== last) tryRepair0();
      last = cur;
    }, 800);
  }

  // ---------- Hotkeys ----------
  let hotkeyBound = false;
  function bindHotkeys() {
    if (hotkeyBound || !getCtl()) return;
    hotkeyBound = true;
    document.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
      const k = (e.key || '').toLowerCase();
      if (k === hotkey('shiftEarlier')) shiftOffset(-STEP_MS);
      else if (k === hotkey('shiftLater')) shiftOffset(STEP_MS);
    });
  }

  // ---------- Settings panel (patch side) ----------
  const HOTKEYS = [
    ['toggleDanmaku', '👁️ 開關彈幕'],
    ['openSearch', '🔍 開啟搜尋'],
    ['shiftEarlier', '⏪ 平移提早'],
    ['shiftLater', '⏩ 平移延後'],
  ];
  let panelEl = null;
  function buildPanel() {
    if (document.getElementById('dm-patch-panel')) return;
    panelEl = document.createElement('div');
    panelEl.id = 'dm-patch-panel';
    panelEl.style.cssText = [
      'position:fixed', 'right:14px', 'bottom:14px', 'width:280px', 'max-height:70vh',
      'background:#15181e', 'color:#ddd', 'font:13px/1.5 system-ui', 'z-index:900001',
      'border-radius:12px', 'box-shadow:0 8px 32px rgba(0,0,0,.5)', 'overflow:hidden',
      'display:block', 'border:1px solid rgba(255,255,255,.08)',
      'transform:translateY(10px)', 'pointer-events:none', 'opacity:0', 'transition:all .25s',
    ].join(';');
    document.body.appendChild(panelEl);
    renderKeys();
  }
  function renderKeys() {
    if (!panelEl) return;
    const listHtml = HOTKEYS.map(([a, label]) => {
      const cur = (hotkey(a) || '').toUpperCase();
      return `<div style="display:flex;align-items:center;justify-content:space-between;padding:7px 14px;gap:8px">
        <span style="opacity:.8">${label}</span>
        <button data-act="${a}" style="background:#2a2f3a;color:#fff;border:none;border-radius:6px;padding:4px 12px;cursor:pointer;font-size:12px">${cur || '點擊'}</button>
      </div>`;
    }).join('');
    panelEl.innerHTML = `
      <div style="padding:10px 14px;border-bottom:1px solid rgba(255,255,255,.08);display:flex;justify-content:space-between;align-items:center">
        <b>🧩 補丁 · 快捷鍵設定</b>
        <button id="dmp-reset" style="background:none;border:none;color:#8892a8;cursor:pointer;font-size:12px">恢復預設</button>
      </div>
      ${listHtml}
      <div style="padding:8px 14px;font-size:11px;opacity:.5">按「點擊」按鈕後按下新按鍵即可改綁。此面板僅管理本補丁快捷鍵，存於 GM。</div>
    `;
    panelEl.querySelector('#dmp-reset')?.addEventListener('click', () => {
      settings.hotkeys = { ...defaults.hotkeys };
      storeSet('hotkeys', settings.hotkeys);
      renderKeys();
      toast('✅ 快捷鍵已恢復預設');
    });
    panelEl.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        btn.textContent = '按下按鍵…';
        btn.style.background = '#3b82f6';
        const handler = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const k = (ev.key || '').toLowerCase();
          if (k && k !== 'escape' && k.length === 1) {
            const act = btn.dataset.act;
            settings.hotkeys = { ...settings.hotkeys, [act]: k };
            storeSet('hotkeys', settings.hotkeys);
            toast(`✅ ${act === 'shiftEarlier' ? '提早' : act === 'shiftLater' ? '延後' : act} 已綁至 ${k.toUpperCase()}`);
            renderKeys();
          }
          document.removeEventListener('keydown', handler, true);
        };
        document.addEventListener('keydown', handler, true);
      });
    });
  }
  let panelVisible = false;
  function togglePatchPanel() {
    buildPanel();
    panelVisible = !panelVisible;
    panelEl.style.opacity = panelVisible ? '1' : '0';
    panelEl.style.transform = panelVisible ? 'translateY(0)' : 'translateY(10px)';
    panelEl.style.pointerEvents = panelVisible ? 'auto' : 'none';
  }

  // ---------- Boot ----------
  let attempts = 0;
  const boot = setInterval(() => {
    if (getCtl()) {
      clearInterval(boot);
      const ctl = getCtl();
      wrapLoad(ctl);
      // Upstream may have loaded before we could wrap (boot lags by up to
      // 500ms); if Object.assign already restored a bound dmOffset, push one
      // reload so it actually shows. Zero offset needs nothing.
      const d0 = curData();
      if (d0?.dmList?.length && (Number(d0.dmOffset) || 0)) reloadCurrent();
      watchZeroCount();
      bindHotkeys();
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('⌨️ 補丁快捷鍵設定', togglePatchPanel);
      }
      console.log('[dm-patch] ready');
    } else if (++attempts > 40) {
      clearInterval(boot);
    }
  }, 500);
})();
