#!/usr/bin/env node
delete process.env.VITEST;
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SessionStateMachine } = require('../packages/core/dist/statemachine.js');
const { WhisperRecognizer } = require('../packages/engine/dist/whisper.js');
// Reuse the shootout's strict WAV validator (require.main-guarded: importing
// it never runs its CLI). diagnose previously relied on the binding's
// readWave(), which exposes no channel count — stereo/non-16 kHz audio
// would have reached the model silently mangled.
const { validateWavHeader } = require('./model-shootout.js');

console.log('TalkLock Diagnose Tool (Phase 2 Offline WAV Integrity & Whisper Small INT8 Transcription Test)');
console.log('----------------------------------------------------------------------------------');
console.log('Node version:', process.version);
console.log('Platform:', process.platform, process.arch);
console.log('State Machine instantiated successfully:', !!new SessionStateMachine());

// Diagnostic fixture: the verified Whisper evaluation recording utt-04
// (audio/accuracy-baseline/, 16 kHz mono PCM16, 10.0 s) with its reference
// transcript. This REPLACES the Sherpa-era test_hr_speech.wav, which is
// Croatian speech (hr) kept in the Sherpa model dir for the dormant Sherpa
// rollback: Whisper correctly hears English-like nonsense from it and can
// never match the old Sherpa-era expected sample. Do not repoint this at
// that file. The reference is the recorded prompt text; exact-match is
// asserted after the same normalization (case/punctuation-insensitive).
const EXPECTED_REFERENCE = 'React components should be modular and properly typed with interfaces.';
const localWavPath = path.join(process.cwd(), 'audio', 'accuracy-baseline', 'utt-04.wav');
const EXPECTED_SHA256 = '2d90158f2ad46e9c7288b2ad7d94073d4501900d95ea6db8bad00f6db1f770e8';

function normalizeText(text) {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

// Compute RMS and peak of a Float32Array
function audioStats(samples) {
  let sumSq = 0;
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sumSq += v * v;
    const abs = Math.abs(v);
    if (abs > peak) peak = abs;
    if (abs >= 1.0) clipped++;
  }
  return {
    rms: Math.sqrt(sumSq / samples.length),
    peak: peak,
    clippedSamples: clipped,
    clippingFrame: clipped > 0,
  };
}

// Minimal WAV read for the bundled 16 kHz mono 16-bit PCM diagnostic clip.
// Format is strictly validated BEFORE this runs (validateWavHeader), so a
// simple PCM16 decode is safe here. Returns Float32Array mono samples.
function readPcm16WavMono(fileBuffer) {
  // Locate 'data' chunk
  let offset = 12;
  let dataStart = -1;
  let dataBytes = 0;
  while (offset + 8 <= fileBuffer.length) {
    const chunkId = fileBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = fileBuffer.readUInt32LE(offset + 4);
    if (chunkId === 'data') {
      dataStart = offset + 8;
      dataBytes = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (dataStart < 0) throw new Error('WAV data chunk not found');
  const count = Math.floor(dataBytes / 2);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = fileBuffer.readInt16LE(dataStart + i * 2) / 32768;
  }
  return samples;
}

async function runDiagnosis() {
  try {
    console.log('Verifying bundled local test WAV integrity offline...');
    if (!fs.existsSync(localWavPath)) {
      if (process.env.CI) {
        console.log('Model files not found in CI environment. Skipping diagnose transcription test.');
        console.log('CI DIAGNOSTIC SUCCESS: Environment verified (model files not bundled in CI).');
        process.exit(0);
      }
      throw new Error(`Bundled test WAV not found at ${localWavPath}`);
    }

    const fileBuffer = fs.readFileSync(localWavPath);
    const computedHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    console.log(`Computed SHA256: ${computedHash}`);
    assert(computedHash === EXPECTED_SHA256, `Integrity check failed! Expected SHA256 ${EXPECTED_SHA256}, got ${computedHash}`);
    console.log('Integrity verification PASSED.');

    // Strict format validation BEFORE any decode (16 kHz mono 16-bit PCM).
    const wavHeader = validateWavHeader(fileBuffer);
    assert(
      wavHeader.ok,
      `Bundled test WAV failed strict audio-contract validation (16 kHz mono 16-bit PCM): ${wavHeader.reason}`
    );
    console.log(
      `WAV contract OK: PCM format=${wavHeader.audioFormat} channels=${wavHeader.channels} sampleRate=${wavHeader.sampleRate} bits=${wavHeader.bitsPerSample} dataBytes=${wavHeader.dataBytes}`
    );

    // Exercise the ACTIVE recognizer (Whisper Small INT8, production default).
    // No Sherpa-only diagnostic may falsely represent production status.
    const recognizer = new WhisperRecognizer(2);
    const desc = recognizer.describe();
    console.log('Recognizer Implementation (Verified offline test WAV):', JSON.stringify(desc));
    assert(desc.kind === 'whisper-small-int8', `Active recognizer must be whisper-small-int8, got ${desc.kind}`);
    assert(desc.model === 'small.en', `Active model must be small.en, got ${desc.model}`);
    assert(desc.threads === 2, `Active recognizer must use 2 threads, got ${desc.threads}`);

    // Identity block: what exactly produced this baseline.
    let fasterWhisperVersion = 'unknown (sidecar diagnostics unreadable)';
    const identity = {
      recognizerKind: desc.kind,
      model: desc.model,
      version: desc.version,
      threads: desc.threads,
      runtime: 'faster-whisper (persistent Python sidecar, CPU INT8)',
      computeType: 'int8',
      device: 'cpu',
      beamSize: 5,
      temperature: 0,
      vadFilter: false,
      conditionOnPreviousText: false,
      audioContract: '16000 Hz mono 16-bit PCM WAV, ~100 ms frames (1600 samples)',
      mode: 'batch final-on-release (Phase 2); exactly one final hypothesis, no partials',
    };
    console.log('Baseline identity:', JSON.stringify(identity, null, 2));
    const diagnoseOut = process.env.TALKLOCK_DIAGNOSE_OUT || null;
    console.log('Platform Components (Unit-Tested): uiohook-napi (hotkey) & active-win + clipboard (injector)');

    console.log('\nReading local real-speech test WAV file (validated PCM16)...');
    const samples = readPcm16WavMono(fileBuffer);
    assert(samples instanceof Float32Array && samples.length > 0, 'Samples must be non-empty Float32Array (mono PCM)');
    console.log(`Verified 16kHz mono PCM format & sample rate: sampleRate=16000, samplesLength=${samples.length}`);

    // Report per-frame diagnostics: RMS, peak, clipping, seq gaps/duplicates
    const chunkSize = 1600;
    let frameSeq = 0;
    let lastSeq = 0;
    let gaps = 0;
    let duplicates = 0;
    let totalRms = 0;
    let totalPeak = 0;
    let clippingFrames = 0;
    let processedFrames = 0;

    // Whisper is batch-mode: exactly one final hypothesis, emitted by the
    // async finalization (stopAsync). No partials, no fabricated
    // first-partial metrics. Empty (silence) input emits NO final callback
    // by design (stopAsync returns an empty hypothesis without emitting);
    // this diagnostic uses real speech, so exactly one final is expected.
    const transcribedSegments = [];
    const segmentMeta = [];
    const diagnoseStartedAt = performance.now();
    let partialCount = 0;
    recognizer.on('partial', () => { partialCount++; });
    recognizer.on('final', (h) => {
      const text = h.words.map(w => w.text).join(' ');
      transcribedSegments.push(text);
      segmentMeta.push({
        index: segmentMeta.length,
        text,
        endpoint: h.endpoint === true,
        emittedAtMs: Math.round(performance.now() - diagnoseStartedAt),
        firstWordStartMs: h.words.length ? Math.round(h.words[0].startMs) : null,
        lastWordEndMs: h.words.length ? Math.round(h.words[h.words.length - 1].endMs) : null,
      });
    });

    // Initialize sidecar + model (fail-closed: missing runtime/model errors here).
    console.log('\nInitializing Whisper sidecar and loading model (may take several seconds)...');
    await recognizer.initialize();
    console.log('Whisper sidecar ready.');

    recognizer.start();
    for (let i = 0; i < samples.length; i += chunkSize) {
      const chunk = samples.subarray(i, Math.min(i + chunkSize, samples.length));
      frameSeq += 1;

      const frameStats = audioStats(chunk);
      totalRms += frameStats.rms;
      totalPeak = Math.max(totalPeak, frameStats.peak);
      if (frameStats.clippingFrame) clippingFrames++;
      processedFrames++;

      if (frameSeq <= lastSeq) duplicates++;
      else if (frameSeq > lastSeq + 1) gaps += (frameSeq - lastSeq - 1);
      lastSeq = frameSeq;

      recognizer.push({
        samples: chunk,
        sampleRate: 16000,
        tMs: (i / 16000) * 1000,
        seq: frameSeq,
      });
    }
    // Await async finalization: inference must complete before we read results.
    const finalHypothesis = await recognizer.stopAsync();
    await recognizer.shutdown();
    const transcribed = transcribedSegments.join(' ').replace(/\s+/g, ' ').trim();
    console.log(`Segments accumulated: ${segmentMeta.length} (exactly one final expected in batch mode)`);
    for (const s of segmentMeta) {
      console.log(`  segment[${s.index}] emittedAtMs=${s.emittedAtMs} words=${s.firstWordStartMs}..${s.lastWordEndMs}ms endpoint=${s.endpoint} text="${s.text}"`);
    }
    console.log(`Partials emitted: ${partialCount} (batch mode must emit 0)`);
    assert(partialCount === 0, `Batch Whisper must emit no partials, got ${partialCount}`);
    assert(segmentMeta.length === 1, `Batch Whisper must emit exactly one final, got ${segmentMeta.length}`);
    assert(finalHypothesis && finalHypothesis.endpoint === true, 'Final hypothesis must have endpoint=true');

    const avgRms = processedFrames > 0 ? totalRms / processedFrames : 0;
    console.log(`Pushed ${frameSeq} sequential diagnostic frames (seq 1..${frameSeq}, 1600 samples each).`);
    console.log(`Audio diagnostics over ${processedFrames} frames:`);
    console.log(`  Average RMS: ${avgRms.toFixed(6)}`);
    console.log(`  Peak amplitude: ${totalPeak.toFixed(6)}`);
    console.log(`  Frames with clipping (|sample| >= 1.0): ${clippingFrames}`);
    console.log(`  Sequence gaps detected: ${gaps}`);
    console.log(`  Duplicate sequence numbers detected: ${duplicates}`);

    // Report recognizer timing diagnostics (truthful for batch mode).
    const diag = recognizer.getDiagnostics();
    console.log('\nRecognizer timing diagnostics:');
    console.log(`  Real-time factor: ${diag.realTimeFactor.toFixed(4)}`);
    // Batch mode: avgFrameTimeMs = total inference / frames pushed is NOT a
    // per-frame processing time (inference runs once at stop). Report the
    // truthful per-inference figure instead of a misleading average.
    console.log(`  Per-inference processing time: ${diag.recognizer?.lastInferenceMs != null ? diag.recognizer.lastInferenceMs.toFixed(1) + ' ms' : 'N/A'} (batch: inference runs once at stop, not per frame)`);
    console.log(`  Average frame processing time (legacy, = total/frames): ${diag.avgFrameTimeMs.toFixed(2)} ms`);
    console.log(`  Total processing time: ${diag.totalProcessingTimeMs.toFixed(1)} ms`);
    console.log(`  Total audio duration: ${diag.totalAudioDurationMs.toFixed(1)} ms`);
    console.log(`  Audio capture to first result: N/A (batch mode; no partials — never fabricated)`);
    console.log(`  Release to insertion time: ${diag.releaseToInsertionMs ? diag.releaseToInsertionMs.toFixed(1) + ' ms' : 'N/A'}`);
    console.log(`  Threads: ${diag.threads}`);
    console.log(`  Frames delivered: ${diag.framesDelivered}`);
    console.log(`  Frames rejected: ${diag.framesRejected}`);
    console.log(`  Frames dropped: ${diag.framesDropped}`);
    console.log(`  Native processing failures: ${diag.nativeProcessingFailures}`);
    console.log(`  Sequence diagnostics: lastSeq=${diag.frameDiagnostics.lastReceivedSeq}, gaps=${diag.frameDiagnostics.gapSeqs}, duplicates=${diag.frameDiagnostics.duplicateSeqs}`);
    console.log(`  Recognizer identity: ${JSON.stringify(diag.recognizer)}`);
    console.log(`  Buffer bounds: ${JSON.stringify(diag.bufferBounds)}`);
    // Cross-source consistency (strict, fails diagnose on disagreement):
    // the TS snapshot must now carry the sidecar's measured totals, so its
    // RTF cannot silently be 0 while the recognizer reports a real figure.
    const sidecarDiag = diag.recognizer?.sidecar ?? {};
    assert(
      typeof sidecarDiag.totalProcessingTimeMs === 'number' && sidecarDiag.totalProcessingTimeMs > 0,
      `Sidecar snapshot missing measured processing time (got ${sidecarDiag.totalProcessingTimeMs}); metrics would be inconsistent`
    );
    assert(
      typeof sidecarDiag.totalAudioDurationMs === 'number' && sidecarDiag.totalAudioDurationMs > 0,
      `Sidecar snapshot missing measured audio duration (got ${sidecarDiag.totalAudioDurationMs}); metrics would be inconsistent`
    );
    const sidecarRtf = sidecarDiag.realTimeFactor;
    assert(
      Number.isFinite(sidecarRtf) && sidecarRtf > 0 && Math.abs(sidecarRtf - diag.realTimeFactor) < 0.15,
      `Inconsistent RTF: recognizer=${diag.realTimeFactor} sidecar=${sidecarRtf} (must agree within 0.15)`
    );
    console.log(`  Metric consistency: recognizer RTF=${diag.realTimeFactor.toFixed(4)} sidecar RTF=${sidecarRtf.toFixed(4)} (agree within 0.15)`);

    console.log('Raw transcription output:', transcribed);

    // Assert expected transcript comparison
    if (!transcribed || transcribed.trim().length === 0) {
      console.error('DIAGNOSTIC FAILURE: Transcription output is empty!');
      process.exit(1);
    }

    const normalizedActual = normalizeText(transcribed);
    const expectedSample = normalizeText(EXPECTED_REFERENCE);
    console.log(`Normalized actual: "${normalizedActual}"`);
    console.log(`Expected sample:  "${expectedSample}"`);

    assert(normalizedActual === expectedSample, `Diagnostic failure: Normalized transcript "${normalizedActual}" does not match expected sample "${expectedSample}" exactly.`);

    console.log('DIAGNOSTIC SUCCESS: Offline real-speech WAV integrity, sample rate, and Whisper Small INT8 transcription verified against expected sample.');
    console.log('NOTE: this is an offline WAV diagnostic. It is NOT proof of live-microphone accuracy (see docs/evidence/ACCURACY-BASELINE.md §offline-vs-live).');

    if (diagnoseOut) {
      const report = {
        generatedAt: new Date().toISOString(),
        nodeVersion: process.version,
        platform: `${process.platform}/${process.arch}`,
        identity,
        wav: {
          path: path.relative(process.cwd(), localWavPath),
          sha256: computedHash,
          expectedSha256: EXPECTED_SHA256,
          contract: wavHeader,
        },
        segments: segmentMeta,
        rawHypothesis: transcribed,
        normalizedHypothesis: normalizedActual,
        expectedSample,
        match: normalizedActual === expectedSample,
        diagnostics: {
          realTimeFactor: diag.realTimeFactor,
          avgFrameTimeMs: diag.avgFrameTimeMs,
          framesDelivered: diag.framesDelivered,
          framesRejected: diag.framesRejected,
          framesDropped: diag.framesDropped,
          nativeProcessingFailures: diag.nativeProcessingFailures,
          gaps: diag.frameDiagnostics.gapSeqs,
          duplicates: diag.frameDiagnostics.duplicateSeqs,
          recognizer: diag.recognizer,
          bufferBounds: diag.bufferBounds,
        },
      };
      fs.writeFileSync(diagnoseOut, JSON.stringify(report, null, 2), 'utf8');
      console.log(`Baseline report written: ${diagnoseOut}`);
    }
  } catch (err) {
    console.error('Diagnosis failed:', err);
    process.exit(1);
  }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

runDiagnosis();