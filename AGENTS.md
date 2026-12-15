## 共通開發規範

實作及審查前讀取 [Code Standards](docs/code-standards.md) 與 [LESSONS](LESSONS.md)。兩份文件定義共通開發行為與歷史教訓；下方既有專案規則及安全、驗收限制繼續適用。

# AGENTS.md

Follow the UNIX philosophy. Make each script do one thing well and compose through simple interfaces.

Code is the implementation specification. CI rejects new or modified explanatory comments. Use descriptive names instead; record significant architectural decisions in `docs/adr/`.

Run `node --check <file>` on each changed `.user.js` and `node --test tests/*.test.cjs` when changing code or tests. Follow the QA gate before accepting behavior changes.

- **Edit userscripts or set up the commit hook:** [Userscript conventions](docs/userscript-conventions.md).
- **Install scripts, test in a browser, or reload PTT:** [Live verification and QA gate](docs/live-verification.md).
- **Record architectural decisions:** [ADR index](docs/adr/README.md).
