if (process.send) {
  process.send({ event: 'ready' });
}

process.on('message', (msg) => {
  if (msg && msg.action === 'start') {
    if (process.send) {
      process.send({ event: 'start-complete', sessionId: msg.sessionId, success: true });
    }
  } else if (msg && msg.action === 'stop') {
    if (process.send) {
      process.send({ event: 'stop-complete', sessionId: msg.sessionId, success: true });
    }
  } else if (msg && msg.action === 'push') {
    if (process.send) {
      process.send({ event: 'partial', sessionId: msg.sessionId, hypothesis: { words: [{ text: 'test' }] } });
    }
  } else if (msg && (msg.action === 'get-diagnostics' || msg.action === 'diagnostics')) {
    if (process.send) {
      if (msg.simulateError) {
        process.send({
          event: 'diagnostics-response',
          correlationId: msg.correlationId,
          error: 'Simulated worker diagnostics failure',
        });
      } else {
        process.send({
          event: 'diagnostics-response',
          correlationId: msg.correlationId,
          diagnostics: {
            totalFramesPushed: 0,
            audioStats: { lastRms: 0, lastPeak: 0, clippingCount: 0, sampleRate: 16000 },
            frameDiagnostics: { lastReceivedSeq: 0, duplicateSeqs: 0, gapSeqs: 0 },
            realTimeFactor: 0,
          },
        });
      }
    }
  }
});
