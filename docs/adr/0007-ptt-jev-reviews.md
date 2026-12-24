# 0007 — Keep PTT reading scores separate from manual lists

## Context

The user list spans web articles and the canvas terminal. A reader can judge a full thread on the web but the terminal bridge supplies only a screen of rows. Counting overlapping screens as articles would inflate evidence.

## Decision

Use explicit, user-confirmed evaluation through the same Magpie discovery and System One interface as YouTube Finder. Keep endpoint credentials and approval in this script's own storage. Send bounded context and grouped statements without attaching author or IP metadata. Treat ambiguous context as an abstention.

Keep manual tiers authoritative. Apply temporary filters to evaluated rows and retain only bounded article and score pairs per normalized ID for web history. Let the reader copy repeat candidates for manual review.

## Consequences

Re-evaluation replaces one article sample. The terminal can use prior history without adding partial samples. A new tab requires a fresh evaluation to filter by model score. Local history reveals which threads were evaluated and can be cleared separately from lists and credentials.
