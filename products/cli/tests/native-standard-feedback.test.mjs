import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { nativeFixture } from './native-harness.mjs';

const failure = promise => promise.then(() => assert.fail('the preview should fail'), error => error.message);

test('Standard failures name source locations and browser animations follow project time', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'standard-feedback');
  const project = join(f.root, 'project'), args = ['--project', project], scene = join(project, 'src/scene.js');
  // Workspaces often keep TMPDIR nearby, so compilers print the snapshot as a relative path.
  f.env.TMPDIR = join(f.root, 'tmp'); await mkdir(f.env.TMPDIR);
  await f.run('new', project);
  await writeFile(join(project, 'mh.json'), JSON.stringify({ version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'src/scene.js', width: 64, height: 48, duration: 2, fps: 10 }));

  // Build failures are plain text with project-relative locations, without compiler internals.
  await writeFile(scene, 'export default function ({ root }) {\n  return {\n    prepareFrame(time) { root.style.opacity = String(Math.min(1, time); },\n    dispose() {},\n  };\n}\n');
  const syntax = await failure(f.run('preview', '--times', '[0]', ...args));
  assert.match(syntax, /src\/scene\.js:3:\d+/);
  assert.doesNotMatch(syntax, /\u001b\[|rolldown|mh-composition-|\n\s+at /);

  // Author exceptions name the call, time and original source line, not bundle chunks.
  // A new build is first checked at sample times, so the reported time may differ.
  await writeFile(scene, "export default function ({ root }) {\n  const box = document.createElement('div');\n  root.append(box);\n  return {\n    prepareFrame(time) {\n      if (time > 1) box.missing.style.opacity = '1';\n    },\n    dispose() { box.remove(); },\n  };\n}\n");
  const runtime = await failure(f.run('preview', '--times', '[0,1.5]', ...args));
  assert.match(runtime, /prepareFrame\(1(\.\d+)?\) failed at src\/scene\.js:6:\d+: TypeError/);
  assert.doesNotMatch(runtime, /ExceptionDetails|chunks\/scene-/);

  // A CSS animation nobody controls is pinned to project time, whatever the seek order.
  await writeFile(scene, "export default function ({ root }) {\n  const style = document.createElement('style');\n  style.textContent = '@keyframes slide { from { transform: translateX(0) } to { transform: translateX(48px) } } .box { position: absolute; left: 0; top: 16px; width: 16px; height: 16px; background: #ff0000; animation: slide 2s linear both; }';\n  const box = document.createElement('div');\n  box.className = 'box';\n  root.style.background = '#000000';\n  root.append(style, box);\n  return { prepareFrame() {}, dispose() { root.replaceChildren(); } };\n}\n");
  const receipt = await f.run('preview', '--times', '[1,0,1]', '--output-dir', join(f.root, 'css'), ...args);
  const images = await Promise.all(receipt.frames.map(async frame => PNG.sync.read(await readFile(join(resolve(receipt.directory), frame.file)))));
  const center = png => {
    const row = Math.floor(24 * png.height / 48);
    let sum = 0, count = 0;
    for (let x = 0; x < png.width; x++) {
      const offset = (row * png.width + x) * 4;
      if (png.data[offset] > 200 && png.data[offset + 1] < 60) { sum += x; count++; }
    }
    return sum / count * 64 / png.width;
  };
  let difference = 0;
  for (let index = 0; index < images[0].data.length; index++) difference = Math.max(difference, Math.abs(images[0].data[index] - images[2].data[index]));
  assert(difference <= 1, 'the same time gives the same frame');
  assert(Math.abs(center(images[0]) - 32) <= 2, `box centre at 1s: ${center(images[0])}`);
  assert(Math.abs(center(images[1]) - 8) <= 2, `box centre at 0s: ${center(images[1])}`);
});
