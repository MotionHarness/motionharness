import {expect, it} from 'vitest';
import {createPreviewAudioStream, previewAudioWorkletSource} from '../src/composition/audio-preview-stream.js';

const block = (stream: ReturnType<typeof createPreviewAudioStream>, length: number) => {
  const left = new Float32Array(length), right = new Float32Array(length);
  stream.process(left, right); return left;
};
it('never consumes samples beyond displayed frames, even across a long main-thread stall', () => {
  const stream = createPreviewAudioStream(48000, 48000, 0);
  stream.append(0, [new Float32Array(48000).fill(.5)]);
  expect(block(stream, 4800).every(value => value === 0)).toBe(true);
  expect(stream.position).toBe(0);
  stream.grant(1600, 1);
  const out = block(stream, 48000);
  expect(stream.position).toBe(1600);
  expect(out[1000]).toBe(.5);
  expect(out[1600]).toBeGreaterThan(0);
  expect(out.slice(1744).every(value => value === 0)).toBe(true);
  stream.grant(3200, .5); block(stream, 1600);
  expect(stream.position).toBe(2400);
});
it('joins contiguous grants and PCM blocks without a per-frame fade', () => {
  const stream = createPreviewAudioStream(48000, 48000, 0);
  stream.append(0, [new Float32Array(1600).fill(.5)]);
  stream.append(1600, [new Float32Array(1600).fill(.5)]);
  stream.grant(1600, 1); block(stream, 1000);
  stream.grant(3200, 1);
  expect(block(stream, 2000).every(value => value === .5)).toBe(true);
  expect(stream.position).toBe(3000);
});
it('holds the cursor on starvation and resumes the missing samples rather than skipping them', () => {
  const stream = createPreviewAudioStream(48000, 48000, 400);
  stream.grant(1000, 1);
  block(stream, 48000); expect(stream.position).toBe(400);
  stream.append(400, [new Float32Array(600).fill(.25)]);
  block(stream, 200); expect(stream.position).toBe(600);
  stream.stop(); block(stream, 48000); expect(stream.position).toBe(600);
});
it('resamples continuously across different device rates and non-grid starting positions', () => {
  const stream = createPreviewAudioStream(48000, 44100, 720);
  stream.append(720, [Float32Array.from({length: 4000}, (_, i) => i / 4000)]);
  stream.grant(4720, .5);
  block(stream, 4410);
  expect(stream.position).toBeCloseTo(3120, 5);
});
it('decays a real stop within 3ms and fades resumed audio without moving its time', () => {
  const stream = createPreviewAudioStream(48000, 48000, 0);
  stream.append(0, [new Float32Array(5000).fill(1)]);
  stream.grant(1000, 1); block(stream, 1000);
  const tail = block(stream, 144);
  expect(tail[0]).toBeCloseTo(143 / 144);
  expect(tail[143]).toBe(0); expect(stream.position).toBe(1000);
  stream.grant(2000, 1);
  const resumed = block(stream, 144);
  expect(resumed[0]).toBeCloseTo(1 / 144); expect(resumed[143]).toBeCloseTo(1);
  expect(stream.position).toBe(1144);
});
it('serializes into a standalone worklet with no main-thread module dependencies', () => {
  let Processor: any;
  class Base {port = {postMessage() {}, onmessage: null};}
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'currentTime', previewAudioWorkletSource())(
    Base, (_name: string, value: any) => {Processor = value;}, 48000, 0);
  const processor = new Processor({processorOptions: {inputRate: 48000, start: 0, fps: 30}});
  processor.port.onmessage({data: {type: 'audio', start: 0, channels: [new Float32Array(1000).fill(.5)]}});
  processor.port.onmessage({data: {type: 'grant', until: 1000, rate: .5}});
  const output = [new Float32Array(128), new Float32Array(128)];
  expect(processor.process([], [output])).toBe(true);
  expect(output[0][100]).toBeGreaterThan(0);
  processor.port.onmessage({data: {type: 'stop'}});
  expect(processor.process([], [output])).toBe(true);
  expect(processor.process([], [output])).toBe(false);
});
