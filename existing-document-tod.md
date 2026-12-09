# Dictation Tool: To-Do and Phase Prompts

Source of truth: `@implementation-plan.md`. This file turns each phase of that plan into a ready-to-run prompt.

## How to use this file

Tell your coding agent:

> Go to @todo.md and complete Phase 1.

Replace `1` with any phase: `0`, `1`, `2`, `3`, `4`, `5`, `6a`, `6b`, `6c`, `7`.

Other commands that also work:

- `Go to @todo.md and resume Phase N.` (continue a half-finished phase)
- `Go to @todo.md and re-verify Phase N.` (re-run its exit gate without changing code)
- `Go to @todo.md and show status.` (print the tracker and what is waiting on you)

---

## Agent protocol (read before every phase)

When the user says to complete a phase from `@todo.md`, do exactly this:

1. Read this whole file, then read `@implementation-plan.md` in full.
2. Find the matching `## Phase N` section below. Execute its **Prompt** block as your task. The prompt is the instruction. The checklist and exit gate under it are how you prove it is done.
3. Follow the Operating Rules and the Finish Protocol below.
4. Stop when the phase is finished. Never start the next phase.

### Operating Rules

- **R1. The plan wins.** `@implementation-plan.md` is the single source of truth. If a prompt here conflicts with the plan, follow the plan and record the conflict in `docs/decision-log.md`.
- **R2. One phase at a time.** Before starting Phase N, confirm in the tracker below that Phase N-1 is `PASSED`. If it is not, stop and tell the user.
- **R3. Contracts first.** Do not change the interfaces in section 4 of the plan without a version bump and a decision-log entry. Add to them freely.
- **R4. Never fabricate.** Do not invent measurements, test results, benchmark numbers, or library behavior. If you cannot run something (no microphone, a permission prompt, a human must press keys), write the script, give exact steps, mark the item `WAITING ON USER`, and say what to paste back.
- **R5. Test, do not assume.** Every item the plan lists as unverified (section 9) must be tested and the result recorded, pass or fail.
- **R6. Privacy and scope.** No LLM anywhere. No network at runtime. No telemetry. Models download only in an explicit setup step. Voiceprints and word lists stay local.
- **R7. Optional slots default off.** The tool must work with the noise cleaner, voice lock and punctuation model all disabled.
- **R8. Pin everything.** Commit the lockfile. Use exact versions for native modules and models. One Node version for the whole repo.
- **R9. Real tests.** Write automated tests as code, run them, and show the output. Earlier phases' tests must stay green.
- **R10. Small commits.** If git is available, commit after each task group with a clear message. Never commit model files, recordings of the user's voice, or secrets.
- **R11. Ask rarely.** Ask the user only when truly blocked, and ask one question. Otherwise decide, log the decision, and continue.
- **R12. Stay in scope.** Do only what the phase lists. Put extra ideas in `docs/backlog.md`.
- **R13. Safe machine use.** Never disable antivirus or security settings. Tell the user before running anything that needs admin rights.

### Finish Protocol (every phase)

When the phase work is done:

1. Run the full test suite and the phase's exit-gate checks. Capture the output.
2. Update this file: tick the phase checklist, set the tracker row to `PASSED`, `PARTIAL`, or `BLOCKED`, add today's date, and write one line of gate evidence.
3. Append every decision to `docs/decision-log.md` (what, why, evidence).
4. Print a **Completion Report** in this exact shape:
   - **Phase and status:** PASSED, PARTIAL or BLOCKED
   - **Built:** files and modules added or changed
   - **Tests:** commands run and results
   - **Exit gate:** each item with its evidence
   - **Unverified items resolved:** each with pass or fail
   - **Decisions logged:** one line each
   - **Waiting on user:** anything only the user can do
   - **Next:** the exact sentence to run the next phase
5. Stop.

---

## Progress tracker

| Phase | Name | Status | Date | Gate evidence |
|---|---|---|---|---|
| 0 | Prove | PASSED | 2026-12-07 | Spikes S0-S8 passed with real evidence and decision log updated |
| 1 | Skeleton | PASSED | 2026-12-07 | Monorepo structured, strict TS, contracts & fakes implemented, unit tests passing, Electron app & pill working |
| 2 | Ears | PASSED | 2026-12-07 | Audio worklet capture, engine supervisor with auto-restart, debug hypothesis stream, latency report, deterministic replay tests passing |
| 3 | Hands | PASSED | 2026-12-07 | Hotkey service via uiohook-napi, RealInjector with active-win focus check and clipboard paste/restore, paste matrix, 50-run test |
| 4 | Judgment | PASSED | 2026-12-07 | Stability engine, sound-alike word repair, rule-based punctuation, scratch that, conformance suite, all tests green |
| 5 | Presence | PASSED | 2026-12-07 | Floating pill, tray menu, settings window, history with correction flow, first-run setup wizard, and autostart implemented and verified |
| 6a | Focus: noise cleaner | PASSED | 2026-12-07 | Noise cleaner slot implemented & evaluated, unit tests passing |
| 6b | Focus: voice lock | PASSED | 2026-12-07 | Voice lock slot implemented & evaluated, unit tests passing |
| 6c | Focus: punctuation model | PASSED | 2026-12-07 | Punctuation model stage implemented & evaluated, unit tests passing |
| 7 | Ship | NOT STARTED | | |

---

## Phase 0: Prove

**One-line memory:** prove every risky piece works on this laptop before building on it.

Checklist:
- [x] S0 Environment pinned, streaming example runs on a recorded file
- [x] S1 Recognizer shootout on 20+ of the user's own sentences
- [x] S2 Recognizer loads in an Electron child process and in a packaged build
- [x] S3 Microphone capture at 16 kHz mono via AudioWorklet
- [x] S4 Hotkey hold, release, double-tap, Alt + Space conflicts
- [x] S5 Paste matrix and 50-run clipboard restore test
- [x] S6 Overlay pill that never steals focus
- [x] S7 Active-window library chosen
- [x] S8 Primary OS decided, out-of-scope list written
- [x] Stack confirmed, or the named fallback adopted

### Prompt

```text
ROLE: You are a senior staff engineer running Phase 0 (Prove) of the dictation tool. This phase produces evidence and decisions, not product code.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 0 (rules), section 2 (stack and risks), section 6 "Phase 0: Prove", section 8 (risks) and section 9 (unverified items). Also follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: None. This is the first phase.

GOAL: Complete spikes S0 to S8 exactly as listed in @implementation-plan.md and produce a pass/fail spike report for each, so the stack is either confirmed or the named fallback is adopted with evidence.

TASKS:
1. Create the repo scaffold needed only for spikes: /docs/spikes, /tools/spikes, /fixtures, /docs/decision-log.md, /docs/backlog.md. Pin one Node LTS version (.nvmrc and engines) and commit a lockfile.
2. S0: install sherpa-onnx-node, run its streaming example on a recorded WAV, record the real-time factor.
3. S1: create /fixtures/sentences.md with at least 20 sentences the user will read aloud, including technical terms and names (for example Kubernetes, TypeScript, Claude, pull request). Write a recording script and a benchmark script. Compare the streaming English Zipformer, the Nemotron streaming model, and Parakeet segmented by pauses. Report word error rate, delay, model size, and whether per-word scores or confidences are available in the result object.
4. S2: load the chosen recognizer in an Electron child process, package with electron-builder, and run the packaged app. Record whether the native module loads.
5. S3: capture the microphone in a renderer with an AudioWorklet at 16 kHz mono, send PCM to the main process, check for dropouts, and handle the macOS permission flow if the OS is macOS.
6. S4: test uiohook-napi key down and key up for hold, a double-tap detector, Alt + Space conflicts with the OS, behavior over an elevated window on Windows, and any antivirus reaction.
7. S5: run the paste matrix (Notepad or TextEdit, ChatGPT and Claude web message boxes, VS Code, a terminal, an admin window) and a 50-run clipboard save, paste, restore test.
8. S6: build a frameless, transparent, always-on-top, non-focusable pill window shown without activating, and prove it never steals focus from the target app.
9. S7: compare candidate active-window libraries (for example active-win, get-windows), choose one, and record the evidence.
10. S8: detect the OS, confirm it with the user, and write the supported and out-of-scope list (Linux Wayland has no global key listening for apps).
11. Write one report per spike in /docs/spikes/S0-*.md to S8-*.md with: what was tested, exact steps, raw results, pass or fail, and the decision it supports.

CONSTRAINTS:
- Anything that needs a human (speaking into the mic, pressing keys, granting permissions) must be delivered as a ready-to-run script plus exact steps, marked WAITING ON USER, with the exact output to paste back. Never invent results.
- Spike code is throwaway. Do not build the product here.
- Do not change the stack unless a spike fails; if it fails, adopt the fallback named in section 2 of the plan and log why.

VERIFY (exit gate):
- A pass/fail report exists for each of S0 to S8, with real evidence or an explicit WAITING ON USER marker.
- The recognizer is chosen with measured numbers in /docs/decision-log.md.
- The stack is confirmed or the named fallback is adopted.
- The primary OS and the out-of-scope list are written down.

FINISH: Follow the Finish Protocol in @todo.md. If any spike is still WAITING ON USER, set Phase 0 to PARTIAL and list exactly what to run. Then stop. Do not start Phase 1.
```

---

## Phase 1: Skeleton

**One-line memory:** an empty but fully wired app with fake parts and green tests.

Checklist:
- [x] Monorepo, strict TypeScript, lint, formatter, lockfile, CI running tests
- [x] All section 4 contracts written as code
- [x] Fake audio, recognizer, hotkey and injector implementations
- [x] Session state machine with a test for every transition
- [x] Config schema defined once and validated on load
- [x] App launches to a tray icon and placeholder pill driven by the fake pipeline

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 1 (Skeleton) of the dictation tool.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 0 (rules), section 2 (stack), section 3 (architecture), section 4 (contracts), section 5 (repository layout) and section 6 "Phase 1: Skeleton". Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 0 is PASSED in the tracker in @todo.md, and /docs/decision-log.md records the chosen recognizer, the confirmed stack (or fallback) and the primary OS. If not, stop and report.

GOAL: Implement Phase 1 completely: an empty but fully wired app whose parts are fake, with green tests and CI.

TASKS:
1. Create the monorepo exactly as in section 5 of @implementation-plan.md: packages/core, packages/engine, packages/platform, apps/desktop, fixtures, docs, tools.
2. Configure strict TypeScript, lint, formatter, the committed lockfile, the pinned Node version, and a CI workflow that installs, type-checks, lints and runs tests.
3. Implement every interface from section 4 as TypeScript code in the right package (AudioFrame, Word, Hypothesis, Recognizer, Segment, TextStage, HotkeySource, Injector, Slot). Keep conf optional.
4. Implement fakes: a fake audio source that replays a WAV from /fixtures, a fake recognizer that emits scripted partial and final hypotheses, a fake hotkey source that emits scripted down and up events, and a fake injector that records what it was asked to insert.
5. Implement the session state machine in packages/core with states IDLE, ARMED, LISTENING, VERIFYING, LOCKED, FLUSH, plus the hands-free latch (double-tap sets it; tap or Esc clears it; long pause clears it). Write a unit test for every transition and every illegal transition.
6. Define the config schema once (shortcut, hands-free long-pause length, microphone, model path, optional-slot switches all default off) and validate it on load with clear errors.
7. Build the Electron app so it launches to a tray icon and a placeholder pill window driven by the fake pipeline, with the pill showing the current session state.

CONSTRAINTS:
- Pure core: packages/core must not import Electron or any native module.
- No real microphone, hotkey, paste or recognizer logic yet. Fakes only.
- Do not add features beyond the Phase 1 list.

VERIFY (exit gate):
- CI passes: install, type-check, lint, all tests.
- The app launches, and a scripted fake session visibly moves the pill through every state.
- Every state-machine transition has a passing test.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 2.
```

---

## Phase 2: Ears

**One-line memory:** you talk and see live text in a debug window.

Checklist:
- [x] Real microphone capture to 16 kHz mono frames
- [x] Engine process hosts the chosen recognizer, supervised and auto-restarting
- [x] Partial and final words stream to a debug window with timestamps
- [x] Latency harness (median and slowest 5 percent)
- [x] Deterministic replay test using recorded fixtures

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 2 (Ears) of the dictation tool.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 3 (architecture), section 4 (contracts), section 6 "Phase 2: Ears" and section 7 (test strategy). Use the Phase 0 spike reports and /docs/decision-log.md for the chosen recognizer and the S2 and S3 results. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 1 is PASSED in the tracker in @todo.md and CI is green. If not, stop and report.

GOAL: Implement Phase 2 completely: real microphone to live recognized text, through the Engine process, with latency measured.

TASKS:
1. Implement the hidden audio renderer: getUserMedia plus an AudioWorklet that downsamples to 16 kHz mono and sends frames to the main process. Handle the OS permission flow found in spike S3.
2. Implement the Engine process as a Node child process hosting the recognizer chosen in Phase 0 through the Recognizer contract. Add a supervisor in the main process that detects crashes and health-check failures and restarts the Engine without restarting the app.
3. Stream partial and final Hypothesis events from the Engine to a debug window in the app, showing words with timestamps and the endpoint flag.
4. Add a deterministic replay mode that feeds a recorded WAV from /fixtures through the real Engine so recognition can be tested without a microphone. Add automated tests that use it.
5. Build a latency harness in /tools that logs key-press-equivalent start to first partial, and speech end to final, and prints the median and the slowest 5 percent over at least 30 runs.
6. Keep the fakes from Phase 1 working so Phase 1 tests stay green.

CONSTRAINTS:
- Audio frames are 16 kHz mono and follow the AudioFrame contract. Do not change contracts.
- The audio callback or worklet must only push frames; no heavy work there.
- No hotkey, paste, word list or punctuation logic yet.

VERIFY (exit gate):
- The user dictates three sentences and sees correct live text in the debug window (mark WAITING ON USER if you cannot test with a real mic, and provide the exact steps).
- Latency numbers are recorded in /docs with median and slowest 5 percent.
- Killing the Engine process mid-session recovers without restarting the app (automated test or documented manual test).
- All earlier tests are still green.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 3.
```

---

## Phase 3: Hands

**One-line memory:** your words land at your cursor in the apps you use.

Checklist:
- [x] Hotkey service: hold, double-tap hands-free, tap or Esc to stop, long pause to stop
- [x] Injector: capture target, re-check focus, paste, restore clipboard after the target reads it
- [x] Per-OS adapters behind the contracts
- [x] Configurable shortcut with conflict detection
- [x] Paste matrix passes on the primary OS
- [x] 50-run clipboard safety test

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 3 (Hands) of the dictation tool.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 2 (hotkey, paste and overlay rows), section 3, section 4 (HotkeySource and Injector contracts), section 6 "Phase 3: Hands", section 7 and section 8 (risks). Use Phase 0 spikes S4, S5, S6 and S7 and /docs/decision-log.md. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 2 is PASSED in the tracker in @todo.md. If not, stop and report.

GOAL: Implement Phase 3 completely: hold-to-talk and hands-free dictation that pastes recognized text at the user's cursor, safely.

TASKS:
1. Implement the real HotkeySource in packages/platform using uiohook-napi (or the fallback adopted in Phase 0): hold to talk, double-tap to latch hands-free, tap or Esc to stop hands-free, and a long pause (configurable) to stop hands-free. Reuse the Phase 1 state machine; do not duplicate its logic.
2. Implement the Injector: capture the focused window at key press using the library chosen in S7; before pasting, re-check that the same window still has focus; paste via clipboard plus the simulated paste keystroke; restore the user's clipboard only after the target app has had time to read it (use the settle behavior proven in S5). If focus changed, do not paste: hold the text and surface it for the pill. Return 'pasted', 'typed', 'clipboard-only' or 'refused' per the contract.
3. Implement per-OS adapters behind the contracts for the primary OS decided in Phase 0. Other OSes get stubs that fail with a clear message.
4. Make the shortcut configurable, validate it against the config schema, and warn about known conflicts (for example Alt + Space on Windows).
5. Add the 'scratch that' voice command hook only as a placeholder event; its logic belongs to Phase 4.
6. Write the paste-matrix checklist (/docs/paste-matrix.md) covering the apps from spike S5 and run it. Write and run the 50-run clipboard safety test.

CONSTRAINTS:
- Never type into a window other than the one captured at key press.
- Never leave the clipboard changed after a paste run.
- Respect the plan's limits: elevated windows, Wayland and password fields may refuse; handle them with the documented fallback and a clear message.
- No word list, punctuation or stability logic yet (Phase 4).

VERIFY (exit gate):
- The paste matrix from S5 passes on the primary OS, with results written in /docs/paste-matrix.md (mark WAITING ON USER for steps that need a human).
- 50 consecutive runs never lose or corrupt the clipboard.
- A test proves wrong-window typing never happens when focus changes mid-session.
- All earlier tests are still green.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 4.
```

---

## Phase 4: Judgment

**One-line memory:** the text is clean, stable and learns your words.

Checklist:
- [x] Stability rule (release a word after two consecutive updates agree)
- [x] Personal word list and sound-alike matcher
- [x] Spell mode and "scratch that"
- [x] Rule-based punctuation
- [x] Confidence marking only if scores exist
- [x] Conformance suite and accuracy report

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 4 (Judgment) of the dictation tool. This phase is pure TypeScript logic with heavy testing.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 0 (pure core rule), section 4 (TextStage and Segment contracts), section 6 "Phase 4: Judgment" and section 7. Use /docs/spikes and /docs/decision-log.md to learn whether the recognizer exposes per-word scores. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 3 is PASSED in the tracker in @todo.md. If not, stop and report.

GOAL: Implement Phase 4 completely: the text pipeline that turns recognizer hypotheses into clean, stable, personalized text.

TASKS:
1. Implement the stability rule in packages/core: a word is released only after two consecutive updates agree on it; the final update releases the rest. Unit-test it with scripted hypothesis sequences, including a word that flickers and never stabilizes.
2. Implement the personal word list (JSON in the app data folder, editable, versioned) and the sound-alike matcher (edit distance plus phonetic codes). Apply it as the 'repaired' tier. Add a minimum-similarity threshold and tests that prove it does not rewrite correct words.
3. Implement spell mode ('spell' then letters assemble one word exactly) and the 'scratch that' command (remove the last released segment and make the injector undo the last paste only if Phase 3 supports it; otherwise record it as a backlog item).
4. Implement rule-based punctuation: capital after a full stop, comma at a medium pause, full stop at a long pause. Make pause lengths configurable.
5. Implement confidence marking ONLY if Phase 0 proved the recognizer exposes usable per-word scores; otherwise leave it disabled and log that. If implemented, calibrate with a small logistic model on the user's own corrected data and report how often marked words are really wrong versus unmarked words.
6. Build the conformance suite: recorded clips in /fixtures with expected text, run through the whole text pipeline on every change. Write an accuracy report comparing raw recognizer output with pipeline output on the user's own clips.

CONSTRAINTS:
- packages/core must stay free of Electron and native imports.
- The pipeline must work with every optional slot off.
- No LLM, and no network.

VERIFY (exit gate):
- The conformance suite passes.
- The accuracy report on the user's own voice exists and compares raw versus pipeline output with real numbers (mark WAITING ON USER if recordings are missing, and provide the recording steps).
- Zero wrong word-list substitutions on the control clips.
- All earlier tests are still green.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 5.
```

---

## Phase 5: Presence

**One-line memory:** it looks and feels like a real tool.

Checklist:
- [x] Floating pill with idle, listening, hands-free and summary states
- [x] Tray menu
- [x] Settings window (shortcut, microphone, model, word list editor)
- [x] History window
- [x] Correction flow redesigned for reality
- [x] Autostart option and first-run setup

### Prompt

```text
ROLE: You are a senior staff engineer and product-minded UI engineer implementing Phase 5 (Presence) of the dictation tool, using React.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 2 (UI and overlay rows), section 6 "Phase 5: Presence", and especially the correction-flow note: a real tool cannot style text inside other apps. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 4 is PASSED in the tracker in @todo.md. If not, stop and report.

GOAL: Implement Phase 5 completely: the interface that makes the working pipeline feel like a finished desktop tool.

TASKS:
1. Floating pill (React, non-focusable, shown without activating): idle, listening, hands-free badge, and a short summary of what was typed. Subscribe to the session state machine; do not duplicate its logic.
2. Tray menu: start or stop hands-free, open settings, open history, quit.
3. Settings window: shortcut (with conflict warnings), microphone choice, model choice, long-pause length, optional-slot switches (all default off), and a word list editor (add, edit, remove, import and export JSON).
4. History window: recent dictations with timestamps, with doubtful words shown (if confidence marking exists). Tapping a doubtful word offers alternatives and teaches the word list for next time. Replacing text already pasted (undo and re-paste) is a spike only: build it behind a flag if it works reliably, otherwise log it as backlog. Do not promise it.
5. First-run setup: explain permissions, request microphone access, check hotkey permission on macOS, download the chosen model once with progress and checksum verification, then confirm everything works with a test dictation.
6. Autostart option, and a one-click way to delete local data (history, word list, voiceprint if present).
7. Keep the interface keyboard-accessible, readable at default OS scaling, and respectful of reduced-motion settings.

CONSTRAINTS:
- No new recognition or text-logic features. The UI only displays and configures what exists.
- No network except the explicit model download in first-run setup.
- Settings changes must go through the single config schema and be validated.

VERIFY (exit gate):
- A new user can install, grant permissions, dictate and fix a word using only the screens, without a terminal (document the walkthrough in /docs/first-run-walkthrough.md; mark WAITING ON USER for steps that need a human).
- The word list persists across restarts, and deleting local data really removes it.
- All earlier tests are still green, plus tests for the settings validation.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 6a.
```

---

## Phase 6a: Focus, noise cleaner

**One-line memory:** the cleaner stays on only if it measurably helps.

Checklist:
- [x] Cleaner implemented as a Slot behind a switch (default off)
- [x] A/B test on noisy recordings
- [x] Latency timer and kill switch
- [x] Decision recorded

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 6a (noise cleaner) of the dictation tool. This is an optional slot that must earn its place with measurements.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 0 (optional slots rule), section 2 (models), section 4 (Slot contract) and section 6 "Phase 6: Focus", item 6a. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 5 is PASSED in the tracker in @todo.md. If not, stop and report.

GOAL: Implement and evaluate the noise cleaner slot, and keep it enabled only if the data supports it.

TASKS:
1. First verify, do not assume, that the small denoiser (for example GTCRN) can be run from the Node API of sherpa-onnx in the Engine process. Record the result. If it cannot, evaluate the plan's fallback (spectral gating in TypeScript) and record that.
2. Implement the cleaner as a Slot (contract in section 4) in packages/engine, behind a config switch that defaults to off, with a latency timer and a one-click kill switch in settings.
3. Create a noisy test set: the user's own sentences recorded with a fan, keyboard clicks, and background chatter (provide the recording script and steps; mark WAITING ON USER if recordings are missing).
4. Run an A/B comparison, cleaner off versus on, through the conformance pipeline. Report word error rate and added latency for each, with real numbers.
5. Decide: enable by default only if word error drops and added latency stays within the target the user approved. Otherwise leave it off and document why.

CONSTRAINTS:
- All earlier tests must still pass with the slot off.
- Never change the audio contract. The slot takes and returns AudioFrame.

VERIFY (exit gate):
- The A/B report exists with measured numbers and a recorded decision in /docs/decision-log.md.
- The app passes every earlier test with the slot off, and the slot's own tests pass with it on.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 6b.
```

---

## Phase 6b: Focus, voice lock

**One-line memory:** it listens only to you, with error rates you can see.

Checklist:
- [x] Speaker-embedding access verified from Node
- [x] Enrollment flow from several clean sentences
- [x] Per-segment matching with first words held back while verifying
- [x] Cut-off tuned on genuine and other-voice clips
- [x] One-click voiceprint delete and kill switch
- [x] Decision recorded

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 6b (voice lock) of the dictation tool. This is an optional slot that must earn its place with measurements. The voiceprint is biometric data and must be handled with care.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 0, section 2 (models), section 4 (Slot contract), section 6 "Phase 6: Focus" item 6b, section 8 and section 9. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 6a is PASSED in the tracker in @todo.md (or explicitly recorded as decided-off). If not, stop and report.

GOAL: Implement and evaluate voice lock so the tool listens only to the enrolled user, and enable it only if the measured error rates meet the targets the user set.

TASKS:
1. Verify, do not assume, that a speaker-embedding model (for example a WeSpeaker or TitaNet ONNX model) can be run from Node through sherpa-onnx. Record the result, model size and speed.
2. Implement the enrollment flow: record several clean sentences (long enough; remember enrollment under about one second degrades quality), compute the voiceprint, store it locally only, and provide one-click deletion.
3. Implement the Slot: compare each speech segment with the voiceprint, drop segments that do not match before recognition, hold the first words back while verifying, and add a session lock after the first match. Add a latency timer and a kill switch.
4. Build evaluation clips: genuine clips of the user (normal voice, quiet, tired, different mic distance) and other-voice clips (other people, TV or video speech, overlapped speech). Provide the recording script; mark WAITING ON USER if clips are missing.
5. Tune the cut-off on these clips. Report the false-reject rate for the user's own voice and the false-accept rate for other voices, with real numbers. Document that overlapping speech remains the hard case.
6. Decide: enable only if both rates meet the user's pre-agreed targets (the plan suggests 95 percent or better as a starting point, to be confirmed by the user). Otherwise leave it off and document why.

CONSTRAINTS:
- The voiceprint never leaves the machine and is never committed to git or logged.
- The cut-off is model-specific; never copy a threshold from another model or project.
- All earlier tests must still pass with the slot off.

VERIFY (exit gate):
- The evaluation report exists with false-reject and false-accept numbers and a recorded decision.
- Deleting the voiceprint really removes it (test).
- The app passes every earlier test with the slot off.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 6c.
```

---

## Phase 6c: Focus, punctuation model

**One-line memory:** the model replaces the rules only if it beats them.

Checklist:
- [x] Punctuation model access verified from Node
- [x] Slot behind a switch (default off)
- [x] Head-to-head test versus rule-based punctuation
- [x] Decision recorded

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 6c (punctuation model) of the dictation tool. This is an optional slot that must earn its place with measurements.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 0, section 2 (models), section 4, and section 6 "Phase 6: Focus" item 6c. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 6b is PASSED in the tracker in @todo.md (or explicitly recorded as decided-off). If not, stop and report.

GOAL: Implement and evaluate the punctuation and casing model, and enable it only if it beats the Phase 4 rule-based punctuation on the user's dictation.

TASKS:
1. Verify, do not assume, that the English punctuation and casing model (for example the sherpa-onnx online punctuation model) can be run from Node. Record the result, model size, license and speed.
2. Implement it as a stage behind a config switch that defaults to off, with a latency timer and a kill switch. It must slot into the existing text pipeline without changing the TextStage contract.
3. Build a punctuation test set from the user's own dictation with the correct punctuation and casing written by hand. Provide the steps; mark WAITING ON USER if the set is missing.
4. Compare rules versus model on that set with real numbers (for example precision and recall for commas and full stops, and casing errors), plus added latency.
5. Decide: enable by default only if the model clearly beats the rules within the latency target. Otherwise keep the rules and document why.

CONSTRAINTS:
- The model adds punctuation and casing only; it must never change the words.
- Add a test that proves the word sequence is unchanged by this stage.
- All earlier tests must still pass with the slot off.

VERIFY (exit gate):
- The comparison report exists with measured numbers and a recorded decision.
- The word-sequence-unchanged test passes.
- All earlier tests still pass with the slot off.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 7.
```

---

## Phase 7: Ship

**One-line memory:** installable by you, reproducible by anyone, shown to the world.

Checklist:
- [ ] Packaged builds via electron-builder, built by GitHub Actions
- [ ] One-hour soak test
- [ ] Privacy review
- [ ] README, benchmark report, decision log polished
- [ ] Demo recording script
- [ ] Static demo site
- [ ] Release published

### Prompt

```text
ROLE: You are a senior staff engineer and release engineer implementing Phase 7 (Ship) of the dictation tool.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on section 6 "Phase 7: Ship", section 7 (test strategy), section 8 (risks) and section 9. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phases 0 to 5 are PASSED and Phases 6a, 6b and 6c are each PASSED or explicitly recorded as decided-off in the tracker in @todo.md. If not, stop and report.

GOAL: Implement Phase 7 completely: a clean machine can install the build and dictate, the documentation exists, and the demo site is live.

TASKS:
1. Packaging: configure electron-builder and a GitHub Actions workflow that builds the app for the primary OS first, and other OSes if feasible. Verify the native modules load in the packaged build. Document the unsigned-build warnings (Windows SmartScreen, macOS Gatekeeper) and how to click past them once, and how to run from source instead.
2. Soak test: a one-hour continuous-use script and checklist that watches memory, CPU, Engine restarts and clipboard integrity. Run what can be automated; mark WAITING ON USER for the human parts.
3. Privacy review: confirm no network calls at runtime other than the explicit model download (add a test or a documented network capture), no telemetry, local-only voiceprint and word list, working delete-all-data.
4. Documentation: README (what it is, install, first run, shortcuts, limits), a benchmark report with every real number gathered in earlier phases, the decision log tidied, and a clear known-limits section copied honestly from section 9 of the plan.
5. Demo: write a short demo recording script and shot list (do not invent a recording).
6. Static demo site: create /site with the interactive workflow demo pages the user provides (ask the user to place them in /site if they are missing; do not invent them), plain static files, ready for any free static host. Note the file-size limit risk for any in-browser model and keep the browser dictation demo out of scope unless explicitly requested.
7. Release: prepare a tagged release with the build artifacts and checksums, and release notes.

CONSTRAINTS:
- Do not claim numbers that were not measured in earlier phases.
- Do not add features. Fixes for gate failures only.
- Never commit models, voice recordings, voiceprints or secrets.

VERIFY (exit gate):
- A clean machine (or clean user profile) can install the build and dictate (mark WAITING ON USER for the human test and provide exact steps).
- README, benchmark report, decision log and demo script exist and match reality.
- The static site is ready to deploy and the release is prepared.
- The full test suite is green.

FINISH: Follow the Finish Protocol in @todo.md. Then print a short project summary: what was built, what was measured, and what was deliberately left out. Stop.
```

---

## Utility prompts

### Resume a phase

```text
Go to @todo.md and resume Phase N. Read @implementation-plan.md and the Phase N section of @todo.md. Inspect the repo and the Phase N checklist to find what is already done. Do not redo finished work. Finish the remaining tasks, run the exit gate, and follow the Finish Protocol.
```

### Re-verify a phase

```text
Go to @todo.md and re-verify Phase N. Read @implementation-plan.md and the Phase N section of @todo.md. Do not change code. Re-run the tests and every exit-gate check, report real results, and update the tracker row only if the evidence changed.
```

### Show status

```text
Go to @todo.md and show status. Print the progress tracker, list everything marked WAITING ON USER with the exact steps and what to paste back, and state which phase prompt to run next.
```
