import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

test('Standard preserves percentage, fixed and normal-flow layout across execution, Studio and export', { timeout: 180000 }, async t => {
  const f = await nativeFixture(t, 'standard-layout');
  f.env.TMPDIR = join(f.root, 'tmp'); await mkdir(f.env.TMPDIR);
  const browser = await chromium.launch({ executablePath: findBrowserExecutable(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const mode of ['percentage', 'fixed', 'flow', 'replace']) await t.test(mode, async () => {
    const project = join(f.root, mode), args = ['--project', project];
    await f.run('new', project);
    await writeFile(join(project, 'mh.json'), JSON.stringify({ version: 3, projectType: 'standard', runtimeVersion: 1,
      entry: 'src/scene.js', width: 320, height: 180, duration: 1, fps: 4 }));
    await writeFile(join(project, 'src/scene.js'), `export default function({root,width,height}) {
      const mode = ${JSON.stringify(mode)}, expectedHeight = mode === 'flow' ? height / 2 : height;
      root.style.cssText = 'position:relative;overflow:hidden' + (mode === 'replace' ? '' : ';width:' + (mode === 'fixed' ? width + 'px' : '100%')
        + ';height:' + (mode === 'fixed' ? height + 'px' : mode === 'flow' ? 'auto' : '100%'));
      if (mode === 'flow') { const spacer = document.createElement('div'); spacer.style.height = expectedHeight + 'px'; root.append(spacer); }
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.style.cssText = 'position:absolute;inset:0;width:50%;height:100%';
      svg.innerHTML = '<rect width="100%" height="100%"/>';
      const canvas = document.createElement('canvas'); canvas.width = width / 2; canvas.height = expectedHeight;
      canvas.style.cssText = 'position:absolute;right:0;top:0;width:50%;height:100%';
      root.append(svg, canvas);
      return { prepareFrame(time) {
        const bounds = root.getBoundingClientRect();
        if (bounds.width !== width || bounds.height !== expectedHeight)
          throw new Error('Unexpected logical root size: ' + bounds.width + 'x' + bounds.height);
        svg.firstElementChild.setAttribute('fill', time < .5 ? '#ff0000' : '#00ff00');
        if(mode==='replace'){const gl=canvas.getContext('webgl2');gl.clearColor(0,0,1,1);gl.clear(gl.COLOR_BUFFER_BIT);}
        else {const context = canvas.getContext('2d'); context.fillStyle = '#0000ff'; context.fillRect(0, 0, canvas.width, canvas.height);}
      }, dispose() { root.replaceChildren(); } };
    }`);
    // Build activation runs the scene in the separate execution page first.
    const session = await f.run('open', project);
    const receipt = await f.run('preview', '--times', '[0.75,0,0.75]', '--output-dir', join(f.root, mode + '-frames'), ...args);
    const images = await Promise.all(receipt.frames.map(async frame => PNG.sync.read(await readFile(join(resolve(receipt.directory), frame.file)))));
    const pixel = (image, x, y) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
    const sample = image => [Math.floor(image.width / 4), Math.floor(image.height / (mode === 'flow' ? 4 : 2))];
    for (const [index, image] of images.entries()) {
      const [x, y] = sample(image);
      assert.deepEqual(pixel(image, x, y), index === 1 ? [255, 0, 0] : [0, 255, 0]);
      assert.deepEqual(pixel(image, x * 3, y), [0, 0, 255]);
    }
    assert.deepEqual(images[0].data, images[2].data, 'backward and repeated seeks preserve the picture');
    const output = join(f.root, mode + '-scaled.png');
    await f.run('render', output, '--json', JSON.stringify({ width: 160, height: 90, start: .75 }), ...args);
    const scaled = PNG.sync.read(await readFile(output));
    assert.deepEqual([scaled.width, scaled.height], [160, 90]);
    const [x, y] = sample(scaled);
    assert.deepEqual(pixel(scaled, x, y), [0, 255, 0]);
    assert.deepEqual(pixel(scaled, x * 3, y), [0, 0, 255]);
    if (mode === 'percentage') {
      const archive = join(f.root, 'percentage.vmg'), reopened = join(f.root, 'reopened');
      await f.run('pack', archive, ...args); await f.run('unpack', archive, reopened);
      const restored = join(f.root, 'reopened.png');
      await f.run('render', restored, '--json', JSON.stringify({ width: 160, height: 90, start: .75 }), '--project', reopened);
      assert.deepEqual(PNG.sync.read(await readFile(restored)).data, scaled.data, 'same-time, same-size renders survive packaging');
      const video = join(f.root, 'percentage.mp4'), frame = join(f.root, 'video-frame.png');
      await f.run('render', video, '--json', JSON.stringify({ width: 160, height: 90 }), ...args);
      await f.run('preview', '--file', video, '--time', '.75', '--output', frame);
      const rgb = pixel(PNG.sync.read(await readFile(frame)), x, y);
      assert(rgb[0] < 20 && rgb[1] > 240 && rgb[2] < 20, `video preserves the green SVG: ${rgb}`);
    }
    await page.goto(session.url);
    await page.waitForSelector('main[data-preview-current="true"]');
    const preview = page.locator('iframe[data-mh-preview]'), previewUrl = new URL(await preview.getAttribute('src'));
    assert.equal(previewUrl.hostname, 'localhost', 'the monitor renders on its separate preview site');
    if (mode === 'percentage') {
      for (const path of [new URL(session.sessionUrl).pathname + '/api/state', '/daemon/status', new URL(session.sessionUrl).pathname + '/']) {
        assert.equal((await fetch(new URL(path, previewUrl))).status, 403, `the preview site cannot read ${path}`);
      }
      assert.equal((await fetch(previewUrl, {method:'POST'})).status, 403, 'the preview site cannot mutate the project');
      assert.equal((await fetch(previewUrl, {headers:{Origin:new URL(session.url).origin}})).status, 403, 'foreign-origin preview requests are rejected');
    }
    const dimensions = await page.frameLocator('iframe[data-mh-preview]').locator('[data-mh-viewport] iframe').evaluateAll(frames => {
      const frame = frames.find(frame => frame.style.opacity === '1');
      const root = frame.contentDocument.getElementById('root').getBoundingClientRect();
      return [root.width, root.height];
    });
    assert.deepEqual(dimensions, [320, mode === 'flow' ? 90 : 180]);
  });
});
