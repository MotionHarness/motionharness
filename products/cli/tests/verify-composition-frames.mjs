import { testImage } from './synthetic-media.mjs';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { packSdk } from './sdk-package-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from './verification-process.mjs';
import { mkdir, mkdtemp, readFile, writeFile, stat, cp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { seekTime } from './native-verification-ui.mjs';

const temporary = fileURLToPath(new URL('../../../.tmp/', import.meta.url));
await mkdir(temporary, { recursive: true });
const root = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(temporary, 'mh-frame-proof-'));
await mkdir(root, { recursive: true });
const project = join(root, 'project'), cli = resolve('products/cli/tests/native-verification-driver.mjs');
const report = { status: 'running', root, steps: [], errors: [], timingsMs: {} };
let child, browser, page;
async function command(program, args, cwd = process.cwd()) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
    child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve(output) : reject(new Error(output)));
  });
}
async function waitFor(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(`Timed out: ${label}`);
}
async function launch() {
  child = spawn(process.execPath, [cli, "open", project, ...(process.argv.includes('--capture') ? ['--capture-probe'] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '', ready;
  child.stdout.on('data', data => output += data); child.stderr.on('data', data => errors += data);
  await waitFor(() => {
    if (child.exitCode !== null) throw new Error(errors || output);
    const line = output.split('\n').find(value => value.startsWith('{') && value.includes('project-opened'));
    if (line) ready = JSON.parse(line); return ready;
  }, 'CLI ready', 60000);
  return ready;
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const process = child;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { process.kill('SIGKILL'); reject(new Error('CLI failed to close')); }, 20000);
    process.once('exit', () => { clearTimeout(timer); resolve(); }); process.kill('SIGTERM');
  });
}
try {
  const sdkTarball = await packSdk(root);
  await command(process.execPath, [cli, "new", project, '--type', 'pro', '--sdk', `file:${sdkTarball}`, "--no-install"]);
  await mkdir(join(project, 'src/assets'));
  await cp('products/cli/tests/fixtures/frame-colors.mp4', join(project, 'src/assets/video.mp4'));
  await writeFile(join(project, 'src/assets/picture.png'), testImage());
  await cp('products/cli/tests/fixtures/fonts/nunito-latin-900.woff2', join(project, 'src/assets/brand.woff2'));
  await cp('products/cli/tests/fixtures/frame-ready-project.tsx', join(project, 'src/project.tsx'));
  await writeFile(join(project, 'mh.json'), JSON.stringify({ version: 2, entry: 'src/project.tsx' }));
  await command('pnpm', ['install', '--ignore-workspace', '--offline'], project);
  const session = await launch();
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(), args: ['--enable-usermedia-screen-capturing', '--allow-http-screen-capture', '--auto-select-tab-capture-source-by-title=MotionHarness Studio', '--auto-accept-this-tab-capture'] });
  page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }); page.setDefaultTimeout(30000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(session.url); await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor();
  const time = page.getByLabel('Time (seconds)', { exact: true }), stage = page.getByTestId('composition-stage');
  const pixels = [];
  for (const position of [.8, .2, .8, 1.8]) {
    await seekTime(page,session,position);
    await waitFor(async () => await page.locator('main').getAttribute('data-preview-current') === 'true' && Number(await page.locator('main').getAttribute('data-preview-time')) === position, 'prepared frame '+position);
    const sampled = await stage.evaluate(element => {
      // Only the committed buffer is a presented frame; the other buffer
      // prepares the next frame without mixing it into the visible scene.
      const visible = element.querySelectorAll('[data-mh-preview-buffer="visible"]');
      if (visible.length !== 1) throw new Error('Expected exactly one presented preview buffer');
      const displayed = visible[0];
      const canvases = [...displayed.querySelectorAll('canvas')].map(canvas => ({ time: Number(canvas.dataset.mhPreparedTime), pixel: [...canvas.getContext('2d').getImageData(120, 90, 1, 1).data] }));
      const video = displayed.querySelector('video');
      const frame = document.createElement('canvas'); frame.width = video.videoWidth; frame.height = video.videoHeight;
      const context = frame.getContext('2d'); context.drawImage(video, 0, 0);
      return { canvases, video: { paused: video.paused, time: video.currentTime, prepared: Number(video.dataset.mhPreparedTime), duration: video.duration, width: video.videoWidth, pixel: [...context.getImageData(0, 0, 1, 1).data] } };
    });
    assert.equal(sampled.canvases.length, 2);
    assert(sampled.canvases.every(canvas => canvas.time === position));
    assert(Math.abs(sampled.canvases[0].pixel[0] - Math.round(position / 3 * 255)) <= 1);
    assert(Math.abs(sampled.canvases[1].pixel[0] - Math.round(position / 3 * 255)) <= 1);
    assert.equal(sampled.video.paused, true); assert(sampled.video.width > 0);
    assert(Math.abs(sampled.video.time - position % sampled.video.duration) < .001);
    assert(Math.abs(sampled.video.pixel[0] - Math.round((position % 1) * 255)) <= 5, 'video pixels match the requested MotionHarness time');
    pixels.push(sampled);
  }
  assert.deepEqual(pixels[0], pixels[2]);
  assert.notDeepEqual(pixels[0].video.pixel, pixels[1].video.pixel);
  assert.deepEqual(pixels[0].video.pixel, pixels[3].video.pixel);
  await stage.screenshot({ path: join(root, 'frame-ready.png') });
  const receipt = JSON.parse(await command(process.execPath, [cli, "preview", "--time", '1.5', "--output", join(root, 'agent-frame.png'), "--project", project]));
  assert.equal(receipt.displayed, true); assert.equal(receipt.currentSource, true);
  report.frames = pixels; report.steps.push('async 2D and WebGL frames waited for completion and reproduced identical pixels on 0.8→0.2→0.8 seek');
  report.steps.push('video stayed paused, sought from MotionHarness seconds, and was decoded before the displayed receipt');
  report.steps.push('Agent preview used the same media/GPU frame barrier');
  if (process.argv.includes('--capture')) {
    await page.goto(session.url + '/probe?time=0.8&width=1600&height=900'); await page.bringToFront();
    const download = page.waitForEvent('download', { timeout: 90000 });
    download.catch(()=>{});
    await page.getByRole('button', { name: 'Capture PNG', exact: true }).click();
    await page.getByRole('button', { name: 'Allow capture', exact: true }).click();
    await (await download).saveAs(join(root, 'frame-capture.png'));
    const bytes = await readFile(join(root, 'frame-capture.png'));
    assert.equal(bytes.readUInt32BE(16), 1600); assert.equal(bytes.readUInt32BE(20), 900);
    assert.deepEqual(await page.evaluate(() => JSON.parse(document.body.dataset.mhCanvasWidths)), [480, 480]);
    report.steps.push('actual 1600×900 host screenshot used 2× Canvas/GPU backing buffers and the same video/frame readiness barrier');
  }
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = error.stack; process.exitCode = 1;
  if (page && !page.isClosed()) { report.visibleFailure = await page.locator('body').innerText().catch(() => 'unavailable'); await page.screenshot({ path: join(root, 'failure.png') }).catch(() => {}); }
} finally {
  await browser?.close(); await stop();
  await writeFile(join(root, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
}
