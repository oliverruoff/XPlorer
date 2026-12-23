class LiveAudioCapture extends AudioWorkletProcessor {
  frame = new DataView(new ArrayBuffer(640));
  offset = 0;

  process(inputs) {
    const channel = inputs[0][0];
    if (!channel) return true;
    for (const sample of channel) {
      this.frame.setInt16(this.offset, Math.max(-1, Math.min(1, sample)) * 32767, true);
      this.offset += 2;
      if (this.offset === this.frame.byteLength) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
        this.frame = new DataView(new ArrayBuffer(640));
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('live-audio-capture', LiveAudioCapture);
