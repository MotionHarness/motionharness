/** Bounded, mixed PCM playback. This factory also runs on the audio thread;
 * keep it self-contained (no imports or main-thread work inside the factory). */
export function createPreviewAudioStream(inputRate: number, outputRate: number, start: number) {
  let position = start, limit = start, rate = 1, stopped = false;
  let gain = 0, tail = 0, lastLeft = 0, lastRight = 0;
  const ramp = Math.max(1, Math.round(outputRate * .003));
  const chunks: {start: number; channels: Float32Array[]}[] = [];
  function sample(chunk: typeof chunks[number], channel: number, index: number, fraction: number) {
    const data = chunk.channels[channel] ?? chunk.channels[0];
    const next = data[index + 1] ?? (chunks[1]?.start === chunk.start + data.length ? (chunks[1].channels[channel] ?? chunks[1].channels[0])[0] : data[index]);
    return data[index] + (next - data[index]) * fraction;
  }
  return {
    get position() { return position; },
    get rate() { return rate; },
    get limit() { return limit; },
    get finished() { return stopped && tail <= 0; },
    get moving() { return !stopped && position < limit && chunks.some(c => position >= c.start && position < c.start + c.channels[0].length); },
    append(start: number, channels: Float32Array[]) { if (!stopped) chunks.push({start, channels}); },
    grant(until: number, speed: number) {
      if (stopped || !Number.isFinite(until) || !Number.isFinite(speed) || speed <= 0) return;
      limit = Math.max(limit, until); rate = Math.min(1, speed);
    },
    stop() { stopped = true; chunks.length = 0; },
    process(left: Float32Array, right: Float32Array) {
      for (let i = 0; i < left.length; i++) {
        while (chunks.length && position >= chunks[0].start + chunks[0].channels[0].length) chunks.shift();
        const chunk = chunks[0];
        if (!stopped && position < limit && chunk && position >= chunk.start) {
          const at = position - chunk.start, index = Math.floor(at), fraction = at - index;
          gain = Math.min(1, gain + 1 / ramp);
          lastLeft = sample(chunk, 0, index, fraction) * gain; lastRight = sample(chunk, 1, index, fraction) * gain;
          left[i] = lastLeft; right[i] = lastRight; tail = ramp;
          position = Math.min(limit, position + rate * inputRate / outputRate);
        } else {
          // Decay only the last output sample; never consume future project audio.
          const decay = Math.max(0, --tail) / ramp;
          left[i] = lastLeft * decay; right[i] = lastRight * decay; gain = 0;
        }
      }
    },
  };
}

export function previewAudioWorkletSource() {
  return `const createStream = ${createPreviewAudioStream.toString()};
registerProcessor('mh-preview-audio', class extends AudioWorkletProcessor {
  constructor(options) {
    super(); const p = options.processorOptions;
    this.stream = createStream(p.inputRate, sampleRate, p.start);
    this.frameSamples = p.inputRate / p.fps; this.previousFrame = -1; this.previousMoving = false;
    this.port.onmessage = ({data}) => {
      if (data.type === 'audio') this.stream.append(data.start, data.channels);
      if (data.type === 'grant') this.stream.grant(data.until, data.rate);
      if (data.type === 'stop') this.stream.stop();
      this.report();
    };
  }
  report() {
    this.port.postMessage({position:this.stream.position, rate:this.stream.rate, moving:this.stream.moving, limit:this.stream.limit, at:currentTime});
  }
  process(inputs, outputs) {
    const out = outputs[0]; if (!out || out.length < 2) return true;
    this.stream.process(out[0], out[1]);
    const frame = Math.floor(this.stream.position / this.frameSamples), moving = this.stream.moving;
    if (frame !== this.previousFrame || moving !== this.previousMoving) {
      this.previousFrame = frame; this.previousMoving = moving;
      this.port.postMessage({position:this.stream.position,rate:this.stream.rate,moving,limit:this.stream.limit,at:currentTime+out[0].length/sampleRate});
    }
    return !this.stream.finished;
  }
});`;
}
