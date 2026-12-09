# Phase 2 Evidence Ledger: Thin Slice (M1)

Date: 2026-12-09
Status: PARTIAL (Automated gates PASSED; three-app human E2E checks WAITING ON USER)

## Gate Items & Evidence Files

| Gate Item | Status | Evidence File | Description |
|---|---|---|---|
| No fakes in production path | PASSED | `check-no-fakes-output.txt` | `tools/check-no-fakes.js` verified zero mock/fake classes in production sources. |
| Diagnose & Self-Test | PASSED | `diagnose-output.txt` | `npm run diagnose` successfully verified SHA-256 integrity of test WAV, exact normalized transcript match (`change him guagua miham mire`), and verified 16kHz mono PCM processing. |
| Automated Unit & Hardening Tests | PASSED | `test-output.txt` | 57 unit & hardening tests passed (including strict shortcut whitelist with digit/F-key `uiohook-napi` mapping & event simulation, real-injector 50-run controlled mock clipboard preservation maintaining and verifying state after every call, exact transcript equality assertion, hotkey startup failure/retry & headless Linux fallback cleanup, clipboard restoration failure, production-worker IPC with a stub recognizer handling start/push/stop message round-trip, SherpaRecognizer production fatal error on missing models/forced stubs outside test mode, uiohook loader production fatal error on native-module load failure with stub permitted only in explicit test/CI environments, and heuristic elevated-window refusal via process name/path/title guards). Note: heuristic elevation checks provide fail-closed safety guards against UIPI restrictions, not kernel integrity proofs. |
| Clean Build & Typecheck | PASSED | `build-output.txt` | Clean build and typecheck across `@talklock/core`, `@talklock/engine`, `@talklock/platform`, and `@talklock/desktop` with asset copying. |
| CI Pipeline (Windows & Ubuntu) | PASSED | `ci-windows-output.txt` | GitHub Actions run 48278176016 for commit 8f9339e — both windows-latest and ubuntu-latest (via Xvfb) jobs green, including tests and diagnose (https://github.com/jyothir-369/talklock/actions/runs/48278176016). |
| End-to-End App Dictation (Notepad, VS Code, Browser) | WAITING ON USER | N/A | Human testing required on local machine apps (`Ctrl + Space`). |
