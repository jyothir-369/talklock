if (process.send) {
  process.send({ event: 'ready' });
}
process.on('message', (msg) => {
  if (msg && msg.action === 'ping') {
    process.send({ event: 'pong' });
  }
});
