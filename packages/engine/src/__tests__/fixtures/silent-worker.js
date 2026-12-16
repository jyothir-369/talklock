if (process.send) {
  process.send({ event: 'ready' });
}

process.on('message', () => {
  // Intentionally never responds (used to exercise getWorkerDiagnostics timeout).
});
