# Code Standards

## Source of truth

- Code is the specification. Code, schemas, types and executable tests define current behavior; documentation does not duplicate implementation details.
- Keep task-specific specifications, plans, acceptance criteria and progress in GitHub Issues, not version control.
- Record durable architectural decisions and their rationale in `docs/adr/`. Preserve the history when a decision is superseded.

## Diagnosis and scope

- Read the entire issue, including its latest comments, and check current `main` and relevant open or merged PRs before fixing a problem. Do not repeat an existing fix.
- Reproduce or measure the reported problem and identify its root cause before changing code. Disclose what cannot be established.
- Change only what the requested objective needs. Do not perform unrelated refactoring, renaming, formatting or cleanup. Do not add requirements or change acceptance criteria without the maintainer's direction.
- Code comments are prohibited and enforced by CI. Express intent through code, types, names and tests. Preserve only required executable metadata, legal notices and original external evidence where the repository's policy requires them. Do not bypass the checker.

## Verification

- When a test fails, reproduce the same failure on a clean `main` before attributing it to the change. Do not weaken, skip or delete tests to obtain a passing result.
- E2E claims require actual execution evidence. Record the tested commit, environment, commands or interactions, expected and observed results, and relevant artifacts in the PR or Issue. A fixture, compilation or unit test alone is not proof of live E2E behavior.
- For UI changes, provide screenshots or GIF recordings of the actual affected behavior. If actual interaction or capture was not possible, explicitly disclose it and leave that verification outstanding.
- Never claim that an unexecuted check passed or that an unverified behavior works. Distinguish new failures, baseline failures, and untested cases.
- Retain repository-specific verification and safety constraints.

## Continuous improvement

- Record observed development failures, evidence, root causes and corrective lessons in `LESSONS.md`. Do not invent incidents or promote guesses to rules.
- Consolidate established, reusable engineering lessons here; enforce deterministic rules with CI or regression tests where applicable.
- Record architecture decisions in ADRs rather than in source comments or one-off specifications.
