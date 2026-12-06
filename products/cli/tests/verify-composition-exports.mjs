import { testImage } from './synthetic-media.mjs';
import {selectGlobal} from './native-verification-ui.mjs';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { packSdk } from './sdk-package-fixture.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from './verification-process.mjs';
import { mkdir, mkdtemp, readFile, writeFile, stat, cp, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';

const temporary = fileURLToPath(new URL('../../../.tmp/', import.meta.url));
await mkdir(temporary, { recursive: true });
const root = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(temporary, 'mh-export-proof-'));
await mkdir(root, { recursive: true });
const project = join(root, 'project'), cli = resolve('products/cli/tests/native-verification-driver.mjs');
const report = { status: 'running', root, steps: [], errors: [], timingsMs: {} };
let child, browser, page, session;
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
function samples(bytes) {
  let count;
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
  function visit(start, end) {
    for (let cursor = start; cursor < end;) {
      const size = bytes.readUInt32BE(cursor), type = bytes.toString('ascii', cursor + 4, cursor + 8);
      assert(size >= 8 && cursor + size <= end);
      if (type === 'stsz') count = bytes.readUInt32BE(cursor + 16);
      if (containers.has(type)) visit(cursor + 8, cursor + size);
      cursor += size;
    }
  }
  visit(0, bytes.length); return count;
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
  session = await launch();
  const state = async () => (await fetch(session.url + session.api + '/state')).json();
  const run = async args => JSON.parse(await command(process.execPath, [cli, ...args]));
  const checkpoint = (await run(["checkpoint", 'create', 'Before export', "--project", project])).checkpoint.id;
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }); page.setDefaultTimeout(30000);
  // Headless Chrome cannot accept a native picker. Supply the selected handle
  // from its real origin-private filesystem and verify the actual streamed file.
  await page.addInitScript(() => {
    window.__mhSelectedExportFiles = [];
    window.showSaveFilePicker = async ({ suggestedName }) => {
      const directory = await navigator.storage.getDirectory();
      const handle = await directory.getFileHandle(suggestedName, { create: true });
      window.__mhSelectedExportFiles.push(handle.name);
      return handle;
    };
  });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(session.url + '/?lang=en'); await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor();
  const initial = await state(), instanceId = initial.document.rootInstanceId, clip = initial.document.instances[instanceId].values.clip;
  const taskDialog = () => page.locator('.studio-export-dialog').filter({has:page.locator('.studio-export-result')});
  const closeResult = async () => {
    if (await taskDialog().isVisible()) {
      assert.equal((await state()).export.locked, false, 'a running task cannot be dismissed');
      await taskDialog().getByRole('button', { name: 'Close', exact: true }).first().click();
      await taskDialog().waitFor({ state: 'hidden' });
    }
  };
  const startVideo = async (expectedFps) => {
    await closeResult();
    const selectedBefore = await page.evaluate(() => window.__mhSelectedExportFiles.length);
    await selectGlobal(page);
    await page.locator('[data-telemetry-id="toolbar.export"]').click();
    const configuration = page.getByRole('dialog').filter({ has: page.getByRole('navigation', { name: 'Export panel', exact: true }) });
    await configuration.waitFor();
    await configuration.getByRole('button', { name: 'Export settings', exact: true }).click();
    await configuration.getByRole('heading', { name: 'Export MP4', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__mhSelectedExportFiles.length), selectedBefore, 'opening settings must not invoke the file picker');
    if (expectedFps !== undefined) {
      const fps = configuration.getByLabel('Output FPS', { exact: true });
      if (Number(await fps.textContent()) !== expectedFps) {
        await fps.click();
        await page.getByRole('option', { name: String(expectedFps), exact: true }).click();
      }
      assert.equal(Number(await fps.textContent()), expectedFps);
    }
    await configuration.getByRole('button', { name: 'Start export', exact: true }).click();
    await taskDialog().waitFor();
    assert.equal(await page.evaluate(() => window.__mhSelectedExportFiles.length), selectedBefore + 1, 'starting an export must choose its destination');
  };
  const outputs = [];
  for (const fps of [30, 60]) {
    if (fps !== initial.document.settings.fps) await run(["project", "settings", "--json", JSON.stringify({ fps }), "--project", project]);
    await waitFor(async () => Number(await page.locator('main').getAttribute('data-document-revision')) === (await state()).document.revision, 'current settings displayed');
    await startVideo(fps);
    const locked = await state(), id = locked.export.id;
    assert.equal(locked.export.locked, true);
    assert.equal(await page.getByTestId('composition-stage').locator('canvas').count(), 0, 'preview renderers are unmounted while exporting');
    if (fps === 30) {
      for (const [route, body] of [
        ['edit', { instanceId, parameter: 'clip', value: clip }],
        ['checkpoints/create', { label: 'Must not exist' }],
        ['checkpoints/restore', { id: checkpoint }],
        ['settings', { settings: { fps: 24 } }],
        ['assets/replace', { instanceId, parameter: 'clip', name: 'same.mp4', base64: (await readFile(join(project, 'src/assets/video.mp4'))).toString('base64') }],
      ]) {
        const response = await fetch(session.url + session.api + '/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, expectedRevision: locked.document.revision, expectedBuildId: locked.buildId }) });
        assert.equal(response.status, 409); assert.match((await response.json()).error, /Export is running/);
      }
      await page.keyboard.press('Escape');
      assert.equal(await taskDialog().isVisible(), true);
      assert.equal(await page.getByLabel('FPS', { exact: true }).isDisabled(), true, 'project settings stay locked');
      const duplicate = await fetch(session.url + session.api + '/exports/start', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:locked.document.revision,expectedBuildId:locked.buildId,request:locked.export.request})});
      assert.equal(duplicate.status,409,'another export cannot start while a task owns the lock');
      assert.equal((await state()).export.id,id,'the Export toolbar may reopen progress without creating another job');
    }
    await waitFor(async () => !(await state()).export.locked, `export ${fps} finished`, 180000);
    const final = (await state()).export; assert.equal(final.phase, 'completed', JSON.stringify(final)); assert.equal(final.saved, true);
    const bytes = Buffer.from(await (await fetch(`${session.url}${session.api}/exports/${id}/artifact`)).arrayBuffer());
    assert.equal(samples(bytes), fps * 3);
    await taskDialog().getByRole('heading', { name: 'File saved', exact: true }).waitFor();
    const delivered = await page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory();
      const handle = await directory.getFileHandle(window.__mhSelectedExportFiles.at(-1));
      const file = await handle.getFile();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
      return { bytes: file.size, sha256: [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('') };
    });
    assert.equal(delivered.bytes, bytes.length);
    assert.equal(delivered.sha256, createHash('sha256').update(bytes).digest('hex'));
    await writeFile(join(root, `render-${fps}.mp4`), bytes);
    const decoded = await page.evaluate(async ({ url, positions }) => {
      const blob = await (await fetch(url)).blob(), source = URL.createObjectURL(blob), video = document.createElement('video'); video.muted = true;
      video.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:180px;z-index:999999'; document.body.append(video);
      try {
        let presentedTime = 0;
        await new Promise((resolve, reject) => { let loaded = false, presented = false; const done = () => { if (loaded && presented) resolve(); }; video.requestVideoFrameCallback((_, metadata) => { presentedTime = metadata.mediaTime; presented = true; done(); }); video.onloadeddata = () => { loaded = true; done(); }; video.onerror = reject; video.src = source; });
        const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight; const context = canvas.getContext('2d');
        const frames = [];
        for (const time of positions) {
          if (time > 0) {
            // seeked can precede presentation; sample the target decoded frame.
            const presented = new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error('Decoded video frame was not presented')), 5000);
              video.requestVideoFrameCallback((_, metadata) => { clearTimeout(timer); presentedTime = metadata.mediaTime; resolve(); });
            });
            await new Promise((resolve, reject) => { video.onseeked = resolve; video.onerror = reject; video.currentTime = time + 1e-5; });
            await presented;
          }
          context.drawImage(video, 0, 0);
          frames.push({ time, presentedTime, pixels: [140, 392, 644].map(x => [...context.getImageData(x, 170, 1, 1).data]) });
        }
        return { width: video.videoWidth, height: video.videoHeight, duration: video.duration, frames };
      } finally { video.pause(); video.removeAttribute('src'); video.load(); video.remove(); URL.revokeObjectURL(source); }
    }, { url: `${session.url}${session.api}/exports/${id}/artifact`, positions: [0, 1.5, 2.9] });
    assert.equal(decoded.width, 800); assert.equal(decoded.height, 450); assert(Math.abs(decoded.duration - 3) < .01);
    for (const frame of decoded.frames) {
      assert(Math.abs(frame.presentedTime - frame.time) < 1 / fps + .001, JSON.stringify(frame));
      assert(frame.pixels.every(pixel => pixel[3] === 255), 'decoded samples must be real opaque video pixels');
      assert(Math.abs(frame.pixels[1][0] - Math.round(frame.time / 3 * 255)) < 8, JSON.stringify(frame));
      assert(Math.abs(frame.pixels[2][0] - Math.round(frame.time / 3 * 255)) < 8, JSON.stringify(frame));
      // The fixture video is already lossy. Check the rendered source against
      // MotionHarness time, then measure the additional MP4 loss against that actual frame.
      const referencePath = join(root, `reference-${fps}-${frame.time}.png`);
      const receipt = await run(["render", referencePath, "--json", JSON.stringify({ start: frame.time }), "--project", project]);
      assert.equal(receipt.saved, true);
      const reference = PNG.sync.read(await readFile(referencePath));
      assert.equal(reference.width, 800); assert.equal(reference.height, 450);
      const videoPixel = [...reference.data.subarray((170 * reference.width + 140) * 4, (170 * reference.width + 140) * 4 + 4)];
      assert.equal(videoPixel[3], 255);
      assert(Math.abs(videoPixel[0] - Math.round((frame.time % 1) * 255)) < 5, JSON.stringify({ frame, videoPixel }));
      assert(Math.abs(frame.pixels[0][0] - videoPixel[0]) < 5, JSON.stringify({ frame, videoPixel }));
      frame.referenceVideoPixel = videoPixel;
    }
    outputs.push({ fps, frames: samples(bytes), bytes: bytes.length, decoded });
    await closeResult();
  }
  report.outputs = outputs;
  report.steps.push('actual 3-second MP4 exports produced 90 and 180 frames at 30/60 FPS; decoded video matched same-time PNG references and 2D/GPU pixels matched MotionHarness time at the beginning, middle and end');
  report.steps.push('opening export settings did not invoke the picker; each export streamed the exact artifact bytes into a real selected filesystem handle');
  report.steps.push('Studio preview stopped; UI and API edits, material changes and Checkpoint/restore were blocked; Esc did not dismiss the export lock');
  // Every CLI PNG owns a fresh browser. Exercise nonzero looped-video times
  // repeatedly: a cold, previously backgrounded worker must publish its sought
  // texture, rather than capture the initial video frame with current canvases.
  for (let index = 0; index < 24; index++) {
    const time = [1.5, 2.9, .5][index % 3], path = join(root, `cold-video-${index}.png`);
    const receipt = await run(["render", path, "--json", JSON.stringify({ start: time }), "--project", project]);
    assert.equal(receipt.saved, true);
    const image = PNG.sync.read(await readFile(path));
    const pixel = [...image.data.subarray((170 * image.width + 140) * 4, (170 * image.width + 140) * 4 + 4)];
    assert.equal(pixel[3], 255);
    assert(Math.abs(pixel[0] - Math.round((time % 1) * 255)) < 5, JSON.stringify({ index, time, pixel }));
  }
  report.steps.push('24 cold PNG exports at repeated nonzero video times captured the sought video frame instead of its first compositor texture');
  await startVideo();
  await waitFor(async () => (await state()).export.phase === 'rendering', 'rendering before cancellation');
  await page.getByRole('button', { name: 'Cancel export', exact: true }).click();
  await waitFor(async () => !(await state()).export.locked, 'cancel cleanup finished');
  assert.equal((await state()).export.phase, 'cancelled');
  await run(["param", "set", instanceId, 'clip', "--value", JSON.stringify(clip), "--project", project]);
  report.steps.push('cancellation terminated the owned export browser before unlocking and parameter editing resumed');
  // Use an independently imported original. The source movie is also retained
  // in source/Checkpoint objects and can be imported again by a pending build.
  const unavailableClip = (await run(["asset", "import", resolve('products/cli/tests/fixtures/video-original.mp4'), "--project", project])).reference;
  await run(["param", "set", instanceId, 'clip', "--value", JSON.stringify(unavailableClip), "--project", project]);
  await waitFor(async () => await page.locator('main').getAttribute('data-preview-current') === 'true' && Number(await page.locator('main').getAttribute('data-document-revision')) === (await state()).document.revision, 'independent original displayed before removing it');
  const original = join(project, '.mh/objects', unavailableClip.$asset), missing = original + '.missing';
  await rename(original, missing);
  try {
    await assert.rejects(stat(original), { code: 'ENOENT' });
    const current = await state();
    assert.equal(current.document.instances[instanceId].values.clip.$asset, unavailableClip.$asset);
    const response = await fetch(session.url + session.api + '/exports/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'test', request: { format: 'png', start: 0, duration: 1 / 60 }, expectedRevision: current.document.revision, expectedBuildId: current.buildId }) });
    assert.equal(response.status, 409); assert.match((await response.json()).error, /No such file|Original/); assert.equal((await state()).export.locked, false);
  } finally {
    await rename(missing, original);
    await run(["param", "set", instanceId, 'clip', "--value", JSON.stringify(clip), "--project", project]);
  }
  report.steps.push('missing-original preparation failed without leaving the workspace locked');
  await waitFor(async () => Number(await page.locator('main').getAttribute('data-document-revision')) === (await state()).document.revision, 'latest data displayed before retry');
  await startVideo();
  await waitFor(async () => (await state()).export.phase === 'rendering', 'export before external source change');
  const source = join(project, 'src/project.tsx'); await writeFile(source, (await readFile(source, 'utf8')) + '\n// external change\n');
  await waitFor(async () => !(await state()).export.locked, 'external-change cleanup finished');
  assert.equal((await state()).export.phase, 'failed'); assert.match((await state()).export.error, /inputs changed/);
  await waitFor(async () => (await state()).sourceCurrent, 'source updated after export stopped');
  report.steps.push('an unmanaged source change aborted the fixed-input export and source updating resumed after cleanup');
  const normalSource = await readFile(source, 'utf8');
  const beforeFault = (await state()).buildId;
  await writeFile(source, normalSource.replace('await delay(signal, 35);', "await delay(signal, 35); if (time > .23 && time < .24) throw new Error('Export frame fault');"));
  await waitFor(async () => (await state()).sourceCurrent && (await state()).buildId !== beforeFault, 'frame-specific faulty source accepted at preview times');
  await assert.rejects(command(process.execPath, [cli, "render", join(root, 'must-fail.mp4'), "--project", project]), /Export frame fault|Frame preparation/);
  assert.equal((await state()).export.phase, 'failed'); assert.equal((await state()).export.locked, false);
  report.steps.push('a failure at an exported frame propagated through the shared frame barrier and unlocked only after renderer cleanup');
  const beforeHung = (await state()).buildId;
  await writeFile(source, normalSource.replace('await delay(signal, 35);', 'await delay(signal, 35); if (time > .23 && time < .24) await new Promise<void>(() => {});'));
  await waitFor(async () => (await state()).sourceCurrent && (await state()).buildId !== beforeHung, 'non-cooperative drawing test ready');
  const current = await state();
  const start = await fetch(session.url + session.api + '/exports/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'test', request: { format: 'mp4' }, expectedRevision: current.document.revision, expectedBuildId: current.buildId }) });
  assert.equal(start.ok, true);
  await waitFor(async () => (await state()).export.progress?.completed >= 14, 'drawing reached a deliberately unresolved frame');
  await run(["render", "cancel", "--project", project]);
  await waitFor(async () => !(await state()).export.locked, 'non-cooperative renderer terminated', 20000);
  assert.equal((await state()).export.phase, 'cancelled'); assert.equal((await state()).export.cleanup, 'browser-terminated');
  const beforeRepair = (await state()).buildId;
  await writeFile(source, normalSource);
  await waitFor(async () => (await state()).sourceCurrent && (await state()).buildId !== beforeRepair, 'drawing repaired');
  const png = await run(["render", join(root, 'final.png'), "--json", JSON.stringify({ start: .8, width: 1600, height: 900 }), "--project", project]);
  assert.equal(png.saved, true); assert.equal(png.rendered, true);
  const pngBytes = await readFile(join(root, 'final.png')); assert.equal(pngBytes.readUInt32BE(16), 1600); assert.equal(pngBytes.readUInt32BE(20), 900);
  report.steps.push('cancellation of non-cooperative work destroyed its owned browser realm; after repair, CLI saved a real high-resolution PNG');
  const shutdownState = await state();
  const shutdownStart = await fetch(session.url + session.api + '/exports/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'test', request: { format: 'mp4' }, expectedRevision: shutdownState.document.revision, expectedBuildId: shutdownState.buildId }) });
  assert.equal(shutdownStart.ok, true);
  await waitFor(async () => (await state()).export.phase === 'rendering', 'export before host shutdown');
  await stop();
  const reopened = await launch();
  const reopenedState = await (await fetch(reopened.url + reopened.api + '/state')).json();
  assert.equal(Boolean(reopenedState.export?.locked), false);
  await run(["param", "set", instanceId, 'clip', "--value", JSON.stringify(clip), "--project", project]);
  report.steps.push('host shutdown during rendering completed cleanup; reopening acquired the workspace and parameter editing succeeded');
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = error.stack; process.exitCode = 1;
  if (session) {
    const live = await fetch(session.url + session.api + '/state').then(response => response.json()).catch(() => null);
    if (live) report.failureState = { error: live.error, sourceCurrent: live.sourceCurrent, buildId: live.buildId, export: live.export };
  }
  if (page && !page.isClosed()) { report.visibleFailure = await page.locator('body').innerText().catch(() => 'unavailable'); await page.screenshot({ path: join(root, 'failure.png') }).catch(() => {}); }
} finally {
  await browser?.close(); await stop();
  await writeFile(join(root, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
}
