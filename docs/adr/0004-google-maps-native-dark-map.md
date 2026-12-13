# 0004 — Google Maps native road rendering

Status: Accepted

## Context

A CSS filter changes rendered pixels, not the native road style, and can recolor imagery and controls. An app-wide theme flag also affects UI. Maps has opaque loading stages and a private renderer bridge.

## Decision

Keep [Dark Map](../../google-maps-dark-map.user.js) independent of UI theming. Select native dark road entries without changing APP_OPTIONS. Recognize upstream function shapes before hooking them, preserve native calls and return values, and scope background painting to the dark-road renderer. The initial document and light road preview use narrowly scoped transitional styles; no global inversion or canvas filter.

## Consequences

Private Maps entry points and preview selectors can drift; treat them as compatibility assumptions, not public APIs. The renderer must remain usable if the background hook fails. Distinguish native style selection, transitional paint and loading background in tests. Satellite, terrain and Street View must be checked in the real browser; simulated renderer tests cannot establish visual behavior.
