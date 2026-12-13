// ==UserScript==
// @name        Youtube Mini-Player
// @namespace   Violentmonkey Scripts
// @icon        https://www.youtube.com/s/desktop/e60429bd/img/favicon.ico
// @version     0.2.0
//
// @match       https://www.youtube.com/*
// @noframes
// @grant       GM_registerMenuCommand
// @grant       GM_unregisterMenuCommand
// @grant       GM_getValue
// @grant       GM_setValue
//
// @author      AlexisKerib
// @description Custom Mini-Player from code-charity/youtube
// ==/UserScript==

/*
 * Standalone port of the Custom Mini-Player from code-charity/youtube
 * (ImprovedTube). No dependency on the extension; plain DOM + localStorage.
 *
 * Upstream refs (eb2ff7f):
 *   js&css/web-accessible/www.youtube.com/player.js  miniPlayer*, ~L1648-2002
 *   js&css/extension/www.youtube.com/styles.css      .it-mini-player, ~L86-188
 *   js&css/web-accessible/www.youtube.com/player.js:1967-1970 defaults
 *   js&css/web-accessible/core.js:84-85              initial 200x160 (overwritten on init)
 *
 * Behavior: on /watch, scrolling past the configured trigger distance
 * (default 256px) pins the player as a floating, draggable, edge-resizable
 * mini player at the top-right corner of the viewport; scrolling back
 * above it restores. Size persists in the localStorage key
 * "improvedtube-mini-player" (same key the extension uses, so values
 * carry over; nothing else is shared); position deliberately does not —
 * every spawn is at the top-right and dragging lasts only for the
 * current mini session. Settings persist in the
 * userscript manager's storage (GM_getValue/GM_setValue), never in that
 * shared key: a Violentmonkey menu (zh-TW) holds the scroll trigger
 * distance, exit-on-ended behavior, corner snap, and geometry reset; an
 * Alt+N hotkey toggles the whole feature on/off (persistent, no UI).
 * Deliberate deltas vs upstream:
 *  1. Won't enter (and auto-exits) once the video has ended, until replay.
 *     Upstream only checks scrollY + native-minimized state.
 *  2. Aspect ratio falls back to videoWidth/videoHeight when YouTube hasn't set
 *     an inline style on <video> yet (upstream would compute NaN and write NaNpx).
 *  3. Actually sets html[it-mini-player="true"] on enter (upstream's
 *     #player-container/#full-bleed-container z-index rule needs it, but
 *     nothing in upstream player.js ever sets it, so that rule is dead there
 *     and the fixed player stays trapped in its ancestor's stacking context,
 *     covered by page content). Values raised to 9998/9999 so the player also
 *     clears YouTube's own fixed chrome (masthead, popups) instead of
 *     upstream's 2005/2006.
 *  4. Player/<video> nodes are re-resolved lazily: YouTube is an SPA and swaps
 *     nodes on navigation/ad injection; the extension relies on its own observer.
 *  5. @match covers all of youtube.com (not just /watch*): YouTube is an SPA
 *     and Violentmonkey only injects on full page loads, so navigating from
 *     e.g. the homepage to a video would never (re-)run the script. Whether
 *     the current virtual page is a watch page is decided in code (isWatch).
 *  6. Settings menu via GM_registerMenuCommand + an Alt+N master-toggle
 *     hotkey (no UI, so the re-enable path can never dead-lock). Settings
 *     live in manager storage, keeping the localStorage key geometry-only
 *     as documented above. Upstream keeps its options in the extension
 *     popup instead.
 *  7. Optional magnetic edge/corner snapping (32px) while dragging the
 *     mini player; not present upstream.
 *  8. Mini-mode scrubbing fixes: (a) enter()/reset dispatch a resize event
 *     after resizing the player, so YouTube re-measures its chrome — without
 *     it the progress bar and scrub tooltip keep stale inline metrics from
 *     the pre-mini page player (bar overflows the mini player, tooltip
 *     renders far off its drag position); (b) presses inside .ytp-chrome-bottom
 *     no longer arm a player drag — scrubbing used to move the whole player.
 *     Chrome bottom offsets are deliberately not pinned in CSS: YouTube's
 *     Delhi layout positions the bar from --yt-delhi-bottom-controls-height
 *     and recomputes it on the resize we dispatch; a hardcoded value breaks
 *     the moment YouTube changes control metrics.
 *  9. Spawn position is fixed at the top-right corner (16px margins) instead
 *     of restoring the last dragged position from localStorage; position is
 *     never persisted, so the same stored key is now size-only.
 */

(function () {
	'use strict';

	var STORE_KEY = 'improvedtube-mini-player';
	var RESIZE_EDGE = 16;
	var SNAP_DIST = 32;
	var TRIGGER_MIN = 1, TRIGGER_MAX = 2000;
	var SPAWN_MARGIN = 16; // gap from the viewport's top-right corner on spawn
	var DEFAULT_WIDTH = 300, DEFAULT_HEIGHT = 225;

	var S = {
		mode: false,
		move: false,
		cursor: '',
		suppress: false,
		x: 0, y: 0,
		max_x: 0, max_y: 0,
		width: 300, height: 225,
		mouseDown_x: 0, mouseDown_y: 0,
		offset_x: 0, offset_y: 0
	};

	var player = null; // #movie_player
	var booted = false;

	var CFG = loadSettings();
	var menuIds = [];

	function P() {
		if (!player || player.isConnected === false) {
			player = document.querySelector('#movie_player');
		}
		return player;
	}

	function V() {
		var p = P();
		return p ? p.querySelector('video') : null;
	}

	function isEnded() {
		// Note: no player.getPlayerState() here — a freshly swapped video
		// element also reports state 0 (ENDED) before its first play, which
		// would permanently suppress the mini player on every new page load.
		var v = V();
		return v ? v.ended === true : false;
	}

	function loadStored() {
		var data = {};
		try {
			data = JSON.parse(localStorage.getItem(STORE_KEY)) || {};
		} catch (e) { data = {}; }
		// Spawn position is fixed (top-right), so only size carries over.
		// x/y may still be in the stored key from older versions; ignored.
		S.width = data.width || DEFAULT_WIDTH;
		S.height = data.height || DEFAULT_HEIGHT;
	}

	function saveStored(patch) {
		var data = {};
		try {
			data = JSON.parse(localStorage.getItem(STORE_KEY)) || {};
		} catch (e) { data = {}; }
		for (var k in patch) data[k] = patch[k];
		try {
			localStorage.setItem(STORE_KEY, JSON.stringify(data));
		} catch (e) { /* storage full/blocked: keep session state */ }
	}

	function loadSettings() {
		var t = GM_getValue('scrollTrigger', 256);
		return {
			enabled: GM_getValue('enabled', true) !== false,
			scrollTrigger: (typeof t === 'number' && t >= TRIGGER_MIN && t <= TRIGGER_MAX) ? t : 256,
			exitOnEnded: GM_getValue('exitOnEnded', true) !== false,
			cornerSnap: GM_getValue('cornerSnap', true) !== false
		};
	}

	function aspectRatio() {
		var v = V();
		if (!v) return 0;
		var w = parseFloat(v.style.width), h = parseFloat(v.style.height);
		if (!(w > 0 && h > 0)) {
			w = v.videoWidth;
			h = v.videoHeight;
		}
		return (w > 0 && h > 0) ? w / h : 0;
	}

	function setSize(width, height, keep_ar, keep_area) {
		if (keep_ar) {
			var ar = aspectRatio();
			if (ar > 0) {
				if (keep_area) {
					height = Math.sqrt((width * height) / ar);
					width = height * ar;
				} else {
					height = width / ar;
				}
			}
		}
		var p = P();
		if (!p) return;
		p.style.width = width + 'px';
		p.style.height = height + 'px';
	}

	// Spawn position is fixed at the top-right corner of the viewport; the
	// stored position is intentionally not restored (dragging lasts only for
	// the current mini session and never persists). Call after setSize():
	// keep_ar may correct the geometry, and S.width/S.height are not updated
	// by it, so the right edge is computed from the real bounding size.
	function placeAtSpawn(p) {
		var bcr = p.getBoundingClientRect();
		S.x = Math.max(0, window.innerWidth - bcr.width - SPAWN_MARGIN);
		S.y = Math.max(0, SPAWN_MARGIN);
		p.style.transform = 'translate(' + S.x + 'px, ' + S.y + 'px)';
	}

	function enter() {
		var p = P();
		if (!p) return;
		S.mode = true;
		p.classList.add('it-mini-player');
		// Lift ancestor stacking contexts (#player-container / #full-bleed-container
		// rule below) so the fixed player isn't painted under page content.
		document.documentElement.setAttribute('it-mini-player', 'true');

		S.cursor = '';
		document.documentElement.removeAttribute('it-mini-player-cursor');

		// Resize first: keep_ar may correct width/height, and the spawn
		// position is computed from the final size.
		setSize(S.width, S.height, true, true);
		placeAtSpawn(p);

		window.addEventListener('mousedown', onMouseDown);
		window.addEventListener('mousemove', onCursorUpdate);
		window.addEventListener('resize', onScroll);

		// setSize() changed the player geometry without a real window resize;
		// dispatch one so YouTube re-measures its chrome (bar, scrub tooltip,
		// fine-scrub strip). Without it the chrome keeps stale inline metrics
		// from the pre-mini page player: the bar overflows the mini player and
		// the scrub tooltip renders far off its true drag position.
		window.dispatchEvent(new Event('resize'));
	}

	function exit() {
		var p = P();
		S.mode = false;
		if (p) {
			p.classList.remove('it-mini-player');
			p.style.transform = 'translate(0px, 0px)';
			p.style.width = '';
			p.style.height = '';
		}
		S.move = false;
		S.cursor = '';
		document.documentElement.removeAttribute('it-mini-player');
		document.documentElement.removeAttribute('it-mini-player-cursor');

		window.removeEventListener('mousedown', onMouseDown);
		window.removeEventListener('mousemove', onMouseMove);
		window.removeEventListener('mouseup', onMouseUp);
		window.removeEventListener('click', onClick, true);
		window.removeEventListener('mousemove', onCursorUpdate);
		window.removeEventListener('mousemove', onResizeMove);
		window.removeEventListener('mouseup', onResizeEnd);

		window.dispatchEvent(new Event('resize'));
	}

	function onScroll() {
		if (!isWatch()) return;
		var p = P();
		if (!p) return;
		if (CFG.enabled === false) {
			if (S.mode === true) exit();
			return;
		}
		if (CFG.exitOnEnded === true && isEnded()) {
			S.suppress = true;
			if (S.mode === true) exit();
			return;
		}
		if (window.scrollY >= CFG.scrollTrigger
			&& S.mode === false
			&& S.suppress !== true
			&& p.classList.contains('ytp-player-minimized') === false) {
			enter();
		} else if ((window.scrollY < CFG.scrollTrigger
			|| p.classList.contains('ytp-player-minimized') === true)
			&& S.mode === true) {
			// The S.mode guard is load-bearing: exit() synchronously dispatches
			// a resize event and onScroll listens to resize; without the guard a
			// native-minimized player turns that into unbounded recursion.
			exit();
		}
	}

	function onMouseDown(event) {
		if (event.button !== 0) return false;

		if (onResizeStart() === true) return false;

		var is_player = false, is_chrome = false, path = event.composedPath();
		for (var i = 0, l = path.length; i < l; i++) {
			if ((path[i].classList && path[i].classList.contains('it-mini-player')) === true) {
				is_player = true;
			}
			if ((path[i].classList && path[i].classList.contains('ytp-chrome-bottom')) === true) {
				is_chrome = true;
			}
		}
		// YouTube owns gestures on the bottom chrome (progress-bar scrubbing,
		// control buttons); dragging the player from there would fight them.
		if (is_chrome === true) return false;
		if (is_player === false) return false;

		event.preventDefault();

		var p = P();
		if (!p) return false;
		var bcr = p.getBoundingClientRect();

		S.mouseDown_x = event.clientX;
		S.mouseDown_y = event.clientY;
		S.width = bcr.width;
		S.height = bcr.height;

		S.offset_x = event.clientX - bcr.x;
		S.offset_y = event.clientY - bcr.y;

		S.max_x = document.body.offsetWidth - S.width;
		S.max_y = window.innerHeight - S.height;

		window.addEventListener('mouseup', onMouseUp);
		window.addEventListener('mousemove', onMouseMove);
	}

	function onMouseUp() {
		window.removeEventListener('mouseup', onMouseUp);
		window.removeEventListener('mousemove', onMouseMove);

		S.move = false;

		setTimeout(function () {
			window.removeEventListener('click', onClick, true);
		});
	}

	function onClick(event) {
		event.stopPropagation();
		event.preventDefault();
	}

	function onMouseMove(event) {
		if (
			event.clientX < S.mouseDown_x - 5 ||
			event.clientY < S.mouseDown_y - 5 ||
			event.clientX > S.mouseDown_x + 5 ||
			event.clientY > S.mouseDown_y + 5
		) {
			var x = event.clientX - S.offset_x,
				y = event.clientY - S.offset_y;

			if (S.move === false) {
				S.move = true;
				window.addEventListener('click', onClick, true);
			}

			if (CFG.cornerSnap === true) {
				// Magnetic snap to viewport edges/corners; same baselines as the
				// clamps below, so a snapped position is never re-clamped.
				if (x <= SNAP_DIST) x = 0;
				else if (x >= S.max_x - SNAP_DIST) x = S.max_x;
				if (y <= SNAP_DIST) y = 0;
				else if (y >= S.max_y - SNAP_DIST) y = S.max_y;
			}

			if (x < 0) x = 0;
			if (y < 0) y = 0;
			if (x > S.max_x) x = S.max_x;
			if (y > S.max_y) y = S.max_y;

			S.x = x;
			S.y = y;

			var p = P();
			if (p) p.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
		}
	}

	function onCursorUpdate(event) {
		var x = event.clientX, y = event.clientY, c = S.cursor;

		if (
			x >= S.x + S.width - RESIZE_EDGE && x <= S.x + S.width &&
			y >= S.y && y <= S.y + RESIZE_EDGE
		) {
			c = 'ne-resize';
		} else if (
			x >= S.x + S.width - RESIZE_EDGE && x <= S.x + S.width &&
			y >= S.y + S.height - RESIZE_EDGE && y <= S.y + S.height
		) {
			c = 'se-resize';
		} else if (
			x >= S.x && x <= S.x + RESIZE_EDGE &&
			y >= S.y + S.height - RESIZE_EDGE && y <= S.y + S.height
		) {
			c = 'sw-resize';
		} else if (
			x >= S.x && x <= S.x + RESIZE_EDGE &&
			y >= S.y && y <= S.y + RESIZE_EDGE
		) {
			c = 'nw-resize';
		} else if (
			x >= S.x && x <= S.x + S.width &&
			y >= S.y && y <= S.y + RESIZE_EDGE
		) {
			c = 'n-resize';
		} else if (
			x >= S.x + S.width - RESIZE_EDGE && x <= S.x + S.width &&
			y >= S.y && y <= S.y + S.height
		) {
			c = 'e-resize';
		} else if (
			x >= S.x && x <= S.x + S.width &&
			y >= S.y + S.height - RESIZE_EDGE && y <= S.y + S.height
		) {
			c = 's-resize';
		} else if (
			x >= S.x && x <= S.x + RESIZE_EDGE &&
			y >= S.y && y <= S.y + S.height
		) {
			c = 'w-resize';
		} else {
			c = '';
		}

		if (S.cursor !== c) {
			S.cursor = c;
			document.documentElement.setAttribute('it-mini-player-cursor', S.cursor);
		}
	}

	function onResizeStart() {
		if (S.cursor !== '') {
		window.removeEventListener('mousemove', onCursorUpdate);
			window.addEventListener('mouseup', onResizeEnd);
			window.addEventListener('mousemove', onResizeMove);
			return true;
		}
	}

	function onResizeMove(event) {
		var p = P();
		if (!p) return;
		if (S.cursor === 'n-resize') {
			p.style.transform = 'translate(' + S.x + 'px, ' + event.clientY + 'px)';
			setSize(S.width, S.y + S.height - event.clientY);
		} else if (S.cursor === 'e-resize') {
			setSize(event.clientX - S.x, S.height);
		} else if (S.cursor === 's-resize') {
			setSize(S.width, event.clientY - S.y);
		} else if (S.cursor === 'w-resize') {
			p.style.transform = 'translate(' + event.clientX + 'px, ' + S.y + 'px)';
			setSize(S.x + S.width - event.clientX, S.height);
		} else if (S.cursor === 'ne-resize') {
			p.style.transform = 'translate(' + S.x + 'px, ' + event.clientY + 'px)';
			setSize(event.clientX - S.x, S.y + S.height - event.clientY, true);
		} else if (S.cursor === 'se-resize') {
			setSize(event.clientX - S.x, event.clientY - S.y, true);
		} else if (S.cursor === 'sw-resize') {
			p.style.transform = 'translate(' + event.clientX + 'px, ' + S.y + 'px)';
			setSize(S.x + S.width - event.clientX, event.clientY - S.y, true);
		} else if (S.cursor === 'nw-resize') {
			p.style.transform = 'translate(' + event.clientX + 'px, ' + event.clientY + 'px)';
			setSize(S.x + S.width - event.clientX, S.y + S.height - event.clientY, true);
		}
	}

	function onResizeEnd() {
		var p = P();
		if (p) {
			var bcr = p.getBoundingClientRect();
			S.x = bcr.left;
			S.y = bcr.top;
			S.width = bcr.width;
			S.height = bcr.height;
		}

		window.dispatchEvent(new Event('resize'));

		saveStored({ width: S.width, height: S.height });

		window.addEventListener('mousemove', onCursorUpdate);
		window.removeEventListener('mouseup', onResizeEnd);
		window.removeEventListener('mousemove', onResizeMove);
	}

	function onEnded() {
		if (CFG.exitOnEnded !== true) return;
		S.suppress = true;
		if (S.mode === true) exit();
	}

	function onPlay() {
		S.suppress = false;
	}

	function watchVideoEl(v) {
		if (!v || v.dataset.ympWatched === '1') return;
		v.dataset.ympWatched = '1';
		v.addEventListener('ended', onEnded);
		v.addEventListener('play', onPlay);
	}

	function isWatch() {
		return location.pathname === '/watch';
	}

	// Settings menu (GM menu commands, zh-TW) + Alt+N master toggle.

	function menuRegister() {
		if (typeof GM_registerMenuCommand !== 'function') return;
		// Without GM_unregisterMenuCommand a re-register would pile up
		// duplicates; settle for stale labels on such managers instead.
		if (menuIds.length > 0 && typeof GM_unregisterMenuCommand !== 'function') return;
		while (menuIds.length) {
			try { GM_unregisterMenuCommand(menuIds.pop()); } catch (e) { /* stale id */ }
		}
		menuIds.push(GM_registerMenuCommand(
			'觸發捲動距離:' + CFG.scrollTrigger + 'px', menuTrigger));
		menuIds.push(GM_registerMenuCommand(
			'影片結束自動退出:' + (CFG.exitOnEnded === true ? '開' : '關'), menuExitOnEnded));
		menuIds.push(GM_registerMenuCommand(
			'角落吸附:' + (CFG.cornerSnap === true ? '開' : '關'), menuCornerSnap));
		menuIds.push(GM_registerMenuCommand('重設位置與大小', menuReset));
	}

	function menuTrigger() {
		var raw = null, m, n;
		try {
			raw = window.prompt('觸發捲動距離(px,' + TRIGGER_MIN + '–' + TRIGGER_MAX + '):', CFG.scrollTrigger);
		} catch (e) {
			return; // sandbox without prompt(): keep current value
		}
		if (raw === null) return;
		m = /^\s*(\d+)\s*$/.exec(String(raw));
		if (!m) return;
		n = parseInt(m[1], 10);
		if (n < TRIGGER_MIN || n > TRIGGER_MAX) return;
		CFG.scrollTrigger = n;
		GM_setValue('scrollTrigger', n);
		menuRegister();
		onScroll();
	}

	function menuExitOnEnded() {
		CFG.exitOnEnded = CFG.exitOnEnded !== true;
		GM_setValue('exitOnEnded', CFG.exitOnEnded);
		// A suppress raised by the (now disabled) ended-handling lost its basis.
		if (CFG.exitOnEnded === false) S.suppress = false;
		menuRegister();
		onScroll();
	}

	function menuCornerSnap() {
		CFG.cornerSnap = CFG.cornerSnap !== true;
		GM_setValue('cornerSnap', CFG.cornerSnap);
		menuRegister();
	}

	function menuReset() {
		S.width = DEFAULT_WIDTH;
		S.height = DEFAULT_HEIGHT;
		if (S.mode === true && isWatch()) {
			var p = P();
			if (p) {
				setSize(S.width, S.height, true, true);
				placeAtSpawn(p);
				window.dispatchEvent(new Event('resize'));
			}
		}
		saveStored({ width: S.width, height: S.height });
	}

	function onKeyDown(event) {
		if (event.code !== 'KeyN' || event.altKey !== true
			|| event.ctrlKey === true || event.metaKey === true || event.shiftKey === true) return;
		var t = event.target;
		if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
			|| t.isContentEditable === true)) return;
		event.preventDefault();

		CFG.enabled = CFG.enabled !== true;
		GM_setValue('enabled', CFG.enabled);

		if (CFG.enabled === false) {
			if (S.mode === true) exit();
		} else {
			onScroll();
		}
		showToast(CFG.enabled === true ? '迷你播放器:已啟用' : '迷你播放器:已停用');
	}

	function showToast(text) {
		var old = document.getElementById('ymp-toast');
		if (old && old.parentNode) old.parentNode.removeChild(old);
		var el = document.createElement('div');
		el.id = 'ymp-toast';
		el.textContent = text;
		el.style.cssText = 'position:fixed;z-index:2147483647;bottom:48px;left:50%;'
			+ 'transform:translateX(-50%);padding:10px 16px;border-radius:8px;'
			+ 'background:rgba(20,20,20,.92);color:#fff;'
			+ 'font:500 14px/1 Roboto,Arial,sans-serif;pointer-events:none;';
		(document.body || document.documentElement).appendChild(el);
		setTimeout(function () {
			if (el.parentNode) el.parentNode.removeChild(el);
		}, 1000);
	}

	function attach() {
		if (!isWatch()) {
			// SPA virtual navigation away from /watch: tear down mini mode.
			if (S.mode === true) exit();
			else document.documentElement.removeAttribute('it-mini-player');
			player = null;
			return;
		}
		var p = P();
		if (!p) return;
		if (booted && p.dataset.ympAttached === '1') {
			watchVideoEl(V());
			return;
		}
		// Fresh player node (first run or SPA swap): reset mode, reload geometry.
		if (S.mode === true) {
			S.mode = false;
			p.classList.remove('it-mini-player');
			p.style.transform = 'translate(0px, 0px)';
			p.style.width = '';
			p.style.height = '';
			document.documentElement.removeAttribute('it-mini-player');
		}
		S.suppress = false;
		loadStored();
		p.dataset.ympAttached = '1';
		watchVideoEl(V());
		booted = true;
		onScroll();
	}

	function injectCSS() {
		if (document.getElementById('ymp-style')) return;
		var style = document.createElement('style');
		style.id = 'ymp-style';
		style.textContent = [
			"html[it-mini-player='true'] #player-container,",
			"html[it-mini-player='true'] #full-bleed-container {",
			'	z-index: 9998 !important;',
			'}',
			'.it-mini-player {',
			'	position: fixed !important;',
			'	z-index: 9999 !important;',
			'	top: 0 !important;',
			'	left: 0 !important;',
			'	max-width: 100vw !important;',
			'	max-height: 100vh !important;',
			'	background: #000 !important;',
			'	box-shadow: rgba(0, 0, 0, .4) 0 2px 8px !important;',
			'	will-change: transform, width, height !important;',
			'}',
			'.it-mini-player .html5-video-container {',
			'	height: 100% !important;',
			'}',
			'.it-mini-player .ytp-miniplayer-button,',
			'.it-mini-player .ytp-size-button {',
			'	display: none !important;',
			'}',
			'.it-mini-player video {',
			'	top: 0 !important;',
			'	left: 0 !important;',
			'	width: 100% !important;',
			'	height: 100% !important;',
			'}',
	/* Keep the progress bar + chrome controls anchored to the mini player
	   after setSize() resizes it. enter()/menuReset() dispatch a resize
	   event so YouTube also re-measures its inline chrome metrics. Do NOT
	   pin `bottom` on these: YouTube's own rules use the
	   --yt-delhi-bottom-controls-height CSS var for that, which their
	   resize handler recomputes; a fixed value (previously 40px) pinned
	   the bar into the controls once Delhi shipped. */
		'.it-mini-player .ytp-progress-bar-container,',
		'.it-mini-player .ytp-chrome-controls {',
		'	position: absolute !important;',
		'	left: 0 !important;',
		'	right: 0 !important;',
		'	width: 100% !important;',
		'}',
			"html[it-mini-player-cursor='n-resize']::after,",
			"html[it-mini-player-cursor='e-resize']::after,",
			"html[it-mini-player-cursor='s-resize']::after,",
			"html[it-mini-player-cursor='w-resize']::after,",
			"html[it-mini-player-cursor='ne-resize']::after,",
			"html[it-mini-player-cursor='se-resize']::after,",
			"html[it-mini-player-cursor='sw-resize']::after,",
			"html[it-mini-player-cursor='nw-resize']::after {",
			'	position: fixed;',
			'	z-index: 2147483650;',
			'	top: 0;',
			'	left: 0;',
			'	width: 100vw;',
			'	height: 100vh;',
			"	content: '';",
			'}',
			"html[it-mini-player-cursor='n-resize']::after { cursor: n-resize; }",
			"html[it-mini-player-cursor='e-resize']::after { cursor: e-resize; }",
			"html[it-mini-player-cursor='s-resize']::after { cursor: s-resize; }",
			"html[it-mini-player-cursor='w-resize']::after { cursor: w-resize; }",
			"html[it-mini-player-cursor='ne-resize']::after { cursor: ne-resize; }",
			"html[it-mini-player-cursor='se-resize']::after { cursor: se-resize; }",
			"html[it-mini-player-cursor='sw-resize']::after { cursor: sw-resize; }",
			"html[it-mini-player-cursor='nw-resize']::after { cursor: nw-resize; }"
		].join('\n');
		(document.head || document.documentElement).appendChild(style);
	}

	injectCSS();
	attach();
	menuRegister();
	window.addEventListener('keydown', onKeyDown);

	window.removeEventListener('scroll', onScroll);
	window.addEventListener('scroll', onScroll, { passive: true });
	document.addEventListener('yt-navigate-finish', function () {
		player = null;
		attach();
	});

	if (typeof MutationObserver === 'function' && document.documentElement) {
		new MutationObserver(function () {
			if (!isWatch() || !P()) return;
			attach();
		}).observe(document.documentElement, { childList: true, subtree: true });
	}
})();
