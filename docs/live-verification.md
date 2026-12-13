# Userscript live verification

## Start

1. Identify the expected behavior and the browser tab or reproducible sample that can demonstrate it.
2. Ask before installing or injecting scripts for live verification unless the user already authorized it. For an authorized update, use Violentmonkey MCP when available.

## Install with Violentmonkey MCP

1. Reuse the connected local MCP service. If it is absent, start it in HTTP mode and keep the same process running during verification.

   ```powershell
   npx -y @violentmonkey/mcp -p 5678 --host 127.0.0.1 --transport http
   ```

   The MCP endpoint is `http://127.0.0.1:5678/mcp`. For a local HTTP client, authenticate with the connection token as a Bearer token. Keep the token out of files and diagnostic logs.

2. Call `vm_status`. If disconnected, give the user the returned connect URL and wait for their approval in Violentmonkey.
3. Match each target by its installed name and namespace using `scripts_list`. Read the current script with `scripts_get`, then send the full workspace source to `scripts_write` with the existing ID. Use `scripts_get` again to confirm the version, source, and enabled state. If several writes are needed and one fails, restore the scripts already updated from the originals read in this step.
4. Treat the verified write as an installation result. If the user has granted the target tab to MCP, use `tab_scripts` to check the attempted injections and their status after the tab reloads.

## Operate the browser

1. Use the user's specified browser and tab. Check the visible state before interacting. Reproduce the issue through the app's own controls and inspect the result in the same scenario. Confirm restored settings in the rendered UI.
2. To verify the installed release, reload only when needed. Observe that the target script loaded and exercise the feature again. A temporary test may probe the current page without a reload. Remove temporary test elements and handlers afterward, or disclose any page-only fix left in place at the user's request.
3. For a media preview, wait for the image to load or decode and for the page to paint before capturing evidence. Check the whole preview bounds at the relevant viewport edge. For layering bugs, confirm that the preview covers the intersecting decoration and that the decoration is visible again after the preview closes. For loading failures, check the status and response media type of the exact URL in the page context.

## PTT reload and login

- Before reloading `https://term.ptt.cc/`, tell the user which screen is open. For an article, include the board, the title or article code, and the current page number when available so the user can return to the same place.
- If `term.ptt.cc` requires login, hand the tab to the user. Resume after the user signs in.

## Report the result

Use the status that matches the evidence. If both a temporary probe and an installation were completed, report each separately.

- **瀏覽器暫時驗證** — A page-only change or test fixture demonstrated the fix. State the sample used and whether the temporary edit remains in the tab.
- **正式版本已更新，待載入** — MCP confirmed the installed version and source. The current tab has yet to load it.
- **正式版本已載入** — The target tab ran the installed release and the requested behavior was observed. State the browser, the version, and what passed. Report any requested case that lacked a live sample separately.

## QA gate

Use the smallest test scope that covers the change and its risks.

| Layer | When | Evidence |
|---|---|---|
| Syntax | Every changed userscript | `node --check <file>` |
| Automated regression | Relevant behavior or test changes | `node --test tests/*.test.cjs` |
| Live E2E | User-visible behavior, injection or upstream-contract changes | Relevant [live cases](../tests/e2e/README.md) and actual browser observations |

For a behavior change, a separate QA agent or reviewer should exercise the installed candidate. Static analysis is not independent acceptance. A shared DOM or upstream contract change also requires relevant composition tests. Pure documentation and test-only changes do not require a new live run when production sources remain identical.

### Live E2E protocol

1. Identify the candidate commit, script versions and exact installed source. Use the user's authorized browser and Violentmonkey MCP; confirm that the controlled tab and MCP installation belong to the same browser/profile.
2. Record browser and Violentmonkey versions, upstream build if observable, viewport, language, original theme and interfering extensions. Avoid changing account preferences without authorization.
3. For same-site composition, compare all-off, each script alone and the intended composition. Reload after enable/disable changes for document-start injection. Keep URL, viewport, zoom, layer and other inputs comparable.
4. Exercise real site controls. Temporary page injection, simulated DOM and source inspection are not installed E2E. Use read-only runtime inspection if supported. Record tool limitations.
5. Capture evidence for required cases; use sequential frames or video for transient flashes. A settled screenshot does not prove absence of a flash. Distinguish visible appearance from proof of native rendering.
6. Restore original installation and enabled state unless the user authorizes keeping the candidate. Remove temporary probes. Respect site usage limits.

### Acceptance record

Put run-specific evidence in the PR or issue, not a growing screenshot/report directory. Record:

- Candidate commit SHA, script versions and, if available, installed-source identity.
- Environment, actual URLs, applicable cases and their status.
- PASS, FAIL, BLOCKED or NOT RUN per case, with evidence or a reason.
- Reproduction steps for failures and any restoration or environment limitation.

Required cases must pass; a failed, blocked or unrun required case is not full acceptance. Optional cases may be blocked with a reason. Do not count blocked cases as passed. A user-reported run is historical context, not independently inspected evidence; do not invent missing case results or tested commit identity. Retest affected cases after a behavior change. Preserve failures in an issue or PR and rerun the regression before acceptance.
