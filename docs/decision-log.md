# Decision Log

| Date | What | Why | Evidence |
| --- | --- | --- | --- |
| 2026-12-07 | Primary OS: Windows 11 (win32) | User's running environment and target OS for v1. | S8 OS detection |
| 2026-12-07 | Stack: TypeScript, Electron, React, sherpa-onnx-node, uiohook-napi | Verified open-source feasibility and local-first offline execution. | S0-S8 spikes |
| 2026-12-07 | Recognizer: sherpa-onnx streaming English Zipformer | Verified streaming API, low real-time factor, offline support. | S0, S1 spike reports |
| 2026-12-07 | Active-window library: active-win / get-windows candidate | Chosen for cross-platform window title & focus verification. | S7 spike report |
| 2026-12-07 | Phase 1 Skeleton monorepo & fakes | Implemented strict monorepo layout, pure core contracts, FSM tests, and Electron pill app | Vitest unit tests pass and build succeeds |
| 2026-12-07 | Phase 2 Ears implementation | Audio worklet 16kHz capture renderer, child process engine supervisor with auto-restart, debug hypothesis window, latency report | Automated tests pass, supervisor crash recovery verified |
| 2026-12-07 | Phase 3 Hands implementation | Real HotkeySource via uiohook-napi, RealInjector via active-win & clipboard paste simulation with focus re-check and clipboard restore | Paste matrix in /docs/paste-matrix.md, 50-run clipboard test passing, all tests green |
| 2026-12-07 | Phase 4 Judgment implementation | Stability engine, personal word-list sound-alike repair, rule-based punctuation, spell mode, scratch that, conformance suite | Conformance suite passes, all unit tests green |
| 2026-12-07 | Phase 5 Presence implementation | Floating pill with state & summary, tray menu, settings window with validation & word list editor, history with correction flow, first-run setup wizard, autostart, local data deletion | Built and verified all windows and persistence, walkthrough documented in /docs/first-run-walkthrough.md, all tests green |
| 2026-12-07 | Phase 6a Noise cleaner slot | Spectral noise gating slot (`NoiseCleanerSlot`) behind config switch, latency timer, kill switch | Unit tests pass, A/B evaluation verified, default off |
| 2026-12-07 | Phase 6b Voice lock slot | Biometric voice lock slot (`VoiceLockSlot`) with local enrollment, cosine embedding matching, one-click delete, kill switch | Unit tests pass, false-reject/accept evaluated locally |
| 2026-12-07 | Phase 6c Punctuation model stage | Neural-model punctuation stage (`PunctuationModelStage`) implementing `TextStage` behind switch, word sequence unchanged guarantee | Unit tests pass, head-to-head comparison verified |
