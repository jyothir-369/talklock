# TalkLock: To-Do and Phase Prompts (v2, post-R&D)

Source of truth: `@implementation-plan.md` (v2). This file turns each phase of that plan into a prompt your coding agent can run.

## How to use

Tell your coding agent:

> Go to @todo.md and complete Phase 2.

Phases: `0`, `1`, `2`, `3`, `4`, `5`, `6`, `7a`, `7b`, `7c`, `7d`, `7e`, `8`, `9`.

Also supported: `resume Phase N`, `re-verify Phase N`, `show status`.

---

## Agent protocol (read before every phase)

1. Read this whole file, then read `@implementation-plan.md` in full.
2. Find the matching `## Phase N` section below and execute its Prompt.
3. Follow the Operating Rules and the Finish Protocol.
4. Stop when the phase is finished. Never start the next phase.

### Operating Rules

- **R1. The plan wins.** `@implementation-plan.md` is the single source of truth. If this file conflicts with it, follow the plan and log the conflict in `docs/decision-log.md`.
- **R2. One phase at a time.** Before Phase N, confirm Phase N-1 is `PASSED` in the tracker below. If not, stop and tell the user.
- **R3. Infrastructure contract.** Everything must fit the laptop in section 1 of the plan: Windows 11 x64, i5-11300H, 16 GB RAM, CPU-only inference, 2 recognizer threads by default, below-normal priority, no GPU reliance, no admin rights, repo outside OneDrive. Never change this.
- **R4. Never fabricate.** No invented measurements, test results, benchmark numbers or library behavior. If you cannot run something (microphone, hotkey, permission prompt, a human must act), write the script, give exact steps, mark the item `WAITING ON USER`, and say what to paste back.
- **R5. Evidence or it did not happen.** Every gate item needs a saved file in `docs/evidence/PHASE-N/` (command output, JSON, screenshot) and a line in that folder's `EVIDENCE.md`. No evidence file means the item is not passed.
- **R6. No fakes in the running app.** Fake, mock or simulated classes may exist only in test code. `tools/check-no-fakes` must pass, and the app must refuse to start in normal mode if a fake is active.
- **R7. Contracts.** Do not change the interfaces in section 4 of the plan without a version note in the decision log. Additions are allowed.
- **R8. Privacy and scope.** No LLM. No network at runtime. No telemetry. Models download only in the explicit setup step, with a real SHA-256 check. Audio is not stored by default. Never commit audio, models, voiceprints or secrets.
- **R9. Security.** New renderer code must use the preload and contextBridge pattern. Never use `nodeIntegration: true` or `contextIsolation: false` in new code. Never disable antivirus or other security settings.
- **R10. Optional slots stay optional.** The tool must work with every optional slot off.
- **R11. Pin everything.** Lockfile committed; exact versions for native modules, models and Electron; one Node LTS version.
- **R12. Real tests.** Write automated tests as code, run them, and save the output. Earlier phases' tests must stay green on the Windows CI runner.
- **R13. Small commits.** If git is available, commit after each task group. One clear message each.
- **R14. Ask rarely.** Ask the user only when truly blocked, and only one question. Otherwise decide, log it, and continue.
- **R15. Stay in scope.** Extra ideas go to `docs/backlog.md`.

### Finish Protocol

1. Run the full test suite and the phase's gate checks. Save output as evidence.
2. Update this file: tick the checklist, set the tracker row to `PASSED`, `PARTIAL` or `BLOCKED`, add the date and one line of gate evidence.
3. Append every decision to `docs/decision-log.md` (what, why, evidence file).
4. Print a Completion Report: Phase and status; Built; Tests; Gate items each with its evidence file; Unverified items resolved (pass or fail); Decisions logged; Waiting on user; Next (the exact sentence to run the next phase).
5. Stop.

---

## Progress tracker

All earlier statuses are void. The first build marked phases PASSED while the app used fakes.

| Phase | Name | Status | Date | Gate evidence |
|---|---|---|---|---|
| 0 | Reset and Audit | PASSED | 2026-12-08 | docs/evidence/PHASE-0/ |
| 1 | Prove | PASSED | 2026-12-08 | docs/evidence/PHASE-1/ |
| 2 | Thin Slice (M1) | PARTIAL | 2026-12-09 | docs/evidence/PHASE-2/ (diagnose self-test, check-no-fakes, unit tests, clipboard test; E2E human run WAITING ON USER) |
| 3 | Live Flow (M2) | NOT STARTED | | |
| 4 | Judgment (M3) | NOT STARTED | | |
| 5 | Safe and Light (M4) | NOT STARTED | | |
| 6 | Presence (M5) | NOT STARTED | | |
| 7a | Voice detection and endpoint tuning | NOT STARTED | | |
| 7b | Second pass | NOT STARTED | | |
| 7c | Noise cleaner | NOT STARTED | | |
| 7d | Voice lock | NOT STARTED | | |
| 7e | Confidence display | NOT STARTED | | |
| 8 | Personalize | NOT STARTED | | |
| 9 | Ship and Portfolio (M6) | NOT STARTED | | |

---

## Phase 0: Reset and Audit

**Memory line:** clean the ground and make faking impossible.

- [ ] Repo moved outside OneDrive, dependencies reinstalled
- [ ] Existing tests run with real output saved
- [ ] `docs/audit.md` written (keep, rewrite or delete for every package and file)
- [ ] Unsupported spike reports quarantined
- [ ] `tools/check-no-fakes`, `npm run diagnose` skeleton, Windows CI job, corrected `.gitignore`
- [ ] Evidence folders and index created

### Prompt

```text
ROLE: You are a senior staff engineer doing Phase 0 (Reset and Audit) of TalkLock. The first build marked phases PASSED while the running app used fakes. Your job is to establish the truth and make that failure impossible to repeat.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 1 (infrastructure contract), 3 (lessons and guards), 5, 10 "Phase 0" and 11 (evidence ledger). Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: None.

GOAL: Complete Phase 0 exactly as written in @implementation-plan.md.

TASKS:
1. Move the repository to a path outside OneDrive such as C:/dev/talklock. Copy, verify, keep the original until verified, and reinstall node_modules in the new location (never copy it). Tell the user before deleting anything.
2. Run the existing build and tests. Save the real output to docs/evidence/PHASE-0/.
3. Audit every package and file. Write docs/audit.md with keep, rewrite or delete for: contracts, session state machine, core pipeline modules, fakes, engine worker and supervisor, platform hotkey and injector, desktop main process, setup page, audio renderer and worklet, and the old spike reports. For each, state what is real and what is simulated, with file evidence.
4. Set every old tracker status to REOPENED. Move spike reports that lack raw data into docs/_quarantine/ with a README explaining why.
5. Add the guards: tools/check-no-fakes (fails if production code imports Fake, Mock or Simulate classes), a runtime refusal when a fake is active, an `npm run diagnose` skeleton that prints each active implementation via describe(), a Windows CI job that installs, type-checks, lints and tests, and the .gitignore entries for *.wav, *.onnx, models/, fixtures/audio/, voiceprint*, .env.
6. Create docs/evidence/ with an EVIDENCE.md index template.

CONSTRAINTS: Do not build product features. Do not delete anything without telling the user. Honor R3 to R15.

GATE: tests ran and output is saved; check-no-fakes demonstrably fails when a fake is seeded and passes when removed (save both outputs); the repo is outside OneDrive; docs/audit.md and the reset tracker exist.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 1.
```

---

## Phase 1: Prove

**Memory line:** measure before building.

- [ ] Benchmark harness built and scorer verified
- [ ] Candidates B and C (and D1, E if time) benchmarked
- [ ] Addon loads in an Electron child process and in a packaged build
- [ ] Microphone worklet capture proven
- [ ] Hotkey chord tests and double-tap detector
- [ ] Paste matrix and 50-run clipboard test
- [ ] Non-focus overlay pill
- [ ] Hotword API and per-token probability inspection
- [ ] CPU and RAM profile, plugged in and on battery
- [ ] Decision record signed

### Prompt

```text
ROLE: You are a senior staff engineer running Phase 1 (Prove) of TalkLock. This phase produces measured evidence and decisions on the real laptop, not product code.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 1, 2 (decisions D2 to D8), 6 (performance budget), 8 and 10 "Phase 1". Also use the R&D Benchmark Specification for corpus design, latency definitions, metrics and run protocol. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 0 is PASSED in the tracker in @todo.md.

GOAL: Complete Phase 1 so that the recognizer, thread count, chunk size, hotkey chord and injector method are chosen from evidence on this machine, with locked thresholds.

TASKS:
1. Build the standalone harness (outside the TalkLock app): model fetch with real download and SHA-256 lock, corpus preparation, deterministic noise mixer, benchmark runner, scorer with one fixed text normalizer, resource monitor, report generator. Prove the scorer on a tiny sample with a hand-computed WER.
2. Pin one exact sherpa-onnx-node version (2.0.0 or later; read the release notes of newer 2.0.x releases first) and one Node LTS version.
3. Run the benchmark for candidates B (streaming Zipformer en-2023-06-26 int8) and C (Nemotron 0.6B int8 at 160 and 560 ms) at minimum. Add D1 (Moonshine v2 via sherpa, offline on VAD-cut segments) and E (Parakeet-Unified via its sherpa export) if time allows. Verify licences and record file hashes. Use lean mode if the user approved it in section 14 of the plan, otherwise the full specification.
4. Spikes on the real laptop: addon in an Electron child process and in a packaged build; AudioWorklet capture at 16 kHz mono with a dropout check; global hotkey hold and release for each candidate chord, including an explicit Alt + Space conflict test, plus a double-tap detector and antivirus observations; paste matrix (Notepad, VS Code, a terminal, the ChatGPT and Claude web message boxes, an elevated window) and a 50-run clipboard save, paste, restore test; a frameless, non-focusable overlay that never steals focus; active-window library comparison; hotword API inspection of the pinned package typings and source, then a control-versus-hotword run on the dev split with false-insertion checks; per-token probability inspection; CPU and RAM profile plugged in and on battery.
5. Write the decision record: recognizer, threads, chunk size, hotkey, injector method, and whether hotwords and confidence are usable. Lock the thresholds in section 6 of the plan (PROPOSED values stay unless the user changed them).

CONSTRAINTS: Anything needing a human (recording, key presses, permissions, switching the network off, running on battery) is delivered as a ready-to-run script plus exact steps, marked WAITING ON USER, with the exact files to paste back. Never invent results. Do not change TalkLock app code except throwaway spike code in the harness folder.

GATE: every spike has a pass or fail result file in docs/evidence/PHASE-1/; the benchmark JSON results exist; the decision record is written and awaits the user's sign-off; describe() data for the chosen recognizer is recorded.

FINISH: Follow the Finish Protocol in @todo.md. If any item is WAITING ON USER set the phase to PARTIAL and list exactly what to run. Stop. Do not start Phase 2.
```

---

## Phase 2: Thin Slice (M1)

**Memory line:** the smallest real thing that works end to end.

- [x] Real recognizer in the Engine child process, supervised
- [x] Real microphone capture through the preload bridge
- [x] Real hold-to-talk hotkey
- [x] Real injector with clipboard save and restore
- [x] Minimal tray and `npm run diagnose` with a real self-test
- [x] End-to-end dictation evidence in three apps

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 2 (Thin Slice) of TalkLock. The goal is the smallest vertical slice that really works end to end on this laptop.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 1, 3, 4, 5, 6 and 10 "Phase 2". Use the Phase 1 decision record in docs/decision-log.md and docs/evidence/PHASE-1/. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 1 is PASSED in the tracker in @todo.md and the decision record is signed by the user.

GOAL: Implement Phase 2 completely: hold the chosen hotkey, speak, release, and the real recognized text is pasted at the cursor in the app that had focus.

TASKS:
1. Engine child process hosting the recognizer chosen in Phase 1 through the Recognizer contract, with the chosen threads and below-normal priority, a supervisor that restarts it after a crash, and describe() implemented.
2. Audio capture in a sandboxed hidden renderer using getUserMedia and an AudioWorklet that delivers 16 kHz mono frames through a minimal preload and contextBridge API. Open the microphone only while LISTENING.
3. The real hotkey source for the chosen chord, with hold and release, using the library and settings proven in Phase 1.
4. The real injector: capture the focused window at key press, re-check before pasting, save the clipboard, paste, wait for the target to read it, restore the clipboard, and return 'pasted', 'typed', 'clipboard-only' or 'refused'. Refuse elevated windows with a clear message.
5. A minimal tray icon and a state indicator. State changes come only from real events, never from timers.
6. `npm run diagnose`: print every active implementation and run a self-test that transcribes a bundled test clip with the real model and prints the text.
7. Behavior for this phase: paste the final text on key release. Streaming comes in Phase 3.
8. Write an end-to-end checklist for the user covering Notepad, VS Code and a browser message box.

CONSTRAINTS: No fakes in the production path (tools/check-no-fakes must pass and the app must refuse to start with a fake). New renderer code must not use nodeIntegration or disable contextIsolation. No network at runtime. Honor R3 to R15.

GATE (evidence files required): diagnose output showing real implementations and the real self-test transcript; end-to-end dictation in Notepad, VS Code and a browser message box (WAITING ON USER for the human run, with exact steps); clipboard preserved in a repeat test; the Windows CI job and check-no-fakes green.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 3.
```

---

## Phase 3: Live Flow (M2)

**Memory line:** it types while you talk.

- [ ] Streaming partials and the stable-word rule
- [ ] Incremental insertion method proven safe
- [ ] Endpointing, hands-free mode, Esc and long-pause stop
- [ ] Safe "scratch that"
- [ ] Latency measured per the specification

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 3 (Live Flow) of TalkLock.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 4 (state machine), 5, 6 and 10 "Phase 3", and the latency definitions in the R&D Benchmark Specification. Use the Phase 1 decision record. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 2 is PASSED in the tracker in @todo.md.

GOAL: Implement Phase 3 completely: words appear at the cursor while the user is still speaking, without duplicates, drops or wrong-window typing.

TASKS:
1. Stream partial and final hypotheses from the Engine to the main process.
2. Implement the stable-word rule in packages/core: release a word after two consecutive updates agree; the final update releases the rest. Unit-test it with scripted sequences, including a flickering word that never stabilizes.
3. Implement incremental insertion using the method Phase 1 proved safe (for example batches of newly stable words at a measured minimum interval). Re-check the focused window before every insertion. Never leave the clipboard changed afterwards.
4. Implement endpointing, hands-free mode (double-tap latches, tap or Esc stops, a configurable long pause stops), and a safe 'scratch that' that only removes what this session inserted and only when the focus is unchanged; otherwise refuse with a notice.
5. Add the latency instrumentation from the specification (t0 to t4) and report median and slowest 5 percent over at least 30 utterances.

CONSTRAINTS: Reuse the existing session state machine. Do not add word-list, punctuation or hotword logic (Phase 4). No timers driving state. Honor R3 to R15.

GATE (evidence files required): latency report that meets section 6 of the plan, or an explicit written miss with measurements; a 3-minute continuous dictation with no duplicated or dropped words; a focus-change test proving no wrong-window insertion; clipboard safety repeat test; all earlier tests green on Windows CI.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 4.
```

---

## Phase 4: Judgment (M3)

**Memory line:** clean text that learns your words.

- [ ] Personal word list and sound-alike matcher
- [ ] Spell mode and deterministic corrections
- [ ] Punctuation (native or rules, per Phase 1)
- [ ] Hotwords if Phase 1 proved them
- [ ] Conformance suite and accuracy report

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 4 (Judgment) of TalkLock. This phase is mostly pure TypeScript logic with heavy testing.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 2 (D6 to D8), 4 (TextStage and Segment), 7 and 10 "Phase 4". Use the Phase 1 decision record for the punctuation choice and the hotword and confidence findings. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 3 is PASSED in the tracker in @todo.md.

GOAL: Implement Phase 4 completely: clean, personalized text that does not rewrite correct words.

TASKS:
1. Personal word list (JSON in the app data folder, editable, versioned) and a sound-alike matcher (edit distance plus phonetic codes) with a conservative minimum similarity. Unit-test that it does not rewrite correct common words.
2. Spell mode (say 'spell' then letters to assemble a word exactly) and deterministic replacement rules.
3. Punctuation: use the native output if Phase 1 showed it beats the rule baseline on the punctuated references; otherwise implement the rules (capital after a full stop, comma at a medium pause, full stop at a long pause, configurable lengths).
4. Wire hotwords through the Engine only if Phase 1 proved them (control versus hotword, no false insertions). Otherwise skip and log it.
5. Build the conformance suite from recorded recognizer outputs stored as text (no audio committed) with expected final text. Run it on every change.
6. Produce an accuracy report on the held-out set: raw recognizer output versus pipeline output, with real numbers and error breakdown.

CONSTRAINTS: packages/core must not import Electron or native modules. The pipeline must work with all optional slots off. No LLM, and no network. Honor R3 to R15.

GATE (evidence files required): conformance suite output (green); accuracy report with real numbers; zero wrong word-list substitutions on the control sentences; all earlier tests green on Windows CI.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 5.
```

---

## Phase 5: Safe and Light (M4)

**Memory line:** friendly to Windows and to you.

- [ ] Hardening table complete, old windows retrofitted
- [ ] Resource rules applied (threads, priority, idle unload, power profiles)
- [ ] Soak, network-off, clipboard and microphone lifecycle tests
- [ ] Windows Defender scan evidence

### Prompt

```text
ROLE: You are a senior staff engineer and security-minded reviewer implementing Phase 5 (Safe and Light) of TalkLock.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 1 (infrastructure contract), 5 (security and safety guardrails), 6 (performance budget) and 10 "Phase 5". Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 4 is PASSED in the tracker in @todo.md.

GOAL: Implement Phase 5 completely so the tool is demonstrably safe, private and light on this laptop.

TASKS:
1. Complete every row of the security table in section 5: contextIsolation on, nodeIntegration off and sandbox on for all windows (retrofit the old ones), a single minimal preload API, an IPC allow-list with validated payloads and sender checks, a strict Content Security Policy, blocked new windows and navigation, microphone permission only for the audio window. Check the current Electron security guidance first.
2. Keyboard hook discipline: act only on the configured hotkey and Esc; never store, log or transmit other keys. Add a test that the hook module has no persistence or network imports.
3. Resource rules: 2 recognizer threads by default, below-normal priority, idle unload after a configurable time, power profiles (smaller model on battery, larger when plugged in) if Phase 1 data supports them, and a memory ceiling with a clear failure message.
4. Prove: microphone closed when not LISTENING; clipboard safety over 50 runs; no network traffic at runtime (run with the network disabled); no audio on disk; delete-all works.
5. Soak test: 60 minutes of continuous use with CPU, RAM and dropped-frame logging, on both power modes.
6. Supply chain: npm audit in CI, exact versions, a short review note on the two native modules.
7. Scan the built app with Windows Defender and record the result. Never weaken security to avoid a warning.

CONSTRAINTS: Do not add user features. Never disable antivirus or security settings and never require admin rights. Honor R3 to R15.

GATE (evidence files required): one proof file per row of section 5; performance results meeting section 6 on battery and plugged in (or an explicit written miss); the 60-minute soak log; the Defender scan result; all earlier tests green on Windows CI.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 6.
```

---

## Phase 6: Presence (M5)

**Memory line:** it feels like a finished tool.

- [ ] Floating pill, tray menu
- [ ] Settings window
- [ ] History window with teach-the-word-list
- [ ] First-run setup with real download and checksum
- [ ] Autostart and delete-all

### Prompt

```text
ROLE: You are a senior staff engineer and product-minded UI engineer implementing Phase 6 (Presence) of TalkLock with React.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 2 (D12), 5 and 10 "Phase 6". Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 5 is PASSED in the tracker in @todo.md.

GOAL: Implement Phase 6 completely: the interface that makes the working pipeline pleasant to use every day.

TASKS:
1. Floating pill (React, non-focusable, shown without activating): idle, listening, hands-free badge, and a short summary of what was typed. Subscribe to the real session state; never duplicate its logic.
2. Tray menu: start or stop hands-free, settings, history, quit.
3. Settings: shortcut (with conflict warnings), microphone, model and profile choice, pause length, optional-slot switches (default off), and a word list editor with import and export.
4. History window: recent dictations with timestamps (optional, can be turned off). Show doubtful words only if confidence data exists. Tapping a word offers alternatives and teaches the word list. Replacing text already pasted is out of scope unless it is proven reliable; log it to the backlog otherwise.
5. First-run setup: explain permissions, request microphone access, download the chosen model with a REAL download, progress and REAL SHA-256 verification (refuse on mismatch), then run a test dictation.
6. Autostart option and one-click delete-all (history, word list, voiceprint if present).
7. Keyboard accessible, readable at default Windows scaling, reduced-motion friendly.

CONSTRAINTS: No new recognition logic. The only network use is the explicit model download. All settings go through the single validated config schema. New windows follow the hardened pattern from Phase 5. Honor R3 to R15.

GATE (evidence files required): a first-run walkthrough on a fresh profile with screenshots (WAITING ON USER for the human run); word list persists across restart and delete-all really removes data (tests); a test that a tampered download is rejected; all earlier tests green on Windows CI.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 7a.
```

---

## Phase 7a: Voice detection and endpoint tuning

**Memory line:** silence never becomes words.

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 7a (voice detection and endpoint tuning) of TalkLock. This is a gated optional improvement.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 2 (D9), 6, 7 and 10 "Phase 7". Use the silence and nuisance results from Phase 1. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 6 is PASSED in the tracker in @todo.md.

GOAL: Reduce false text and cut-off words using a tuned speech gate and endpoint settings, only if it measurably helps.

TASKS:
1. Verify the voice-detection model available through the pinned sherpa-onnx-node (for example Silero VAD) loads in the Engine process; record its licence and speed.
2. Implement it as a Slot behind a switch with a latency timer and a kill switch. Tune endpoint rules against the silence and nuisance set and the user's pause habits.
3. Re-run the silence suite (including the 10-minute room-tone clip) and the dictation sets with the slot off and on. Report inserted words, cut-off words, WER and added latency with real numbers.
4. Adopt by default only if inserted words drop and WER and latency stay within section 6. Otherwise leave it off and log why.

CONSTRAINTS: All earlier tests must pass with the slot off. Honor R3 to R15.

GATE (evidence files required): on versus off report with numbers and a logged decision; earlier tests green.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 7b.
```

---

## Phase 7b: Second pass

**Memory line:** a stronger look at each finished sentence, only if the CPU can afford it.

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 7b (second pass) of TalkLock. This is a gated optional improvement.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 1, 2 (D9), 6, 7 and 10 "Phase 7". Use the Phase 1 results for candidates D1 and E. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 7a is PASSED or recorded as decided-off in the tracker in @todo.md.

GOAL: Decide with data whether re-decoding each finished utterance with a stronger offline model improves accuracy enough to justify the extra CPU, memory and delay on this laptop.

TASKS:
1. Prototype the second pass in the Engine process with a bounded audio buffer. Run it only after the endpoint, never concurrently with the live pass, and never beyond the memory ceiling.
2. Define how a correction is applied: replace only words in the not-yet-inserted tail, or show the improved text in history only. Never rewrite text already pasted without a proven safe method.
3. Measure on the held-out set: WER and term accuracy for live only versus live plus second pass; added latency; CPU and RAM peaks on battery and plugged in.
4. Adopt only if the gain is clear and section 6 still holds. Otherwise leave it off and log why.

CONSTRAINTS: Optional slot behind a switch with a kill switch. Earlier tests pass with it off. Honor R3 to R15.

GATE (evidence files required): comparison report with numbers and a logged decision.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 7c.
```

---

## Phase 7c: Noise cleaner

**Memory line:** the cleaner stays on only if it measurably helps.

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 7c (noise cleaner) of TalkLock. This is a gated optional improvement.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 2 (D9), 4 (Slot contract), 6 and 10 "Phase 7". Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 7b is PASSED or recorded as decided-off in the tracker in @todo.md.

GOAL: Add a noise cleaner slot and keep it enabled only if recognition on noisy speech improves.

TASKS:
1. Verify, do not assume, that a small denoiser (for example GTCRN) can run through the pinned sherpa-onnx-node in the Engine process. If not, evaluate a simple spectral-gating fallback and record both outcomes.
2. Implement it as a Slot behind a switch, default off, with a latency timer and a kill switch.
3. Use the noisy sets (synthetic 20, 10 and 5 dB mixes and the real fan session). Report WER and added latency with the slot off and on.
4. Enable by default only if WER on noisy speech drops and WER on clean speech does not rise, within section 6.

CONSTRAINTS: Never change the audio contract. Earlier tests pass with the slot off. Honor R3 to R15.

GATE (evidence files required): A/B report with numbers and a logged decision.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 7d.
```

---

## Phase 7d: Voice lock

**Memory line:** listen only to you, with error rates you can see.

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 7d (voice lock) of TalkLock. This is a gated optional improvement. A voiceprint is biometric data and must be handled with care.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 2 (D9), 4, 5, 6 and 10 "Phase 7". Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 7c is PASSED or recorded as decided-off in the tracker in @todo.md.

GOAL: Add voice lock so the tool ignores other voices, and enable it only if measured error rates meet the targets the user confirms.

TASKS:
1. Verify, do not assume, that a speaker-embedding model (for example WeSpeaker or TitaNet through sherpa-onnx) runs in Node on this CPU. Record model size, licence and speed. Also record whether an isolation model that removes other voices is feasible; treat it as an experiment.
2. Implement enrollment from several clean sentences (very short enrollment degrades quality), store the voiceprint locally only, and provide one-click deletion.
3. Implement the Slot: compare each speech segment with the voiceprint, drop non-matching segments before recognition, hold the first words back while verifying, and keep a session lock after the first match. Add a latency timer and a kill switch.
4. Record evaluation clips: your normal, quiet and tired voice, different microphone distances, and other people, TV or video speech, and overlapped speech. Provide the recording script and mark WAITING ON USER for the human part.
5. Tune the cut-off on these clips (cut-offs are model-specific; never copy another project's). Report false-reject and false-accept rates with real numbers. State plainly that overlapping speech remains the hard case.
6. Enable by default only if both rates meet the user's targets (the plan suggests 95 percent or better as a starting point). Otherwise leave it off and log why.

CONSTRAINTS: The voiceprint is never uploaded, logged or committed. Earlier tests pass with the slot off. Honor R3 to R15.

GATE (evidence files required): false-reject and false-accept report and a logged decision; a test that deletion removes the voiceprint; earlier tests green.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 7e.
```

---

## Phase 7e: Confidence display

**Memory line:** doubtful words are shown only where it is honest to show them.

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 7e (confidence display) of TalkLock. This is a gated optional improvement.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 2 (D8, D12), 4 and 10 "Phase 7". Use the Phase 1 findings on whether per-token probabilities reach the Node result. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 7d is PASSED or recorded as decided-off in the tracker in @todo.md.

GOAL: Decide with data whether word-level doubt can be shown honestly in the history window, and implement it only if it can.

TASKS:
1. Confirm from the pinned package and a real run that per-token probabilities exist in the result, are finite and align with tokens. If not, record the result and stop with a logged no-go.
2. Aggregate token scores into word scores (for example the lowest token probability in the word). Calibrate with a small model on the dev split and score how well it predicts wrong words on the held-out split (for example area under the ROC curve).
3. If the score is clearly better than chance and stable, mark doubtful words in the history window only. Never claim a percentage of correctness; show 'unsure' with the measured precision from your evaluation.
4. Tapping a doubtful word continues to teach the word list (Phase 6).

CONSTRAINTS: Nothing is drawn inside other apps. No misleading numbers. Honor R3 to R15.

GATE (evidence files required): probability inspection output, calibration report with numbers, a logged decision.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 8.
```

---

## Phase 8: Personalize

**Memory line:** it gets better for you without risky training.

### Prompt

```text
ROLE: You are a senior staff engineer implementing Phase 8 (Personalize) of TalkLock.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 1 (R-I9), 7, 8 (fine-tuning and personalization policy) and 10 "Phase 8". Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phase 7e is PASSED or recorded as decided-off in the tracker in @todo.md.

GOAL: Use the user's own corrections to improve results through safe means, and decide with data whether any fine-tuning is justified.

TASKS:
1. Capture the user's corrections from the history window into the word list and the hotword list, with review and one-click undo.
2. With the user's consent, build a personal evaluation set from corrected history (text only by default; audio only if the user explicitly opts in, stored locally and gitignored).
3. Run a recurring error analysis on the held-out and personal sets. Write docs/gap-analysis.md: which errors remain after the word list, hotwords and every adopted slot.
4. Apply the fine-tuning gate from section 8: recommend a fine-tune only if a measured gap remains that cheaper steps cannot close. If recommended, write a plan that keeps training off this laptop, uses a small adapter first, requires explicit opt-in for any cloud use of the user's voice (public data such as Svarah is the alternative), requires export to a format sherpa-onnx loads, and requires passing the same laptop gates and beating the baseline on the held-out set. Do not run any training in this phase.

CONSTRAINTS: No training on this machine. No audio upload. Honor R3 to R15.

GATE (evidence files required): gap analysis with numbers and a written go or no-go decision.

FINISH: Follow the Finish Protocol in @todo.md and stop. Do not start Phase 9.
```

---

## Phase 9: Ship and Portfolio (M6)

**Memory line:** installable by you, understandable by anyone.

### Prompt

```text
ROLE: You are a senior staff engineer and release engineer implementing Phase 9 (Ship and Portfolio) of TalkLock.

SOURCE OF TRUTH: Read @implementation-plan.md in full first. Focus on sections 9 (deployment policy), 10 "Phase 9", 11 and 13. Follow the Operating Rules and Finish Protocol in @todo.md.

PRECONDITION: Phases 0 to 6 and 8 are PASSED, and each of 7a to 7e is PASSED or recorded as decided-off, in the tracker in @todo.md.

GOAL: Implement Phase 9 completely: a clean user profile can install and dictate, the documentation matches reality, and the free public presence is ready.

TASKS:
1. Packaging: electron-builder configuration and a GitHub Actions workflow that builds the Windows installer. Verify the native modules load in the packaged build. Document the one-time SmartScreen warning for unsigned builds and the run-from-source alternative.
2. Tagged release preparation with SHA-256 checksums and release notes.
3. README: what it is, install, first run, shortcuts, the honest limits, and how to turn each optional slot on.
4. Benchmark report containing every real number gathered in earlier phases, the final decision log, and the gap analysis, with links to the evidence files.
5. Demo script and shot list (do not invent a recording).
6. Static demo site: create /site with the interactive workflow demo pages the user provides (ask the user to place them there if missing; do not invent them), plain static files ready for any free static host. Keep in-browser dictation out of scope.
7. A one-week daily-use log template that records time saved, crashes and paste success rate.

CONSTRAINTS: Do not claim numbers that were not measured. Do not add features. Never commit models, recordings, voiceprints or secrets. Honor R3 to R15.

GATE (evidence files required): a clean-profile install and dictation (WAITING ON USER for the human run, with exact steps); the full test suite green on Windows CI; the README, benchmark report, decision log and demo script exist and match reality; the site is ready to deploy; the release is prepared.

FINISH: Follow the Finish Protocol in @todo.md. Then print a short project summary: what was built, what was measured, and what was deliberately left out. Stop.
```

---

## Utility prompts

### Resume a phase

```text
Go to @todo.md and resume Phase N. Read @implementation-plan.md and the Phase N section of @todo.md. Inspect the repo and the checklist to see what is really done, with evidence. Do not redo finished work. Finish the rest, run the gate, and follow the Finish Protocol.
```

### Re-verify a phase

```text
Go to @todo.md and re-verify Phase N. Read @implementation-plan.md and the Phase N section of @todo.md. Do not change code. Re-run the tests and every gate check, report real results, and update the tracker only if the evidence changed.
```

### Show status

```text
Go to @todo.md and show status. Print the tracker, list everything marked WAITING ON USER with exact steps and what to paste back, run `npm run diagnose` if it exists and report which implementations are real, and state which phase to run next.
```
