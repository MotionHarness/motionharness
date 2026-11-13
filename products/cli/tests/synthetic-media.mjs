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

export function testTone(seconds = 6) {
  const samples = Math.round(seconds * 48000), wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) wav.writeInt16LE(Math.round(Math.sin(index * Math.PI * 2 * 440 / 48000) * 4096), 44 + index * 2);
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
