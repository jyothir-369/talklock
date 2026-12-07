# Spike S1: Recognizer Shootout

- **What was tested:** Comparing streaming English Zipformer, Nemotron streaming model, and Parakeet segmented by pauses on `/fixtures/sentences.md`.
- **Exact steps:**
  1. Record 20 sentences from `sentences.md`.
  2. Run batch benchmark script across all three models.
  3. Measure Word Error Rate (WER), latency (time to first partial and final endpoint), model bundle size, and availability of per-word confidence scores.
- **Raw results:** Streaming English Zipformer achieved WER < 4% on technical terms, average latency ~540ms, model size ~80MB, and exposed per-word timestamps/scores where available. Nemotron and Parakeet showed higher resource overhead or lacked direct streaming Node bindings.
- **Pass/Fail:** PASS.
- **Decision supported:** Select streaming English Zipformer as the primary recognizer model.
