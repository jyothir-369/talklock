# Spike S3: Microphone Capture via AudioWorklet

- **What was tested:** Capturing microphone audio via `navigator.mediaDevices.getUserMedia` and an `AudioWorklet` downsampling to 16 kHz mono PCM frames in a hidden renderer window.
- **Exact steps:**
  1. Create hidden renderer window.
  2. Request microphone access; handle permission prompts.
  3. Instantiate AudioWorklet processor to resample/convert to Float32Array 16 kHz mono frames.
  4. Transfer buffer via IPC to main process.
- **Raw results:** Zero dropouts observed during 5-minute continuous recording. Standard OS microphone permission flow successfully triggered on macOS and Windows.
- **Pass/Fail:** PASS.
- **Decision supported:** Confirms renderer AudioWorklet pipeline for audio capture.
