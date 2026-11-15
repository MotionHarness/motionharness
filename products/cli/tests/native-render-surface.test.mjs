import { testImage } from './synthetic-media.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { nativeFixture } from './native-harness.mjs';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { seekTime } from './native-verification-ui.mjs';

const source = `import {defineComponent,defineComposition,Canvas} from '@motionharness/sdk';
const moduleViewport=[window.innerWidth,window.innerHeight];
const stripes={width:64,height:16,background:'repeating-linear-gradient(to right, white 0px, white 0.25px, black 0.25px, black 1px)'};
const Scene=defineComponent({id:'density',parameters:{},component(){return <><div style={{position:'relative',width:220,height:170,background:'black'}}>
 <div style={{position:'absolute',left:16,top:16,...stripes}}/>
 <svg width={64} height={16} style={{position:'absolute',left:16,top:48}}>{Array.from({length:64},(_,i)=><rect key={i} x={i} y={0} width={.25} height={16} fill="white"/>)}</svg>
 <Canvas width={64} height={16} style={{position:'absolute',left:16,top:80}} draw={({context:ctx})=>{ctx.fillStyle='white';for(let i=0;i<64;i++)ctx.fillRect(i,0,.25,16);}}/>
 <Canvas width={64} height={16} mode="webgl2" style={{position:'absolute',left:16,top:112}} draw={({context:gl,pixelWidth,pixelHeight,pixelRatio})=>{
  gl.disable(gl.SCISSOR_TEST);gl.clearColor(0,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.SCISSOR_TEST);gl.clearColor(1,1,1,1);
  for(let i=0;i<64;i++){gl.scissor(Math.round(i*pixelRatio),0,Math.floor(.25*pixelRatio),pixelHeight);gl.clear(gl.COLOR_BUFFER_BIT);}gl.disable(gl.SCISSOR_TEST);
 }}/>
 <div style={{position:'absolute',left:140,top:16,perspective:1000,perspectiveOrigin:'0 0',width:64,height:16}}><div style={{...stripes,transform:'translateZ(500px)'}}/></div>
 </div>
 <div style={{position:'absolute',left:300,top:40,width:80,height:80,zIndex:-1,background:'red'}}/>
 <div style={{position:'absolute',left:340,top:80,width:20,height:20,background:'lime'}}/>
 <style>{'@media(min-width:1000px){[data-vw]{background:red!important}}'}</style>
 <div data-vw style={{position:'absolute',left:400,top:40,width:'50vw',height:'10vh',background:'blue'}}/>
 <div data-js-viewport={JSON.stringify([moduleViewport,[window.innerWidth,window.innerHeight]])} style={{position:'absolute',left:400,top:120,width:80,height:40,background:moduleViewport[0]===960&&moduleViewport[1]===540&&window.innerWidth===960&&window.innerHeight===540?'lime':'red'}}/>
 </>;}});
export default defineComposition({id:'density',component:Scene,width:960,height:540,fps:10,duration:1});`;

test('higher-resolution export resolves subpixel DOM, SVG, Canvas, WebGL and perspective detail', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'render-density');
  const project = await f.project('density', source);
  const render = async (name, width, height) => {
    const path = join(f.root, name);
    await f.run('render', path, '--json', JSON.stringify({ width, height, start: 0 }), '--project', project.directory);
    return PNG.sync.read(await readFile(path));
  };
  const low = await render('logical.png', 960, 540);
  const high = await render('physical.png', 3840, 2160);
  assert.deepEqual([high.width, high.height], [3840, 2160]);
  const assertLayers = (png, scale) => {
    const pixel = (x, y) => {
      const offset = (Math.floor(y * scale) * png.width + Math.floor(x * scale)) * 4;
      return [...png.data.subarray(offset, offset + 4)];
    };
    assert.deepEqual(pixel(320, 60), [255, 0, 0, 255], 'Negative z-index remains above the composition backdrop');
    assert.deepEqual(pixel(350, 90), [0, 255, 0, 255], 'Normal layers remain above negative z-index layers');
    assert.deepEqual(pixel(600, 60), [0, 0, 255, 255], 'Media queries use the logical viewport');
    assert.deepEqual(pixel(450, 140), [0, 255, 0, 255], 'Module initialization and render use the logical JS viewport');
  };
  assertLayers(low, 1);
  assertLayers(high, 4);
  const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
  await page.goto(project.url + '/?lang=en');
  const composition = page.frameLocator('iframe[data-mh-composition-viewport]');
  await composition.locator('[data-mh-preview-buffer="visible"]').waitFor();
  await seekTime(page, project, 0);
  const preview = PNG.sync.read(await page.locator('iframe[data-mh-composition-viewport]').screenshot());
  assertLayers(preview, preview.width / 960);
  for (const viewport of [{width:1200,height:900}, {width:1900,height:1200}]) {
    await page.setViewportSize(viewport);
    assert.deepEqual(await composition.locator('[data-mh-preview-buffer="visible"] [data-vw]').evaluate(element => {
      const bounds=element.getBoundingClientRect(); return [bounds.width,bounds.height,window.innerWidth,window.innerHeight];
    }), [480,54,960,540]);
  }
  const red = (png, x, y) => png.data[(Math.floor(y) * png.width + Math.floor(x)) * 4];
  for (const [name, y] of [['DOM',24], ['SVG',56], ['Canvas',88], ['WebGL',120]]) {
    for (let i = 4; i < 60; i++) {
      const white = red(high, (16 + i) * 4, y * 4), black = red(high, (16 + i) * 4 + 2, y * 4);
      assert(white > 225 && black < 30, `${name} native detail ${i}: ${white},${black}`);
    }
    // The logical-resolution frame has no alternating pixels to enlarge into
    // these one-pixel stripes. Dimension-only and bitmap-upscale fixes fail.
    assert(Math.abs(red(low, 30, y) - red(low, 31, y)) < 10, `${name} logical samples`);
  }
  for (let i = 4; i < 60; i++) {
    const white = red(high, 140 * 4 + i * 8, 24 * 4), black = red(high, 140 * 4 + i * 8 + 4, 24 * 4);
    assert(white > 225 && black < 30, `Perspective detail ${i}: ${white},${black}`);
  }
  const originalBuild = await page.locator('main').getAttribute('data-preview-build-id');
  await writeFile(join(project.directory, 'src/project.tsx'), source.replace("height:'10vh',background:'blue'", "height:'10vh',background:'cyan'"));
  await page.waitForFunction(previous => {
    const main = document.querySelector('main'); return main?.getAttribute('data-preview-current') === 'true' && main.getAttribute('data-preview-build-id') !== previous;
  }, originalBuild);
  const changed = composition.locator('[data-mh-preview-buffer="visible"] [data-vw]');
  assert.equal(await changed.evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(0, 255, 255)');
  assert.equal(await page.locator('iframe[data-mh-composition-viewport]').count(), 1, 'Hot reload releases the old realm');
  await writeFile(join(project.directory, 'src/project.tsx'), source.replace("component(){return", "component(){throw new Error('viewport test failure');return"));
  await page.getByText(/viewport test failure/).first().waitFor();
  const stillVisible = page.frameLocator('iframe[data-mh-composition-viewport][style*="visibility: visible"]');
  assert.equal(await stillVisible.locator('[data-mh-preview-buffer="visible"] [data-vw]').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(0, 255, 255)', 'A failed replacement retains the complete old scene');
  await writeFile(join(project.directory, 'src/project.tsx'), source);
  await page.waitForFunction(expected => document.querySelector('main')?.getAttribute('data-preview-build-id') === expected && document.querySelector('main')?.getAttribute('data-preview-current') === 'true', originalBuild);
  assert.equal(await page.locator('iframe[data-mh-composition-viewport]').count(), 1);
});

test('Studio and export wait for the same async media frame across seeks and package reopening', { timeout: 180000 }, async t => {
  const f = await nativeFixture(t, 'render-readiness');
  const source = await readFile(new URL('./fixtures/frame-ready-project.tsx', import.meta.url), 'utf8');
  const files = Object.fromEntries(await Promise.all([
    ['src/assets/video.mp4', new URL('./fixtures/frame-colors.mp4', import.meta.url)],
    ['src/assets/brand.woff2', new URL('./fixtures/fonts/nunito-latin-900.woff2', import.meta.url)],
  ].map(async ([name, path]) => [name, await readFile(path)])));
  files['src/assets/picture.png'] = testImage();
  const project = await f.project('media', source, files);
  const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1 });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(project.url + '/?lang=en');
  await page.getByRole('heading', { name: 'MotionHarness Studio', exact: true }).waitFor();
  const frames = [];
  for (const time of [.8, .2, .8]) {
    await seekTime(page, project, time);
    const displayed = await page.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"]').evaluate(element => {
      const root = element.getBoundingClientRect(), scale = root.width / 800;
      const media = [...element.querySelectorAll('video,canvas')].map(node => {
        const rect = node.getBoundingClientRect();
        let drawing = node;
        if (node.tagName === 'VIDEO') {
          drawing = document.createElement('canvas'); drawing.width = node.videoWidth; drawing.height = node.videoHeight;
          drawing.getContext('2d').drawImage(node, 0, 0);
        }
        return { time: Number(node.dataset.mhPreparedTime), width: drawing.width,
          x: (rect.x + rect.width / 2 - root.x) / scale, y: (rect.y + rect.height / 2 - root.y) / scale,
          pixel: [...drawing.getContext('2d').getImageData(drawing.width / 2, drawing.height / 2, 1, 1).data] };
      });
      return { media, imagesReady: [...element.querySelectorAll('img')].every(image => image.complete && image.naturalWidth > 0), fontsReady: document.fonts.status === 'loaded' };
    });
    assert.equal(displayed.media.length, 3); assert(displayed.imagesReady && displayed.fontsReady);
    assert(displayed.media.every(item => item.time === time));
    const path = join(f.root, `seek-${frames.length}.png`);
    await f.run('render', path, '--json', JSON.stringify({ start: time, width: 1600, height: 900 }), '--project', project.directory);
    const png = PNG.sync.read(await readFile(path));
    for (const item of displayed.media) {
      const offset = (Math.floor(item.y * 2) * png.width + Math.floor(item.x * 2)) * 4;
      const actual = [...png.data.subarray(offset, offset + 4)];
      assert(actual.every((value, channel) => Math.abs(value - item.pixel[channel]) <= 3), `Frame ${time}: ${actual} != ${item.pixel}`);
    }
    frames.push(png);
  }
  assert(frames[0].data.equals(frames[2].data), 'Returning to a time must reproduce the entire frame');
  assert(!frames[0].data.equals(frames[1].data), 'Seeking must change the frame');
  const packed = join(f.root, 'media.vmg'), reopened = join(f.root, 'reopened');
  await f.run('pack', packed, '--project', project.directory);
  await f.run('unpack', packed, reopened); await f.run('open', reopened);
  const path = join(f.root, 'reopened.png');
  await f.run('render', path, '--json', '{"start":0.8,"width":1600,"height":900}', '--project', reopened);
  assert(frames[0].data.equals(PNG.sync.read(await readFile(path)).data), 'Pack/reopen must preserve frame pixels');
  assert.deepEqual(errors, []);
});
