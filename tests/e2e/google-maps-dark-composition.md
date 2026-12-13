# Google Maps Dark — composition

Targets: `google-maps-dark-map.user.js` and `google-maps-dark-ui.user.js`. Follow the [shared protocol](../../docs/live-verification.md).

| Configuration | Map | UI | Expected road / UI |
|---|---|---|---|
| A | OFF | OFF | Original / original |
| B | ON | OFF | Native dark / original |
| C | OFF | ON | Original / dark |
| D | ON | ON | Native dark / dark |

Use the same starting theme, place, zoom, viewport and layer. Confirm installed source and reload in each configuration.

| Check | Action | Expected |
|---|---|---|
| R-COMP-01 | Capture comparable A/B/C/D views | Only the enabled responsibility changes; both scripts independently useful |
| R-COMP-02 | Search Nangang Exhibition Center, open details and photos, plan a route to Taipei Main Station, switch layers and return | Controls, imagery and navigation remain usable; no cross-script pollution |
| R-COMP-03 | Repeat navigation, pan, zoom, reload and restore A | No persistent theme changes after disabling; original behavior returns |
| R-COMP-04 | Verify public supported and excluded URLs, embed/frame behavior | Correct injection scope and no changes to excluded pages |
| URL-03 | Obtain approval for the three extra browser origins from the prior run; follow regional redirects | Record actual destination URL and injection evidence for each approved origin |
| PERF-02 | In each of A/B/C/D collect a long-duration same-document resource time series under a comparable workload | Complete four-series evidence; evaluate sustained CPU/memory or available resource metrics and responsiveness against baseline |

The original three-origin list and exact PERF-02 metrics/duration are not available here. Recover them before claiming those historical cases are complete. Do not navigate to unapproved origins or invent a resource series. Other performance observations are qualitative unless measured.
