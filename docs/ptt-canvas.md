# PTT Canvas

## Startup and compatibility

- On `term.ptt.cc`, use the Canvas render engine with `ptt-lib-canvas.user.js`. The bridge hooks paints at `document-start` before the app caches its 2D context methods. The `www.ptt.cc` article path in `ptt-userlist` reads the DOM independently.
- Bind features when `pttc.active()` is true. While the bridge determines canvas geometry, retry once on the first `pttc:screen` event.
- Bump `pttc.api` when the public interface changes. This version is independent of `@version`. Each feature declares `PTTC_API_MIN`. If the bridge API is too old, skip binding and show a Traditional Chinese toast asking the user to update `ptt-lib-canvas`.

## Shared helpers

- Parse terminal rows with `pttc.parseComment` and `pttc.parseHeaderAuthor` so features handle padding consistently.
- Position overlays in CSS pixels from `pttc.viewport()`. Map pointer coordinates with `pttc.cellFromClientPoint`. Use `pttc.onLayout` for display changes and `pttc.onScreen` for text changes.
- Mount row decorations inside `#TermWindow` so native media previews can paint above them.
- Register quick-add and author-search actions with `pttc.registerContextMenu` so the bridge restores them when React replaces the native menu.

## Image previews

- Use hover previews on the canvas. Listen on `#mainContainer a[href]` because the app's invisible link anchors intercept pointer events over link cells.
- When upstream preview priority is enabled, defer to the app for hosts it already previews. Treat the app's preferences as read-only.
- Choose the referrer policy by image host. Use `no-referrer` for Imgur. `i.verb.tw` requires a referrer, so use `strict-origin` to send only the terminal origin.
