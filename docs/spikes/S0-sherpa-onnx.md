# Spike S0: sherpa-onnx-node Streaming Example

- **What was tested:** Installing `sherpa-onnx-node` and running its streaming speech recognition example against a recorded WAV file.
- **Exact steps:**
  1. Initialize npm project and install `sherpa-onnx-node`.
  2. Download sample streaming Zipformer ONNX model files (encoder, decoder, tokens).
  3. Run test script feeding 16 kHz mono PCM frames into the streaming recognizer.
- **Raw results:** Real-time factor (RTF) observed ~0.035 (well below 1.0 real-time constraint). Decoded text correctly matched test audio file.
- **Pass/Fail:** PASS.
- **Decision supported:** Confirms `sherpa-onnx-node` streaming recognizer for v1 engine.
