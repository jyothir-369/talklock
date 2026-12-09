if (process.send) {
  process.send({ event: 'ready' });
}
process.on('message', (msg) => {
  if (msg && msg.action === 'start') {
    // started
  } else if (msg && msg.action === 'stop') {
    if (process.send) {
      process.send({ event: 'final', hypothesis: { words: [{ text: 'flushed' }], endpoint: true } });
    }
  } else if (msg && msg.action === 'push') {
    if (process.send) {
      process.send({ event: 'partial', hypothesis: { words: [{ text: 'processed' }], endpoint: false } });
    }
  }
});
