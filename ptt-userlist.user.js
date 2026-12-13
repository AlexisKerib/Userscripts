// ==UserScript==
// @name PTT User List
// @namespace Violentmonkey Scripts
// @icon https://www.google.com/s2/favicons?sz=64&domain=term.ptt.cc
// @author AlexisKerib
// @version 0.11.1
// @license MIT
// @match https://term.ptt.cc/*
// @match https://www.ptt.cc/bbs/*
// @grant GM_getValue
// @grant GM_setValue
// @grant GM_addValueChangeListener
// @grant GM_registerMenuCommand
// @grant unsafeWindow
// @noframes
// @run-at document-idle
// ==/UserScript==

(() => {
  'use strict';

  const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // Annotation discipline (ADR-0003): never mutate native text/innerHTML;
  // only insert namespaced overlay elements, all carrying the `pttl-`
  // prefix so sibling scripts (pttf-, ptt-…) can annotate the same rows
  // without collisions.
  const PREFIX = 'pttl';
  const OVERLAY_CLASS = `${PREFIX}-overlay`;
  const NOTICE_CLASS = `${PREFIX}-black-notice`;
  const CMENU_ITEM_CLASS = `${PREFIX}-cmenu-item`;
  // A second injection must not attach competing observers to the same menu.
  const instance = Symbol.for('ptt-userlist.installed');
  if (document[instance]) return;
  document[instance] = true;
  const PANEL_ID = `${PREFIX}-panel`;
  const PANEL_STYLE_ID = `${PREFIX}-panel-style`;
  const CANVAS_LAYER_ID = `${PREFIX}-canvas-layer`;
  const WEB_NOTICE_CLASS = `${PREFIX}-web-black-notice`;
  const WEB_MENU_CLASS = `${PREFIX}-web-menu`;
  const WEB_MENU_ITEM_CLASS = `${PREFIX}-web-menu-item`;
  const WEB_ROW_SELECTOR = '.article-metaline, .push';
  const WEB_MEDIA_SELECTOR = '.richcontent, .yt-preview-container, picture, img, video, iframe';
  const IS_WEB = location.hostname === 'www.ptt.cc';

  // Black-listed rows show this notice instead of the native content.
  const BLACK_NOTICE = '（黑名單，已隱藏；點擊暫時顯示）';

  const log = (...args) => console.log('[ptt-userlist]', ...args);
  const warn = (...args) => console.warn('[ptt-userlist]', ...args);

  // All terminal consumers use the bridge recognition rules.
  const parseComment = (text) => canvasApi.parseComment(text);
  const parseHeaderAuthor = (text) => canvasApi.parseHeaderAuthor(text);

  const BOARD_HEADER = /^ *編號 +日 *期 +作 *者 +文 *章 *標 *題(?: |$)/;
  const ARTICLE_RANGE = /瀏覽\s*第.*?目前顯示:\s*第\s*(\d+)\s*~\s*(\d+)\s*行/;
  const ARTICLE_FOOTER = /^\s*※\s*(?:發信站|文章網址)/;
  // Pinned rows can have extra space after ★. The push count can touch the
  // date, so use the date's slash and the author field's trailing space.
  const parseBoardAuthor = (text) =>
    /^[ >●] *(?:\d+|[*★]) +.{2,3} *\d{1,2}\/\d{2} +([A-Za-z0-9]{1,12})(?= |$)/.exec(text)?.[1] ?? null;

  // ── List logic (ported from core/reading/user-list.ts) ──────────────────
  // Pure functions: an ID belongs to exactly ONE tier; comparisons are
  // case-insensitive while the stored id keeps its original casing.
  const ID_RE = /^[A-Za-z0-9]{1,12}$/;

  const getTierIds = (entries, tier) => entries
    .filter((entry) => entry.tier === tier)
    .map((entry) => entry.id);

  const parseIds = (text) => text.split(/[\r\n,;]+/).map((id) => id.trim()).filter(Boolean);

  const uniqueIds = (ids) => {
    const byKey = new Map();
    for (const id of ids) {
      const key = id.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, id);
    }
    return byKey;
  };

  // Add or re-tier (replaces any same-ID entry, case-insensitive).
  const upsertEntry = (list, id, tier) => {
    const key = id.toLowerCase();
    const next = list.filter((e) => e.id.toLowerCase() !== key);
    next.push({ id, tier });
    return next;
  };

  const removeEntry = (list, id) => {
    const key = id.toLowerCase();
    return list.filter((e) => e.id.toLowerCase() !== key);
  };

  // O(1) lookup table rebuilt once per screen flush.
  const buildTierLookup = (list) => {
    const map = new Map();
    for (const entry of list) map.set(entry.id.toLowerCase(), entry.tier);
    return (id) => map.get(id.toLowerCase()) ?? null;
  };

  // ── Overlay helpers ────────────────────────────────────────────────────
  const createOverlay = (tag = 'span') => {
    const el = document.createElement(tag);
    el.classList.add(OVERLAY_CLASS);
    return el;
  };

  // ── CSS ──────────────────────────────────────────────────────────────────
  // Whitelist color flows through a CSS variable so the settings panel can
  // retint without re-annotating anything.
  const injectCss = () => {
    if (document.getElementById(PANEL_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PANEL_STYLE_ID;
    style.textContent = `
#${PANEL_ID} {
  position: fixed; top: 60px; right: 16px; z-index: 2147483600;
  background: #1e1e1e; color: #eee; border: 1px solid #555; border-radius: 6px;
  padding: 12px 14px; font: 13px/1.5 system-ui, sans-serif;
  box-shadow: 0 4px 16px rgba(0,0,0,0.5);
  box-sizing: border-box; max-width: min(420px, calc(100vw - 32px));
  max-height: calc(100vh - 76px); overflow: auto;
}
#${PANEL_ID} h2 { font-size: 14px; margin: 0; }
#${PANEL_ID} .${PREFIX}-panel-heading {
  position: sticky; top: 0; z-index: 1; background: #1e1e1e;
  display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px;
}
#${PANEL_ID} table { border-collapse: collapse; }
#${PANEL_ID} th, #${PANEL_ID} td { padding: 2px 6px; text-align: left; }
#${PANEL_ID} input[type="text"], #${PANEL_ID} input[type="search"] { width: 110px; }
#${PANEL_ID} button, #${PANEL_ID} select, #${PANEL_ID} input, #${PANEL_ID} textarea {
  font: inherit; color: inherit; background: #2a2a2a;
  border: 1px solid #555; border-radius: 3px; padding: 1px 6px;
}
#${PANEL_ID} button { cursor: pointer; }
#${PANEL_ID} .${PREFIX}-panel-row { margin: 4px 0; }
#${PANEL_ID} .${PREFIX}-panel-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
#${PANEL_ID} .${PREFIX}-tier-row {
  display: grid; grid-template-columns: minmax(0, 1fr) repeat(3, max-content);
  align-items: center; gap: 4px;
}
#${PANEL_ID} [data-pttl-tier-count] { color: #bbb; font-variant-numeric: tabular-nums; }
#${PANEL_ID} .${PREFIX}-tier-editor { margin: 4px 0 8px; }
#${PANEL_ID} details { border-top: 1px solid #555; margin-top: 8px; padding-top: 6px; }
#${PANEL_ID} summary { cursor: pointer; }
#${PANEL_ID} .${PREFIX}-entry-scroll { max-height: min(42vh, 22rem); overflow: auto; }
#${PANEL_ID} textarea { display: block; box-sizing: border-box; width: 100%; resize: vertical; }
#${PANEL_ID} .${PREFIX}-panel-err { color: #f66; overflow-wrap: anywhere; }
#${PANEL_ID} .${PREFIX}-panel-err:empty { display: none; }
/* The terminal is raw pixels in a <canvas>, so tiers are drawn as
   translucent/opaque strips in our own overlay layer above it.
   The layer itself is pointer-transparent; only strips catch events. */
#${CANVAS_LAYER_ID} {
  position: fixed; pointer-events: none; z-index: 2147483400;
}
.${PREFIX}-strip {
  position: absolute; left: 0; width: 100%; pointer-events: auto;
}
.${PREFIX}-strip-gray, .${PREFIX}-strip-black { cursor: pointer; }
/* Translucent so the canvas text stays readable through the strip. */
.${PREFIX}-strip-white { background: var(--${PREFIX}-whitelist-color, #00b5ad); opacity: 0.15; }
.${PREFIX}-strip-board.${PREFIX}-strip-white { pointer-events: none; }
.${PREFIX}-strip-gray { background: #000; opacity: 0.6; }
/* Keep native link hover active under a dimmed comment. */
.${PREFIX}-strip-gray:not(.${PREFIX}-strip-board) { pointer-events: none; }
/* Black tier is OPAQUE: the canvas content must be fully hidden. */
.${PREFIX}-strip-black { background: #000; opacity: 1; }
#${CANVAS_LAYER_ID} .${PREFIX}-black-notice {
  position: absolute; left: 4px; top: 0; height: 100%;
  display: flex; align-items: center;
  color: #fff; font: 12px/1.4 system-ui, sans-serif; white-space: nowrap;
}
/* Hide blacklisted web content with CSS so a reveal can restore the native
   children, including any links or markup the page added. */
/* The board's ANSI text colors are designed for its original background. */
.${PREFIX}-row-white { border-inline-start: 3px solid var(--${PREFIX}-whitelist-color, #00b5ad); }
.${PREFIX}-row-gray { filter: grayscale(100%) brightness(0.7); cursor: pointer; }
.${PREFIX}-row-black { background: #000; cursor: pointer; }
.${PREFIX}-row-black > *:not(.${WEB_NOTICE_CLASS}) { display: none; }
/* A dimmed push already filters all its descendants. */
.${PREFIX}-media-gray:not(.${PREFIX}-row-gray *) { filter: grayscale(100%) brightness(0.7); }
.${PREFIX}-media-black { display: none !important; }
/* PTT's native popup shares the terminal stacking context with the strips. */
#mainContainer .image-preview-popup { z-index: 2147483500 !important; }
html[data-${PREFIX}-preview-tier="gray"] :is(.image-preview-popup, .pttp-media-hover, .pttv-media-hover) {
  filter: grayscale(100%) brightness(0.4);
}
html[data-${PREFIX}-preview-tier="black"] :is(.image-preview-popup, .pttp-media-hover, .pttv-media-hover) {
  display: none !important;
}
.${WEB_NOTICE_CLASS} {
  color: #fff; font: 12px/1.4 system-ui, sans-serif; padding-left: 4px;
}
/* Floating right-click menu for the web layout. */
.${WEB_MENU_CLASS} {
  position: fixed; z-index: 2147483647; display: block;
  background: #1e1e1e; color: #eee; border: 1px solid #555; border-radius: 4px;
  font: 13px/1.6 system-ui, sans-serif; padding: 2px 0;
  box-shadow: 0 4px 16px rgba(0,0,0,.5);
  box-sizing: border-box; min-width: min(106px, 100%); max-width: 100%;
  max-height: 100%; overflow: auto;
}
.${WEB_MENU_ITEM_CLASS} { padding: 2px 10px; cursor: pointer; }
.${WEB_MENU_ITEM_CLASS}:hover { background: #004; }
`;
    document.head.appendChild(style);
  };

  const applyWhitelistColor = (hex) => {
    document.documentElement.style.setProperty(
      `--${PREFIX}-whitelist-color`, hex,
    );
  };

  // ── Settings storage ────────────────────────────────────────────────────
  // GM_setValue key holds the whole state; corrupt/missing JSON falls back
  // to defaults so a bad write can never brick the feature.
  const SETTINGS_KEY = 'ptt-userlist';
  const DEFAULT_COLOR = '#00b5ad';
  const TIERS = ['white', 'gray', 'black'];
  const TIER_LABEL = { white: '白名單', gray: '灰名單', black: '黑名單' };

  const loadSettings = () => {
    const fallback = { whitelistColor: DEFAULT_COLOR, entries: [] };
    try {
      const raw = GM_getValue(SETTINGS_KEY, null);
      if (raw === null || raw === undefined) return fallback;
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (typeof parsed !== 'object' || parsed === null) return fallback;
      const entries = Array.isArray(parsed.entries)
        ? parsed.entries.filter(
            (e) =>
              e && typeof e.id === 'string' && TIERS.includes(e.tier),
          )
        : [];
      return {
        whitelistColor:
          typeof parsed.whitelistColor === 'string' &&
          /^#[0-9a-fA-F]{6}$/.test(parsed.whitelistColor)
            ? parsed.whitelistColor
            : DEFAULT_COLOR,
        entries,
      };
    } catch {
      return fallback;
    }
  };

  let settings = loadSettings();
  let lookupTier = buildTierLookup(settings.entries);

  const refreshSettings = () => {
    lookupTier = buildTierLookup(settings.entries);
    applyWhitelistColor(settings.whitelistColor);
    // Re-render from the last bridge snapshot: no snapshot arrives until
    // the screen content changes again.
    if (canvasApi && lastCanvasRows !== null) {
      handleCanvasSnapshot(lastCanvasRows);
      updateTerminalPreviewTier();
    } else if (IS_WEB) {
      annotateWeb();
      annotateWebMedia(document.getElementById('main-content'));
    }
    renderPanel();
  };

  const commit = (update) => {
    // Both hosts share this key, so compose edits against storage instead
    // of the tab's startup snapshot.
    const next = loadSettings();
    if (update(next) === false) return false;
    GM_setValue(SETTINGS_KEY, JSON.stringify(next));
    settings = next;
    refreshSettings();
    return true;
  };

  const setEntryTier = (id, tier) => {
    commit((next) => {
      next.entries = upsertEntry(next.entries, id, tier);
    });
  };

  // ── Controller (wiring ported from core/reading/reading.ts onScreen) ────
  // Remember the tier that was revealed for each ID. A new terminal screen
  // clears those reveals.
  let lastSig = '';
  const revealed = new Map();
  // Author of the last right-clicked row (original casing), used by
  // the injected native-menu items.
  let lastContextAuthor = null;

  const analyzeRows = (rows) => {
    const isBoard = BOARD_HEADER.test(rows[2] ?? '');
    lastBoardAuthors = isBoard ? rows.map((text, i) => i > 2 ? parseBoardAuthor(text) : null) : null;
    // Moving the board cursor within the same page shouldn't hide a reveal.
    const sig = (isBoard ? rows.map((text, i) => i > 2 ? text.slice(1) : text) : rows).join('\n');
    if (sig !== lastSig) {
      revealed.clear();
      updateCanvasMediaAuthors(rows, isBoard);
      if (terminalPreviewPoint) {
        terminalPreviewPoint = null;
        setTerminalPreviewTier('black');
      }
      lastSig = sig;
    }

    const annotations = [];

    for (const [index, text] of rows.entries()) {
      const headerAuthor = isBoard ? null : parseHeaderAuthor(text);
      if (headerAuthor) {
        if (lookupTier(headerAuthor) === 'white') annotations.push({ index, tier: 'white' });
        continue;
      }

      const id = isBoard ? lastBoardAuthors[index] : parseComment(text)?.id;
      if (!id) continue;
      const tier = lookupTier(id);
      if (tier && revealed.get(id.toLowerCase()) !== tier) annotations.push({ index, tier, id });
    }
    return annotations;
  };

  // ── Event delegation ────────────────────────────────────────────────────
  // Walk up from the event target to the strip carrying data-pttl-id.
  const commentRowOf = (target) =>
    target instanceof Element
      ? target.closest(`[data-${PREFIX}-id]`)
      : null;

  const webArticleAuthorAt = (target) => {
    const row = target instanceof Element ? target.closest(WEB_ROW_SELECTOR) : null;
    return row?.closest('#main-content') ? webRowAuthor(row) : null;
  };

  const canvasAuthorAt = (e) => {
    const canvas = findTerminalCanvas();
    if (!canvasApi || !canvas ||
        (e.target !== canvas && !e.target.closest?.('#mainContainer a[href]'))) return null;
    const cell = canvasApi.cellFromClientPoint(e.clientX, e.clientY);
    if (!cell) return null;
    if (lastBoardAuthors) return lastBoardAuthors[cell.row];
    const text = lastCanvasRows?.[cell.row];
    return text ? parseComment(text)?.id ?? null : null;
  };

  // Capture outside clicks even when the app stops them at its own controls.
  // A revealed row uses native content, so identify its author without a strip.
  document.addEventListener('click', (e) => {
    const row = commentRowOf(e.target);
    let id = row?.dataset[`${PREFIX}Id`];
    let tier = row?.dataset[`${PREFIX}Tier`];
    if (!IS_WEB && !id && e.target === findTerminalCanvas()) {
      const author = canvasAuthorAt(e)?.toLowerCase();
      if (author && lookupTier(author) === 'gray' && !revealed.has(author)) {
        id = author;
        tier = 'gray';
      }
    }
    let changed = false;
    if (revealed.size) {
      const author = id ?? (IS_WEB ? webArticleAuthorAt(e.target) : canvasAuthorAt(e));
      const clickedId = author?.toLowerCase();
      for (const [revealedId, revealedTier] of revealed) {
        if (revealedTier === 'black' && revealedId !== clickedId) {
          revealed.delete(revealedId);
          changed = true;
        }
      }
    }
    if (id && (tier === 'gray' || tier === 'black')) {
      if (revealed.get(id) === tier) revealed.delete(id);
      else revealed.set(id, tier);
      changed = true;
    }
    if (!changed) return;
    if (canvasApi && lastCanvasRows !== null) handleCanvasSnapshot(lastCanvasRows);
    else if (IS_WEB) annotateWeb();
  }, true);

  // ── Native context-menu injection (ported from core/ui/context-menu.ts) ─
  // The native right-click menu is a React component that exists in canvas
  // mode; we never touch its innerHTML — we APPEND our own prefixed items
  // once it has content, and re-append idempotently after React re-renders
  // wipe them.
  const menuLabel = (tier, author, remove) =>
    `${TIER_LABEL[tier]}${remove ? '移除' : '加入'} ${author}`;

  const buildMenuItem = (tier, author, remove, closeMenu, tag = 'div') => {
    const el = document.createElement(tag);
    el.className = `${CMENU_ITEM_CLASS} ${OVERLAY_CLASS}`;
    el.setAttribute('role', 'menuitem');
    el.dataset[`${PREFIX}Tier`] = tier;
    el.textContent = menuLabel(tier, author, remove);
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      revealed.delete(author.toLowerCase());
      if (remove) {
        commit((next) => {
          // Another tab may have moved the author since this menu opened.
          if (buildTierLookup(next.entries)(author) === tier) {
            next.entries = removeEntry(next.entries, author);
          }
        });
      } else {
        setEntryTier(author, tier);
      }
      closeMenu();
    });
    return el;
  };

  let refreshNativeMenu;
  const watchNativeMenu = () => {
    const registration = canvasApi.registerContextMenu('ptt-userlist', context => {
      lastContextAuthor = lastBoardAuthors
        ? lastBoardAuthors[context.cell.row]
        : context.comment?.id ?? null;
      if (!lastContextAuthor) return [];
      const currentTier = buildTierLookup(settings.entries)(lastContextAuthor);
      return TIERS.map(tier => {
        const li = document.createElement('li');
        li.setAttribute('role', 'presentation');
        const item = buildMenuItem(tier, lastContextAuthor, tier === currentTier, context.close, 'a');
        item.href = '#';
        item.tabIndex = -1;
        li.appendChild(item);
        return li;
      });
    });
    refreshNativeMenu = registration.refresh;
  };

  // ── Settings panel (replaces TermPlus's Preact modal; no framework) ──────
  const ENTRY_PAGE_SIZE = 12;
  let panel = null;
  let entryManager = null;

  const tierSelect = (value, handler) => {
    const sel = document.createElement('select');
    for (const t of TIERS) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = TIER_LABEL[t];
      sel.appendChild(opt);
    }
    sel.value = value;
    sel.addEventListener('change', () => handler(sel.value));
    return sel;
  };

  const renderPanel = () => {
    if (!panel) return; // not open — nothing to refresh

    panel.querySelector('input[type="color"]').value = settings.whitelistColor;
    const tierCounts = { white: 0, gray: 0, black: 0 };
    for (const { tier } of settings.entries) tierCounts[tier] += 1;
    for (const count of panel.querySelectorAll('[data-pttl-tier-count]')) {
      count.textContent = `${tierCounts[count.dataset.pttlTierCount].toLocaleString('zh-TW')} 筆`;
    }
    entryManager.render();
  };

  const renderEntryRows = (tbody, entries) => {
    tbody.replaceChildren();
    for (const entry of entries) {
      const tr = document.createElement('tr');

      const tdId = document.createElement('td');
      tdId.textContent = entry.id;
      tr.appendChild(tdId);

      const tdTier = document.createElement('td');
      tdTier.appendChild(
        tierSelect(entry.tier, (tier) => setEntryTier(entry.id, tier)),
      );
      tr.appendChild(tdTier);

      const tdDel = document.createElement('td');
      const delBtn = document.createElement('button');
      delBtn.textContent = '刪除';
      delBtn.addEventListener('click', () => {
        commit((next) => {
          next.entries = removeEntry(next.entries, entry.id);
        });
      });
      tdDel.appendChild(delBtn);
      tr.appendChild(tdDel);

      tbody.appendChild(tr);
    }
  };

  const panelButton = (label, onClick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  };

  const createTierEditor = (section, tier) => {
    const originalIds = getTierIds(loadSettings().entries, tier);
    const editor = createOverlay('div');
    editor.classList.add(`${PREFIX}-tier-editor`);

    const draft = document.createElement('textarea');
    draft.setAttribute('aria-label', `${TIER_LABEL[tier]} ID`);
    draft.placeholder = '用換行、半形逗號或半形分號分隔 ID';
    draft.rows = 6;
    draft.spellcheck = false;
    draft.value = originalIds.join('\n');

    const error = createOverlay('div');
    error.classList.add(`${PREFIX}-panel-err`);
    error.setAttribute('role', 'alert');
    draft.addEventListener('input', () => { error.textContent = ''; });

    const formatButton = panelButton('格式化', () => {
      const ids = uniqueIds(parseIds(draft.value));
      draft.value = [...ids.keys()].sort().map((key) => ids.get(key)).join('\n');
    });
    const saveButton = panelButton('儲存', () => {
      const parsedIds = parseIds(draft.value);
      const invalid = parsedIds.find((id) => !ID_RE.test(id));
      if (invalid) {
        error.textContent = `「${invalid}」格式不正確。ID 限 1–12 個半形英數字。`;
        return;
      }

      const ids = uniqueIds(parsedIds);
      const saved = commit((next) => {
        // Check the tier against the same snapshot used for the write. Edits
        // elsewhere can be kept, but replacing this tier would lose its changes.
        const currentIds = getTierIds(next.entries, tier);
        if (currentIds.length !== originalIds.length ||
            currentIds.some((id, index) => id !== originalIds[index])) return false;

        next.entries = next.entries.filter(
          (entry) => entry.tier !== tier && !ids.has(entry.id.toLowerCase()),
        );
        for (const id of ids.values()) next.entries.push({ id, tier });
      });
      if (!saved) {
        error.textContent = '此名單已更新。請先複製草稿，再關閉並重新開啟編輯。';
        return;
      }
      editor.remove();
    });
    const actions = createOverlay('div');
    actions.classList.add(`${PREFIX}-panel-row`, `${PREFIX}-panel-actions`);
    actions.append(formatButton, saveButton, panelButton('取消', () => editor.remove()));
    editor.append(draft, actions, error);
    section.appendChild(editor);
    return { draft, error, saveButton };
  };

  const exportTier = (tier) => {
    const ids = getTierIds(loadSettings().entries, tier);
    const blob = new Blob([ids.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const date = `${String(now.getFullYear()).padStart(4, '0')}${month}${day}`;
    const link = document.createElement('a');
    link.href = url;
    link.download = `ptt-${tier === 'gray' ? 'grey' : tier}list-${date}.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const createTierControls = (tier) => {
    const section = createOverlay('section');
    section.setAttribute('aria-label', TIER_LABEL[tier]);
    const row = createOverlay('div');
    row.classList.add(`${PREFIX}-panel-row`, `${PREFIX}-tier-row`);
    const label = document.createElement('span');
    const count = document.createElement('small');
    count.dataset.pttlTierCount = tier;
    label.append(`${TIER_LABEL[tier]} `, count);

    let editor;
    const openEditor = () => {
      if (!editor?.draft.isConnected) editor = createTierEditor(section, tier);
      editor.draft.focus();
      return editor;
    };

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.txt,text/plain';
    fileInput.hidden = true;
    const importButton = panelButton('匯入', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      fileInput.value = ''; // Allow choosing the same file again.

      const { draft, error, saveButton } = openEditor();
      saveButton.disabled = true;
      importButton.disabled = true;
      try {
        const ids = parseIds(await file.text());
        if (draft.isConnected && ids.length) {
          const imported = ids.join('\n');
          draft.value = draft.value ? `${draft.value}\n${imported}` : imported;
          error.textContent = '';
        }
      } catch (cause) {
        if (draft.isConnected) error.textContent = '無法讀取匯入檔案。';
        warn('Could not read list file', cause);
      } finally {
        saveButton.disabled = false;
        importButton.disabled = false;
      }
    });

    row.append(label, panelButton('編輯', openEditor), importButton,
      panelButton('匯出', () => exportTier(tier)), fileInput);
    section.appendChild(row);
    return section;
  };

  const createEntryManager = () => {
    const element = createOverlay('details');
    const summary = document.createElement('summary');
    summary.textContent = '逐筆管理';

    const addRow = createOverlay('div');
    addRow.classList.add(`${PREFIX}-panel-row`, `${PREFIX}-panel-actions`);
    const idInput = document.createElement('input');
    idInput.type = 'text';
    idInput.placeholder = 'ID';
    idInput.setAttribute('aria-label', '新增 ID');
    let addTier = 'white';
    const err = createOverlay('div');
    err.className = `${PREFIX}-panel-err`;
    err.setAttribute('role', 'alert');

    const addBtn = panelButton('新增', () => {
      err.textContent = '';
      const id = idInput.value.trim();
      if (!ID_RE.test(id)) {
        err.textContent = 'ID 格式不正確（限 1–12 個英數字）';
        return;
      }
      // upsert = case-insensitive dedupe: existing entry gets re-tiered.
      setEntryTier(id, addTier);
      idInput.value = '';
    });
    addRow.append(idInput, tierSelect('white', (tier) => { addTier = tier; }), addBtn);

    const controls = createOverlay('div');
    controls.classList.add(`${PREFIX}-panel-row`, `${PREFIX}-panel-actions`);
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = '搜尋 ID';
    search.setAttribute('aria-label', '搜尋 ID');
    const status = document.createElement('span');
    status.setAttribute('role', 'status');

    const tableFrame = createOverlay('div');
    tableFrame.classList.add(`${PREFIX}-entry-scroll`);
    const table = document.createElement('table');
    const headRow = table.createTHead().insertRow();
    for (const label of ['ID', '級別', '']) {
      const th = document.createElement('th');
      th.textContent = label;
      headRow.appendChild(th);
    }
    const tbody = table.createTBody();
    tableFrame.appendChild(table);

    let page = 0;
    const showPage = (index) => {
      page = index;
      tableFrame.scrollTop = 0;
      render();
    };
    const previous = panelButton('上一頁', () => showPage(page - 1));
    const next = panelButton('下一頁', () => showPage(page + 1));
    controls.append(search, previous, next, status);

    const render = () => {
      if (!element.open) {
        tbody.replaceChildren();
        return;
      }
      const query = search.value.trim().toLowerCase();
      const matches = query
        ? settings.entries.filter((entry) => entry.id.toLowerCase().includes(query))
        : settings.entries;
      const pageCount = Math.max(1, Math.ceil(matches.length / ENTRY_PAGE_SIZE));
      page = Math.min(page, pageCount - 1);
      previous.disabled = page === 0;
      next.disabled = page === pageCount - 1;
      previous.hidden = next.hidden = pageCount === 1;
      status.textContent = pageCount === 1
        ? `${matches.length} 筆`
        : `${matches.length} 筆 · 第 ${page + 1}／${pageCount} 頁`;
      const start = page * ENTRY_PAGE_SIZE;
      renderEntryRows(tbody, matches.slice(start, start + ENTRY_PAGE_SIZE));
    };
    search.addEventListener('input', () => showPage(0));
    element.addEventListener('toggle', render);
    element.append(summary, addRow, err, controls, tableFrame);
    return { element, render };
  };

  const openPanel = () => {
    if (panel) {
      renderPanel();
      return;
    }

    panel = createOverlay('div');
    panel.id = PANEL_ID;
    if (!IS_WEB) {
      // The terminal listens outside its canvas and redirects keys and paste
      // to its own input unless the settings panel keeps those events local.
      const stopTerminalEvent = (event) => event.stopPropagation();
      for (const type of ['keydown', 'keyup', 'paste']) {
        panel.addEventListener(type, stopTerminalEvent);
      }
    }

    const heading = createOverlay('header');
    heading.classList.add(`${PREFIX}-panel-heading`);
    const h = document.createElement('h2');
    h.textContent = '名單設定';
    heading.append(h, panelButton('關閉', closePanel));
    panel.appendChild(heading);

    for (const tier of TIERS) panel.appendChild(createTierControls(tier));

    // Whitelist accent color.
    const colorRow = createOverlay('div');
    colorRow.className = `${PREFIX}-panel-row`;
    const colorLabel = document.createElement('span');
    colorLabel.textContent = '白名單顏色：';
    colorRow.appendChild(colorLabel);
    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.addEventListener('change', () => {
      const color = colorInput.value.toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(color)) return;
      commit((next) => {
        next.whitelistColor = color;
      });
    });
    colorRow.appendChild(colorInput);
    panel.appendChild(colorRow);

    entryManager = createEntryManager();
    panel.appendChild(entryManager.element);

    document.body.appendChild(panel);
    renderPanel();
  };

  const closePanel = () => {
    if (panel) {
      panel.remove();
      panel = null;
      entryManager = null;
    }
  };

  // ── Web adapter (www.ptt.cc article DOM) ───────────────────────────────
  // Annotate native rows in place so the page can keep managing its markup.
  const webRowAuthor = (row) => {
    if (row.matches('.push')) {
      const id = row.querySelector('.push-userid')?.textContent.trim();
      return id && ID_RE.test(id) ? id : null;
    }
    if (row.querySelector('.article-meta-tag')?.textContent !== '作者') return null;
    const value = row.querySelector('.article-meta-value')?.textContent.trim();
    return value?.match(/^([A-Za-z0-9]{1,12})\b/)?.[1] ?? null;
  };

  const clearWebAnnotation = (row) => {
    row.classList.remove(
      `${PREFIX}-row-white`, `${PREFIX}-row-gray`, `${PREFIX}-row-black`,
    );
    delete row.dataset[`${PREFIX}Id`];
    delete row.dataset[`${PREFIX}Author`];
    delete row.dataset[`${PREFIX}Tier`];
    const notice = row.querySelector(`.${WEB_NOTICE_CLASS}`);
    if (notice) notice.remove();
  };

  const setWebAnnotation = (row, id, tier) => {
    row.classList.add(`${PREFIX}-row-${tier}`);
    row.dataset[`${PREFIX}Id`] = id.toLowerCase();
    row.dataset[`${PREFIX}Author`] = id;
    row.dataset[`${PREFIX}Tier`] = tier;
    if (tier === 'black') {
      const notice = createOverlay('div');
      notice.classList.add(WEB_NOTICE_CLASS);
      notice.textContent = BLACK_NOTICE;
      row.appendChild(notice);
    }
  };

  const annotateWeb = (
    rows = document.getElementById('main-content')?.querySelectorAll(WEB_ROW_SELECTOR) ?? [],
  ) => {
    for (const row of rows) {
      const id = webRowAuthor(row);
      let wanted = id ? lookupTier(id) : null;
      if (wanted && revealed.get(id.toLowerCase()) === wanted) wanted = null;
      const currentTier = row.dataset[`${PREFIX}Tier`] ?? null;
      if (wanted === currentTier && (!wanted || id === row.dataset[`${PREFIX}Author`])) continue;
      if (currentTier) clearWebAnnotation(row);
      if (wanted) setWebAnnotation(row, id, wanted);
    }
  };

  // A hidden iframe can keep playing. Let our player collapse, or swap out
  // the document of an embed that has no collapse handler.
  const suspendedFrames = new WeakMap();
  const annotateWebMedia = (root, media = root?.querySelectorAll(WEB_MEDIA_SELECTOR) ?? []) => {
    if (!root) return;
    const header = [...root.querySelectorAll('.article-metaline')].find(webRowAuthor);
    const author = header ? webRowAuthor(header) : null;
    for (const element of media) {
      if (element.parentElement?.closest(WEB_MEDIA_SELECTOR)) continue;
      const push = element.closest('.push');
      const owner = push ? webRowAuthor(push) : author;
      const tier = owner ? lookupTier(owner) : null;
      element.classList.toggle(`${PREFIX}-media-gray`, tier === 'gray');
      element.classList.toggle(`${PREFIX}-media-black`, tier === 'black');

      const players = element.matches('video, iframe') ? [element] : element.querySelectorAll('video, iframe');
      for (const player of players) {
        if (player.matches('video')) {
          if (tier === 'black' && !player.paused) player.pause();
        } else if (tier === 'black' && !suspendedFrames.has(player)) {
          player.closest('.yt-preview-container')?.dispatchEvent(new Event('pttl:media-blocked'));
          if (!player.isConnected) continue;
          suspendedFrames.set(player, player.getAttribute('srcdoc'));
          player.setAttribute('srcdoc', '');
        } else if (tier !== 'black' && suspendedFrames.has(player)) {
          const srcdoc = suspendedFrames.get(player);
          suspendedFrames.delete(player);
          if (srcdoc === null) player.removeAttribute('srcdoc');
          else player.setAttribute('srcdoc', srcdoc);
        }
      }
    }
  };

  // A small fixed-position menu replaces the canvas app's #cmenuReact on
  // the static web layout. It is created on demand and removed on any
  // dismissal, so repeated right-clicks never leave stale state behind.
  let webMenu = null;

  const closeWebMenu = () => {
    if (webMenu) {
      webMenu.remove();
      webMenu = null;
    }
  };

  const openWebMenu = (x, y) => {
    closeWebMenu();

    webMenu = createOverlay('div');
    webMenu.classList.add(WEB_MENU_CLASS);
    webMenu.setAttribute('role', 'menu');
    const currentTier = buildTierLookup(settings.entries)(lastContextAuthor);
    for (const tier of TIERS) {
      const item = buildMenuItem(tier, lastContextAuthor, tier === currentTier, closeWebMenu);
      item.className = `${WEB_MENU_ITEM_CLASS} ${OVERLAY_CLASS}`;
      webMenu.appendChild(item);
    }
    document.body.appendChild(webMenu);
    const { width, height } = webMenu.getBoundingClientRect();
    const viewport = document.documentElement;
    webMenu.style.left = `${Math.max(0, Math.min(x, viewport.clientWidth - width))}px`;
    webMenu.style.top = `${Math.max(0, Math.min(y, viewport.clientHeight - height))}px`;
  };

  const initWeb = () => {
    const root = document.getElementById('main-content');
    if (!root) return;
    annotateWeb(root.querySelectorAll(WEB_ROW_SELECTOR));
    annotateWebMedia(root);
    root.addEventListener('play', (event) => {
      const player = event.target;
      if (player.matches('video') && player.closest(`.${PREFIX}-media-black`)) player.pause();
    }, true);

    // PTT's article polling appends push rows after the initial render.
    // Scan added rows and media, including players inserted into an existing preview.
    const observer = new MutationObserver((records) => {
      const rows = new Set();
      const media = new Set();
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          if (!(node instanceof Element) || !root.contains(node)) continue;
          if (node.matches(WEB_ROW_SELECTOR)) rows.add(node);
          for (const row of node.querySelectorAll(WEB_ROW_SELECTOR)) rows.add(row);
          const wrapper = node.closest(WEB_MEDIA_SELECTOR);
          if (wrapper) media.add(wrapper);
          for (const element of node.querySelectorAll(WEB_MEDIA_SELECTOR)) media.add(element);
        }
      }
      if (rows.size) annotateWeb(rows);
      if (media.size) annotateWebMedia(root, media);
    });
    observer.observe(root, { childList: true, subtree: true });

    document.addEventListener('contextmenu', (e) => {
      lastContextAuthor = webArticleAuthorAt(e.target);
      if (lastContextAuthor) {
        e.preventDefault();
        openWebMenu(e.clientX, e.clientY);
      } else {
        closeWebMenu();
      }
    });
    document.addEventListener('click', (e) => {
      if (webMenu && !webMenu.contains(e.target)) closeWebMenu();
    });
    document.addEventListener('scroll', (e) => {
      if (e.target !== webMenu) closeWebMenu();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeWebMenu();
    });
    window.addEventListener('resize', closeWebMenu);
    log('started in web mode (entries=%d)', settings.entries.length);
  };

  // ── Canvas adapter (window.pttc bridge) ────────────────────────────────
  // The canvas engine paints the terminal into a <canvas> and produces no
  // row spans, so this script REQUIRES the ptt-lib-canvas bridge: when it
  // is ACTIVE it exposes reconstructed row texts and row geometry, and we
  // run the pipeline (analyzeRows) drawing tier strips in our own overlay
  // layer above the canvas. There is no DOM-engine fallback.
  // Bound by tryInit(); null until the bridge reports active.
  let canvasApi = null;
  // Latest snapshot rows: settings changes must re-render immediately, but
  // no snapshot arrives until the screen content changes again.
  let lastCanvasRows = null;
  let lastBoardAuthors = null;
  let article = null;
  let canvasMediaAuthors = [];
  let terminalPreviewPoint = null;

  const findTerminalCanvas = () =>
    canvasApi?.canvas();

  const updateCanvasMediaAuthors = (rows, isBoard) => {
    const range = isBoard ? null : ARTICLE_RANGE.exec(rows.at(-1) ?? '');
    if (!range) {
      article = null;
      canvasMediaAuthors = isBoard ? [] : rows.map((text) => parseComment(text)?.id ?? null);
      return;
    }
    const [, first, last] = range;
    const start = Number(first);
    const end = Number(last);
    if (start === 1) {
      const author = parseHeaderAuthor(rows[0] ?? '');
      article = author ? { author, start, end, bodyEnd: Infinity } : null;
    } else if (article && (start > article.end + 1 || end < article.start - 1)) {
      // A jump can skip the start of the comments or open a different article.
      article = null;
    }
    if (article) Object.assign(article, { start, end });

    canvasMediaAuthors = rows.slice(0, Math.min(end - start + 1, rows.length - 1)).map((text, index) => {
      const line = start + index;
      const comment = parseComment(text);
      const footer = ARTICLE_FOOTER.test(text);
      if (article && (comment || footer)) article.bodyEnd = Math.min(article.bodyEnd, line);
      if (comment) return comment.id;
      return article && line < article.bodyEnd ? article.author : null;
    });
  };

  const setTerminalPreviewTier = (tier) => {
    // The DOM attribute shares the active hover tier with scripts running in
    // other userscript sandboxes, without exposing the list or its storage.
    const data = document.documentElement.dataset;
    if (data.pttlPreviewTier === tier) return;
    if (tier === 'gray' || tier === 'black') data.pttlPreviewTier = tier;
    else delete data.pttlPreviewTier;
    if (tier === 'black') document.dispatchEvent(new Event('pttl:preview-blocked'));
  };

  const updateTerminalPreviewTier = () => {
    if (!terminalPreviewPoint) return;
    const { x, y } = terminalPreviewPoint;
    const cell = canvasApi.cellFromClientPoint(x, y);
    const owner = canvasMediaAuthors[cell?.row];
    setTerminalPreviewTier(owner ? lookupTier(owner) : null);
  };

  const trackTerminalPreview = (event) => {
    const target = event.target === findTerminalCanvas() ? event.target
      : event.target.closest?.('#mainContainer a[href]');
    if (!target) return;
    terminalPreviewPoint = { target, x: event.clientX, y: event.clientY };
    // Run before PTT's anchor handler and the sibling preview scripts. The
    // native popup can finish loading after its triggering event returns.
    updateTerminalPreviewTier();
  };

  const renderCanvasStrip = (layer, view, { index, tier, id }) => {
    const strip = createOverlay('div');
    strip.classList.add(`${PREFIX}-strip`, `${PREFIX}-strip-${tier}`);
    if (lastBoardAuthors) {
      strip.classList.add(`${PREFIX}-strip-board`);
      if (tier === 'black') {
        // Leave the board's selection cursor visible in the first cell.
        strip.style.left = `${view.width / canvasApi.cols}px`;
        strip.style.right = '0';
        strip.style.width = 'auto';
      }
    }
    strip.style.top = `${view.rowTop(index)}px`;
    strip.style.height = `${view.rowHeight}px`;
    strip.dataset[`${PREFIX}Row`] = String(index);
    strip.dataset[`${PREFIX}Tier`] = tier;
    if (id) {
      // data attributes let the delegated click / contextmenu handlers
      // find strips without mode-specific code.
      strip.dataset[`${PREFIX}Id`] = id.toLowerCase();
      strip.dataset[`${PREFIX}Author`] = id;
    }
    if (tier === 'black') {
      // The canvas text is fully covered, so the notice itself explains
      // what happened and how to reveal the content by clicking the strip.
      const notice = createOverlay('div');
      notice.classList.add(NOTICE_CLASS);
      notice.textContent = BLACK_NOTICE;
      strip.appendChild(notice);
    }
    layer.appendChild(strip);
  };

  const handleCanvasSnapshot = (rows) => {
    const annotations = analyzeRows(rows);
    const canvas = findTerminalCanvas();
    if (!canvas) return; // nothing to position against (yet)

    // Rebuild the whole strip layer on EVERY snapshot: rows move, appear
    // and vanish as the app repaints the canvas, and stale strips would
    // linger over the wrong rows. Remove-all/re-add is simple and correct —
    // position diffing buys nothing at ~24 rows per screen.
    let layer = document.getElementById(CANVAS_LAYER_ID);
    if (!layer) {
      layer = createOverlay('div');
      layer.id = CANVAS_LAYER_ID;
      // The native menu listens on #TermWindow. Strips must be inside it
      // both to receive that menu and to stay below the popup when it opens.
      (canvas.closest('#TermWindow') ?? document.body).appendChild(layer);
    }
    layer.textContent = ''; // drop stale strips from the previous snapshot

    // The terminal can resize between snapshots; recompute the canvas
    // rect every time so the layer keeps tracking the canvas.
    const rect = canvasApi.viewport();
    if (!rect) return;
    layer.style.left = `${rect.left}px`;
    layer.style.top = `${rect.top}px`;
    layer.style.width = `${rect.width}px`;
    layer.style.height = `${rect.height}px`;

    for (const annotation of annotations) renderCanvasStrip(layer, rect, annotation);
  };

  // Minimum pttc interface version this script binds against. The bridge
  // publishes pttc.api; the script manager updates each script
  // independently, so a stale bridge is the normal mismatch case — the
  // gate below turns that from a silent no-op into a visible toast.
  const PTTC_API_MIN = 2;

  // One-shot zh-TW toast for the stale-bridge case; it auto-hides because
  // the condition recurs on every page load until the bridge is updated.
  const showBridgeToast = () => {
    const el = document.createElement('div');
    el.id = `${PREFIX}-bridge-toast`;
    el.textContent = 'ptt-lib-canvas 版本過舊，請更新橋接腳本';
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);'
      + 'z-index:2147483647;padding:8px 14px;border-radius:6px;'
      + 'background:#1f2937;color:#fff;font-size:13px;'
      + 'box-shadow:0 2px 8px rgba(0,0,0,.4)';
    (document.body ?? document.documentElement).appendChild(el);
    setTimeout(() => el.remove(), 6000);
  };

  // ── Canvas-only boot ───────────────────────────────────────────────────
  // Bind the pttc adapter if the bridge is already active.
  const tryInit = () => {
    if ((pageWindow.pttc?.api ?? 0) < PTTC_API_MIN) return false;
    if (!pageWindow.pttc?.active?.()) return false;
    canvasApi = pageWindow.pttc;
    document.addEventListener('mouseover', trackTerminalPreview, true);
    document.addEventListener('mousemove', trackTerminalPreview, true);
    document.addEventListener('mouseout', (event) => {
      const target = terminalPreviewPoint?.target;
      if (target && target.contains(event.target) && !target.contains(event.relatedTarget)) {
        // Keep the outgoing popup filtered until the native view removes it.
        terminalPreviewPoint = null;
      }
    }, true);
    canvasApi.onLayout(() => { if (lastCanvasRows !== null) handleCanvasSnapshot(lastCanvasRows); });
    watchNativeMenu();
    canvasApi.onScreen((snap) => {
      lastCanvasRows = snap.rows;
      handleCanvasSnapshot(snap.rows);
    });
    // One immediate check at startup: the screen may already be rendered.
    const initial = canvasApi.rows();
    if (initial !== null) {
      lastCanvasRows = initial;
      handleCanvasSnapshot(initial);
    }
    log('started in canvas mode via pttc bridge (entries=%d)',
      settings.entries.length);
    return true;
  };

  // ── Boot ───────────────────────────────────────────────────────────────
  injectCss();
  applyWhitelistColor(settings.whitelistColor);
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('名單設定', openPanel);
  }
  if (typeof GM_addValueChangeListener === 'function') {
    GM_addValueChangeListener(SETTINGS_KEY, (_key, _old, _new, remote) => {
      if (!remote) return;
      settings = loadSettings();
      refreshSettings();
      if (webMenu) openWebMenu(webMenu.offsetLeft, webMenu.offsetTop);
      refreshNativeMenu?.();
    });
  }
  if (IS_WEB) {
    initWeb();
    return;
  }

  if (tryInit()) {
    // Bound immediately.
  } else if (pageWindow.pttc && (pageWindow.pttc.api ?? 0) < PTTC_API_MIN) {
    // Bridge present but predates this script's api usage. Console line is
    // English (house rule) and carries the numbers; the toast is zh-TW so
    // the failure is user-visible instead of a silent no-op.
    warn(`pttc bridge api ${pageWindow.pttc.api ?? 0} < ${PTTC_API_MIN} — update ptt-lib-canvas.`);
    showBridgeToast();
  } else if (pageWindow.pttc) {
    // Bridge present but not active yet: it may still be deriving row
    // geometry when this script loads at document-idle. Retry ONCE on the
    // first 'pttc:screen' snapshot event, then stop listening.
    const onFirstScreen = () => {
      window.removeEventListener('pttc:screen', onFirstScreen);
      tryInit();
    };
    window.addEventListener('pttc:screen', onFirstScreen);
  } else {
    warn('canvas bridge (ptt-lib-canvas) not found — this script requires it.');
  }
})();
