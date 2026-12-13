# 0006 — Evidence-gated YouTube Finder matching and handoff

Status: Accepted

## Context

Mirrored videos can have different titles or publish dates. Different episodes can share a title and uploader. The decision model and danmaku player can be unavailable, and a YouTube navigation can change the target while a search is running.

## Decision

Keep [Finder](../../youtube-bili-finder.user.js) independently useful for finding and comparing candidates. Merge discovery leads before fetching canonical Bilibili metadata. Give each source a limited chance to supply candidates so a full result page cannot crowd out a promising lead. Compare covers before narrowing text checks. Signed archive lookups use the digest required by Bilibili in the self-contained script.

Default to manual confirmation. A decision model can rank candidates, but automatic import also requires strong local evidence or an explicit single-video mirror, and must not silently replace a conflicting binding. Send only selected public video fields and locally computed comparison scores to the model. The built-in client identifier is for loopback Magpie; a remote HTTPS endpoint requires explicit approval.

Keep playback in the separate danmaku player. Use the exposed loader on 1.6.2 and the URL search input on 2.1.0, where the loader is private. Finder persists the player's binding after the handoff is accepted and only for the current YouTube video. This keeps confirmed matches across reloads even when the player's automatic binding is off.

## Consequences

Missing evidence or an unavailable player does not make a candidate a confirmed match. Compare the candidates or retry the handoff instead of creating a new binding on failure. The upstream search, model, and player contracts can change without a Finder release; verify affected paths in the [live E2E cases](../../tests/e2e/youtube-bili-finder.md).
