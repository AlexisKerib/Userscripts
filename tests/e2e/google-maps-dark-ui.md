# Google Maps Dark UI

Target: `google-maps-dark-ui.user.js`. Follow the [shared protocol](../../docs/live-verification.md). Compare A (all off) with C (UI only), then repeat affected checks in D (both on).

| Check | Action | Expected |
|---|---|---|
| R-UI-01 | Search and open results, place details, hours, reviews and dialogs | Readable, consistent dark UI; native site controls work |
| R-UI-02 | Open a route, layers, menus and tooltips; use keyboard and pointer | Distinguishable focus, hover, selection, disabled and semantic states |
| R-UI-03 | Open photos, satellite and Street View | Imagery and map viewport retain baseline appearance |
| R-UI-04 | Navigate between panels repeatedly without reload, then back/forward | New panels inherit the theme without duplicate styles or persistent white patches |
| R-UI-05 | Inspect style injection if possible; disable and reload | Scoped styles, no root/map color pollution, native UI restored |
| UI-02c | Measure contrast of the designated controls from the original run | Complete evidence for those controls; normal text 4.5:1, large text and required non-text controls 3:1, subject to WCAG exceptions |
| UI-05b | Compare the designated special styles in A and C | Evidence of the intended isolation or semantic color mapping for each original target |

The original UI-02c and UI-05b target lists are not available here. Recover the prior case details before claiming their completion; do not replace them with arbitrary controls or screenshots. Check narrow/wide viewport and forced colors when supported; record limitations.
