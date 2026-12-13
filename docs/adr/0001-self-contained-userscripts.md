# 0001 — Independent, self-contained userscripts

Status: Accepted

## Context

This repository distributes independently installable scripts for different sites. Multiple scripts may target the same site.

## Decision

Keep each script at the repository root as one installable `.user.js` with its own metadata and version. Follow the UNIX philosophy: one responsibility, independently useful, composable without implicit runtime dependencies. Share conventions and quality infrastructure, not a mandatory runtime, build system or package graph.

## Consequences

Existing installation paths remain stable. Changes and releases can be scoped to individual scripts. Test same-site composition when relevant; do not introduce a shared library or bundler merely to reduce repetition.
