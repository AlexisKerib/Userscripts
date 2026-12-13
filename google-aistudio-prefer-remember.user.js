// ==UserScript==
// @name        Google AI Studio Prefer Remember
// @namespace   Violentmonkey Scripts
// @version     0.6.0
// @icon        https://www.google.com/s2/favicons?sz=64&domain=aistudio.google.com
//
// @match       https://aistudio.google.com/prompts/*
// @noframes
// @grant       GM_getValue
// @grant       GM_setValue
// @grant       GM_deleteValue
// @run-at      document-idle
//
// @author       AlexisKerib
// @description Remembers run-settings choices (model, thinking level, tools) made on new AI Studio chats and restores them on the next new chat. System instructions are pinned: each new chat selects the bottom-most saved instruction whose title contains "user_instructions". Saved chats are never touched.
// ==/UserScript==

/*
 * Scope: ONLY /prompts/new_chat. "Remember" means: the last choice you made
 * on a new chat becomes the default for the next new chat (last-choice-wins).
 * Saved chats (/prompts/<id>) and the other creation routes (new_image,
 * new_video, ...) carry their own settings; the script never records or
 * restores anything there. v0.4.0 restored on every /prompts/* page, which
 * overwrote the system instructions of existing chats with whatever was
 * remembered last - the bug this scope exists to prevent.
 *
 * On a new chat it re-applies, in order:
 *   1. Model selection          (ms-model-selector card -> sliding panel)
 *   2. System instructions      (pinned: the bottom-most saved instruction
 *                               whose title contains "user_instructions")
 *   3. Thinking level           (Angular Material mat-select)
 *   4. Tools                    (map of {tool row title: on/off} switches)
 *
 * System instructions are pinned rather than remembered: the saved-
 * instructions dropdown inside the editor lists the user's entries
 * oldest-first, and theirs all embed "user_instructions" in the title
 * (an evolving set of copies), so selecting the bottom-most match keeps
 * every new chat on the newest copy. The remembered editor text survives
 * only as the fallback for builds without that dropdown, or when no title
 * matches.
 *
 * Everything is applied by simulating real interactions (clicks, option
 * picks, native textarea setter + input/change/blur) so Angular picks it up;
 * app state is never written directly. If the "new chat" already has turns
 * (a pre-filled template), restore aborts: that page is content, not a
 * blank slate.
 *
 * Capture is the mirror of restore: it only records events the browser marks
 * trusted - real user input; every synthetic event we dispatch is untrusted -
 * and only while the URL is /prompts/new_chat. The old `applying` window had
 * a hole: a real click made during restore was dropped instead of recorded.
 *
 * Storage carries a schema version. When the layout changes, all remembered
 * values are wiped once: pre-0.5.0 stores may hold a system-instructions
 * text captured from some existing chat, and silently reusing it would
 * carry the old bug forward.
 *
 * Selectors prefer stable hooks (element tags like ms-model-selector,
 * aria-labels, role="switch", visible label text) over hashed Angular
 * classes (_ngcontent-ng-cXYZ), which change every deploy. Row matching is
 * exact-text only: a substring match can click the wrong row when two
 * entries share a fragment, and an entry failing loudly beats a guess.
 *
 * Every restore step is verified against the state the UI actually shows
 * afterwards and retried; failures are logged with a TAG prefix so a
 * mis-match (renamed entry, missing model) is visible in the console.
 */

(() => {
  'use strict';

  // ---------------------------------------------------------------- logging
  const TAG = '[aistudio-prefer-remember]';
  const log = (...args) => console.log(TAG, ...args);
  const warn = (...args) => console.warn(TAG, ...args);

  // ---------------------------------------------------------------- guards
  if (window.top !== window) return;
  // The only page this script acts on. New chats live at exactly
  // /prompts/new_chat (verified against saved captures); saved chats and the
  // sibling creation routes (new_image, new_video, ...) must be untouched.
  const isNewChat = () => location.pathname === '/prompts/new_chat';

  // ---------------------------------------------------------------- storage
  const hasGM =
    typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const store = {
    get(key, fallback) {
      try {
        if (hasGM) return GM_getValue(key, fallback);
        const raw = localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (e) {
        warn('storage read failed for', key, e);
        return fallback;
      }
    },
    set(key, value) {
      try {
        if (hasGM) GM_setValue(key, value);
        else localStorage.setItem(key, JSON.stringify(value));
      } catch (e) {
        warn('storage write failed for', key, e);
      }
    },
    remove(key) {
      try {
        if (typeof GM_deleteValue === 'function') GM_deleteValue(key);
        else if (hasGM) GM_setValue(key, null);
        else localStorage.removeItem(key);
      } catch (e) {
        warn('storage delete failed for', key, e);
      }
    },
  };
  const KEYS = {
    model: 'aistudio-pref.model', // { id: 'gemini-flash-latest', title: 'Gemini Flash Latest' }
    systemInstructions: 'aistudio-pref.systemInstructions', // { text, title, at }
    thinkingLevel: 'aistudio-pref.thinkingLevel', // option label, e.g. 'High'
    tools: 'aistudio-pref.tools', // { 'Structured outputs': true, ... }
    version: 'aistudio-pref.schema', // storage layout marker
  };
  /** Clear every remembered choice. The schema marker survives: dropping it
   * would re-arm the upgrade wipe and eat whatever the user picks next. */
  function clearRemembered() {
    for (const key of Object.values(KEYS)) {
      if (key !== KEYS.version) store.remove(key);
    }
  }
  // One-shot upgrade wipe. Pre-0.5.0 stores carry no version marker, and
  // their system-instructions value may be a snapshot captured from some
  // existing chat; reusing it would carry the cross-session pollution
  // forward, so a layout change starts the memory from scratch.
  const SCHEMA_VERSION = 1;
  if (store.get(KEYS.version, null) !== SCHEMA_VERSION) {
    const hadChoices = anythingRemembered();
    clearRemembered();
    store.set(KEYS.version, SCHEMA_VERSION);
    if (hadChoices) log('storage layout changed; cleared remembered choices');
  }

  // ---------------------------------------------------------------- helpers
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  /** Panels render their body lazily, so "has text" is the open signal. */
  const panelHasContent = (panelEl) => norm(panelEl && panelEl.textContent).length > 0;
  const click = (el) => {
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  };

  /** Poll `getter()` until it returns a truthy value or `timeoutMs` elapses. */
  function waitFor(getter, timeoutMs = 3000, intervalMs = 100) {
    const start = Date.now();
    return new Promise((resolve) => {
      const tick = () => {
        let v = null;
        try { v = getter(); } catch (_) { /* keep polling */ }
        if (v) return resolve(v);
        if (Date.now() - start >= timeoutMs) return resolve(null);
        setTimeout(tick, intervalMs);
      };
      tick();
    });
  }

  /** Wait until `el`'s subtree stops changing for `quietMs` (bounded). */
  function waitStable(el, quietMs = 400, timeoutMs = 4000) {
    return new Promise((resolve) => {
      // Timestamps only: reading innerHTML per mutation is O(subtree) work
      // on a panel this large, and length says nothing quiet-time doesn't.
      let changedAt = Date.now();
      const mo = new MutationObserver(() => { changedAt = Date.now(); });
      mo.observe(el, { subtree: true, childList: true, characterData: true });
      const started = Date.now();
      const tick = () => {
        const now = Date.now();
        if (now - changedAt >= quietMs) {
          mo.disconnect();
          return resolve(true);
        }
        if (now - started >= timeoutMs) {
          mo.disconnect();
          return resolve(false);
        }
        setTimeout(tick, 100);
      };
      setTimeout(tick, quietMs);
    });
  }

  function pressEscape() {
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true,
      }),
    );
  }

  // ------------------------------------------------------------ DOM lookups
  const runSettingsEl = () => document.querySelector('ms-run-settings');

  /** Model card in the run settings panel. */
  const modelCard = () => {
    const root = runSettingsEl();
    if (!root) return null;
    const sel = root.querySelector('ms-model-selector');
    return sel && (sel.querySelector('button') || sel.firstElementChild);
  };
  const modelNameEl = () => {
    const root = runSettingsEl();
    return root && root.querySelector('ms-model-selector [data-test-id="model-name"]');
  };
  const modelCardTitle = () => {
    const card = modelCard();
    if (!card) return '';
    const t = card.querySelector('.title');
    return t ? norm(t.textContent) : norm(card.textContent).slice(0, 80);
  };
  const currentModelId = () => {
    const el = modelNameEl();
    return el ? norm(el.textContent) : '';
  };

  const systemInstructionsCard = () =>
    document.querySelector(
      'ms-run-settings ms-system-instructions-panel button[data-test-system-instructions-card],' +
        'ms-run-settings ms-system-instructions-panel button.system-instructions-card,' +
        'ms-run-settings ms-system-instructions-panel button[aria-label*="System instructions"]',
    );
  const systemInstructionsPanel = () =>
    document.querySelector(
      'ms-run-settings ms-system-instructions-panel ms-sliding-right-panel',
    );


  /**
   * The system-instructions editor is a dialog whose body is a textarea; the
   * saved-instruction rows live inside the same container. The editor has
   * shipped both as a sliding panel and as a mat-dialog, so accept either.
   */
  const systemInstructionsTextarea = () =>
    document.querySelector('textarea[aria-label="System instructions"]');
  const systemInstructionsContainer = () => {
    // Prefer whichever container actually holds the editor: the dialog in
    // builds that ship one, otherwise the sliding panel once it has content.
    const ta = systemInstructionsTextarea();
    if (ta) return ta.closest('mat-dialog-container, ms-sliding-right-panel') || ta;
    const panel = systemInstructionsPanel();
    return panel && panelHasContent(panel) ? panel : null;
  };
  /**
   * The editor is a plain textarea: its current value IS the setting, so the
   * text is what we remember and what we put back. Row titles are only a
   * fallback for builds that also list named entries.
   */
  const currentSystemInstructionsText = () => {
    const ta = systemInstructionsTextarea();
    return ta && typeof ta.value === 'string' ? ta.value : '';
  };
  /** Log label: the leading [token] of the first line, else the first line. */
  const siTitle = (text) => {
    const first = norm(text).split(/\r?\n/)[0] || '';
    const m = /^\[[^\]]{1,40}\]/.exec(first);
    return norm(m ? m[0] : first).slice(0, 60);
  };
  /**
   * System instructions are PINNED, not remembered: every new chat picks
   * the bottom-most saved instruction whose title contains this fragment
   * (the dropdown lists entries oldest-first, so the last match is the
   * newest copy). Set to '' to disable the pin and fall back to the old
   * remembered-text restore.
   */
  const SI_PICK_FRAGMENT = 'user_instructions';
  /**
   * The saved-instructions dropdown inside the open instructions editor:
   * a Material mat-select whose default entry reads "Write my own
   * instructions". First mat-select wins - the editor ships exactly one.
   */
  const savedInstructionsSelect = () => {
    const root = systemInstructionsContainer();
    return root ? root.querySelector('mat-select') : null;
  };
  /** Title the dropdown currently shows (the picked entry, or the default
   * "Write my own instructions" when nothing is selected). */
  const savedInstructionsLabel = (sel) => {
    const v = sel && sel.querySelector(
      '.mat-mdc-select-min-line, .mat-mdc-select-value, .mat-mdc-select-trigger',
    );
    return v ? norm(v.textContent) : '';
  };
  /** Only rendered when the run settings panel is collapsed. */
  const runSettingsToggle = () =>
    document.querySelector('button[aria-label="Toggle run settings panel"]');
  /** Only rendered while the run settings panel is open. */
  const runSettingsClose = () =>
    document.querySelector('ms-run-settings button[aria-label="Close run settings panel"]');
  /** Thinking level mat-select and its current label. */
  const thinkingSelect = () => {
    const root = runSettingsEl();
    if (!root) return null;
    return (
      root.querySelector('ms-thinking-level-setting mat-select') ||
      root.querySelector('mat-select[aria-label*="Thinking" i]')
    );
  };
  const currentThinkingLabel = () => {
    const sel = thinkingSelect();
    if (!sel) return '';
    const v = sel.querySelector('.mat-mdc-select-min-line, .mat-mdc-select-value');
    return v ? norm(v.textContent) : '';
  };
  const thinkingIsOpen = () => {
    const sel = thinkingSelect();
    return !!sel && sel.getAttribute('aria-expanded') === 'true';
  };
  /**
   * Options may live in any cdk overlay (AI Studio mounts overlays outside the
   * settings panel), so query the whole document. Material destroys a closed
   * pane, so only attribute/inline hiding needs filtering — offsetParent would
   * misfire for options inside a collapsed container.
   */
  const visibleOptions = () =>
    [...document.querySelectorAll('mat-option, .mat-mdc-option, [role="option"]')].filter(
      (o) => norm(o.textContent) && !o.hidden && o.style.display !== 'none',
    );

  /**
   * Stable key for a tools switch: the row's heading text inside
   * .settings-item (e.g. "Structured outputs"), falling back to the button's
   * aria-label (note: the "URL context" row's switch is labelled
   * "Browse the url context", so the heading is preferred).
   */
  function toolKey(switchBtn) {
    const row = switchBtn.closest('.settings-item');
    if (row) {
      const h = row.querySelector('h1, h2, h3, h4, .item-description-title, [class*="title"]');
      if (h && norm(h.textContent)) return norm(h.textContent);
    }
    return norm(switchBtn.getAttribute('aria-label'));
  }

  const toolSwitches = () => {
    const root = runSettingsEl();
    return root ? [...root.querySelectorAll('button[role="switch"]')] : [];
  };

  // ------------------------------------------------------- text-based lookup
  /**
   * Find the deepest element inside `root` whose text is exactly `needle`.
   * Matching runs on text nodes (not whole subtrees), so the result is the
   * most specific element the label lives in - the same node a user's click
   * would land on. Exact only: a substring match happily resolves "Gemini
   * 2.5 Pro Preview" to "Gemini 2.5 Pro", and clicking the wrong row is how
   * settings get scrambled. A renamed entry now fails loudly instead.
   */
  function findTextElement(root, needle) {
    if (!root) return null;
    const want = norm(needle).toLowerCase();
    if (!want) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const hits = [];
    let n;
    while ((n = walker.nextNode())) {
      if (norm(n.textContent).toLowerCase() === want) hits.push(n.parentElement);
    }
    if (!hits.length) return null;
    return hits.reduce((a, b) => (a.contains(b) ? b : a));
  }

  /** Walk up from a text element to the row/control that handles clicks. */
  function clickableAncestor(el) {
    if (!el) return null;
    return el.closest(
      'button, a, li, [role="option"], [role="menuitem"], [role="button"],' +
        '[class*="item"], [class*="row"], [class*="entry"], [class*="card"],' +
        '.mat-mdc-list-item, .mdc-list-item',
    ) || el;
  }

  const HEADING_SEL =
    'h1, h2, h3, h4, h5, h6, .item-description-title, [class*="title"], [class*="name"]';
  const isHeading = (el) =>
    /^H[1-6]$/.test(el.tagName) || el.classList.contains('item-description-title');

  /**
   * Resolve "the row labelled `needle`" to the element to click. The match
   * may land on a row's description rather than its title, and panels often
   * only handle clicks on the title node — so once the row is known, aim at
   * its heading. Returns null when no row carries the text at all.
   */
  function panelRowTarget(panelEl, needle) {
    const hit = findTextElement(panelEl, needle);
    if (!hit) return null;
    const row = clickableAncestor(hit);
    if (isHeading(hit) || !row) return row;
    const heading = row.querySelector(HEADING_SEL);
    return heading ? clickableAncestor(heading) : row;
  }

  // ---------------------------------------------------------------- persist
  // Baselines: first value seen on this page view. A value is only written
  // once it diverges from the baseline, i.e. the user actually changed it —
  // otherwise a category stays "never touched" and restore skips it.
  const UNSET = Symbol('unset');
  const baseline = { model: UNSET, thinking: UNSET };
  // Flipped once applyAll() has run (or would have no-op'ed). Before that we
  // only snapshot baselines and never write, so a freshly rendered default
  // can never be mistaken for a user change.
  let restored = false;
  // Set when the new chat turns out to be pre-filled (a template) and
  // restore aborted: that page is content, so capture stays off too.
  let suppressed = false;
  /** Capture is allowed only for real user input on a pristine new chat.
   * Synthetic events (ours and any other script's) are untrusted; saved
   * chats are out of scope entirely. This replaces the old `applying`
   * window, which also swallowed real clicks made during a restore. */
  const captureAllowed = (e) => e.isTrusted && isNewChat() && !suppressed;

  function observeModelAndThinking() {
    const id = currentModelId();
    if (id) {
      if (baseline.model === UNSET) {
        baseline.model = id;
      } else if (restored) {
        // With a stored value, any divergence (including reverting to the
        // site default) is a user change. Without one, only a divergence
        // from this page's initial value counts.
        const prev = store.get(KEYS.model, null);
        const ref = prev ? prev.id : baseline.model;
        if (id !== ref) {
          store.set(KEYS.model, { id, title: modelCardTitle() || undefined });
          log('saved model:', id);
        }
      }
    }
    const th = currentThinkingLabel();
    if (th) {
      if (baseline.thinking === UNSET) {
        baseline.thinking = th;
      } else if (restored) {
        const prev = store.get(KEYS.thinkingLevel, null);
        const ref = prev || baseline.thinking;
        if (th !== ref) {
          store.set(KEYS.thinkingLevel, th);
          log('saved thinking level:', th);
        }
      }
    }
  }

  const debounce = (fn, ms) => {
    let t = null;
    return () => { clearTimeout(t); t = setTimeout(fn, ms); };
  };
  const onRunSettingsMutated = debounce(observeModelAndThinking, 300);

  /**
   * Remember the editor's current text. Debounced, because typing fires an
   * input event per keystroke and the value is only worth storing once it
   * settles; a click inside the editor schedules the same read.
   */
  const saveSystemInstructions = debounce(() => {
    try {
      const value = currentSystemInstructionsText();
      if (!value.trim()) return;
      store.set(KEYS.systemInstructions, { text: value, title: siTitle(value), at: Date.now() });
      log('saved system instructions:', siTitle(value));
    } catch (err) {
      warn('system instructions persist failed', err);
    }
  }, 300);

  // Typing into the editor is the other half of "changing" it.
  const onSystemInstructionsTyped = (e) => {
    if (!captureAllowed(e)) return;
    const t = e.target;
    if (t && t.matches && t.matches('textarea[aria-label="System instructions"]')) {
      saveSystemInstructions();
    }
  };
  document.addEventListener('input', onSystemInstructionsTyped, true);
  document.addEventListener('change', onSystemInstructionsTyped, true);

  // Delegated listeners only record; they never block or alter the event.
  document.addEventListener(
    'click',
    (e) => {
      try {
        // Synthetic events are never user choices; every event we dispatch
        // ourselves arrives here too, untrusted.
        if (!e.isTrusted) return;
        if (!captureAllowed(e)) return; // new chats record, other pages don't
        // --- "Reset default settings" wipes all remembered choices; it
        // lives on the new chat's own panel, where the script is active.
        if (e.target.closest && e.target.closest('#resetSettingsBtn')) {
          clearRemembered();
          baseline.model = UNSET;
          baseline.thinking = UNSET;
          log('settings reset by user; cleared all remembered choices');
          return;
        }
        if (!captureAllowed(e)) return; // new chats record, other pages don't
        // --- tools toggle: state flips after the click, so read it async
        const sw = e.target.closest && e.target.closest('ms-run-settings button[role="switch"]');
        if (sw) {
          setTimeout(() => {
            try {
              const key = toolKey(sw);
              if (!key) return;
              const map = store.get(KEYS.tools, {});
              map[key] = sw.getAttribute('aria-checked') === 'true';
              store.set(KEYS.tools, map);
              log('saved tools:', key, '=', map[key]);
            } catch (err) { warn('tool persist failed', err); }
          }, 0);
          return;
        }
        // --- thinking level: any option pick while the thinking select is the
        // only mat-select on the page; read the label from the select itself
        // after the framework commits, which is immune to option markup.
        const opt = e.target.closest && e.target.closest('mat-option, .mat-mdc-option');
        if (opt && thinkingSelect()) {
          setTimeout(() => {
            try {
              const label = currentThinkingLabel();
              if (!label) return;
              store.set(KEYS.thinkingLevel, label);
              if (baseline.thinking === UNSET) baseline.thinking = label;
              log('saved thinking level:', label);
            } catch (err) { warn('thinking persist failed', err); }
          }, 0);
          return;
        }
        // --- system instructions: the editor is a textarea, so a pick (or a
        // click that dismisses the editor) is committed by re-reading its
        // value a tick later rather than by matching row text.
        const siDialog = e.target.closest && e.target.closest('mat-dialog-container');
        const siPanel =
          (e.target.closest &&
            e.target.closest('ms-system-instructions-panel ms-sliding-right-panel')) ||
          (siDialog && siDialog.querySelector('textarea[aria-label="System instructions"]'));
        if (siPanel) {
          // Ignore the panel's own chrome (close/back icon buttons, header).
          if (e.target.closest('[aria-label*="Close" i], [aria-label*="Back" i], [class*="header"] button')) {
            return;
          }
          setTimeout(saveSystemInstructions, 300);
          return;
        }
        // --- model picker: re-sample the card after a pick, in case the
        // mutation observer missed a transient re-render
        if (e.target.closest && e.target.closest('ms-model-selector ms-sliding-right-panel')) {
          setTimeout(() => { try { observeModelAndThinking(); } catch (_) { /* noop */ } }, 500);
          return;
        }
      } catch (err) {
        warn('click observer failed', err);
      }
    },
    true,
  );

  // ---------------------------------------------------------------- restore
  const summary = [];
  const record = (label, ok, detail) => {
    summary.push(ok ? `${label}: ok` : `${label}: FAILED (${detail})`);
  };

  /**
   * Click a panel trigger and wait for its body to render. Bodies are
   * projected lazily (`<!---->` in the static markup), so "open" is whatever
   * `isReady` says about the container that showed up — a non-empty panel, or
   * the instructions editor's textarea.
   */
  async function openPanel(trigger, getContainer, isReady, timeout = 2500) {
    if (!trigger) return null;
    const current = getContainer();
    if (current && isReady(current)) return current; // already open
    click(trigger);
    return waitFor(() => {
      const el = getContainer();
      return el && isReady(el) ? el : null;
    }, timeout, 100);
  }


  const panelLooksClosed = (panelEl) => !panelEl || !panelEl.isConnected || !panelHasContent(panelEl);

  /**
   * Close a panel for good. Escape alone is not reliable (the panel may
   * listen on its own element, or ignore synthetic keys), so escalate:
   * Escape -> the panel's own close control -> the trigger. The search
   * stays inside the panel we opened: a document-wide query could find a
   * dialog the user has open and close that instead.
   */
  async function closePanel(panelEl, trigger) {
    if (panelLooksClosed(panelEl) && !systemInstructionsTextarea()) return;
    const gone = () =>
      waitFor(
        () => (panelLooksClosed(panelEl) && !systemInstructionsTextarea() ? true : null),
        500, 100,
      );
    pressEscape();
    if (await gone()) return;
    const closeBtn =
      panelEl && panelEl.querySelector(
        '[aria-label*="Close" i], [aria-label*="Back" i], [class*="close"], [class*="back"]',
      );
    if (closeBtn) {
      click(closeBtn);
      if (await gone()) return;
    }
    if (trigger) {
      click(trigger);
      await gone();
    }
  }

  async function restoreModel(rec) {
    const idNow = currentModelId();
    const titleNow = modelCardTitle();
    const wanted = rec.id || rec.title;
    if (!wanted) return record('model', false, 'nothing stored');
    if (idNow === wanted || (rec.title && titleNow === rec.title)) {
      return record('model', true, `already ${wanted}`);
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      const card = modelCard();
      const panel = await openPanel(
        card,
        () => document.querySelector('ms-run-settings ms-model-selector ms-sliding-right-panel'),
        panelHasContent,
      );
      if (!panel) {
        warn('model: picker did not open (attempt', attempt + ')');
        if (attempt === 2) break;
        await delay(400);
        continue;
      }
      // Match on the model id (e.g. "gemini-flash-latest") first, then the
      // display title; both resolve by exact text only (see findTextElement).
      const target =
        panelRowTarget(panel, rec.id) ||
        (rec.title ? panelRowTarget(panel, rec.title) : null);
      if (!target) {
        warn('model: "' + wanted + '" not in picker; rows seen:', panelRows(panel));
        await closePanel(panel, card);
        break;
      }
      click(target);
      const ok = await waitFor(() => currentModelId() === rec.id, 2000, 100);
      if (ok) {
        await closePanel(panel, card);
        return record('model', true, `set to ${rec.id}`);
      }
      warn('model: click on "' + wanted + '" did not take (attempt', attempt + ')');
      await closePanel(panel, card);
      await delay(400);
    }
    record('model', false, `"${wanted}" could not be applied`);
  }

  /** Short, loggable dump of the labels a panel is showing. */
  function panelRows(panelEl) {
    if (!panelEl) return [];
    return [...new Set(
      [...panelEl.querySelectorAll('h1, h2, h3, h4, p, [class*="title"], [class*="name"]')]
        .map((el) => norm(el.textContent))
        .filter((t) => t && t.length <= 60),
    )].slice(0, 12);
  }

  /**
   * Put `text` into the editor. The app binds the textarea's value, so the
   * text goes in through the native setter and is followed by
   * input/change/blur - the sequence that actually commits an edit.
   */
  async function injectSystemInstructions(text, card) {
    const ta = await openPanel(card, systemInstructionsTextarea, (el) => !!el, 3000);
    if (!ta) return false;
    if (ta.value === text) return true; // already there
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    );
    if (setter && setter.set) setter.set.call(ta, text);
    else ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    ta.dispatchEvent(new Event('blur', { bubbles: true }));
    return !!(
      await waitFor(
        () => {
          const now = systemInstructionsTextarea();
          return now && now.value === text;
        },
        1500, 100,
      )
    );
  }

  /**
   * Open the saved-instructions dropdown inside the editor and click its
   * bottom-most entry whose title contains SI_PICK_FRAGMENT. Material
   * mounts the option list in a document-level cdk overlay (destroyed on
   * close), so the option scan is document-wide (visibleOptions()) - with
   * this the only open dropdown, every visible option belongs to it.
   */
  async function pickPinnedSavedInstruction() {
    const sel = savedInstructionsSelect();
    if (!sel) return { ok: false, detail: 'saved-instructions dropdown not found' };
    const want = SI_PICK_FRAGMENT.toLowerCase();
    click(sel.querySelector('.mat-mdc-select-trigger') || sel);
    const opts = await waitFor(() => {
      const list = visibleOptions();
      return list.length ? list : null;
    }, 2500, 100);
    if (!opts) {
      pressEscape();
      return { ok: false, detail: 'dropdown did not open' };
    }
    // Substring on purpose: the request is "title contains ...", and the
    // pinned entries share the fragment but differ in suffix. Case-
    // insensitive so a renamed "User_Instructions" still pins.
    const matches = opts.filter((o) => norm(o.textContent).toLowerCase().includes(want));
    if (!matches.length) {
      pressEscape();
      log('saved instructions offered:', opts.map((o) => norm(o.textContent)));
      return { ok: false, detail: 'no title contains "' + SI_PICK_FRAGMENT + '"' };
    }
    // Bottom-most wins: the list runs oldest-first, so the last match is
    // the newest copy of the pinned set.
    const target = matches[matches.length - 1];
    const title = norm(target.textContent);
    click(target);
    // The trigger now shows the picked title; the default ("Write my own
    // instructions") and unmatched titles never contain the fragment.
    const took = await waitFor(
      () => (savedInstructionsLabel(sel).toLowerCase().includes(want) ? true : null),
      1500, 100,
    );
    if (sel.getAttribute('aria-expanded') === 'true') pressEscape();
    return took
      ? { ok: true, title }
      : { ok: false, detail: 'picking "' + title + '" did not take' };
  }


  async function restoreSystemInstructions(stored) {
    const text = stored && stored.text ? stored.text : '';
    // Pin disabled and nothing remembered: do not even open the editor.
    if (!text && !SI_PICK_FRAGMENT) {
      return record('system instructions', false, 'nothing stored');
    }
    const card = systemInstructionsCard();
    if (!card) return record('system instructions', false, 'card not found');
    const editor = await openPanel(card, systemInstructionsTextarea, (el) => !!el, 3000);
    if (!editor) return record('system instructions', false, 'editor did not open');
    if (SI_PICK_FRAGMENT) {
      const picked = await pickPinnedSavedInstruction();
      if (picked.ok) {
        await closePanel(systemInstructionsContainer(), card);
        return record('system instructions', true, 'picked "' + picked.title + '"');
      }
      warn('system instructions: pinned pick failed:', picked.detail);
    }
    // Fallback - and the whole behavior when the pin is disabled: builds
    // without the saved-instructions dropdown, or a renamed entry. Put
    // back the remembered text the way the user last left it.
    if (!text) {
      await closePanel(systemInstructionsContainer(), card);
      return record('system instructions', false, 'no pinned entry and nothing stored');
    }
    const label = siTitle(text);
    const applied = await injectSystemInstructions(text, card);
    await closePanel(systemInstructionsContainer(), card);
    if (applied) return record('system instructions', true, 'restored "' + label + '"');
    warn('system instructions: writing the remembered text did not take');
    record('system instructions', false, '"' + label + '" could not be applied');
  }

  async function restoreThinkingLevel(label) {
    if (!label) return record('thinking level', false, 'nothing stored');
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (currentThinkingLabel() === label) {
        return record('thinking level', true, `already ${label}`);
      }
      const sel = thinkingSelect();
      if (!sel) return record('thinking level', false, 'select not found');
      click(sel.querySelector('.mat-mdc-select-trigger') || sel);
      const opts = await waitFor(() => {
        const list = visibleOptions();
        return list.length ? list : null;
      }, 2000, 100);
      if (!opts) {
        if (thinkingIsOpen()) pressEscape();
        warn('thinking level: options did not open (attempt', attempt + ')');
        await delay(300);
        continue;
      }
      const want = norm(label).toLowerCase();
      // Exact only: the stored label came from an option once, so it always
      // matches exactly; a prefix match could pick a sibling label.
      const opt = opts.find((o) => norm(o.textContent).toLowerCase() === want);
      if (!opt) {
        pressEscape();
        log(
          'thinking level: "' + label + '" not offered; options:',
          opts.map((o) => norm(o.textContent)),
        );
        return record('thinking level', false, `"${label}" not offered`);
      }
      click(opt);
      let ok = await waitFor(() => currentThinkingLabel() === label, 1200, 100);
      if (!ok && thinkingIsOpen()) {
        // Some Material builds need the keyboard path for the commit.
        opt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
        ok = await waitFor(() => currentThinkingLabel() === label, 1200, 100);
      }
      if (thinkingIsOpen()) pressEscape();
      if (ok) return record('thinking level', true, `set to ${label}`);
      warn('thinking level: pick of "' + label + '" did not take (attempt', attempt + ')');
      await delay(300);
    }
    record('thinking level', false, `"${label}" could not be applied`);
  }

  const isDisabled = (el) =>
    el.disabled === true ||
    el.getAttribute('aria-disabled') === 'true' ||
    el.classList.contains('mat-mdc-slide-toggle-disabled');

  async function restoreTools(map) {
    // Toggles can interlock (e.g. structured output disables code execution),
    // so: click every mismatch back-to-back, then correct whatever settled
    // differently. Stagger is short — the framework commits aria-checked
    // within a frame, and serialising this is what made it feel slow.
    for (let pass = 1; pass <= 2; pass++) {
      let changed = 0;
      for (const sw of toolSwitches()) {
        const key = toolKey(sw);
        if (!key || !(key in map)) continue;
        const desired = !!map[key];
        if (desired === (sw.getAttribute('aria-checked') === 'true')) continue;
        if (isDisabled(sw)) {
          if (pass === 2) warn('tool "' + key + '" is disabled; cannot set it to', desired);
          continue;
        }
        click(sw);
        changed++;
      }
      if (!changed) return record('tools', true, 'already matched');
      await waitFor(
        () => (toolSwitches().every((sw) => {
          const key = toolKey(sw);
          return !(key in map) || (sw.getAttribute('aria-checked') === 'true') === !!map[key];
        }) ? true : null),
        1500, 100,
      );
    }
    const bad = toolSwitches()
      .filter((sw) => {
        const key = toolKey(sw);
        return key in map && (sw.getAttribute('aria-checked') === 'true') !== !!map[key];
      })
      .map((sw) => toolKey(sw));
    record('tools', bad.length === 0, bad.length ? 'unsettled: ' + bad.join(', ') : 'applied');
  }

  /** Has the user ever changed anything worth restoring? The version marker
   * is a layout note, not a choice: counting it would make every install -
   * including a fresh one - look like it has preferences to restore. */
  function anythingRemembered() {
    return Object.values(KEYS).some((key) => {
      if (key === KEYS.version) return false;
      const v = store.get(key, null);
      if (v === null || v === undefined || v === '') return false;
      if (Array.isArray(v)) return v.length > 0;
      if (typeof v === 'object') return Object.keys(v).length > 0;
      return true;
    });
  }

  /** Put the run settings panel back the way we found it. */
  async function closeRunSettings() {
    const btn = runSettingsClose();
    if (!btn || !runSettingsEl()) return;
    click(btn);
    await waitFor(() => !runSettingsEl(), 3000, 150);
    log('run settings panel closed again (we opened it)');
  }

  async function applyAll() {
    const recModel = store.get(KEYS.model, null);
    const recSys = store.get(KEYS.systemInstructions, null);
    const recThinking = store.get(KEYS.thinkingLevel, null);
    const recTools = store.get(KEYS.tools, null);
    // The pinned saved-instruction pick applies even to an empty store, so
    // only a disabled pin (SI_PICK_FRAGMENT = '') keeps the nothing-remembered
    // shortcut.
    if (!recModel && !recSys && !recThinking && !recTools && !SI_PICK_FRAGMENT) {
      log('nothing remembered yet; leaving site defaults');
      return;
    }
    log('restoring remembered run settings…');
    summary.length = 0;
    const t0 = performance.now();
    try {
      // Model first: switching models re-renders (and may reset) the other
      // settings, so the rest must run afterwards — but only wait for the
      // re-render if a model actually has to change.
      if (recModel) {
        await restoreModel(recModel);
        if (currentModelId() !== recModel.id) {
          const root = runSettingsEl();
          if (root) await waitStable(root, 300, 1500);
        }
      }
      // Unconditional while the pin is on: a successful pick is the whole
      // point, and a failed one falls back to the text inside.
      if (recSys || SI_PICK_FRAGMENT) await restoreSystemInstructions(recSys);
      if (recThinking) await restoreThinkingLevel(recThinking);
      if (recTools) await restoreTools(recTools);
    } catch (e) {
      warn('restore aborted', e);
    }
    log(`restore finished in ${Math.round(performance.now() - t0)}ms —`, summary.join(' | '));
  }

  // ---------------------------------------------------------------- arming
  // AI Studio is an SPA: the run settings panel renders asynchronously, and
  // virtual navigation swaps it out. Arm once per new-chat page view: wait
  // for the panel, let it settle, snapshot baselines, attach observers,
  // apply once, then keep listening so user changes keep being persisted.
  let observer = null;
  let armed = false;
  let lastHref = location.href;

  /** Full teardown: on SPA navigation away from (or back to) a new chat. */
  function disarm() {
    armed = false;
    if (observer) { observer.disconnect(); observer = null; }
  }

  async function arm() {
    if (armed || !isNewChat()) return;
    armed = true;
    baseline.model = UNSET;
    baseline.thinking = UNSET;
    restored = false;
    suppressed = false;
    try {
      // The panel can start collapsed (narrow window, or left closed from the
      // last visit) — then it is not rendered at all and the only way in is
      // its toggle button. Opening it reflows the chat beside it and the app
      // re-anchors the scroll, so the conversation visibly jumps: open it only
      // when there is something to put back, and close it again afterwards.
      let root = await waitFor(() => runSettingsEl() && modelNameEl(), 2500, 200);
      let openedByUs = false;
      // A "new chat" URL can still carry content (a shared template). Such a
      // page is not a blank slate: restoring would overwrite its system
      // instructions with whatever was remembered last. Checked twice - once
      // before any force-open (a template's turns usually ship with the
      // page), once after the panel settles (turns can stream in late); the
      // second pass also closes a panel the first pass had opened.
      const abortIfPrefilled = async () => {
        if (!document.querySelector('ms-chat-turn')) return false;
        suppressed = true;
        if (openedByUs) await closeRunSettings();
        warn('this new chat already has content (pre-filled template?); leaving it untouched');
        return true;
      };
      if (await abortIfPrefilled()) return;
      // The panel can start collapsed (narrow window, or left closed from the
      // last visit) — then it is not rendered at all and the only way in is
      // its toggle button. Opening it reflows the chat beside it and the app
      // re-anchors the scroll, so the conversation visibly jumps: open it only
      // when there is something to put back, and close it again afterwards.
      if (!root && (anythingRemembered() || SI_PICK_FRAGMENT)) {
        const toggle = await waitFor(runSettingsToggle, 2000, 200);
        if (toggle) {
          log('run settings panel is collapsed; opening it to restore');
          click(toggle);
          openedByUs = true;
          root = await waitFor(() => runSettingsEl() && modelNameEl(), 10000, 300);
        }
      }
      if (!root) {
        if (!anythingRemembered() && !SI_PICK_FRAGMENT) log('nothing remembered yet; run settings left untouched');
        else warn('run settings panel did not appear; giving up for this page');
        disarm();
        return;
      }
      // Settings still streaming in? Restoring mid-hydration means Angular
      // re-renders the panel right after our clicks and drops them.
      await waitStable(root, 400, 4000);
      if (await abortIfPrefilled()) return;
      observeModelAndThinking(); // snapshot baselines before anything else
      observer = new MutationObserver(onRunSettingsMutated);
      observer.observe(root, { subtree: true, childList: true, characterData: true });
      await applyAll();
      if (openedByUs) await closeRunSettings();
      restored = true;
    } catch (e) {
      warn('apply failed', e);
      restored = true; // still accept user changes after a failed restore
    } finally {
      // Restore runs once per page view; the observer and the delegated
      // listeners STAY connected so user changes keep being persisted. Only
      // SPA navigation (disarm) tears the observer down.
      armed = false;
    }
  }

  // Re-arm on SPA navigation. History patch + popstate cover every in-app
  // navigation as events; the old 1s URL poll was a permanent timer on
  // every page for the one case where the app re-wraps history methods.
  for (const fn of ['pushState', 'replaceState']) {
    const orig = history[fn];
    history[fn] = function (...args) {
      const ret = orig.apply(this, args);
      window.dispatchEvent(new Event('locationchange'));
      return ret;
    };
  }
  window.addEventListener('popstate', () =>
    window.dispatchEvent(new Event('locationchange')),
  );
  window.addEventListener('locationchange', () => {
    if (location.href === lastHref) return;
    lastHref = location.href;
    disarm();
    setTimeout(arm, 300);
  });

  arm();
})();
