# 0002 — Code as specification

Status: Accepted

## Context

Duplicated implementation descriptions drift as upstream sites change. Explanatory source comments can also become stale.

## Decision

Treat readable source as the implementation specification; use independent test assertions for expected outcomes and ADRs for non-obvious architectural choices. Prohibit explanatory source comments in new and changed code; retain required metadata, executable directives and legally required notices. Capture user needs and defects in issues and acceptance evidence in PRs.

## Consequences

Do not create a parallel SPEC for each script. Tests must not blindly ratify current behavior. Do not edit an unrelated legacy script or a verified release solely for formatting/comment removal. Move enduring rationale into an ADR when touching relevant code.
