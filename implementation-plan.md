# Dictation Tool: End-to-End Implementation Plan (Local-First)

This plan turns the agreed workflow into eight phases. Each phase ends with something you can run, a test that must pass, and a one-line summary so you always remember what exists. Version 1 runs on your own laptop, is free, uses no LLM, and sends no audio anywhere.

## 0. Rules that keep the build conflict-free

1. **Contracts first.** Every part talks to its neighbours only through the small TypeScript interfaces in section 4. A phase may add to a contract. It may not change one without a version bump and a note in the decision log.
2. **One owner per concern.** Hotkeys live in one module, pasting in one, recognition in one, text rules in one. No module reaches into another's internals.
3. **Pure core.** The text logic (stability rule, word list, spell mode, punctuation, session state machine) is plain TypeScript with no Electron or Node-native imports. That keeps it testable and reusable for a later web version.
4. **Optional slots stay optional.** The noise cleaner, voice lock and punctuation model sit behind switches. The tool must work with all of them off.
5. **Pin everything.** Lockfile committed, exact versions for native modules and models, one Node version for the whole repo.
6. **Test before moving on.** A phase is done only when its exit gate passes and the earlier phases' tests still pass.
7. **Decision log.** One markdown file. Every choice gets a line: what, why, date, evidence.

## 1. Scope

**In version 1:** hold-to-talk and hands-free dictation into whatever app has your cursor; streaming recognition while you speak; stable-word release; personal word list; spell mode; scratch that; rule-based punctuation; a small floating pill and tray icon; settings; local history.

**Optional slots (each behind a gate):** noise cleaner, voice lock, punctuation model.

**Not in version 1:** cloud recognition, any LLM, mobile, a browser extension, a hosted server. A static demo site comes in the last phase.

## 2. Stack decision, validated

The stack is **TypeScript everywhere, Node.js, Electron as the desktop shell, React for the interface.**

**What the research showed.** I did not survey popularity statistics, so I cannot claim this is the most common choice. What I verified is feasibility:

- An open-source dictation app already exists that is built with Electron, React, TypeScript and sherpa-onnx, runs offline on CPU, triggers dictation by keyboard shortcut, and lists a streaming English model with a 560 ms latency profile (NVIDIA Open Model License).
- Another open-source Electron push-to-talk app uses uiohook-napi for hold detection, with a 50 ms debounce.
- The sherpa-onnx Node package exposes a streaming recognizer (create a stream, feed audio, decode while ready, read the result, detect an endpoint, reset). Its own example reports a real-time factor of about 0.035 on a short file.

| Concern | Choice | Why (evidence) | Main risk | Fallback |
| --- | --- | --- | --- | --- |
| Language | TypeScript, strict mode | One language for core, engine, desktop and UI | none significant | none needed |
| Shell | Electron | Main process can run the hotkey hook, clipboard and tray; renderers run React and Web Audio | Large install size (about 200 MB in one comparison) | Tauri (smaller, needs Rust) |
| UI | React in Vite-style build | Matches your stated preference; used by the verified dictation app | Build tooling versions | Plain HTML for the pill |
| Recognition | sherpa-onnx-node, streaming recognizer, in a separate Node child process | Streaming API verified; a separate process isolates native-module and crash problems and keeps the UI responsive | Native module must load in the packaged app | Python sidecar running the same models |
| Microphone | Renderer getUserMedia plus an AudioWorklet that downsamples to 16 kHz mono and sends PCM to the main process | Common verified pattern; keeps macOS permission with the app bundle | macOS permission and entitlement pitfalls in packaged builds | Native audio addon in the child process |
| Hotkey | uiohook-napi (global key down and key up) | Verified to emit both events and to work as push-to-talk in Electron. Electron's own globalShortcut gave inconsistent key-up behaviour on macOS and Linux in a reported test, so it is not used for hold | Needs macOS Input Monitoring or Accessibility permission; blind to elevated windows on Windows; one project reported an antivirus heuristic flagging a Windows low-level hook | Polling the key state after a registered hotkey press (Windows) |
| Paste | Electron clipboard, then a simulated paste keystroke (uiohook-napi also exposes key simulation) | Dependable method in dictation tools; clipboard restore must wait for the target app to read it | Admin windows, Wayland, password fields | Direct key typing; leave text on clipboard and say so |
| Overlay pill | Frameless, transparent, always-on-top, non-focusable Electron window shown without activating | Options exist in Electron | On Windows transparency needs a frameless window and non-focusable also hides it from the taskbar; Linux behaves differently | Tray-only status |
| Active window check | Candidate libraries only (for example active-win or get-windows) | Not yet verified | Library choice unproven | Skip the check and warn |
| Storage | JSON files in the app data folder | Simple, editable, local | none | none |
| Tests | Vitest (candidate) plus recorded-audio conformance tests | Standard for TypeScript | none | Jest |
| Packaging | electron-builder, built by GitHub Actions | Used by the verified dictation app; unsigned CI builds are normal for personal use | Unsigned apps trigger one-time OS warnings | Run from source |

**Models.** One mandatory: the streaming recognizer. The streaming English Zipformer, the Nemotron streaming model and the offline Parakeet model are candidates. Phase 0 picks by measurement, not by blog numbers. Optional: GTCRN cleaner, a speaker-embedding model for voice lock, and the English punctuation model. Whether each is reachable from the Node API is **not yet verified**, so each gets a Phase 0 or Phase 6 spike.

## 3. Architecture at a glance

```
Electron main process (Node)
  hotkey service (uiohook-napi) -> session state machine (core)
  injector (clipboard + paste keystroke, focus check)
  tray, settings window, history (React)
  overlay pill window (React, non-focusable)
  engine host -> spawns and supervises the Engine process
  config + word list store (JSON in app data)

Hidden audio renderer
  getUserMedia -> AudioWorklet -> 16 kHz mono PCM frames -> main -> Engine

Engine process (Node child process)
  sherpa-onnx-node: [cleaner*] -> speech gate -> [voice lock*] -> streaming recognizer
  emits: partial words, final words, endpoint

core package (pure TypeScript)
  stability rule, trust layer (word list, sound-alike fix, spell mode,
  scratch that, punctuation rules), session state machine

* optional slot, off by default until it passes its gate
```

**Session states:** IDLE, ARMED, LISTENING, VERIFYING (voice lock only), LOCKED, FLUSH, back to IDLE. Hands-free adds a latch flag: double-tap sets it, a tap or Esc clears it, a long pause clears it.

## 4. Contracts

```ts
interface AudioFrame { samples: Float32Array; sampleRate: 16000; tMs: number }

interface Word { text: string; conf?: number; startMs: number; endMs: number }
interface Hypothesis { words: Word[]; endpoint: boolean }

interface Recognizer {
  start(): void
  push(frame: AudioFrame): void
  on(event: 'partial' | 'final', cb: (h: Hypothesis) => void): void
  stop(): void
}

interface Segment { text: string; tier: 'sure' | 'repaired' | 'unsure'; raw: string }
interface TextStage { process(h: Hypothesis, ctx: SessionContext): Segment[] } // pure

interface HotkeySource {
  onDown(cb: () => void): void
  onUp(cb: (heldMs: number) => void): void
}

interface Injector {
  captureTarget(): TargetWindow
  insert(text: string, target: TargetWindow): Promise<'pasted' | 'typed' | 'clipboard-only' | 'refused'>
}

interface Slot<I, O> { id: string; enabled: boolean; process(input: I): O } // cleaner, voice lock
```

`conf` is optional because it is not yet verified that the recognizer exposes per-word scores. When absent, confidence marking is simply off.

## 5. Repository layout

```
/packages/core        pure text logic and state machine (no Electron)
/packages/engine      recognizer host, speech gate, optional slots
/packages/platform    hotkey, injector, active-window adapters per OS
/apps/desktop         Electron main, tray, settings, pill, audio renderer
/fixtures             recorded clips with expected text (conformance set)
/docs                 decision log, benchmark report, spike reports
/tools                benchmark and latency scripts
```

## 6. The phases

### Phase 0: Prove (spikes, no product code)

**One-line memory:** we proved every risky piece works on this laptop before building on it.

- S0: pin Node, run the sherpa-onnx-node streaming example on a recorded file and note speed.
- S1: recognizer shootout on at least 20 of your own sentences (include technical terms and names): streaming Zipformer, Nemotron streaming, and Parakeet segmented by pauses. Record word error, delay, and whether per-word scores are available.
- S2: load the recognizer inside an Electron child process, package with electron-builder, and run the packaged app.
- S3: capture the microphone in a renderer with an AudioWorklet at 16 kHz; check for dropouts; handle macOS permission if applicable.
- S4: hotkey hold and release with uiohook-napi; test Alt + Space conflicts with the OS; test double-tap timing; note antivirus reaction and elevated-window blindness.
- S5: paste matrix: Notepad or TextEdit, ChatGPT and Claude web boxes, VS Code, a terminal, an admin window; test clipboard restore 50 times.
- S6: overlay pill that never steals focus.
- S7: choose the active-window library.
- S8: decide which operating system is the primary target and write down what is out of scope (Linux Wayland has no global key listening for apps).

**Exit gate:** a spike report with pass or fail for each item, the recognizer chosen with numbers, and the stack either confirmed or the named fallback adopted. Nothing else starts until this is signed off.

### Phase 1: Skeleton

**One-line memory:** an empty but fully wired app with fake parts and green tests.

- Monorepo, strict TypeScript, lint, formatter, lockfile, CI that runs tests.
- All contracts from section 4 as code. Fake implementations for audio, recognizer, hotkey and injector.
- Session state machine in core with unit tests for every transition, including hands-free latch and Esc.
- Config schema in one place, validated on load.
- App launches to a tray icon and a placeholder pill driven by the fake pipeline.

**Exit gate:** tests green in CI; app launches; a scripted fake session moves through every state.

### Phase 2: Ears

**One-line memory:** you talk and see live text in a debug window.

- Real microphone capture to 16 kHz mono frames, sent to the Engine process.
- Engine process hosts the chosen recognizer, restarts itself if it crashes, and reports health.
- Partial and final words stream to a debug window with timestamps.
- Latency harness: key press to first partial, speech end to final, logged with median and slowest 5 percent.

**Exit gate:** you dictate three sentences and see correct live text; latency numbers are recorded; killing the Engine process recovers without restarting the app.

### Phase 3: Hands

**One-line memory:** your words land at your cursor in the apps you use.

- Real hotkey service: hold to talk, double-tap for hands-free, tap or Esc to stop, long pause to stop.
- Injector: capture the focused window at key press, re-check before pasting, paste, then restore the clipboard after the target has read it. If the focus changed, hold the text in the pill instead of typing into the wrong window.
- Per-OS adapters behind the contracts.
- Shortcut is configurable, with conflict detection.

**Exit gate:** the paste matrix from S5 passes on the primary OS; 50 consecutive runs never lose or corrupt your clipboard; wrong-window typing never happens in tests.

### Phase 4: Judgment

**One-line memory:** the text is clean, stable and learns your words.

- Stability rule: release a word after two consecutive updates agree.
- Trust layer in core: personal word list, sound-alike matcher (edit distance plus phonetic codes), spell mode, scratch that, rule-based punctuation (capital after full stop, comma at medium pause, full stop at long pause).
- Confidence marking only if Phase 0 showed scores are available; otherwise skipped.
- Conformance suite: recorded clips with expected text, run on every change.

**Exit gate:** conformance suite passes; a measured accuracy report on your own voice versus the raw recognizer; zero wrong word-list substitutions on the control clips.

### Phase 5: Presence

**One-line memory:** it looks and feels like a real tool.

- Floating pill: idle, listening, hands-free badge, summary of what was typed.
- Tray menu, settings window (shortcut, microphone, model, word list editor), history window.
- **Correction flow, redesigned for reality.** The demo underlined doubtful words inside the text box. A real tool cannot style text inside other apps. So version 1 shows doubtful words in the pill and in history, and tapping one teaches the word list for next time. Replacing text already pasted (undo and re-paste) is a spike, not a promise.
- Autostart option, first-run setup that downloads the model once and checks permissions.

**Exit gate:** a new user can install, grant permissions, dictate and fix a word using only the screens, without opening a terminal.

### Phase 6: Focus (optional slots, one at a time)

**One-line memory:** each extra quality feature earned its place with a measurement.

- 6a Noise cleaner: switch on only if word error on your noisy recordings drops.
- 6b Voice lock: enrollment from several clean sentences; per-segment match against your voiceprint; cut-off tuned on your own genuine and other-voice clips; first words held back while verifying. Gate: your own voice accepted and other voices rejected at rates you set in advance.
- 6c Punctuation model: switch on only if it beats the rules on your dictation.
- Each slot has a kill switch and a latency timer.

**Exit gate:** every enabled slot shows a measured benefit; the app still passes every earlier test with all slots off.

### Phase 7: Ship

**One-line memory:** installable by you, reproducible by anyone, shown to the world.

- electron-builder packages built by GitHub Actions for your primary OS first, others as available.
- Soak test: one hour of use with no memory growth or crashes.
- Privacy review: no network at runtime, voiceprint stored locally with one-click delete.
- README, benchmark report, decision log, short demo recording.
- Static demo site with the interactive workflow pages (free static hosting). An in-browser dictation demo is a stretch goal, limited by model file size on free hosts.

**Exit gate:** a clean machine can install the build and dictate; the documents exist; the demo site is live.

## 7. Test strategy

| Layer | What | When |
| --- | --- | --- |
| Unit | core logic, state machine, matcher | every change |
| Conformance | recorded clips with expected text through the whole text pipeline | every change |
| Latency | key press to first word, speech end to final | each phase, report median and slowest 5 percent |
| Injection matrix | the apps you really use | Phase 3 and before release |
| Soak | one hour continuous use | Phase 7 |
| Manual checklist | permissions, shortcut conflicts, clipboard safety | before release |

Proposed starting targets, to be set by you and measured, not assumed: key press to listening indicator under 100 ms; later words about 0.3 to 0.6 s after spoken; key release to final punctuation under 0.5 s; with voice lock on, first word about 1 to 1.5 s.

## 8. Risk register

| Risk | Likelihood | Effect | Mitigation |
| --- | --- | --- | --- |
| Native module will not load in the packaged app | Medium | High | S2 early; separate child process; Python sidecar fallback |
| Hotkey hook flagged by antivirus or blocked in admin windows | Medium | Medium | Test in S4; polling fallback; document the limit |
| Paste refused or corrupts clipboard | Medium | High | Focus check; wait before restore; clipboard-only fallback; 50-run test |
| Recognizer too slow or too inaccurate on your laptop | Medium | High | S1 shootout; smaller model; fewer slots |
| macOS permissions block mic or hotkey | Medium | Medium | Setup screen; entitlements checked in S2 and S3 |
| Alt + Space conflicts with the OS | Likely on Windows | Low | Configurable shortcut; conflict warning |
| Scope creep | High | High | Section 1 is the contract; extras wait for after Phase 7 |

## 9. Honest limits and open decisions

- No speech tool is 100 percent accurate. The goal is right where sure, honest where not, better as your word list grows.
- Which operating system is primary is decided in Phase 0. Linux on Wayland cannot be supported for global hotkeys or pasting.
- Per-word scores, speaker-embedding access and punctuation-model access from the Node API are unverified.
- Free GitHub Actions limits were not researched.
- Recognizer choice, shortcut default, long-pause length and all thresholds are set from your own measurements.

## 10. Phase memory card

| Phase | Name | One line |
| --- | --- | --- |
| 0 | Prove | every risky piece works on this laptop |
| 1 | Skeleton | empty app, fake parts, green tests |
| 2 | Ears | you talk, live text appears |
| 3 | Hands | words land at your cursor |
| 4 | Judgment | clean, stable text that learns your words |
| 5 | Presence | pill, tray, settings, history |
| 6 | Focus | optional quality slots, each measured |
| 7 | Ship | installable, documented, live demo |
