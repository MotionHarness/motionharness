import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeFixture, readPngPixel } from './native-harness.mjs';

const fixture = new URL('./fixtures/video-original.mp4', import.meta.url);
const config = { width: 320, height: 180, duration: 0.5, fps: 20 };
const scene = `import url from './clip.mp4?url';
export default async function ({root, media}) {
  const video = await media.video(url);
  root.style.background = 'red';
  video.element.style.width = '100%';
  root.append(video.element);
  return {
    async prepareFrame(time) {
      video.element.hidden = time < 0.1 || time >= 0.2;
      if (!video.element.hidden) await video.prepareFrame(time - 0.1);
    },
    dispose() { video.element.remove(); }
  };
}`;

test('default CEF switches only the H.264 session, including footage between trial frames', { timeout: 120000 }, async context => {
  const client = await nativeFixture(context, 'h264-fallback');
  delete client.env.MH_RENDER_ENGINE;
  const files = { 'src/clip.mp4': await readFile(fixture) };
  const plain = await client.standardProject('plain', { config, files, scene: `export default ({root}) => ({prepareFrame() {root.style.background = 'red';},dispose() {}});` });
  const preview = async (directory, name) => {
    const output = join(client.root, `${name}.png`);
    await client.run('preview', '--time', '0.15', '--output', output, '--project', directory);
    return readPngPixel(output);
  };
  assert.deepEqual(await preview(plain.directory, 'before'), [255, 0, 0, 255]);
  const video = await client.standardProject('video', { config, scene, files });
  assert.equal(video.renderEngineFallback?.reason, 'h264');
  assert.equal(video.renderEngine, 'chromium');
  const pixel = await preview(video.directory, 'video');
  assert(pixel[1] > 200 && pixel[2] > 200);
  const output = join(client.root, 'clip.mp4');
  const rendered = await client.run('render', output, '--project', video.directory);
  assert.equal(rendered.stats.renderEngine, 'chromium');
  assert.equal(rendered.progress.completed, 10);
  const checked = await client.run('preview', '--file', output, '--check-playback', '--project', client.root);
  assert.equal(checked.playback.completed, true);
  assert(checked.playback.totalVideoFrames > 0);
  const forced = await client.run('render', join(client.root, 'forced.png'), '--project', video.directory, '--engine', 'cef', '--json', '{"start":0}');
  assert.equal(forced.stats.renderEngine, 'cef');
  const other = await client.run('render', join(client.root, 'plain.png'), '--project', plain.directory);
  assert.equal(other.stats.renderEngine, 'cef');
  await writeFile(join(plain.directory, 'src', 'scene.js'), scene);
  assert.deepEqual(await preview(plain.directory, 'changed'), pixel);
  assert.equal((await client.run('open', plain.directory)).renderEngineFallback.reason, 'h264');
  const archive = join(client.root, 'video.vmg');
  const unpacked = join(client.root, 'unpacked');
  await client.run('pack', archive, '--project', video.directory);
  await client.run('unpack', archive, unpacked);
  assert.deepEqual(await preview(unpacked, 'reopened'), pixel);
});

test('explicit CEF stays strict and a missing H.264 override gives an actionable error', { timeout: 90000 }, async context => {
  const client = await nativeFixture(context, 'h264-strict');
  client.env.MH_RENDER_ENGINE = 'cef';
  client.env.MH_BROWSER_PATH = join(client.root, 'missing-browser');
  const { directory } = await client.standardProject('strict', {
    config, scene: scene.replace('time < 0.1 || time >= 0.2', 'false').replace('time - 0.1', '0'),
    files: { 'src/clip.mp4': await readFile(fixture) }, open: false,
  });
  await assert.rejects(client.run('open', directory), error => /H\.264/.test(error.message) && !/missing-browser/.test(error.message));
  await client.run('daemon', 'stop');
  delete client.env.MH_RENDER_ENGINE;
  await assert.rejects(client.run('open', directory), /CEF cannot decode H\.264.*MH_BROWSER_PATH.*missing-browser/s);
});
