import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { execute, nativeFixture } from './native-harness.mjs';

function pulseAudio() {
  const rate = 48000, length = rate * 2, bytes = Buffer.alloc(44 + length * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(length * 2, 40);
  for (let sample = 0; sample < length; sample++) {
    const time = sample / rate, audible = time >= .5 && time < .7 || time >= 1.5 && time < 1.7;
    bytes.writeInt16LE(audible ? Math.round(Math.sin(sample * 700 * 2 * Math.PI / rate) * 12000) : 0, 44 + sample * 2);
  }
  return bytes;
}

function assertPicture(bytes, red) {
  const image = PNG.sync.read(bytes), pixel = (60 * image.width + 80) * 4;
  const rgb = [...image.data.subarray(pixel, pixel + 3)];
  assert(red ? rgb[0] > 180 && rgb[1] < 45 && rgb[2] < 45 : rgb.every(value => value < 15),
    `Expected ${red ? 'red pulse' : 'black'}, received ${rgb}`);
}

const scene = `import config from '../mh.json';
import clipUrl from '../assets/clip.mp4?url';
export default async function ({root, media}) {
  const clip = config.audio.find(track => track.src === 'assets/clip.mp4');
  const video = await media.video(clipUrl);
  root.style.background = '#000';
  Object.assign(video.element.style, {width:'100%',height:'100%'});
  root.append(video.element);
  return {
    async prepareFrame(time) {
      const elapsed = time - (clip.start ?? 0);
      const active = elapsed >= 0 && elapsed < clip.duration;
      video.element.hidden = !active;
      if (active) await video.prepareFrame(elapsed + (clip.offset ?? 0));
    },
    dispose() { video.element.remove(); }
  };
};`;

test('Standard scenes reuse mh.json timing through ordinary JSON imports for preview, audio and packed exports', { timeout: 180000 }, async t => {
  const f = await nativeFixture(t, 'standard-media-config'), project = join(f.root, 'project');
  f.env.TMPDIR = join(f.root, 'tmp'); await mkdir(f.env.TMPDIR);
  await f.run('new', project); await mkdir(join(project, 'assets'));
  const wav = join(f.root, 'pulses.wav'); await writeFile(wav, pulseAudio());
  await execute('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=20:d=2',
    '-i', wav, '-vf', "drawbox=x=0:y=0:w=iw:h=ih:c=red:t=fill:enable='between(t,0.5,0.7)+between(t,1.5,1.7)'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(project, 'assets/clip.mp4')], f.env);
  const config = { version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'src/scene.js',
    width: 320, height: 180, duration: 3, fps: 20,
    audio: [{ src: 'assets/clip.mp4', start: .5, offset: 0, duration: 2 }] };
  const configPath = join(project, 'mh.json'), sourcePath = join(project, 'src/scene.js');
  await writeFile(configPath, JSON.stringify(config)); await writeFile(sourcePath, scene);
  await f.run('open', project);

  async function preview(directory, label, expected) {
    const output = join(f.root, label);
    await f.run('preview', '--project', directory, '--times', '[1.1,1.6,2.1,1.1]', '--output-dir', output);
    const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
    assert.equal(manifest.complete, true); assert.equal(manifest.frames.length, 4);
    const frames = await Promise.all(manifest.frames.map(frame => readFile(frame.output)));
    frames.forEach((bytes, index) => assertPicture(bytes, expected[index]));
    assert.deepEqual(frames[0], frames[3], 'A backward seek must produce the same actual frame');
  }

  async function rendered(directory, label, pulseTimes) {
    const output = join(f.root, `${label}.mp4`);
    const result = await f.run('render', output, '--project', directory);
    assert.equal(result.saved, true);
    const meta = JSON.parse(await execute('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output], f.env));
    const video = meta.streams.find(stream => stream.codec_type === 'video');
    assert.equal(video.width, 320); assert.equal(video.height, 180); assert.equal(video.avg_frame_rate, '20/1');
    assert(Math.abs(Number(meta.format.duration) - 3) < .051);
    const pcmPath = join(f.root, `${label}.pcm`);
    await execute('ffmpeg', ['-v', 'error', '-i', output, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', pcmPath], f.env);
    const pcm = await readFile(pcmPath);
    assert(pcm.length >= 3 * 48000 * 4, 'The complete audio interval must exist');
    for (const time of [1.1, 1.6, 2.1, 2.6]) {
      const audible = pulseTimes.includes(time), frame = join(f.root, `${label}-${time}.png`);
      await execute('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', output, '-frames:v', '1', frame], f.env);
      assertPicture(await readFile(frame), audible);
      let squares = 0, count = 0;
      for (let sample = Math.round((time - .025) * 48000); sample < Math.round((time + .025) * 48000); sample++) {
        squares += pcm.readFloatLE(sample * 4) ** 2; count++;
      }
      const rms = Math.sqrt(squares / count);
      assert(audible ? rms > .08 : rms < .005, `Unexpected audio at ${time}s: RMS ${rms}`);
    }
  }

  await preview(project, 'before-preview', [true, false, true, true]);
  await rendered(project, 'before', [1.1, 2.1]);
  config.audio[0] = { ...config.audio[0], start: 1.5, offset: .5, duration: 1 };
  // One ordinary config edit moves/trims both sound and picture. No scene edit,
  // explicit reload, source patching or synchronization helper is involved.
  const changedConfig = JSON.stringify(config); await writeFile(configPath, changedConfig);
  await preview(project, 'after-preview', [false, true, false, false]);
  await rendered(project, 'after', [1.6]);
  assert.equal(await readFile(sourcePath, 'utf8'), scene);
  const archive = join(f.root, 'shared-timing.vmg'); await f.run('pack', archive, '--project', project);
  await f.run('close', project);
  const reopened = join(f.root, 'reopened'); await f.run('unpack', archive, reopened); await f.run('open', reopened);
  assert.equal(await readFile(join(reopened, 'mh.json'), 'utf8'), changedConfig);
  assert.equal(await readFile(join(reopened, 'src/scene.js'), 'utf8'), scene);
  await preview(reopened, 'reopened-preview', [false, true, false, false]);
  await rendered(reopened, 'reopened', [1.6]);
});
