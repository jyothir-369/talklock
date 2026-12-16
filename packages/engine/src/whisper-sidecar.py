#!/usr/bin/env python3
"""
Whisper Sidecar - Persistent faster-whisper process for TalkLock.

Communicates via JSONL over stdin/stdout:
- Reads requests from stdin (one JSON per line)
- Writes responses to stdout (one JSON per line)
- Logs to stderr

Protocol:
Parent -> Sidecar:
  {"id": 1, "type": "start", "sampleRate": 16000}
  {"id": 2, "type": "push", "pcmBase64": "...", "tMs": 100, "seq": 1}
  {"id": 3, "type": "stop"}
  {"id": 4, "type": "get-diagnostics", "correlationId": "diag-123"}

Sidecar -> Parent:
  {"id": 0, "type": "ready", "model": "small.en", "version": "...", "threads": 2}  (unsolicited, after model load)
  {"id": 1, "type": "start-complete", ...}                                          (response to session start)
  {"id": 2, "type": "frame-ack", "seq": 1}                                          (response to push)
  {"id": 3, "type": "stop-complete", "success": true, "text": "...", "words": [...]}  (response to stop; exactly once)
  {"id": 4, "type": "diagnostics-response", "correlationId": "diag-123", "diagnostics": {...}}
  {"id": 2, "type": "error", "stage": "push", "error": "..."}

Batch-mode only (Phase 2 final-on-release): no intrinsic streaming messages.
Phase 3 adds stateless snapshot transcriptions ('transcribe' requests) for
live partials: decode the supplied audio WITHOUT mutating the session buffer,
so the final 'stop' transcript is unaffected.
"""

import sys
import json
import base64
import numpy as np
import threading
import time
import argparse
import os
import traceback
from typing import List, Dict, Any, Optional
from faster_whisper import WhisperModel

# Ensure unbuffered I/O
sys.stdin.reconfigure(encoding='utf-8', errors='replace')
sys.stdout.reconfigure(encoding='utf-8', errors='replace', line_buffering=True)
sys.stderr.reconfigure(encoding='utf-8', errors='replace', line_buffering=True)


class WhisperSidecar:
    def __init__(
        self,
        model_dir: str,
        model_name: str = 'small.en',
        threads: int = 2,
        compute_type: str = 'int8',
        language: str = 'en',
        beam_size: int = 5,
        vad_filter: bool = False,
        condition_on_previous_text: bool = False,
        temperature: float = 0.0
    ):
        self.model_dir = model_dir
        self.model_name = model_name
        self.threads = threads
        self.compute_type = compute_type
        self.language = language
        self.beam_size = beam_size
        self.vad_filter = vad_filter
        self.condition_on_previous_text = condition_on_previous_text
        # Fixed temperature (default 0.0 = no sampling fallback ladder).
        # faster-whisper's DEFAULT temperature ladder [0.0, 0.2, 0.4, 0.6,
        # 0.8, 1.0] re-decodes every low-confidence segment up to 6 times:
        # measured 38-49s for a 16.9s clip (RTF ~2.3-2.9) vs 2.7s (RTF 0.27)
        # with temperature=0.0, transcripts unchanged. Deterministic
        # decoding is also what a dictation tool wants.
        self.temperature = temperature

        self.model: Optional[WhisperModel] = None
        self.audio_buffer: List[np.ndarray] = []
        self.sample_rate = 16000
        self.session_active = False
        self.start_time = 0.0

        # Diagnostics
        self.frames_received = 0
        self.frames_processed = 0
        self.total_audio_duration = 0.0
        self.total_processing_time = 0.0
        self.errors = 0
        self.last_error: Optional[str] = None
        self.model_loaded = False

    def log(self, msg: str):
        """Log to stderr."""
        print(f"[WhisperSidecar] {msg}", file=sys.stderr, flush=True)

    def _diag(self, msg: str):
        """Timestamped diagnostic log to stderr only (never stdout/JSONL)."""
        now = time.time()
        ts = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(now))
        ts += f".{int((now % 1) * 1000):03d}"
        self.log(f"[diag {ts}] {msg}")

    def send(self, obj: Dict[str, Any]):
        """Send JSONL response to stdout."""
        print(json.dumps(obj, separators=(',', ':')), flush=True)

    def load_model(self):
        """Load the Whisper model."""
        model_path = os.path.join(self.model_dir, self.model_name)
        if not os.path.exists(model_path):
            raise FileNotFoundError(f"Model not found at {model_path}")

        self.log(f"Loading model from {model_path} (compute_type={self.compute_type}, threads={self.threads})...")
        start = time.time()
        self.model = WhisperModel(
            model_path,
            device='cpu',
            compute_type=self.compute_type,
            cpu_threads=self.threads,
            num_workers=1
        )
        elapsed = time.time() - start
        self.model_loaded = True
        self.log(f"Model loaded in {elapsed:.2f}s")

    def handle_start(self, msg_id: int, payload: Dict[str, Any]):
        """Handle start request."""
        try:
            self.sample_rate = payload.get('sampleRate', 16000)
            self.audio_buffer = []
            self.session_active = True
            self.start_time = time.time()
            self.log(f"Session started (sampleRate={self.sample_rate})")
            self.send({"id": msg_id, "type": "start-complete", "model": self.model_name, "version": "faster-whisper", "threads": self.threads})
        except Exception as e:
            self.errors += 1
            self.last_error = str(e)
            self.send({"id": msg_id, "type": "error", "stage": "start", "error": str(e)})

    def handle_push(self, msg_id: int, payload: Dict[str, Any]):
        """Handle push audio frame request."""
        try:
            if not self.session_active:
                raise RuntimeError("No active session")

            pcm_base64 = payload['pcmBase64']
            t_ms = payload.get('tMs', 0)
            seq = payload.get('seq', 0)

            # Decode base64 to int16
            pcm_bytes = base64.b64decode(pcm_base64)
            if len(pcm_bytes) % 2 != 0:
                raise ValueError("PCM data length not multiple of 2")

            int16_data = np.frombuffer(pcm_bytes, dtype=np.int16)
            # Convert to float32 [-1, 1]. Symmetric /32768 matches the TS
            # encoder and the WAV diagnostics decode; /32767 would amplify
            # negative full-scale asymmetrically.
            float32_data = int16_data.astype(np.float32) / 32768.0

            self.audio_buffer.append(float32_data)
            self.frames_received += 1
            self.total_audio_duration += len(float32_data) / self.sample_rate

            # Acknowledge frame received
            self.send({"id": msg_id, "type": "frame-ack", "seq": seq})

        except Exception as e:
            self.errors += 1
            self.last_error = str(e)
            self.log(f"Push error: {e}")
            self.send({"id": msg_id, "type": "error", "stage": "push", "error": str(e)})

    def handle_stop(self, msg_id: int):
        """Handle stop request - transcribe buffered audio."""
        if not self.session_active:
            self.send({"id": msg_id, "type": "stop-complete", "success": True, "text": "", "words": []})
            return

        self.session_active = False

        try:
            if not self.audio_buffer:
                self.log("Stop: empty audio buffer")
                self.send({"id": msg_id, "type": "stop-complete", "success": True, "text": "", "words": []})
                return

            # Concatenate all audio
            start_time = time.time()
            audio = np.concatenate(self.audio_buffer)
            self.audio_buffer = []

            self.log(f"Transcribing {len(audio)/self.sample_rate:.2f}s of audio...")

            # --- Diagnostic instrumentation (Phase 2 timeout investigation) ---
            # stderr-only; does not alter parameters, audio, or the JSONL reply.
            # faster-whisper's transcribe() returns a lazy generator: calling it
            # does not run inference, generator consumption does.
            audio_duration_s = len(audio) / self.sample_rate
            self._diag(
                f"before transcribe() audioDurationS={audio_duration_s:.3f} "
                f"samples={len(audio)} sampleRate={self.sample_rate}"
            )
            # No faulthandler watchdog: temperature is pinned (see __init__),
            # so inference is a single deterministic decode and cannot spin
            # in the fallback ladder for tens of seconds. The previous 15s
            # repeating dump only polluted stderr with stack traces.
            try:
                # 1. Immediately before calling model.transcribe(...)
                segments, info = self.model.transcribe(
                    audio,
                    language=self.language,
                    beam_size=self.beam_size,
                    vad_filter=self.vad_filter,
                    condition_on_previous_text=self.condition_on_previous_text,
                    temperature=self.temperature,
                    word_timestamps=True
                )

                # 2. Immediately after transcribe() returns (generator not yet consumed)
                self._diag(
                    f"after transcribe() returned elapsedS={time.time() - start_time:.3f} "
                    f"infoLanguage={getattr(info, 'language', None)} "
                    f"infoDuration={getattr(info, 'duration', None)} "
                    f"infoDurationAfterVad={getattr(info, 'duration_after_vad', None)}"
                )

                # Consume the generator fully within this handler (transcription
                # is synchronous CPU work; no partials are ever emitted).
                words = []
                full_text_parts = []
                segment_count = 0
                for segment in segments:
                    segment_count += 1
                    seg_word_count = len(segment.words) if segment.words else 0
                    if segment_count == 1:
                        # 3. First segment yielded
                        self._diag(
                            f"first segment yielded segmentIndex=1 "
                            f"segmentStart={getattr(segment, 'start', None)} "
                            f"segmentEnd={getattr(segment, 'end', None)} "
                            f"segmentWordCount={seg_word_count} "
                            f"elapsedS={time.time() - start_time:.3f}"
                        )
                    else:
                        # 4. Each subsequent segment yielded
                        self._diag(
                            f"segment yielded segmentIndex={segment_count} "
                            f"segmentStart={getattr(segment, 'start', None)} "
                            f"segmentEnd={getattr(segment, 'end', None)} "
                            f"segmentWordCount={seg_word_count} "
                            f"elapsedS={time.time() - start_time:.3f}"
                        )
                    full_text_parts.append(segment.text)
                    if segment.words:
                        for w in segment.words:
                            word = {"text": w.word.strip(), "startMs": int(w.start * 1000), "endMs": int(w.end * 1000)}
                            if w.probability is not None:
                                word["conf"] = float(w.probability)
                            words.append(word)

                # 5. Segment iteration finished
                self._diag(
                    f"segment iteration finished segmentCount={segment_count} "
                    f"elapsedS={time.time() - start_time:.3f}"
                )

                full_text = " ".join(full_text_parts).strip()

                # 6. Word extraction and final transcript assembly finished
                self._diag(
                    f"word extraction and transcript assembly finished "
                    f"segmentCount={segment_count} wordCount={len(words)} "
                    f"textChars={len(full_text)} elapsedS={time.time() - start_time:.3f}"
                )

                elapsed = time.time() - start_time
                self.total_processing_time += elapsed
                self.frames_processed += 1

                # 7. Total inference duration and segment/word counts
                self._diag(
                    f"total inference durationS={elapsed:.3f} "
                    f"segmentCount={segment_count} wordCount={len(words)} "
                    f"audioDurationS={audio_duration_s:.3f}"
                )
            finally:
                pass

            self.log(f"Transcription complete in {elapsed:.2f}s (RTF: {elapsed/(len(audio)/self.sample_rate):.3f}): {full_text[:100]}")

            # confidences are included only when Whisper reports them
            # (buildWordsFromWhisper omits conf otherwise — never fabricated).
            # inferenceMs/audioMs are the MEASURED figures for this stop so
            # the parent's diagnostics are consistent by construction (the
            # TS snapshot previously reported 0/0: it never incremented its
            # own totals, and derived "audio duration" from word spans).
            self.send({
                "id": msg_id,
                "type": "stop-complete",
                "success": True,
                "text": full_text,
                "words": words,
                "inferenceMs": int(round(elapsed * 1000)),
                "audioMs": int(round(audio_duration_s * 1000))
            })

        except Exception as e:
            self.errors += 1
            self.last_error = str(e)
            self.log(f"Stop error: {traceback.format_exc()}")
            self.send({"id": msg_id, "type": "stop-complete", "success": False, "text": "", "words": [], "error": str(e)})

    def handle_transcribe(self, msg_id: int, payload: Dict[str, Any]):
        """Stateless snapshot transcription for Phase 3 live partials.

        Decodes the supplied audio WITHOUT touching self.audio_buffer or
        self.session_active, so the buffered session audio (and therefore the
        final 'stop' transcript) is preserved exactly. Responds with
        'partial-complete' carrying the same {success, text, words} shape as
        'stop-complete'. Errors are fail-closed (success=False + error), never
        a partial/empty success masquerading as a transcript.
        """
        try:
            pcm_base64 = payload.get('pcmBase64', '')
            if not pcm_base64:
                self.send({"id": msg_id, "type": "partial-complete", "success": False, "text": "", "words": [], "error": "Empty snapshot audio"})
                return
            pcm_bytes = base64.b64decode(pcm_base64)
            if len(pcm_bytes) % 2 != 0:
                raise ValueError("PCM data length not multiple of 2")
            int16_data = np.frombuffer(pcm_bytes, dtype=np.int16)
            audio = int16_data.astype(np.float32) / 32768.0
            if len(audio) == 0:
                self.send({"id": msg_id, "type": "partial-complete", "success": True, "text": "", "words": []})
                return

            segments, _info = self.model.transcribe(
                audio,
                language=self.language,
                beam_size=self.beam_size,
                vad_filter=self.vad_filter,
                condition_on_previous_text=self.condition_on_previous_text,
                temperature=self.temperature,
                word_timestamps=True
            )
            words = []
            full_text_parts = []
            for segment in segments:
                full_text_parts.append(segment.text)
                if segment.words:
                    for w in segment.words:
                        word = {"text": w.word.strip(), "startMs": int(w.start * 1000), "endMs": int(w.end * 1000)}
                        if w.probability is not None:
                            word["conf"] = float(w.probability)
                        words.append(word)
            full_text = " ".join(full_text_parts).strip()
            self.send({
                "id": msg_id,
                "type": "partial-complete",
                "success": True,
                "text": full_text,
                "words": words
            })
        except Exception as e:
            self.errors += 1
            self.last_error = str(e)
            self.log(f"Transcribe (snapshot) error: {traceback.format_exc()}")
            self.send({"id": msg_id, "type": "partial-complete", "success": False, "text": "", "words": [], "error": str(e)})

    def handle_diagnostics(self, msg_id: int, payload: Dict[str, Any]):
        """Handle diagnostics request."""
        correlation_id = payload.get('correlationId', '')
        try:
            rtf = self.total_processing_time / self.total_audio_duration if self.total_audio_duration > 0 else 0
            diag = {
                "modelLoaded": self.model_loaded,
                "modelIdentity": f"faster-whisper/{self.model_name}/{self.compute_type}",
                "runtime": "faster-whisper",
                "threads": self.threads,
                "totalAudioDurationMs": int(self.total_audio_duration * 1000),
                "totalProcessingTimeMs": int(self.total_processing_time * 1000),
                "realTimeFactor": rtf,
                "framesReceived": self.frames_received,
                "framesProcessed": self.frames_processed,
                "errors": self.errors,
                "lastError": self.last_error,
                # RSS is measured on the TS side (spawned.pid) if needed;
                # never fabricate a number here.
                "memoryUsageMb": None,
                "pythonPid": os.getpid()
            }
            self.send({
                "id": msg_id,
                "type": "diagnostics-response",
                "correlationId": correlation_id,
                "diagnostics": diag
            })
        except Exception as e:
            self.errors += 1
            self.last_error = str(e)
            self.send({
                "id": msg_id,
                "type": "diagnostics-response",
                "correlationId": correlation_id,
                "error": str(e)
            })

    def run(self):
        """Main loop reading stdin."""
        self.load_model()
        # Unsolicited ready announcement (id 0): the TS sidecar's start()
        # waits for this before issuing any session requests. Session
        # 'start' requests correlate by their own request id instead.
        self.send({"id": 0, "type": "ready", "model": self.model_name, "version": "faster-whisper", "threads": self.threads})

        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue

            try:
                msg = json.loads(line)
            except json.JSONDecodeError as e:
                self.log(f"JSON decode error: {e}")
                continue

            msg_id = msg.get('id', 0)
            msg_type = msg.get('type', '')

            if msg_type == 'start':
                self.handle_start(msg_id, msg)
            elif msg_type == 'push':
                self.handle_push(msg_id, msg)
            elif msg_type == 'stop':
                self.handle_stop(msg_id)
            elif msg_type == 'transcribe':
                self.handle_transcribe(msg_id, msg)
            elif msg_type == 'get-diagnostics':
                self.handle_diagnostics(msg_id, msg)
            else:
                self.log(f"Unknown message type: {msg_type}")
                self.send({"id": msg_id, "type": "error", "stage": "unknown", "error": f"Unknown type: {msg_type}"})


def main():
    parser = argparse.ArgumentParser(description='Whisper Sidecar for TalkLock')
    parser.add_argument('--model-dir', required=True, help='Directory containing faster-whisper models')
    parser.add_argument('--model-name', default='small.en', help='Model name (e.g., small.en)')
    parser.add_argument('--threads', type=int, default=2, help='CPU threads')
    parser.add_argument('--compute-type', default='int8', help='Compute type (int8, int16, float32)')
    parser.add_argument('--language', default='en', help='Language code')
    parser.add_argument('--beam-size', type=int, default=5, help='Beam size')
    parser.add_argument('--vad-filter', action='store_true', help='Enable VAD filter')
    parser.add_argument('--condition-on-previous-text', action='store_true', help='Condition on previous text')
    parser.add_argument('--temperature', type=float, default=0.0, help='Decode temperature; 0.0 disables the sampling fallback ladder (single deterministic decode)')

    args = parser.parse_args()

    sidecar = WhisperSidecar(
        model_dir=args.model_dir,
        model_name=args.model_name,
        threads=args.threads,
        compute_type=args.compute_type,
        language=args.language,
        beam_size=args.beam_size,
        vad_filter=args.vad_filter,
        condition_on_previous_text=args.condition_on_previous_text,
        temperature=args.temperature
    )

    try:
        sidecar.run()
    except KeyboardInterrupt:
        sidecar.log("Interrupted")
    except Exception as e:
        sidecar.log(f"Fatal error: {traceback.format_exc()}")
        sys.exit(1)


if __name__ == '__main__':
    main()