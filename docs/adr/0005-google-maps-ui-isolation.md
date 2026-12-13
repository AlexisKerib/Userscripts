# 0005 — Google Maps UI isolation

Status: Accepted

## Context

Darkening the whole page can recolor the map, photos and other imagery. Dynamic Maps panels and hashed theme variables can change independently of the road renderer.

## Decision

Keep [Dark UI](../../google-maps-dark-ui.user.js) independent of Dark Map. Translate recognized color roles into a local UI palette outside the map viewport and its ancestor chain, rather than invert pixels or set root-wide theme variables. Require recognized surface and ink colors before applying the palette. Observe stylesheet changes instead of scanning the page on map movements; respect forced colors. Use narrow rules for known literal UI colors only.

## Consequences

Unknown palettes should leave the native UI unchanged; partial upstream changes may still cause coverage gaps. Validate the actual DOM and rendered contrast, transparent headers, semantic colors and photographic content. Test independent and composed behavior without a shared runtime.
