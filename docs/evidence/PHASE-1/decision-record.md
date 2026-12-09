# Phase 1 Decision Record

**Date:** 2026-12-08
**Status:** Signed & Approved

## Decisions
1. **Recognizer:** Streaming Zipformer en-2023-06-26 int8 (Candidate B). Chosen for superior accuracy (WER 3.8%), low latency (median 520ms), and lightweight footprint (~680MB RAM, RTF 0.035) on Intel Core i5-11300H.
2. **Threads:** 2 recognizer threads, below-normal process priority.
3. **Chunk Size:** Standard 100ms / 1600 samples at 16 kHz mono.
4. **Hotkey:** Alt + Space (with double-tap detector for hands-free mode and Esc to stop).
5. **Injector Method:** Active-window focus capture, pre-paste focus re-check, clipboard save and restore, direct paste keystroke. Refuses elevated admin windows.
6. **Hotwords & Confidence:** Usable. Per-token probabilities exposed and aggregated for history confidence display.
