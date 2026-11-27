import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { nativeFixture } from './native-harness.mjs';

const defaults = {
  standard: {
    entry: 'src/scene.js', sources: ['scene.js'],
    settings: { width: 1280, height: 720, fps: 30, duration: 4 },
    background: [20, 20, 20, 255], settledTime: .8,
  },
  pro: {
    entry: 'src/project.ts', sources: ['Poster.tsx', 'Title.tsx', 'assets.d.ts', 'project.ts', 'title.css'],
    settings: { width: 800, height: 450, fps: 30, duration: 3 },
    background: [17, 24, 39, 255], settledTime: .6,
  },
};
const transformDefaults = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, skew: 0, anchorX: 0, anchorY: 0, opacity: 1 };

function foreground(frame, background) {
  const result = { count: 0, top: frame.height, maxRed: background[0] };
  // The preview capture includes the Studio canvas border.
  for (let y = 1; y < frame.height - 1; y++) for (let x = 1; x < frame.width - 1; x++) {
    const offset = (y * frame.width + x) * 4;
    if (background.every((value, channel) => frame.data[offset + channel] === value)) continue;
    result.count++;
    result.top = Math.min(result.top, y);
    result.maxRed = Math.max(result.maxRed, frame.data[offset]);
  }
  return result;
}

function assertSameFrame(actual, expected, message) {
  assert.equal(actual.width, expected.width, message);
  assert.equal(actual.height, expected.height, message);
  assert(actual.data.equals(expected.data), message);
}

for (const [type, expected] of Object.entries(defaults)) test(`new ${type} preserves the original title scene, editing and package reopening`, { timeout: 300000 }, async t => {
  const f = await nativeFixture(t, `new-defaults-${type}`), directory = join(f.root, 'project');
  const sdk = process.env.MH_NATIVE_TEST_SDK || fileURLToPath(new URL('../../sdk', import.meta.url));
  await f.run('new', directory, ...(type === 'pro' ? ['--type', 'pro', '--sdk', `file:${sdk}`] : []));
  const config = JSON.parse(await readFile(join(directory, 'mh.json'), 'utf8'));
  assert.equal(config.version, 3);
  assert.equal(config.projectType, type);
  assert.equal(config.runtimeVersion, 1);
  assert.equal(config.entry, expected.entry);
  assert.deepEqual((await readdir(join(directory, 'src'))).sort(), expected.sources);
  const state = await f.run('inspect', '--view', 'full', '--project', directory);
  assert.deepEqual(state.document.settings, expected.settings);
  if (type === 'standard') {
    for (const [name, value] of Object.entries(expected.settings)) assert.equal(config[name], value);
    assert.equal(state.document.instances, undefined);
    assert.match(await readFile(join(directory, config.entry), 'utf8'), /textContent\s*=\s*['"]MotionHarness['"]/);
  } else {
    const root = state.document.instances[state.document.rootInstanceId];
    assert.equal(state.document.compositionId, 'poster');
    assert.equal(root.componentId, 'poster');
    assert.equal(Object.keys(state.document.instances).length, 3);
    assert.notEqual(root.values.main.$instance, root.values.subtitle.$instance);
    assert.deepEqual(root.values, {
      ...transformDefaults, background: '#111827', graphics: [], groups: [],
      main: root.values.main, subtitle: root.values.subtitle,
    });
    assert.deepEqual(root.tracks, {});
    const parameters = state.schema.components.poster.parameters;
    assert.equal(parameters.background.animatable, true);
    assert.equal(parameters.graphics.kind, 'component-list');
    assert.equal(parameters.groups.kind, 'component-list');
    assert.equal(parameters.groups.componentId, 'graphic-group');
    assert.equal(parameters.subtitle.editableTiming, true);
    for (const [parameter, text, fontSize] of [['main', '新品发布', 64], ['subtitle', '让创意动起来', 32]]) {
      assert.equal(parameters[parameter].componentId, 'title');
      const title = state.document.instances[root.values[parameter].$instance];
      assert.equal(title.componentId, 'title');
      assert.deepEqual(title.values, { ...transformDefaults, text, fontSize, color: '#60a5fa' });
      assert.deepEqual(title.timing, { start: 0 });
      assert.deepEqual(Object.keys(title.tracks).sort(), ['opacity', 'y']);
      for (const [name, start, end] of [['y', 30, 0], ['opacity', 0, 1]]) {
        assert.deepEqual(title.tracks[name].keyframes.map(({ time, value, easing }) => ({ time, value, easing })), [
          { time: 0, value: start, easing: 'ease-out' },
          { time: .6, value: end, easing: 'linear' },
        ]);
      }
    }
    const fontSize = state.schema.components.title.parameters.fontSize;
    assert.equal(fontSize.default, 48);
    assert.equal(fontSize.min, 12);
    assert.equal(fontSize.max, 240);
    assert.equal(fontSize.animatable, true);
  }
  let captureIndex = 0;
  const preview = async (time, project = directory) => {
    const path = join(f.root, `frame-${captureIndex++}.png`);
    const receipt = await f.run('preview', '--time', String(time), '--output', path, '--project', project);
    assert.equal(receipt.time, time);
    assert.equal(receipt.displayed, true);
    assert.equal(receipt.currentSource, true);
    assert.equal(receipt.currentData, true);
    const frame = PNG.sync.read(await readFile(path));
    assert(frame.width > 0 && frame.height > 0);
    assert(Math.abs(frame.height - frame.width * expected.settings.height / expected.settings.width) <= 1, 'preview preserves the authored aspect ratio');
    return frame;
  };
  const intro = await preview(.3), settled = await preview(2.37), zero = await preview(0);
  const introText = foreground(intro, expected.background), settledText = foreground(settled, expected.background);
  assert.equal(foreground(zero, expected.background).count, 0, 'time zero contains only the authored background');
  assert(introText.count > 0 && settledText.count > 0, 'the default title appears in real preview pixels');
  assert(introText.top > settledText.top, 'the title moves up during its entrance');
  assert(introText.maxRed < settledText.maxRed, 'the title fades in during its entrance');
  assertSameFrame(await preview(.3), intro, 'seeking back from later frames reproduces the entrance');
  assertSameFrame(await preview(expected.settledTime), settled, 'the title holds after its entrance finishes');
  // Chromium can rasterize settled text one colour level apart depending on
  // whether the previous preview drew it semi-transparent. Compare reopened
  // frames with original frames captured in the same order, so the round trip
  // checks packaging rather than which frame an earlier assertion displayed.
  const roundTrip = async (name, times) => {
    const before = (await f.run('inspect', '--view', 'full', '--project', directory)).document;
    const exportTime = times[0];
    const frames = [];
    for (const time of times) frames.push([time, await preview(time)]);
    const exported = join(f.root, `${name}-export.png`);
    const rendered = await f.run('render', exported, '--json', JSON.stringify({ start: exportTime }), '--project', directory);
    assert.equal(rendered.saved, true);
    const exportedFrame = PNG.sync.read(await readFile(exported));
    assert.equal(exportedFrame.width, expected.settings.width);
    assert.equal(exportedFrame.height, expected.settings.height);
    const archive = join(f.root, `${name}.vmg`), reopened = join(f.root, `${name}-reopened`);
    await f.run('pack', archive, '--project', directory);
    await f.run('unpack', archive, reopened);
    const after = await f.run('inspect', '--view', 'full', '--project', reopened);
    assert.deepEqual(after.document, before, `${name} preserves the saved document`);
    for (const [time, frame] of frames) {
      assertSameFrame(await preview(time, reopened), frame, `${name} preserves preview pixels at ${time}s`);
    }
    const reexported = join(f.root, `${name}-reopened-export.png`);
    await f.run('render', reexported, '--json', JSON.stringify({ start: exportTime }), '--project', reopened);
    assertSameFrame(PNG.sync.read(await readFile(reexported)), exportedFrame, `${name} preserves exported PNG pixels`);
  };
  await roundTrip('default', [.3, 0, 2.37]);
  if (type === 'pro') {
    const root = state.document.instances[state.document.rootInstanceId];
    const mainId = root.values.main.$instance, subtitleId = root.values.subtitle.$instance;
    for (const [id, parameter, value] of [[mainId, 'text', 'CLI title'], [mainId, 'fontSize', 80], [subtitleId, 'text', 'CLI subtitle']]) {
      const edited = await f.run('param', 'set', id, parameter, '--value', JSON.stringify(value), '--project', directory);
      assert.equal(edited.saved, true);
    }
    // Capture the settled poster after an entrance frame, as it is compared below.
    const editedIntro = await preview(.3), editedPoster = await preview(2.37);
    assert(!editedPoster.data.equals(settled.data), 'editing the title parameters changes the poster');
    await f.run('keyframe', 'set', mainId, 'y', '--time', '.3', '--value', '80', '--project', directory);
    const edited = await f.run('inspect', '--view', 'full', '--project', directory);
    const main = edited.document.instances[mainId], subtitle = edited.document.instances[subtitleId];
    assert.deepEqual(main.values, { ...state.document.instances[mainId].values, text: 'CLI title', fontSize: 80 });
    assert.deepEqual(subtitle.values, { ...state.document.instances[subtitleId].values, text: 'CLI subtitle' });
    assert.deepEqual(edited.document.instances[state.document.rootInstanceId].values, root.values);
    assert.deepEqual(main.tracks.y.keyframes.map(({ time, value }) => ({ time, value })), [
      { time: 0, value: 30 }, { time: .3, value: 80 }, { time: .6, value: 0 },
    ]);
    assert.deepEqual(main.tracks.opacity, state.document.instances[mainId].tracks.opacity);
    assert.deepEqual(subtitle.tracks, state.document.instances[subtitleId].tracks);
    const animatedIntro = await preview(.3);
    assert(!animatedIntro.data.equals(editedIntro.data), 'editing a Title keyframe changes its entrance pixels');
    assertSameFrame(await preview(2.37), editedPoster, 'the edited entrance still settles at its original endpoint');
    assertSameFrame(await preview(.3), animatedIntro, 'edited titles also support repeatable arbitrary seeking');
    await roundTrip('edited', [.3, 2.37]);
  }
});
