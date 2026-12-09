# TalkLock: Master Implementation Plan v2 (post-R&D)

Supersedes the first `implementation-plan.md`. Companion files: `todo.md` (phase prompts) and the R&D Benchmark Specification (measurement protocol, referenced in Phase 1).

**Purpose.** A free, private, local Windows dictation tool: hold a key, talk, and text appears where your cursor is. It exists to save you typing time when giving instructions to other tools, and it is a portfolio piece showing real engineering judgment.

**Honest status.** The desk research is complete. Nothing has been measured on your laptop yet. This plan therefore builds measurement in as early gates, instead of assuming results. A model is chosen only by evidence from your own voice and machine.

---

## 0. How to use this plan

1. This file is the single source of truth. `todo.md` holds one prompt per phase that points back here.
2. Phases run in order. A phase is PASSED only when its gate has saved evidence (section 11).
3. Anything only a human can do is marked WAITING ON USER with exact steps. Nothing is invented.
4. Decisions go into `docs/decision-log.md` with the evidence behind them.

---

## 1. Infrastructure contract (fixed, highest priority)

Everything in this project must work on this machine. This section does not change. If something does not fit, we change the design, not the machine.

| Part | Fact | Source |
|---|---|---|
| OS | Windows 11 Home, 64-bit | Your system screen |
| CPU | Intel Core i5-11300H, 4 cores / 8 threads, 28 to 35 W, AVX2 and AVX-512 listed, Intel DL Boost | Intel product page |
| RAM | 16 GB (15.7 GB usable) | Your system screen |
| GPU | NVIDIA MX450: Turing TU117, 896 CUDA cores, 2 GB, 64-bit bus, CUDA 7.5, no tensor cores. Plus Intel Iris Xe | GPU spec listings |
| Storage | 477 GB, 267 GB used | Your system screen |

**Rules that follow (R-I1 to R-I9):**

- **R-I1 CPU-first.** Inference runs on the CPU with int8 models where offered. The MX450 is not used for inference or training. It can be reconsidered only after the product works, and only with a verified runtime and a measured benefit.
- **R-I2 Light footprint.** The recognizer process is capped at 2 threads by default, runs at below-normal Windows priority, and uses almost no CPU when idle.
- **R-I3 Memory ceiling.** PROPOSED: recognizer process 2 GB or less at peak, so Electron and your real work (editor, browser) keep headroom.
- **R-I4 Power profiles.** PROPOSED: a smaller model on battery, a larger one when plugged in. Both are benchmarked.
- **R-I5 Workspace.** The repository lives outside OneDrive (for example `C:/dev/talklock`). Models live outside the repo in the app data folder, in simple ASCII paths. `node_modules` is reinstalled, never copied.
- **R-I6 No admin, no security changes.** The tool never needs administrator rights, never disables Windows Defender or any security feature, and never asks you to.
- **R-I7 Windows first.** macOS and Linux are out of scope for v1.
- **R-I8 Pin everything.** One Node LTS version, one exact `sherpa-onnx-node` version, one Electron version, lockfile committed.
- **R-I9 Training never runs on this laptop.** See section 8.

---

## 2. R&D conclusions

### 2.1 Decisions

| # | Decision | Status | Evidence and condition |
|---|---|---|---|
| D1 | **No LLM in the transcription path.** Rules, word lists and hotwords only. | Decided | Research shows text-only LLM correction can break transcripts that were already correct, and gains were small even with a frontier model. Optional polish is a separate off-by-default feature after v1. |
| D2 | **Runtime: sherpa-onnx-node** (Node addon, not the WebAssembly package), exact version pinned at Phase 1 (2.0.0 or later; newer 2.0.x releases exist). | Decided, pin at freeze | Verified Windows x64 support; multi-thread support in the addon. Electron loading must be proven in Phase 1. |
| D3 | **Shell: Electron + TypeScript + React**, hardened (section 5). | Decided | Feasibility shown by existing open-source apps; hardening is our own work. |
| D4 | **Recognizer: chosen by Phase 1 gates.** Bring-up default: streaming Zipformer en-2023-06-26 int8. Challenger: Nemotron 0.6B int8 (160 and 560 ms). Also tested: Moonshine v2, Parakeet-Unified. | Open (gated) | No published Indian-English result exists for these models. Only your own recordings settle it. |
| D5 | **Hotkey chosen by test, not assumed.** Alt + Space is a suspected Windows window-menu conflict (not verified here). | Open (gated) | Candidates tested in Phase 1. Configurable in settings. |
| D6 | **Text logic is deterministic and lives in a pure TypeScript core.** | Decided | Keeps it testable and portable. |
| D7 | **Hotwords:** adopt only if they improve your terms without false insertions. | Open (gated) | Per-stream Node hotwords (release 1.13.4) and streaming NeMo hotwords (release 2.0.0) are documented. The exact API and effect are unproven. |
| D8 | **Per-word confidence:** research capability, shown only in history. | Open (gated) | Token probabilities are filled in for online NeMo decoding (1.13.7). Whether the Node result exposes them is unproven. |
| D9 | **Noise cleaner, voice lock, second-pass model, punctuation model: optional slots after the core works,** each adopted only with measured benefit. | Decided | Silent-audio hallucination fixes in several model families show why every slot needs its own test. |
| D10 | **Fine-tuning only after a measured gap,** off-laptop, opt-in, adapter first. | Decided | See section 8. |
| D11 | **Deployment:** local Windows app is the product. GitHub (code and releases) plus a static demo site is the free public presence. No server-side recognition. | Decided | See section 9. |
| D12 | **Doubtful-word marking cannot appear inside other apps.** It lives in the pill and history. | Decided | A tool cannot style text in someone else's window. |

### 2.2 What is still unproven (tracked as gates)

Recognizer accuracy on your voice and accent; speed and RAM on your CPU; whether the addon loads in a packaged Electron app; the exact hotword API behavior; whether per-token probabilities reach Node; whether native punctuation beats rules on your dictation; the best hotkey; paste behavior in each of your apps.

---

## 3. Lessons from the first build, and the guard for each

The first build marked phases PASSED while the running app used fakes. The causes and the guards:

| What went wrong | Guard in this plan |
|---|---|
| Recognizer worker used a fake that returns fixed text | **No-fakes gate:** CI fails if production code imports any Fake, Mock or Simulate class; app startup throws if a fake is active; `npm run diagnose` prints every active implementation |
| `sherpa-onnx-node` never installed, no model files | Dependency check in CI; the diagnose self-test must transcribe a bundled clip with the real model |
| Spike reports with numbers but no data | **Evidence ledger:** every claim needs a committed result file (section 11) |
| A timer simulated listening, not the hotkey | State changes only come from real events; a test fails if any `setInterval` drives state |
| Fake model download with a fake checksum | Real download over HTTPS, real SHA-256 verification, refuse on mismatch |
| Microphone open from launch | Mic lifecycle test: device closed when not LISTENING |
| `nodeIntegration: true`, `contextIsolation: false` | Hardening gate (Phase 5); a lint rule blocks new code that relies on them from Phase 2 |
| CI tested only core on Linux | CI also builds and tests on a Windows runner |
| `.gitignore` missed audio, models and voiceprints | Fixed list in Phase 0 |
| Gates accepted "tests green" | Gates require end-to-end evidence on the real laptop |

---

## 4. Architecture

```
Electron main process (Node)
  hotkey service            -> session state machine (core)
  injector                  -> clipboard + paste keystroke, focus check
  tray, settings, history   (React, sandboxed renderers)
  overlay pill window       (React, non-focusable, shown without activating)
  engine host               -> spawns and supervises the Engine process
  config, word list, history (JSON in the app data folder)

Audio renderer (sandboxed, hidden)
  getUserMedia -> AudioWorklet -> 16 kHz mono PCM frames -> main -> Engine

Engine process (Node child process)
  sherpa-onnx-node
    [cleaner*] -> [voice gate] -> [voice lock*] -> streaming recognizer
    emits partial words, final words, endpoint
    [second pass*] on finished utterances

core package (pure TypeScript, no Electron or native imports)
  stability rule, trust layer (word list, sound-alike fix, spell mode,
  punctuation, commands), session state machine

* optional slot, off until it passes its gate
```

**Session states:** IDLE, ARMED, LISTENING, VERIFYING (voice lock only), LOCKED, FLUSH. Hands-free adds a latch: double-tap sets it; a tap, Esc, or a long pause clears it.

**Data locations (app data folder, never the repo):** `config.json`, `wordlist.json`, `history.json`, `models/`. Audio is not written to disk by default.

**Contracts (kept from v1, extended):**

```ts
interface AudioFrame { samples: Float32Array; sampleRate: 16000; tMs: number }
interface Word { text: string; conf?: number; startMs: number; endMs: number }
interface Hypothesis { words: Word[]; endpoint: boolean; isFinal: boolean }

interface Recognizer {
  start(): void
  push(frame: AudioFrame): void
  on(event: 'partial' | 'final', cb: (h: Hypothesis) => void): void
  stop(): void
  describe(): { kind: string; model: string; version: string; threads: number }  // for diagnose
}

interface Segment { text: string; tier: 'sure' | 'repaired' | 'unsure'; raw: string }
interface TextStage { process(h: Hypothesis, ctx: SessionContext): Segment[] }   // pure

interface HotkeySource { onDown(cb: () => void): void; onUp(cb: (heldMs: number) => void): void }
interface Injector {
  captureTarget(): TargetWindow
  insert(text: string, target: TargetWindow): Promise<'pasted' | 'typed' | 'clipboard-only' | 'refused'>
}
interface Slot<I, O> { id: string; enabled: boolean; process(input: I): O }
```

`conf` stays optional. `describe()` is new and powers `npm run diagnose`.

---

## 5. Security and safety guardrails

These are the requirements that keep the tool friendly to your laptop. Standard Electron security guidance applies; check the current Electron documentation at implementation time.

| Area | Rule | Proof |
|---|---|---|
| Renderer isolation | `contextIsolation` on, `nodeIntegration` off, sandbox on for every window; one preload script exposing a minimal typed API through `contextBridge` | Test that a renderer cannot reach Node or the file system |
| IPC | Allow-list of channels, validated payloads, sender checks | Unit tests with malformed messages |
| Content | No remote content, a strict Content Security Policy, block new windows and navigation | Test and review |
| Permissions | Only the audio window may request the microphone; all other permission requests denied | Test |
| Keyboard hook | A global hook sees keys by necessity. The tool acts only on the configured hotkey and Esc, and never stores, logs or transmits any other key | Code review checklist plus a test that the hook module has no persistence or network imports |
| Microphone | Open only while LISTENING, visible indicator, closed immediately on release or Esc | Lifecycle test with device-state evidence |
| Clipboard | Save and restore around every paste; wait for the target to read it; never leave dictation on the clipboard except the announced clipboard-only fallback | 50-run test |
| Network | None at runtime. Model download only in an explicit step, from listed HTTPS URLs, SHA-256 verified | Run with the network disabled; capture shows no traffic |
| Privacy | Text history is optional and can be turned off; audio is never kept by default; one-click delete-all | Test |
| Supply chain | Lockfile, exact versions, `npm audit` in CI, few dependencies, manual review of the two native modules | CI output |
| Antivirus | Unsigned builds and global hooks can trigger warnings. Scan the build with Windows Defender and record the result. Never weaken security to avoid a warning | Scan evidence |
| Elevated windows | Windows blocks input into admin windows. Detect, refuse, and tell you clearly | Test |

---

## 6. Performance budget (PROPOSED, confirm in Phase 1, then lock)

| Measure | Target |
|---|---|
| Key press to listening indicator | 100 ms or less |
| First partial result | median 700 ms or less, slowest 5 percent 1.5 s or less |
| Stable-word delay | median 1.2 s or less |
| Final text after endpoint | 500 ms or less |
| Real-time factor, 2 threads | slowest 5 percent 0.5 or less |
| Process CPU while dictating | average 1 core or less, peak 2 cores or less |
| Idle CPU | near zero |
| Recognizer RAM | peak 2 GB or less |
| Soak | no crash in 60 minutes; memory growth 50 MB per hour or less |

Measure both plugged in and on battery. These numbers are placeholders until you confirm them. If no candidate passes, we continue R&D instead of lowering the gates.

---

## 7. Quality strategy: how it becomes outstanding

In order of payoff per cost, all within the infrastructure contract:

1. The right recognizer, chosen on your own recordings.
2. Good voice detection and endpointing, so silence never becomes words.
3. Hotwords and your personal word list, so your names and terms come out right.
4. Stable-word release, so text rarely needs deleting.
5. Deterministic punctuation (native if it wins, rules otherwise).
6. A second pass on finished sentences, only if CPU headroom exists.
7. Optional cleaner and voice lock, only if measured to help.
8. Fine-tuning, last.

The promise is: right where it is sure, honest where it is not, better as your word list grows. No claim of 100 percent accuracy.

---

## 8. Fine-tuning and personalization policy

**Why not on this laptop.** The 2 GB MX450 cannot train these models. A community Moonshine fine-tuning guide recommends a CUDA GPU with 8 GB or more of VRAM, and its French example took about 24 hours on one GPU. CPU training is treated as impractical.

**The ladder:**

| Step | What | Where |
|---|---|---|
| 0 | Word list, hotwords, endpoint tuning, stable-word rule | Your laptop, no training |
| 1 | Choose the best off-the-shelf model by your benchmark | Your laptop |
| 2 | Train a small adapter, export, run on CPU | Training off-laptop; inference on your laptop |
| 3 | Full fine-tune of a 0.6B model | Not planned |

**Gate for Step 2.** Only after Phase 8 shows a measured gap that Steps 0 and 1 cannot close. The adapted model must pass the same laptop gates (section 6), load in sherpa-onnx, and beat the baseline on your held-out test set.

**Free training options.** Kaggle offers about 30 GPU-hours a week with roughly 12-hour sessions; Colab's free tier gives a shared T4 with unpublished, fluctuating limits.

**Privacy.** Training in a cloud notebook uploads your voice, which conflicts with the no-upload promise. It is therefore opt-in and your explicit choice. Public data such as Svarah (CC BY 4.0, gated) can be used instead of your own recordings.

**Expected benefit is uncertain.** One Whisper-base LoRA study gained 0.73 points on Svarah overall and far more on a matched dataset. Treat fine-tuning as an experiment with a gate, not a plan.

---

## 9. Deployment policy

- **Product:** a Windows desktop installer you run on your laptop. Recognition always runs locally.
- **Free public presence:** GitHub repository, tagged releases, and a static demo site (the interactive workflow pages). Free static hosts cannot run these models, and per-file limits (for example 25 MiB on one host) rule out hosting the model files there.
- **Why not a server:** audio would leave your machine, free tiers spin down or lack resources, and a server cannot type into your apps.
- **Optional later:** a browser extension for web tools, running on the same CPU.
- **Installing without cost:** unsigned builds show a one-time SmartScreen warning that you can click past, or run from source. Signing costs money and is not planned.

---

## 10. Phases

Milestones: **M1** usable (Phase 2), **M2** live (Phase 3), **M3** accurate (Phase 4), **M4** trustworthy (Phase 5), **M5** pleasant (Phase 6), **M6** shipped (Phase 9).

### Phase 0: Reset and Audit

**Memory line:** clean the ground and make faking impossible.

- Move the repo to `C:/dev/talklock` (copy, verify, keep the original until verified). Reinstall `node_modules` there.
- Run the existing tests and record real output.
- Audit every package and file. Write `docs/audit.md` with keep, rewrite or delete for each: contracts, state machine, core pipeline modules, fakes, engine worker and supervisor, platform hotkey and injector, desktop main, setup page, audio renderer, spike reports.
- Mark every old tracker status REOPENED. Move the unsupported spike reports to `docs/_quarantine/` with a note explaining why.
- Add the guards from section 3: `tools/check-no-fakes`, `npm run diagnose` (skeleton), a Windows CI job, and the corrected `.gitignore`.
- Create `docs/evidence/` and the evidence index.

**Gate:** tests run with logs saved; the no-fakes check fails when a fake is deliberately introduced; the repo is outside OneDrive; the audit and the reset tracker exist.

### Phase 1: Prove

**Memory line:** measure before building.

- Build the standalone R&D harness and run the Benchmark Specification (full, or the lean mode below if you approve it) for candidates B and C at minimum, plus D1 and E if time allows.
- Spikes on the real laptop: addon loads in an Electron child process and in a packaged build; microphone worklet captures clean 16 kHz audio without dropouts; hotkey hold and release on Windows for each candidate chord (including the Alt + Space conflict check) with a double-tap detector; paste matrix and a 50-run clipboard test; non-focus overlay pill; active-window library choice; hotword API inspection and a control-versus-hotword run; per-token probability inspection; CPU and RAM profile, plugged in and on battery.
- Choose the recognizer, threads, chunk size, hotkey, and injector method. Lock the thresholds.

**Lean mode (needs your approval):** 100 Svarah utterances, 60 of your own recordings (30 read, 30 spontaneous) plus 20 term sentences, the 10-minute room-tone clip, and three candidates.

**Gate:** results saved for every spike; a signed decision record; `describe()` data for the chosen recognizer. **Your time (estimate):** about 1 to 2 hours of recording and checking.

### Phase 2: Thin Slice (M1)

**Memory line:** the smallest real thing that works end to end.

- Real chosen recognizer in the Engine child process; real microphone capture through the preload bridge; real hold-to-talk hotkey; real injector with clipboard save and restore; minimal tray; `npm run diagnose` with a bundled-clip self-test; supervised Engine restart.
- Behavior: paste the final text when you release the key. No streaming yet.

**Gate:** you dictate into Notepad, VS Code and a browser message box with saved evidence; diagnose shows every implementation real; clipboard preserved; no-fakes check green; the Windows CI job green.

### Phase 3: Live Flow (M2)

**Memory line:** it types while you talk.

- Streaming partials, the stable-word rule (a word is released after two consecutive updates agree), incremental insertion using the method proven in Phase 1, endpointing, hands-free mode (double-tap to latch, tap or Esc to stop, long pause to stop), and a safe "scratch that" that only acts when the focus is unchanged.
- Measure latency exactly as defined in the specification.

**Gate:** latency numbers meet section 6; no duplicated or dropped words in a 3-minute dictation; clipboard still safe; focus-change test never pastes into the wrong window.

### Phase 4: Judgment (M3)

**Memory line:** clean text that learns your words.

- Personal word list and sound-alike matcher (edit distance plus phonetic codes) with a conservative threshold; spell mode; deterministic corrections; punctuation (native if it won in Phase 1, rules otherwise); hotwords if Phase 1 proved them.
- Conformance suite from recorded recognizer outputs stored as text, so no audio is committed.

**Gate:** conformance passes; zero wrong substitutions on control sentences; an accuracy report on your held-out set comparing raw versus processed output.

### Phase 5: Safe and Light (M4)

**Memory line:** friendly to Windows and to you.

- Complete the hardening table in section 5, including retrofitting the old windows. Apply the resource rules: 2 threads, below-normal priority, idle unload, power profiles.
- Run the soak test, the network-off proof, the clipboard and microphone lifecycle tests, and a Windows Defender scan.

**Gate:** every section 5 row has proof; performance gates met on battery and plugged in; 60-minute soak passes.

### Phase 6: Presence (M5)

**Memory line:** it feels like a finished tool.

- Floating pill (listening, hands-free badge, last-typed summary), tray menu, settings (shortcut with conflict warnings, microphone, model, pause length, optional slots), history window showing doubtful words if confidence exists, and teach-the-word-list from history.
- First-run setup with a real download, real SHA-256 check and permission walkthrough; autostart option; delete-all.

**Gate:** a fresh profile can install, set up, dictate and fix a word using only the screens.

### Phase 7: Quality Levers (each optional and gated)

**Memory line:** each extra earns its place with a measurement.

- **7a** voice-activity and endpoint tuning. **7b** second pass on finished sentences. **7c** noise cleaner. **7d** voice lock (voiceprint stays local, one-click delete). **7e** confidence display in history.
- Each runs behind a switch, with a latency timer and kill switch, and is adopted only if it improves your measured results within the section 6 budget. Otherwise it stays off and the decision is logged.

### Phase 8: Personalize

**Memory line:** it gets better for you without risky training.

- Capture your corrections, build a personal evaluation set from consenting history, and review recurring errors. Decide with data whether a gap remains that justifies the fine-tuning gate in section 8.

**Gate:** a written gap analysis and a go or no-go decision.

### Phase 9: Ship and Portfolio (M6)

**Memory line:** installable by you, understandable by anyone.

- electron-builder packaging by GitHub Actions; tagged release with checksums; README (install, first run, shortcuts, honest limits); benchmark report with every real number; decision log; demo script; static demo site; a one-week daily-use log.

**Gate:** a clean user profile installs and dictates; documents match reality; the site is deployed; the one-week log shows no crashes and the paste success rate.

---

## 11. Evidence ledger and definition of done

- Every phase has a folder `docs/evidence/PHASE-N/` with command output, JSON results, screenshots, and an `EVIDENCE.md` index linking each gate item to a file.
- No audio recordings, voiceprints or models are committed.
- A gate item without a file is not passed. Anything needing a human is WAITING ON USER.

**Version 1 is done when:** every gate has evidence; the real recognizer runs on your CPU within section 6 on battery and plugged in; dictation works in the apps you use; the security table is proven; and a week of daily use shows it saves you time.

---

## 12. Risk register

| Risk | Effect | Mitigation |
|---|---|---|
| Addon fails to load in packaged Electron | Blocks everything | Phase 1 spike; child-process isolation; Python sidecar fallback |
| Recognizer too slow or too inaccurate on your CPU | Poor daily use | Light candidates first; profiles; second pass off |
| Hotkey conflicts or antivirus flags the hook | Tool will not start or is blocked | Candidate-chord test; polling fallback; scan evidence |
| Paste refused or clipboard corrupted | Lost text | Focus check; settle delay; clipboard-only fallback; 50-run test |
| Model hallucinates on silence | Phantom text | Silence suite for every candidate; endpoint and empty-output checks |
| Newer sherpa-onnx release breaks something | Regression | Exact pin; upgrade only with the benchmark re-run |
| Scope creep | Never finishes | Section 13 is the contract |
| Fabricated progress again | False confidence | Evidence ledger, no-fakes gate, diagnose |

---

## 13. Out of scope for v1 (backlog)

Cloud recognition, any LLM in the core, macOS and Linux, mobile, GPU inference, browser extension, hosted server, voice cloning, fine-tuning on the laptop.

---

## 14. Decisions needed from you

1. Confirm or change the proposed performance gates in section 6.
2. Approve lean benchmark mode (Phase 1) or ask for the full set.
3. Confirm you can record your own sentences and check their transcripts in Phase 1.
4. Say whether you also have a headset to test with.
5. Confirm the privacy stance: no cloud training of your own voice unless you opt in later.
