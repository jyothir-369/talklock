const BaseProcessor = typeof AudioWorkletProcessor !== 'undefined' ? AudioWorkletProcessor : class {
  constructor() {
    this.port = { postMessage: () => {}, onmessage: null };
  }
};

class PCMProcessor extends BaseProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(1600);
    this.bufferedCount = 0;
    this.stopped = false;

    if (!this.port) {
      this.port = { postMessage: () => {}, onmessage: null };
    }

    const targetPort = this.port;
    targetPort.onmessage = (event) => {
      if (event.data && event.data.command === 'flush') {
        this.stopped = true;
        if (this.bufferedCount > 0) {
          const remaining = this.buffer.subarray(0, this.bufferedCount);
          targetPort.postMessage({ type: 'audio-frame', samples: Array.from(remaining) });
          this.bufferedCount = 0;
        }
        targetPort.postMessage({ type: 'flushed' });
      }
    };
  }

  process(inputs, outputs, parameters) {
    if (this.stopped) return true;
    const input = inputs[0];
    if (input && input.length > 0) {
      const channelData = input[0];
      let offset = 0;
      while (offset < channelData.length) {
        const space = 1600 - this.bufferedCount;
        const chunkLen = Math.min(space, channelData.length - offset);
        this.buffer.set(channelData.subarray(offset, offset + chunkLen), this.bufferedCount);
        this.bufferedCount += chunkLen;
        offset += chunkLen;

        if (this.bufferedCount === 1600) {
          if (!this.stopped && this.port && typeof this.port.postMessage === 'function') {
            this.port.postMessage({ type: 'audio-frame', samples: Array.from(this.buffer) });
          }
          this.bufferedCount = 0;
        }
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('pcm-processor', PCMProcessor);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PCMProcessor };
}
