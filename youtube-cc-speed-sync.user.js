// ==UserScript==
// @name        YouTube CC Speed Sync
// @namespace   Violentmonkey Scripts
// @icon        https://www.youtube.com/s/desktop/e60429bd/img/favicon.ico
// @version     0.1.0
//
// @match       https://www.youtube.com/*
// @match       https://m.youtube.com/*
// @grant       none
// @run-at      document-start
//
// @author      AlexisKerib
// @description 讓 YouTube 字幕跟得上 Video Speed Controller 的加速：依實際播放速率縮短字幕計時器，任何倍速下字幕都與影片同步。
// ==/UserScript==

/*
 * Why
 * ---
 * Video Speed Controller (VSC) writes video.playbackRate directly, so YouTube's
 * player never learns the video sped up — its speed menu still reads "Normal".
 * The subtitle scheduler keeps arming caption refreshes as if the media ran at
 * YouTube's own rate, so at 2x+ the video outruns the captions and whole cues
 * get skipped (upstream igrigorik/videospeed#537). PR #1185 fixed it by
 * shortening the timers that scheduler arms through window.setTimeout: caption
 * refreshes are the ones with non-round delays, so those become delay / rate
 * while every other page timer (ads, buffering, UI) keeps its own schedule.
 * This script is that patch, standalone, driven by the rate VSC sets.
 *
 * Contract with VSC
 * -----------------
 * Nothing here writes playbackRate, so VSC's speed arbiter (which classifies
 * and fights foreign rate writes) has nothing to arbitrate and speeds past
 * YouTube's own 2x ceiling keep working. Routing the rate through YouTube
 * instead (#movie_player.setPlaybackRate) is deliberately not used: the player
 * rounds to its menu values, top 2x, and its ratechange would then fight VSC.
 *
 * @grant none is required: window.setTimeout has to be patched in the page's
 * own context, not in a manager sandbox.
 */

(function () {
  'use strict';

  const BOOST_MAX = 4; // ceiling on how much a caption timer may be shortened
  const ROUND_DIVISOR = 10; // caption timers are the non-round delays
  const POLL_MS = 1000; // captions toggle without a rate event; pick it up fast

  const nativeSetTimeout = window.setTimeout;
  let boost = 1; // divisor currently applied to caption timers

  // The scheduler computes its next delay in real time while assuming 1x, so
  // the exact compensation is delay / actual rate. Capped: PR #1185 used a flat
  // 4x and reported it holding up to 8x, and the cap keeps the timer rate (and
  // therefore the CPU cost at 16x) bounded.
  function scaleDelay(delay) {
    if (boost === 1 || typeof delay !== 'number' || !(delay > 0)) return delay;
    if (delay % ROUND_DIVISOR === 0) return delay;
    return delay / boost;
  }

  window.setTimeout = function (callback, delay, ...rest) {
    return nativeSetTimeout.call(window, callback, scaleDelay(delay), ...rest);
  };

  function playerScope() {
    return document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
  }

  // A definite "off" from the player's own button is the only case that skips
  // the boost. Layouts without that button (mobile web, embeds) must not
  // silently drop the fix, so absent means "assume captions may be on".
  function captionsMaybeOn(scope) {
    const button = scope && scope.querySelector('.ytp-subtitles-button');
    return !button || button.getAttribute('aria-pressed') !== 'false';
  }

  function refresh() {
    const scope = playerScope();
    const video = (scope || document).querySelector('video');
    const rate = video ? video.playbackRate : 1;
    const wanted =
      typeof rate === 'number' && isFinite(rate) && rate > 1 && captionsMaybeOn(scope)
        ? Math.min(rate, BOOST_MAX)
        : 1;
    if (wanted === boost) return;
    boost = wanted;
    console.info(
      boost > 1 ? `[cc-speed-sync] caption timers shortened x${boost}` : '[cc-speed-sync] caption timers back to YouTube schedule'
    );
  }

  // ratechange does not bubble, but it still runs the capture phase, so one
  // listener on document covers every <video> the SPA swaps in. The player
  // scope and the captions button are re-read on a timer: neither toggling CC
  // nor a new video emits an event this script could trust.
  document.addEventListener('ratechange', refresh, true);
  window.addEventListener('yt-navigate-finish', refresh);
  window.addEventListener('yt-page-data-updated', refresh);
  setInterval(refresh, POLL_MS);
})();
