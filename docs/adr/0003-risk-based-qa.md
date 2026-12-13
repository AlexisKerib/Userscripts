# 0003 — Risk-based QA and live acceptance

Status: Accepted

## Context

Third-party DOM, CSS, initialization timing and private APIs can change without notice. Simulations can pass even if actual browser injection or rendering fails.

## Decision

Keep syntax checks and dependency-free Node.js regression tests. Add targeted live E2E contracts for high-risk or user-visible behavior. Verify independent and combined operation when scripts share a site. Use the actual browser and script manager; make acceptance independent of implementation and tie evidence to the tested candidate. See [live verification](../live-verification.md).

## Consequences

Do not require a test framework, build step, multiple agents or exhaustive browser matrix for every small script. Preserve test cases in Git and run results in PRs/issues. CI is not live acceptance. Start with Google Maps Dark Map and Dark UI as golden-sample candidates; promote only when required live evidence is complete.
