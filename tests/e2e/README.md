# Live E2E contracts

Follow [live verification](../../docs/live-verification.md). These files are reusable acceptance checklists, not automated scripts or per-run reports.

| Scope | Contract |
|---|---|
| Google Maps Dark Map | [Native road and loading behavior](google-maps-dark-map.md) |
| Google Maps Dark UI | [UI appearance and isolation](google-maps-dark-ui.md) |
| Google Maps composition | [Independent and combined operation](google-maps-dark-composition.md) |
| YouTube Finder | [Candidate matching and danmaku handoff](youtube-bili-finder.md) |

Use the real website and Violentmonkey in the authorized browser. Record results in the PR/issue against the exact tested commit. Test only affected contracts, including relevant interactions.

The Google Maps checklists below are a new compact regression suite, not a reconstruction of the prior 43-case run. The five known outstanding identifiers from that run are preserved verbatim. The other original case IDs and individual evidence were not available; import the original report when available rather than treating these new checks as its historical results. Both scripts are golden-sample candidates until the required acceptance evidence is complete.
