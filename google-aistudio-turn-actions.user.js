// ==UserScript==
// @name        Google AI Studio Turn Actions
// @namespace   Violentmonkey Scripts
// @version     0.2.0
// @icon        https://www.google.com/s2/favicons?sz=64&domain=aistudio.google.com
//
// @match       https://aistudio.google.com/*
// @noframes
// @grant        none
// @run-at      document-idle
//
// @author      AlexisKerib
// @description Per-turn copy (text / Markdown), turn navigation, quick delete, and whole-chat Markdown export for AI Studio.
// ==/UserScript==

/*
 * Slim stand-in for the parts of "QuickNav for Google AI Studio" that deal with
 * individual turns, without its 800 kB of navigation, theming and export
 * machinery.
 *
 *   Alt+PageUp / Alt+PageDown      focus the previous / next turn
 *   Alt+Shift+PageUp / PageDown    focus the first / last turn
 *   Alt+Delete (twice)             delete the focused turn
 *   Alt+Shift+E                    export the whole chat as Markdown
 *
 * Every turn also gets two buttons (copy as text / copy as Markdown) in the
 * header AI Studio already renders for it.
 *
 * Copy and delete go through AI Studio's own turn menu rather than being
 * re-implemented, so the clipboard gets the real Markdown source and deletion
 * follows whatever confirmation the app itself performs. Only the whole-chat
 * export needs a Markdown renderer, which walks the rendered DOM.
 *
 * Inspired by "QuickNav for Google AI Studio" by Axl_script
 * (https://greasyfork.org/en/scripts/548346) - the turn menu, the CDK click
 * sequence and the Markdown rendering rules came from reading it.
 */

(() => {
  'use strict';

  if (window.top !== window) return;
  if (location.hostname !== 'aistudio.google.com') return;

  const LOG = '[aistudio-turn-actions]';
  const log = (...args) => console.log(LOG, ...args);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ------------------------------------------------------------------ toast
  let toastEl = null;
  function toast(message, ms = 1800) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText =
        'position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:2147483000;' +
        'padding:8px 16px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;color:#fff;' +
        'background:rgba(32,33,36,.92);box-shadow:0 2px 8px rgba(0,0,0,.3);' +
        'pointer-events:none;opacity:0;transition:opacity .15s';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.style.opacity = '1';
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { toastEl.style.opacity = '0'; }, ms);
  }

  const STYLE_ID = 'aistudio-turn-actions-style';
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .ata-btn {
        display:inline-flex;align-items:center;justify-content:center;
        width:28px;height:28px;margin-left:2px;padding:0;border:0;border-radius:50%;
        background:transparent;color:var(--ms-on-surface-variant,#5f6368);cursor:pointer;
      }
      .ata-btn:hover { background:rgba(128,128,128,.16); color:var(--ms-primary,#1a73e8); }
      .ata-btn svg { width:18px;height:18px;fill:currentColor;pointer-events:none; }
      .ata-btn.ata-danger:hover { color:#d93025; }
      ms-chat-turn.ata-focused .turn-content,
      ms-chat-turn.ata-focused > .user-prompt-container {
        outline:2px solid var(--ms-primary,#1a73e8);outline-offset:6px;border-radius:8px;
      }`;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------- clipboard
  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      toast(label + ' 已複製');
    } catch (e) {
      // clipboard API can be refused; fall back to the legacy path
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      toast(ok ? label + ' 已複製' : '複製失敗', ok ? 1800 : 3000);
    }
  }

  // ------------------------------------------------------ native menu access
  const OPTIONS_BTN =
    'ms-chat-turn-options button.mat-mdc-menu-trigger, ms-chat-turn-options button';
  const MENU_ITEMS =
    '.cdk-overlay-container .mat-mdc-menu-content button, .cdk-overlay-container [role="menuitem"], .cdk-overlay-pane button';
  // Angular CDK needs the full pointer/mouse sequence to accept a click.
  // PointerEvent is missing in some embedded webviews, so fall back.
  const PointerCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  function nativeClick(el) {
    el.focus();
    el.dispatchEvent(new PointerCtor('pointerdown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new PointerCtor('pointerup', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    el.click();
  }

  const menuLabel = (item) => {
    const icon = item.querySelector('.material-symbols-outlined, mat-icon, [data-mat-icon-name]');
    return [
      icon ? icon.textContent.trim() : '',
      icon ? icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '' : '',
      item.getAttribute('aria-label') || '',
      item.textContent || '',
    ].join(' ');
  };

  /**
   * Open a turn's own options menu and activate the item whose icon ligature
   * or label matches. Returns false (menu dismissed) when nothing matches.
   */
  async function useTurnMenu(turn, { icon, label, text }) {
    const more = turn.querySelector(OPTIONS_BTN);
    if (!more) return false;
    more.click();
    for (let i = 0; i < 24; i++) {
      const items = document.querySelectorAll(MENU_ITEMS);
      for (const item of items) {
        if (item.disabled || item.getAttribute('aria-disabled') === 'true') continue;
        const hay = menuLabel(item);
        if (icon && hay.includes(icon)) { nativeClick(item); return true; }
        if (text && new RegExp(text, 'i').test(hay)) { nativeClick(item); return true; }
        if (label && hay.includes(label)) { nativeClick(item); return true; }
      }
      await sleep(50);
    }
    document.body.click(); // dismiss the menu we opened
    return false;
  }

  // ----------------------------------------------------- markdown rendering
  const SKIP_TAGS = new Set([
    'button', 'svg', 'mat-icon', 'img', 'mat-expansion-panel-header',
    'loading-indicator', 'ms-chat-turn-options', 'ms-search-entry-point',
    'ms-share-prompt', 'ms-thought-chunk', 'script', 'style', 'noscript',
  ]);
  const SKIP_CLASSES = [
    'actions-container', 'turn-information', 'turn-footer', 'author-label',
    'turn-separator', 'ata-actions', 'response-feedback-button',
  ];

  const wrapInline = (text, mark) => {
    const lead = /^\s*/.exec(text)[0];
    const trail = /\s*$/.exec(text)[0];
    const core = text.trim();
    return core ? `${lead}${mark}${core}${mark}${trail}` : text;
  };

  function toMarkdown(node, listDepth = 0) {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag) || SKIP_CLASSES.some((c) => node.classList.contains(c))) return '';
    if (tag === 'ms-code-block') {
      const lang = node.getAttribute('data-test-language') || '';
      const codeEl =
        node.querySelector('.mat-expansion-panel-body pre code') ||
        node.querySelector('code') ||
        node.querySelector('pre');
      return `\n\n\`\`\`${lang}\n${(codeEl ? codeEl.textContent : node.textContent).trim()}\n\`\`\`\n\n`;
    }
    if (tag === 'table') {
      const rows = [...node.querySelectorAll('tr')];
      if (!rows.length) return '';
      const cell = (c) => toMarkdown(c).trim().replace(/\n/g, ' ').replace(/\|/g, '\\|');
      const out = rows.map((r) => `| ${[...r.querySelectorAll('th, td')].map(cell).join(' | ')} |`).join('\n');
      const cols = rows[0].querySelectorAll('th, td').length;
      return `\n\n${out}\n|${' --- |'.repeat(cols)}\n\n`;
    }
    const inner = [...node.childNodes]
      .map((c) => toMarkdown(c, tag === 'ul' || tag === 'ol' ? listDepth + 1 : listDepth))
      .join('');
    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
        return `\n\n${'#'.repeat(Number(tag[1]))} ${inner.trim()}\n\n`;
      case 'p': case 'div':
        if (node.querySelector('ul, ol')) return inner;
        return inner.trim() ? `\n\n${inner.trim()}\n\n` : '';
      case 'br': return '\n';
      case 'hr': return '\n\n---\n\n';
      case 'strong': case 'b': return wrapInline(inner, '**');
      case 'em': case 'i': return wrapInline(inner, '*');
      case 'del': case 's': return wrapInline(inner, '~~');
      case 'code':
        return node.closest('ms-code-block, pre') ? inner : wrapInline(inner, '`');
      case 'a': {
        let href = node.getAttribute('href') || '';
        if (href.includes('google.com/url?')) {
          try { href = new URL(href).searchParams.get('q') || href; } catch (e) { /* keep */ }
        }
        return `[${inner.trim()}](${href})`;
      }
      case 'blockquote': {
        const body = inner.replace(/\n{3,}/g, '\n\n').trim();
        return '\n\n' + body.split('\n').map((l) => (l.trim() ? `> ${l}` : '>')).join('\n') + '\n\n';
      }
      case 'li': {
        const indent = '  '.repeat(Math.max(0, listDepth - 1));
        const ordered = node.parentElement && node.parentElement.tagName === 'OL';
        const index = ordered ? [...node.parentElement.children].indexOf(node) + 1 : 0;
        const body = inner.replace(/^\n+/, '').replace(/\n{2,}/g, '\n').trim();
        return `\n${indent}${ordered ? `${index}.` : '-'} ${body}`;
      }
      default:
        return inner;
    }
  }

  /** Trim the indentation the source markup carries, then squeeze blank runs. */
  const cleanMd = (md) =>
    md.split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();

  // ------------------------------------------------------------------ turns
  const turns = () => [...document.querySelectorAll('ms-chat-turn')];
  // A turn is either a user prompt or a model response - never both - so
  // falling back to the whole turn would duplicate the other side's text.
  const modelContent = (turn) =>
    turn.querySelector('.model-prompt-container') || turn.querySelector('.turn-content');
  const userContent = (turn) => turn.querySelector('.user-prompt-container');

  const promptTitle = () => {
    const input =
      document.querySelector('ms-toolbar input') ||
      document.querySelector('input[placeholder="Untitled prompt"]');
    if (input && input.value.trim()) return input.value.trim();
    const h1 = document.querySelector('h1.mode-title') || document.querySelector('ms-toolbar h1');
    return h1 ? h1.textContent.trim() : '';
  };

  // ---------------------------------------------------------------- actions
  const ICONS = {
    copy: 'M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z',
    md: 'M20.56 18H3.44C2.65 18 2 17.37 2 16.59V7.41C2 6.63 2.65 6 3.44 6h17.12c.79 0 1.44.63 1.44 1.41v9.18c0 .78-.65 1.41-1.44 1.41zM6.57 12L4.13 15.3h1.63l1.28-1.62 1.28 1.62h1.63L7.43 12l2.28-3.3H8.08L6.57 9.94 5.06 8.7H3.43L6.57 12zM9.5 15.3h1.63V8.7H9.5v6.6zm4.03 0h1.63v-4.02l1.97 2.81h.04l1.97-2.81v4.02h1.63V8.7h-1.63l-2 2.86-2-2.86h-1.63v6.6z',
  };

  function actionButton(title, path, onClick, extraClass) {
    const btn = document.createElement('button');
    btn.className = 'ata-btn' + (extraClass ? ' ' + extraClass : '');
    btn.type = 'button';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', path);
    svg.appendChild(p);
    btn.appendChild(svg);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      onClick(btn);
    });
    return btn;
  }

  async function copyTurn(turn, mode) {
    if (!turn) return toast('沒有選中的訊息');
    if (mode === 'text') {
      const ok = await useTurnMenu(turn, { icon: 'content_copy', label: 'Copy as text', text: 'copy as text' });
      if (ok) return toast('已複製文字');
    } else {
      const ok = await useTurnMenu(turn, { icon: 'markdown', text: 'markdown' });
      if (ok) return toast('已複製 Markdown');
    }
    // menu item missing (older build, or a turn without the action): fall back
    // to rendering the turn ourselves
    const src = userContent(turn) || modelContent(turn);
    if (!src || !src.textContent.trim()) return toast('沒有可複製的內容', 2500);
    const md = (mode === 'text' ? src.textContent : cleanMd(toMarkdown(src))).trim();
    if (!md) return toast('沒有可複製的內容', 2500);
    copyText(md, mode === 'text' ? '文字' : 'Markdown');
  }

  async function deleteTurn(turn) {
    if (!turn) return toast('沒有選中的訊息');
    const ok = await useTurnMenu(turn, { text: 'delete|刪除' });
    toast(ok ? '已刪除' : '找不到刪除選項', ok ? 1500 : 2500);
  }

  function injectButtons(turn) {
    if (!turn.isConnected || turn.dataset.ataReady === '1') return;
    const host = turn.querySelector('.actions-container .actions');
    if (!host) return;
    const group = document.createElement('span');
    group.className = 'ata-actions';
    group.append(
      actionButton('複製為文字', ICONS.copy, () => copyTurn(turn, 'text')),
      actionButton('複製為 Markdown', ICONS.md, () => copyTurn(turn, 'md')),
    );
    host.appendChild(group);
    turn.dataset.ataReady = '1';
  }

  // ----------------------------------------------------------------- focus
  let focused = null;
  /**
   * `scroll` is for keyboard navigation only: a clicked turn is already on
   * screen, and re-centring it yanks the conversation around under the cursor.
   */
  function focusTurn(turn, { scroll = false } = {}) {
    if (!turn) return;
    if (focused && focused !== turn) focused.classList.remove('ata-focused');
    focused = turn;
    turn.classList.add('ata-focused');
    if (scroll) turn.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function moveFocus(delta, edge) {
    const list = turns();
    if (!list.length) return toast('這個對話還沒有訊息');
    let index = list.indexOf(focused);
    if (edge === 'first') index = 0;
    else if (edge === 'last') index = list.length - 1;
    else if (index === -1) index = 0;
    else index = Math.min(list.length - 1, Math.max(0, index + delta));
    focusTurn(list[index], { scroll: true });
    toast(`第 ${index + 1} / ${list.length} 則`);
  }

  // ---------------------------------------------------------------- export
  function exportChat() {
    const list = turns();
    if (!list.length) return toast('這個對話還沒有訊息', 2500);
    const title = promptTitle() || 'AI Studio chat';
    const date = new Date().toISOString().slice(0, 10);
    const parts = [`# ${title}`, '', `_匯出自 AI Studio · ${new Date().toLocaleString()}_`, ''];
    for (const turn of list) {
      const user = userContent(turn);
      const model = modelContent(turn);
      if (user) parts.push('## 你', '', cleanMd(toMarkdown(user)) || user.textContent.trim(), '');
      if (model) parts.push('## 模型', '', cleanMd(toMarkdown(model)) || model.textContent.trim(), '');
    }
    const md = parts.join('\n').replace(/\n{3,}/g, '\n\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug = title.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60).trim() || 'chat';
    a.href = url;
    a.download = `${date}-${slug}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`已匯出 ${list.length} 則訊息`);
  }

  // --------------------------------------------------------------- hotkeys
  let pendingDelete = 0;
  function onKeyDown(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    const typing = e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable="true"]');
    if (typing) return;
    const key = e.key;
    if (e.shiftKey && key === 'E') { e.preventDefault(); return exportChat(); }
    if (key === 'PageUp') { e.preventDefault(); return moveFocus(-1, e.shiftKey ? 'first' : null); }
    if (key === 'PageDown') { e.preventDefault(); return moveFocus(1, e.shiftKey ? 'last' : null); }
    if (key === 'Delete' && !e.shiftKey) {
      e.preventDefault();
      const now = Date.now();
      if (!focused) return toast('先用 Alt+PageUp/Down 選一則');
      if (now - pendingDelete < 3000) {
        pendingDelete = 0;
        return deleteTurn(focused);
      }
      pendingDelete = now;
      toast('再按一次 Alt+Delete 確認刪除', 3000);
    }
  }

  // ------------------------------------------------------------------ boot
  function scan() {
    injectStyle();
    for (const turn of turns()) injectButtons(turn);
  }

  window.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('click', (e) => {
    // clicking a turn focuses it, so the hotkeys always have a target
    const turn = e.target && e.target.closest && e.target.closest('ms-chat-turn');
    if (turn && !e.target.closest('.ata-btn, ms-chat-turn-options')) focusTurn(turn);
  }, true);

  scan();
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  log('ready — Alt+PageUp/Down to move, Alt+Delete twice to delete, Alt+Shift+E to export');
})();
