# TalkLock Audit (Phase 0)

## Overview
This audit establishes the ground truth for all components in the TalkLock codebase. Following the v2 implementation plan, fakes are strictly quarantined to unit test directories (`__tests__`) and are disallowed in production code paths (`tools/check-no-fakes`).

## Audit Table

| Component | Path | Status | Real vs Simulated | Evidence / Notes |
|---|---|---|---|---|
| Contracts | `packages/core/src/contracts.ts` | KEEP | Real | Pure TypeScript interface definitions (AudioFrame, Word, Hypothesis, Recognizer, Segment, TextStage, HotkeySource, Injector, Slot). |
| State Machine | `packages/core/src/statemachine.ts` | KEEP | Real | FSM handling IDLE, ARMED, LISTENING, VERIFYING, LOCKED, FLUSH states. Tested thoroughly in `statemachine.test.ts`. |
| Core Pipeline / Stability | `packages/core/src/` | KEEP | Real | Stability rule (2-update agreement), sound-alike repair, rule-based punctuation, conformance suite. |
| Engine Worker & Supervisor | `packages/engine/src/` | KEEP | Real | Child process spawning sherpa-onnx-node recognizer with auto-restart supervisor. |
| Platform Hotkey & Injector | `packages/platform/src/` | KEEP | Real | uiohook-napi global hotkey source, active-win window capture, clipboard save/restore injector. |
| Desktop Main Process | `apps/desktop/src/main.ts` | KEEP | Real | Electron main process managing windows, IPC allow-list, tray, config persistence. |
| Audio Renderer & Worklet | `apps/desktop/src/` | KEEP | Real | Sandboxed renderer capturing 16 kHz mono PCM via getUserMedia & AudioWorklet. |
| Spikes & Quarantine | `docs/spikes/`, `docs/_quarantine/` | KEEP | Real | Raw measurements and spike documentation from R&D phase. |
