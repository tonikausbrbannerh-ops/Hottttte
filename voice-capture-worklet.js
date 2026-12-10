class HotteVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frameSize = Math.round(sampleRate / 50);
    this.frame = new Float32Array(this.frameSize);
    this.offset = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    let position = 0;
    while (position < channel.length) {
      const length = Math.min(this.frameSize - this.offset, channel.length - position);
      this.frame.set(channel.subarray(position, position + length), this.offset);
      this.offset += length;
      position += length;
      if (this.offset === this.frameSize) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Float32Array(this.frameSize);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('hotte-voice-capture', HotteVoiceCapture);
