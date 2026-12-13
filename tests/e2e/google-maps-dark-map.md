# Google Maps Dark Map

Target: `google-maps-dark-map.user.js`. Follow the [shared protocol](../../docs/live-verification.md). Compare A (all off) and B (Map only); use D (both on) when specified.

| Check | Action | Expected |
|---|---|---|
| R-MAP-01 | Open roadmap; pan and zoom at several scales | Native dark road rendering, legible roads, labels, parks and water; original UI |
| R-MAP-02 | Reload, jump to an uncached area, pan and zoom | Dark transitional/loading background; no light preview in observed frames |
| R-MAP-03 | Switch satellite, terrain and Street View; return to roadmap | Original non-road imagery and controls; native dark roadmap restored |
| R-MAP-07 | On roadmap, enable the public transport layer, reload with it enabled, then turn it off | Map stays natively dark with the transit layer on or off; stations and routes remain visible; UI is unchanged in B |
| R-MAP-04 | Search, select a place, plan a route | Native site functions remain usable |
| R-MAP-05 | Inspect available runtime and console evidence | Native road style distinguished from CSS inversion; record background-hook failures separately |
| R-MAP-06 | Disable script and reload | Original site behavior restored |
| MAP-02d | In D, capture one continuous recording from throttled reload until the map is usable | No original white flash throughout that recording; sampling alone is insufficient |

Do not equate a successful dark road style with a successful native loading background. Record the upstream build if observable; simulation of private API shapes belongs in the automated regression tests.
