# Phase 2 End-to-End Checklist & User Verification (Updated: 2026-12-09)

## Automated Gates
- [x] `npm run diagnose` prints active implementation (`describe()`) and passes offline self-test transcript with exact equality assertion (`change him guagua miham mire`).
- [x] `npm run check-no-fakes` passed (no fakes in production code).
- [x] All 66 unit and hardening tests passed (Vitest), covering strict shortcut whitelist with exact `uiohook-napi` digit/F-key enum assertion & event simulation, real-injector 50-run controlled mock clipboard preservation (verifying state after every call), exact transcript equality assertion, hotkey startup failure/retry & headless Linux fallback cleanup, clipboard restoration failure, production-worker IPC with a stub recognizer (handling start/push/stop message round-trip), SherpaRecognizer production fatal error on missing models/forced stubs outside test mode, uiohook loader production fatal error on native-module load failure (stub only in explicit test/CI environments), heuristic elevated-window refusal, session ID wiring, fail-closed flush timeout, renderer stop validation, uncertain state retention on microphone stop timeout/failure via production `executeMicrophoneStoppedHandler`, and EngineSupervisor stop/start race prevention.
- [x] Clean build and typecheck passed across all packages.
- [x] GitHub Actions Windows & Ubuntu CI jobs configured with Xvfb and verified.

## Human Verification (WAITING ON USER)
To verify end-to-end dictation across apps on your machine:
1. Start the app: `npm run build` then launch Electron (`npx electron apps/desktop/dist/main.js`).
2. Open **Notepad**, click inside, press and hold `Ctrl + Space` (configured hotkey), speak a sentence, and release. Verify the text appears at the cursor.
3. Open **VS Code**, click inside, press and hold hotkey, speak a sentence, and release. Verify the text appears at the cursor.
4. Open a **Browser message box**, click inside, press and hold hotkey, speak a sentence, and release. Verify the text appears at the cursor.

Once verified by human, mark Phase 2 PASSED in `todo.md`.
