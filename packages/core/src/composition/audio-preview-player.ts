import type {CompositionAudio} from './audio.js';
import {previewAudioWorkletSource} from './audio-preview-stream.js';

/** Sound grants and picture playback share the same bounded frame interval. */
export function nextPreviewFrameTime(time: number, duration: number, fps: number) {
  return Math.min(duration, (Math.floor(time * fps + 1e-7) + 1) / fps);
}

const modules = new WeakMap<AudioContext, Promise<void>>();
async function loadModule(context: AudioContext) {
  let pending = modules.get(context);
  if (!pending) {
    pending = (async () => {
      const url = URL.createObjectURL(new Blob([previewAudioWorkletSource()], {type: 'text/javascript'}));
      try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    })().catch(error => { modules.delete(context); throw error; });
    modules.set(context, pending);
  }
  await pending;
}

/** Precompute bounded PCM ahead, but only release audio through a displayed frame.
 * The audio thread stops at that boundary even if rendering blocks the UI thread. */
export async function createFrameAudioPlayback(context: AudioContext, output: AudioNode,
  audio: CompositionAudio, start: number, duration: number, fps: number, failed: (error: unknown) => void, signal: AbortSignal, once = false) {
  await loadModule(context);
  signal.throwIfAborted();
  const total = Math.round(duration * audio.sampleRate), initial = Math.round(start * audio.sampleRate) % total;
  const node = new AudioWorkletNode(context, 'mh-preview-audio', {numberOfInputs: 0, numberOfOutputs: 1,
    outputChannelCount: [2], processorOptions: {inputRate: audio.sampleRate, start: initial, fps}});
  let closed = false, next = initial, cycle = 0, lastFrame: number | undefined, grantedStart = initial;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let snapshot = {position: initial, rate: 1, moving: false, limit: initial, at: context.currentTime};
  const position = () => Math.min(snapshot.limit, snapshot.position + (snapshot.moving ? Math.max(0, context.currentTime - snapshot.at) * audio.sampleRate * snapshot.rate : 0));
  node.port.onmessage = ({data}: MessageEvent<typeof snapshot>) => { if (!closed) snapshot = data; };
  node.connect(output);
  const onError = () => { if (!closed) failed(new Error('逐帧预览音频处理失败，请重新播放。')); };
  node.addEventListener('processorerror', onError);
  const controller = {
    get time() { return once ? Math.min(duration, position() / audio.sampleRate) : (position() % total) / audio.sampleRate; },
    get canAdvance() {
      // A one-shot final frame must release its remaining PCM before the
      // transport pauses; looping previews retain their existing grant pacing.
      const boundary = once && lastFrame !== undefined && nextPreviewFrameTime(lastFrame, duration, fps) === duration ? total : grantedStart;
      return position() + 1 >= boundary;
    },
    followFrame(time: number, rate: number) {
      if (closed || time === lastFrame) return;
      if (lastFrame !== undefined && time < lastFrame) cycle++;
      lastFrame = time;
      grantedStart = cycle * total + Math.round(time * audio.sampleRate);
      const end = nextPreviewFrameTime(time, duration, fps);
      node.port.postMessage({type: 'grant', until: cycle * total + Math.round(end * audio.sampleRate), rate});
    },
    stop() {
      if (closed) return;
      snapshot = {...snapshot, position: position(), moving: false};
      closed = true; clearTimeout(timer); node.removeEventListener('processorerror', onError);
      signal.removeEventListener('abort', controller.stop);
      node.port.onmessage = null; node.port.postMessage({type: 'stop'});
      // Let the 3ms tail finish; the processor consumes no further source samples.
      setTimeout(() => { node.disconnect(); node.port.close(); }, 10);
    },
  };
  signal.addEventListener('abort', controller.stop, {once: true});
  const fill = async () => {
    try {
      let blocks = 0;
      while (!closed && blocks++ < 4 && (!once || next < total) && next < position() + audio.sampleRate * .45) {
        const at = next % total, count = Math.min(Math.round(audio.sampleRate * .12), total - at);
        const chunk = await audio.render(at / audio.sampleRate, count / audio.sampleRate, signal);
        if (closed) return;
        if (chunk.channels.length !== 2 || chunk.channels.some(channel => channel.length !== count)) throw new Error('Audio renderer returned an incomplete sample block');
        node.port.postMessage({type: 'audio', start: next, channels: chunk.channels}, chunk.channels.map(channel => channel.buffer as ArrayBuffer));
        next += count;
      }
      if (!closed) timer = setTimeout(() => void fill(), 40);
    } catch (error) { if (!closed) { controller.stop(); failed(error); } }
  };
  await fill();
  return controller;
}
