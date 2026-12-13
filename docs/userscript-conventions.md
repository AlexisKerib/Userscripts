# Userscript conventions

## Source and metadata

- Ship each script as one self-contained `.user.js` without dependencies, `@require`, a build step, or generated output.
- Set `@author AlexisKerib` on every script and `@namespace Violentmonkey Scripts` on scripts written here. See [Credits](../CREDITS.md) for upstream sources and forks.
- Do not add explanatory source comments. Use descriptive names, small functions and clear control flow. Required userscript metadata, executable directives and legally required notices are exceptions.
- Code is the implementation specification. Use tests for independently expected behavior and [ADRs](adr/README.md) for significant decisions, constraints and trade-offs. Do not create parallel implementation specifications.
- Apply the comment rule to new and changed code; do not churn unrelated legacy scripts or change an already verified release only to remove comments.
- Use English for console output and Traditional Chinese for user-facing text.

## Versions

- Use `MAJOR.MINOR.PATCH` for `@version`. Bump PATCH for selector or DOM fixes, MINOR for new features or behavior changes, and MAJOR for removed behavior or changes to stored data.
- A MINOR bump may break compatibility in `0.x`. Move to `1.x` after selectors survive several site deployments. Start forks at the upstream version.

## DOM rules

- Use tags, `aria-label`, `role`, or visible text in selectors. In AI Studio, use these anchors because hashed Angular classes can change between deployments.
- Build YouTube UI with DOM APIs. Trusted Types blocks string assignments to `innerHTML`.

## Commit hook

Enable the [staged syntax check](../.githooks/pre-commit) once per clone:

```sh
git config --local core.hooksPath .githooks
```

## Source-comment CI

The [QA workflow](../.github/workflows/qa.yml) rejects new or modified explanatory comments in JavaScript sources (`.js`, `.cjs`, `.mjs`) and the JavaScript pre-commit hook. An actual JavaScript parser distinguishes comments from strings, URLs, regular expressions and template literals. The checker compares committed source against the PR base or previous pushed commit; unchanged legacy comments are grandfathered, but additions, edits and duplicate copies are rejected. Removal is always allowed. New branches compare against their common ancestor with the default branch.

Automatic exceptions are a leading userscript metadata block (metadata fields, markers and blank comment lines only), hashbang, sourceURL/sourceMappingURL and PURE directives, and identifiable legal notices (SPDX, copyright, @license). Reviewers must verify that exempt notices/directives are legitimate. Put explanations in ADRs, not disguised metadata or notices.

Run locally against committed changes:

```sh
npm ci --prefix tests/qa --ignore-scripts --include=dev
node --test tests/qa/*.test.cjs
node tests/qa/no-comments.cjs origin/main HEAD
```

Acorn is pinned and locked under `tests/qa/` for CI only; no userscript dependency or build step is introduced.
