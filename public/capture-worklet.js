/**
 * AudioWorkletProcessor that captures raw mono PCM samples and forwards them
 * in fixed-size chunks via MessagePort (zero SharedArrayBuffer / COOP / COEP needed,
 * so it works natively on GitHub Pages).
 */
class SstvCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunkSize = 2048;
    this.buffer = new Float32Array(this.chunkSize);
    this.pos = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;

    let offset = 0;
    while (offset < ch0.length) {
      const remaining = this.chunkSize - this.pos;
      const toCopy = Math.min(remaining, ch0.length - offset);
      this.buffer.set(ch0.subarray(offset, offset + toCopy), this.pos);
      this.pos += toCopy;
      offset += toCopy;

      if (this.pos >= this.chunkSize) {
        const out = this.buffer;
        this.port.postMessage(out, [out.buffer]);
        this.buffer = new Float32Array(this.chunkSize);
        this.pos = 0;
      }
    }
    return true;
  }
}

registerProcessor('sstv-capture-processor', SstvCaptureProcessor);
