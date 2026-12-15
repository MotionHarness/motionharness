import { PNG } from 'pngjs';

export function testImage() {
  const image = new PNG({ width: 16, height: 16 });
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const index = (y * image.width + x) * 4;
    image.data[index] = x * 16;
    image.data[index + 1] = y * 16;
    image.data[index + 2] = 80;
    image.data[index + 3] = 255;
  }
  return PNG.sync.write(image);
}

export function wavHeader({ dataBytes, sampleRate = 48000, channels = 1 }) {
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

export function testTone(secondsOrOptions = 6, extra = {}) {
  const options = typeof secondsOrOptions === 'object' ? secondsOrOptions : { seconds: secondsOrOptions, ...extra };
  const { seconds = 6, sampleRate = 48000, channels = 1, frequency = 440, amplitude = 4096, sample } = options;
  const frames = Math.round(seconds * sampleRate);
  const dataBytes = frames * channels * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wavHeader({ dataBytes, sampleRate, channels }).copy(wav);
  for (let index = 0; index < frames; index++) {
    const value = sample ? sample(index, sampleRate) : Math.round(Math.sin(index * Math.PI * 2 * frequency / sampleRate) * amplitude);
    for (let ch = 0; ch < channels; ch++) wav.writeInt16LE(value, 44 + (index * channels + ch) * 2);
  }
  return wav;
}

export async function testVideoWithSound() {
  const { createRequire } = await import('node:module');
  const { readFile } = await import('node:fs/promises');
  const require = createRequire(new URL('../../../packages/core/package.json', import.meta.url));
  const { Input, BufferSource, ALL_FORMATS, Output, BufferTarget, Mp4OutputFormat, EncodedVideoPacketSource, EncodedAudioPacketSource, EncodedPacketSink } = require('mediabunny');
  const video = new Input({ source: new BufferSource(await readFile(new URL('./fixtures/frame-colors.mp4', import.meta.url))), formats: ALL_FORMATS });
  const audio = new Input({ source: new BufferSource(testTone(2.4)), formats: ALL_FORMATS });
  try {
    const tracks = [await video.getPrimaryVideoTrack(), await audio.getPrimaryAudioTrack()];
    const sources = [new EncodedVideoPacketSource(await tracks[0].getCodec()), new EncodedAudioPacketSource(await tracks[1].getCodec())];
    const target = new BufferTarget(), output = new Output({ format: new Mp4OutputFormat(), target });
    output.addVideoTrack(sources[0]); output.addAudioTrack(sources[1]);
    await output.start();
    for (let index = 0; index < tracks.length; index++) {
      const decoderConfig = await tracks[index].getDecoderConfig();
      for await (const packet of new EncodedPacketSink(tracks[index]).packets()) await sources[index].add(packet, { decoderConfig });
      sources[index].close();
    }
    await output.finalize();
    return Buffer.from(target.buffer);
  } finally { video.dispose(); audio.dispose(); }
}
