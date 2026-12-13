// ==UserScript==
// @name         PTT Web YouTube Preview
// @namespace    Violentmonkey Scripts
// @version      1.2.0
// @description  在 PTT 網頁版文章中自動嵌入 YouTube 影片預覽
// @author       AlexisKerib
// @match        https://www.ptt.cc/bbs/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=ptt.cc
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // ─── Configuration ───────────────────────────────────────────────
    const CONFIG = {
        maxWidth: 640,           // Max embed width in pixels
        aspectRatio: 16 / 9,     // Video aspect ratio
        autoplayOnClick: true,   // Autoplay when user clicks the thumbnail
        showTitle: true,         // Fetch and show video title via oEmbed
        lazyLoad: true,          // Use thumbnail-first approach (saves bandwidth)
        thumbnailQuality: 'hqdefault', // sddefault, hqdefault, maxresdefault
    };

    // ─── Styles ──────────────────────────────────────────────────────
    const STYLES = `
        .yt-preview-container {
            position: relative;
            display: block;
            max-width: ${CONFIG.maxWidth}px;
            margin: 10px 0;
            border-radius: 12px;
            overflow: hidden;
            background: #0f0f0f;
            box-shadow: 0 4px 24px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(255, 255, 255, 0.06);
            transition: box-shadow 0.3s ease, transform 0.2s ease;
            font-family: 'Segoe UI', 'Noto Sans TC', Arial, sans-serif;
        }

        .yt-preview-container:hover {
            box-shadow: 0 8px 32px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.1);
            transform: translateY(-2px);
        }

        .yt-preview-thumbnail-wrapper {
            position: relative;
            width: 100%;
            padding-bottom: ${(1 / CONFIG.aspectRatio) * 100}%;
            cursor: pointer;
            overflow: hidden;
            background: #000;
        }

        .yt-preview-thumbnail-wrapper img {
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            object-fit: cover;
            transition: transform 0.4s ease, filter 0.3s ease;
        }

        .yt-preview-thumbnail-wrapper:hover img {
            transform: scale(1.05);
            filter: brightness(0.75);
        }

        /* Play button overlay */
        .yt-preview-play-btn {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%) scale(1);
            width: 72px;
            height: 72px;
            pointer-events: none;
            transition: transform 0.25s ease, opacity 0.25s ease;
            filter: drop-shadow(0 4px 12px rgba(0, 0, 0, 0.5));
            z-index: 2;
        }

        .yt-preview-thumbnail-wrapper:hover .yt-preview-play-btn {
            transform: translate(-50%, -50%) scale(1.12);
            opacity: 0.95;
        }

        /* Duration badge */
        .yt-preview-duration {
            position: absolute;
            bottom: 8px;
            right: 8px;
            background: rgba(0, 0, 0, 0.8);
            color: #fff;
            font-size: 12px;
            font-weight: 600;
            padding: 2px 6px;
            border-radius: 4px;
            letter-spacing: 0.5px;
            z-index: 2;
        }

        /* Video title bar */
        .yt-preview-title-bar {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 10px 14px;
            background: linear-gradient(135deg, #1a1a1a 0%, #0f0f0f 100%);
            border-top: 1px solid rgba(255, 255, 255, 0.06);
        }

        .yt-preview-yt-icon {
            flex-shrink: 0;
            width: 28px;
            height: 20px;
        }

        .yt-preview-title-text {
            color: #e8e8e8;
            font-size: 13px;
            font-weight: 500;
            line-height: 1.4;
            overflow: hidden;
            text-overflow: ellipsis;
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            text-decoration: none;
        }

        .yt-preview-title-text:hover {
            color: #ff4444;
        }

        .yt-preview-title-text.loading {
            color: #666;
            font-style: italic;
        }

        /* Iframe embed */
        .yt-preview-iframe-wrapper {
            position: relative;
            width: 100%;
            padding-bottom: ${(1 / CONFIG.aspectRatio) * 100}%;
            background: #000;
        }

        .yt-preview-iframe-wrapper iframe {
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            border: none;
        }

        /* Collapse button */
        .yt-preview-collapse-btn {
            position: absolute;
            top: 8px;
            right: 8px;
            z-index: 10;
            background: rgba(0, 0, 0, 0.7);
            color: #fff;
            border: 1px solid rgba(255, 255, 255, 0.15);
            border-radius: 50%;
            width: 30px;
            height: 30px;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            font-size: 14px;
            transition: background 0.2s, transform 0.2s;
            backdrop-filter: blur(4px);
        }

        .yt-preview-collapse-btn:hover {
            background: rgba(255, 0, 0, 0.7);
            transform: scale(1.1);
        }

        /* Fade-in animation */
        .yt-preview-container {
            animation: ytPreviewFadeIn 0.4s ease-out;
        }

        @keyframes ytPreviewFadeIn {
            from {
                opacity: 0;
                transform: translateY(12px);
            }
            to {
                opacity: 1;
                transform: translateY(0);
            }
        }

        /* Skeleton loading */
        .yt-preview-skeleton {
            background: linear-gradient(90deg, #1a1a1a 25%, #2a2a2a 50%, #1a1a1a 75%);
            background-size: 200% 100%;
            animation: ytSkeletonShimmer 1.5s infinite;
        }

        @keyframes ytSkeletonShimmer {
            0% { background-position: 200% 0; }
            100% { background-position: -200% 0; }
        }
    `;

    // ─── SVG Assets ──────────────────────────────────────────────────
    const YT_PLAY_BUTTON_SVG = `
        <svg viewBox="0 0 68 48" class="yt-preview-play-btn">
            <path d="M66.52 7.74c-.78-2.93-2.49-5.41-5.42-6.19C55.79.13 34 0 34 0S12.21.13 6.9 1.55c-2.93.78-4.63 3.26-5.42 6.19C.06 13.05 0 24 0 24s.06 10.95 1.48 16.26c.78 2.93 2.49 5.41 5.42 6.19C12.21 47.87 34 48 34 48s21.79-.13 27.1-1.55c2.93-.78 4.64-3.26 5.42-6.19C67.94 34.95 68 24 68 24s-.06-10.95-1.48-16.26z" fill="#f00"/>
            <path d="M 45,24 27,14 27,34" fill="#fff"/>
        </svg>`;

    const YT_ICON_SVG = `
        <svg viewBox="0 0 90 20" class="yt-preview-yt-icon" fill="none">
            <rect width="28" height="20" rx="4" fill="#FF0000"/>
            <path d="M 18.5,10 11,5.5 11,14.5 Z" fill="white"/>
            <text x="33" y="15" font-family="Arial, sans-serif" font-size="13" font-weight="bold" fill="#e8e8e8">YouTube</text>
        </svg>`;

    // ─── Utility Functions ───────────────────────────────────────────

    /**
     * Extract YouTube video ID from a URL string.
     * Supports: youtube.com/watch?v=, youtu.be/, youtube.com/embed/,
     *           youtube.com/shorts/, youtube.com/live/
     * @param {string} url
     * @returns {{ id: string, timestamp: string|null } | null}
     */
    function extractYouTubeInfo(url) {
        try {
            const urlObj = new URL(url);
            const hostname = urlObj.hostname.replace('www.', '').replace('m.', '');
            let videoId = null;
            let timestamp = null;

            if (hostname === 'youtube.com' || hostname === 'youtube-nocookie.com') {
                if (urlObj.pathname === '/watch') {
                    videoId = urlObj.searchParams.get('v');
                } else if (urlObj.pathname.startsWith('/embed/')) {
                    videoId = urlObj.pathname.split('/embed/')[1]?.split(/[?/]/)[0];
                } else if (urlObj.pathname.startsWith('/shorts/')) {
                    videoId = urlObj.pathname.split('/shorts/')[1]?.split(/[?/]/)[0];
                } else if (urlObj.pathname.startsWith('/live/')) {
                    videoId = urlObj.pathname.split('/live/')[1]?.split(/[?/]/)[0];
                }
                timestamp = urlObj.searchParams.get('t');
            } else if (hostname === 'youtu.be') {
                videoId = urlObj.pathname.slice(1).split(/[?/]/)[0];
                timestamp = urlObj.searchParams.get('t');
            }

            // Validate video ID format (11 characters, alphanumeric + - and _)
            if (videoId && /^[\w-]{11}$/.test(videoId)) {
                return { id: videoId, timestamp };
            }
        } catch (e) {
            // Invalid URL
        }
        return null;
    }

    /**
     * Get YouTube thumbnail URL for a given video ID.
     * @param {string} videoId
     * @param {string} quality
     * @returns {string}
     */
    function getThumbnailUrl(videoId, quality = CONFIG.thumbnailQuality) {
        return `https://img.youtube.com/vi/${videoId}/${quality}.jpg`;
    }

    /**
     * Fetch video title using YouTube's oEmbed API (no API key needed).
     * @param {string} videoId
     * @returns {Promise<string>}
     */
    async function fetchVideoTitle(videoId) {
        try {
            const resp = await fetch(
                `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`
            );
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();
            return data.title || '';
        } catch (e) {
            console.warn(`[PTT YT Preview] Failed to fetch title for ${videoId}:`, e);
            return '';
        }
    }

    /**
     * Build the embed iframe URL.
     * @param {string} videoId
     * @param {string|null} timestamp
     * @returns {string}
     */
    function buildEmbedUrl(videoId, timestamp) {
        // youtube-nocookie.com: YouTube's privacy-enhanced embed host. Brave
        // Shields blocks www.youtube.com/embed iframes as third-party trackers
        // (player area shows "Brave 已封鎖這個網頁"); the nocookie host is not
        // on those tracker lists and serves the same player.
        let url = `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`;
        if (timestamp) {
            // Normalize timestamp: "1m30s" → seconds, or just pass as-is if numeric
            const seconds = parseTimestamp(timestamp);
            if (seconds > 0) {
                url += `&start=${seconds}`;
            }
        }
        return url;
    }

    /**
     * Parse YouTube timestamp formats to seconds.
     * Supports: "90", "1m30s", "1h2m30s", "90s"
     * @param {string} t
     * @returns {number}
     */
    function parseTimestamp(t) {
        if (!t) return 0;
        // Pure numeric
        if (/^\d+$/.test(t)) return parseInt(t, 10);
        let total = 0;
        const hours = t.match(/(\d+)h/);
        const mins = t.match(/(\d+)m/);
        const secs = t.match(/(\d+)s/);
        if (hours) total += parseInt(hours[1], 10) * 3600;
        if (mins) total += parseInt(mins[1], 10) * 60;
        if (secs) total += parseInt(secs[1], 10);
        return total;
    }

    // ─── UI Builder ──────────────────────────────────────────────────

    /**
     * Create the YouTube preview element for a given video.
     * @param {string} videoId
     * @param {string|null} timestamp
     * @param {string} originalUrl
     * @returns {HTMLElement}
     */
    function createPreviewElement(videoId, timestamp, originalUrl) {
        const container = document.createElement('div');
        container.className = 'yt-preview-container';
        container.dataset.videoId = videoId;

        if (CONFIG.lazyLoad) {
            // ── Thumbnail mode ──
            const thumbWrapper = document.createElement('div');
            thumbWrapper.className = 'yt-preview-thumbnail-wrapper';

            const img = document.createElement('img');
            img.src = getThumbnailUrl(videoId);
            img.alt = 'YouTube Video Thumbnail';
            img.loading = 'lazy';
            // Fallback to lower quality if hq not available
            img.onerror = () => {
                if (img.src.includes('maxresdefault')) {
                    img.src = getThumbnailUrl(videoId, 'hqdefault');
                } else if (img.src.includes('hqdefault')) {
                    img.src = getThumbnailUrl(videoId, 'sddefault');
                }
            };

            thumbWrapper.innerHTML += YT_PLAY_BUTTON_SVG;
            thumbWrapper.prepend(img);

            thumbWrapper.addEventListener('click', () => {
                if (container.closest('.pttl-media-black')) return;
                // Replace thumbnail with iframe
                const iframeWrapper = document.createElement('div');
                iframeWrapper.className = 'yt-preview-iframe-wrapper';

                const iframe = document.createElement('iframe');
                iframe.src = buildEmbedUrl(videoId, timestamp);
                iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
                iframe.allowFullscreen = true;

                // Collapse button
                const collapseBtn = document.createElement('button');
                collapseBtn.className = 'yt-preview-collapse-btn';
                collapseBtn.innerHTML = '✕';
                collapseBtn.title = '收起影片';
                const collapse = () => {
                    iframeWrapper.replaceWith(thumbWrapper);
                    container.removeEventListener('pttl:media-blocked', collapse);
                };
                container.addEventListener('pttl:media-blocked', collapse);
                collapseBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    collapse();
                });

                iframeWrapper.appendChild(iframe);
                iframeWrapper.appendChild(collapseBtn);
                thumbWrapper.replaceWith(iframeWrapper);
            });

            container.appendChild(thumbWrapper);
        } else {
            // ── Direct iframe mode ──
            const iframeWrapper = document.createElement('div');
            iframeWrapper.className = 'yt-preview-iframe-wrapper';

            const iframe = document.createElement('iframe');
            iframe.src = buildEmbedUrl(videoId, timestamp).replace('autoplay=1', 'autoplay=0');
            iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
            iframe.allowFullscreen = true;

            iframeWrapper.appendChild(iframe);
            container.appendChild(iframeWrapper);
        }

        // ── Title bar ──
        if (CONFIG.showTitle) {
            const titleBar = document.createElement('div');
            titleBar.className = 'yt-preview-title-bar';

            titleBar.innerHTML = YT_ICON_SVG;

            const titleText = document.createElement('a');
            titleText.className = 'yt-preview-title-text loading';
            titleText.href = originalUrl;
            titleText.target = '_blank';
            titleText.rel = 'noopener noreferrer';
            titleText.textContent = '載入標題中…';

            titleBar.appendChild(titleText);
            container.appendChild(titleBar);

            // Fetch title asynchronously
            fetchVideoTitle(videoId).then((title) => {
                titleText.classList.remove('loading');
                if (title) {
                    titleText.textContent = title;
                    titleText.title = title;
                } else {
                    titleText.textContent = `YouTube 影片 (${videoId})`;
                }
            });
        }

        return container;
    }

    // ─── Main Logic ──────────────────────────────────────────────────

    function injectStyles() {
        const styleEl = document.createElement('style');
        styleEl.textContent = STYLES;
        document.head.appendChild(styleEl);
    }

    function processLinks() {
        // Target the main article content area
        const mainContent = document.getElementById('main-content');
        if (!mainContent) return;

        const previews = new Map();

        function processLink(link) {
            if (!mainContent.contains(link) || link.closest('.yt-preview-container')) return;
            const href = link.href;
            const ytInfo = extractYouTubeInfo(href);

            if (!ytInfo) return;

            // Create a unique key combining video ID and timestamp to handle
            // the same video linked with different timestamps
            const uniqueKey = ytInfo.id + (ytInfo.timestamp || '');

            // Skip duplicate embeds (same video+timestamp)
            if (mainContent.contains(previews.get(uniqueKey) ?? null)) return;

            // Don't process if already has a preview
            const insertPoint = link.closest('.push-content') ?? link;
            const existing = insertPoint.nextElementSibling;
            if (existing?.classList.contains('yt-preview-container') &&
                existing.querySelector('.yt-preview-title-text')?.href === href) {
                previews.set(uniqueKey, existing);
                return;
            }

            // Create and insert the preview after the link
            const preview = createPreviewElement(ytInfo.id, ytInfo.timestamp, href);

            previews.set(uniqueKey, preview);
            insertPoint.after(preview);
        }

        mainContent.querySelectorAll('a[href]').forEach(processLink);
        new MutationObserver((records) => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (!(node instanceof Element) || node.closest('.yt-preview-container')) continue;
                    if (node.matches('a[href]')) processLink(node);
                    else node.querySelectorAll('a[href]').forEach(processLink);
                }
            }
        }).observe(mainContent, { childList: true, subtree: true });
    }

    // ─── Initialize ──────────────────────────────────────────────────
    function init() {
        // Only run on article pages (not index/list pages)
        // Article URLs contain M.xxxxx pattern
        if (!/\/M\.\d+\.A\.\w+\.html$/.test(window.location.pathname)) {
            return;
        }

        injectStyles();

        // Wait for DOM to be fully ready
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', processLinks);
        } else {
            processLinks();
        }
    }

    init();
})();
