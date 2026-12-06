import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { packSdk } from './sdk-package-fixture.mjs';
import {writeLegacyTestProject,legacyTitleSource,legacyPosterSource} from './legacy-title-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from './verification-process.mjs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createHash } from 'node:crypto';

const temporary = fileURLToPath(new URL('../../../.tmp/', import.meta.url));
await mkdir(temporary, { recursive: true });
const root = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(temporary, 'mh-composition-proof-'));
await mkdir(root, { recursive: true });
const project = join(root, 'project'), cli = resolve('products/cli/tests/native-verification-driver.mjs');
const report = { status: 'running', root, steps: [], errors: [], timingsMs: {}, captureStates: [] };
const capture = process.argv.includes('--capture');
const animation = process.argv.includes('--animation');
const lists = process.argv.includes('--lists');
const canvas = process.argv.includes('--canvas');
let child, browser, page;
async function command(program, args, cwd = process.cwd()) {
  return new Promise((resolve, reject) => {
    const process = spawn(program, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
    process.stdout.on('data', data => output += data); process.stderr.on('data', data => output += data);
    process.once('error', reject); process.once('exit', code => code === 0 ? resolve(output) : reject(new Error(output)));
  });
}
async function waitFor(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(`Timed out: ${label}`);
}
async function launch() {
  const start = performance.now();
  child = spawn(process.execPath, [cli, "open", project, ...(capture ? ['--capture-probe'] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '', ready;
  child.stdout.on('data', data => output += data); child.stderr.on('data', data => errors += data);
  await waitFor(() => {
    if (child.exitCode !== null) throw new Error(errors || output);
    const line = output.split('\n').find(value => value.startsWith('{') && value.includes('project-opened'));
    if (line) ready = JSON.parse(line);
    return ready;
  }, 'CLI ready', 60000);
  (report.timingsMs.startup ??= []).push(Math.round(performance.now() - start));
  return ready;
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const process = child;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { process.kill('SIGKILL'); reject(new Error('CLI failed to shut down')); }, 15000);
    process.once('exit', () => { clearTimeout(timer); resolve(); }); process.kill('SIGTERM');
  });
}
try {
  const sdkTarball = await packSdk(root);
  await command(process.execPath, [cli, "new", project, '--type', 'pro', '--sdk', `file:${sdkTarball}`, "--no-install"]);
  await writeLegacyTestProject(project);
  await writeFile(join(project,'src/Poster.tsx'),legacyPosterSource);
  if (lists) {
    const path = join(project, 'src/Poster.tsx');
    const source = await readFile(path, 'utf8');
    await writeFile(path, source.replace('  parameters: {', "  parameters: {\n    cards: field.componentList({ label: '卖点卡片', component: Title, timing: { start: 1, duration: 1 }, minItems: 1, maxItems: 4, initialItems: [{ text: 'First card', fontSize: 24 }, { text: 'Second card', fontSize: 24 }] }),")
      .replace('component({ main, subtitle, graphics, groups, background })', 'component({ main, subtitle, graphics, groups, background, cards })')
      .replace('<Instance value={main} /><Instance value={subtitle} />', '<Instance value={main} /><Instance value={subtitle} />{cards.map(card => <Instance key={card.$instance} value={card} />)}'));
  }
  await writeFile(join(project, 'src/Title.tsx'), legacyTitleSource);
  if (canvas) {
    const titlePath = join(project, 'src/Title.tsx');
    const source = await readFile(titlePath, 'utf8');
    await writeFile(titlePath, source.replace('field, useTime, spring }', 'field, useTime, spring, Layer }')
      .replace('  parameters: {', "  parameters: {\n    placement: field.transform({ label: '位置', animatable: true }),")
      .replace('component({ text, color, fontSize, reveal, stiffness, damping, mass })', 'component({ text, color, fontSize, reveal, stiffness, damping, mass, placement })')
      .replace('return <h2', 'return <Layer binding="placement" value={placement}><h2').replace('</h2>;', '</h2></Layer>;'));
    const posterPath = join(project, 'src/Poster.tsx');
    await writeFile(posterPath, (await readFile(posterPath, 'utf8')).replace("width: '100%', height: '100%'", "width: '100%', height: '100%', transform: 'scale(0.8)'")
      .replace('<Instance value={main} />', '<Title stiffness={100} damping={18} mass={1} text="Decoration" color="#ffffff" fontSize={16} reveal={1} placement={{ x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 }} /><Instance value={main} />'));
  }
  await command('pnpm', ['install', '--ignore-workspace', '--offline'], project);
  await command('pnpm', ['exec', 'tsc', '--noEmit'], project);
  report.steps.push('standalone SDK tarball installed and authored TSX typechecked');
  let session = await launch();
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(), args: capture ? ['--enable-usermedia-screen-capturing', '--allow-http-screen-capture', '--auto-select-tab-capture-source-by-title=MotionHarness Studio', '--auto-accept-this-tab-capture'] : [] });
  page = await browser.newPage({ viewport: { width: 1440, height: 950 }, locale: 'zh-CN' });
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('response',async response=>{if(response.url().endsWith('/batch')&&response.status()>=400){try{(report.batchFailures??=[]).push({request:response.request().postDataJSON(),response:await response.json()});}catch{}}});
  await page.goto(session.url);
  await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor();
  const doc = JSON.parse(await readFile(join(project, 'document.json'), 'utf8'));
  const main = doc.instances[doc.rootInstanceId].values.main.$instance;
  const sub = doc.instances[doc.rootInstanceId].values.subtitle.$instance;
  assert.notEqual(main, sub);
  const selectInstance = async id => {
    if(id===doc.rootInstanceId){
      await page.locator('[data-telemetry-id="dock.global"]').click();
      return;
    }
    await page.locator(`[data-effect-drop-instance="${id}"]`).first().locator('button.studio-timeline-heading').click();
    await page.locator('[data-telemetry-id="dock.properties"]').click();
  };
  const fieldInput = (id, name) => page.getByTestId(`field-${id}-${name}`).locator('input:not([type="color"]),textarea').first();
  await selectInstance(sub);
  const input = fieldInput(sub,'text');
  const editStart = performance.now();
  await input.fill('独立副标题');
  await input.press('Enter');
  await waitFor(async () => JSON.parse(await readFile(join(project, 'document.json'), 'utf8')).instances[sub].values.text === '独立副标题', 'persisted parameter edit');
  assert.equal(JSON.parse(await readFile(join(project, 'document.json'), 'utf8')).instances[main].values.text, '新品发布');
  report.timingsMs.parameterSaved = Math.round(performance.now() - editStart);
  report.steps.push('Studio edit persisted independently without editing source');
  const inspected = JSON.parse(await command(process.execPath, [cli, "inspect", "--view", "full", "--project", project]));
  assert.equal(inspected.document.instances[sub].values.text, '独立副标题');
  const receipt = JSON.parse(await command(process.execPath, [cli, "param", "set", main, 'fontSize', "--value", '72', "--project", project]));
  assert.equal(receipt.saved, true);
  await selectInstance(main);
  await waitFor(async () => (await fieldInput(main,'fontSize').inputValue()) === '72', 'Agent edit displayed in Studio');
  const preview = JSON.parse(await command(process.execPath, [cli, "preview", "--time", '0.8', "--output", join(root, 'agent-preview.png'), "--project", project]));
  assert.equal(preview.currentSource, true);
  assert.equal(preview.revision, receipt.revision);
  assert.equal(preview.time, 0.8);
  await command(process.execPath, [cli, "preview", "--time", '0', "--output", join(root, 'agent-preview-start.png'), "--project", project]);
  assert.notDeepEqual(await readFile(join(root, 'agent-preview.png')), await readFile(join(root, 'agent-preview-start.png')), 'preview must render the requested time, not an uncommitted time input');
  assert.equal(await page.frameLocator('iframe[data-mh-composition-viewport]:visible').locator('[data-mh-preview-buffer="visible"] .motion-title').first().evaluate(element => getComputedStyle(element).letterSpacing), '1px');
  report.steps.push('Agent inspect/edit/preview shared Studio data and identified the displayed version; authored CSS loaded');
  const time = page.getByLabel('Time (seconds)', { exact: true });
  const waitForDisplayed = async targetTime => {
    await waitFor(async () => {
      const current = await (await fetch(session.url + session.api + '/state')).json();
      return current.displayed?.revision === current.document.revision &&
        current.displayed?.buildId === current.buildId &&
        Math.abs(current.displayed.time - targetTime) < 1e-8;
    }, `frame ${targetTime} displayed`);
  };
  const seekAndWait = async targetTime => {
    await time.fill(String(targetTime)); await time.press('Enter');
    await waitForDisplayed(targetTime);
  };
  await seekAndWait(0.8);
  const stage = page.getByTestId('composition-stage');
  // The monitor's controls sit outside the authored frame and can animate
  // independently of project time. Compare the presented composition itself.
  const picture=page.frameLocator('iframe[data-mh-composition-viewport]:visible').locator('[data-mh-preview-buffer="visible"]');
  const before=await picture.screenshot({path:join(root,'seek-picture-before.png')});
  await seekAndWait(0.2); await seekAndWait(0.8);
  assert.deepEqual(await picture.screenshot({path:join(root,'seek-picture-after.png')}),before,'seeking back must reproduce the entire authored frame');
  await stage.screenshot({ path: join(root, 'double-title.png') });
  report.steps.push('0.8 → 0.2 → 0.8 seek produced identical pixels');
  const sourcePath = join(project, 'src/Title.tsx');
  const source = await readFile(sourcePath, 'utf8');
  const buildStart = performance.now();
  await writeFile(sourcePath, source.replace("default: '标题'", "default: '新的默认标题'"));
  await waitFor(async () => {
    const response = await fetch(session.url + session.api + '/state');
    const state = await response.json();
    return state.schema.components.title.parameters.text.default === '新的默认标题';
  }, 'new declaration discovered');
  report.timingsMs.sourceDiscovered = Math.round(performance.now() - buildStart);
  await page.reload(); await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor();
  await selectInstance(sub);
  assert.equal(await input.inputValue(), '独立副标题');
  report.steps.push('browser discovery accepted new defaults without overwriting existing instance data');
  await stop(); session = await launch();
  await page.goto(session.url); await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor();
  await selectInstance(sub);
  assert.equal(await input.inputValue(), '独立副标题');
  const reopened = JSON.parse(await readFile(join(project, 'document.json'), 'utf8'));
  assert.equal(reopened.rootInstanceId, doc.rootInstanceId);
  assert.deepEqual(Object.keys(reopened.instances), Object.keys(doc.instances));
  report.steps.push('CLI restart recompiled source and preserved identities and edits');
  if (animation) {
    let latest;
    const mutate = async (route, body) => {
      latest = await (await fetch(session.url + session.api + '/state')).json();
      const response = await fetch(session.url + session.api + '/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, expectedRevision: latest.document.revision, expectedBuildId: latest.buildId }) });
      const next = await response.json(); assert.equal(response.ok, true, next.error);
      latest = next; return next.document;
    };
    await command(process.execPath, [cli, "instance", "timing", sub, "--start", '2', "--project", project]);
    await command(process.execPath, [cli, "keyframe", 'set', sub, 'fontSize', "--time", '2', "--value", '20', "--project", project]);
    await mutate('edit', { instanceId: sub, parameter: 'fontSize', time: 3, value: 100 });
    await selectInstance(sub);
    await seekAndWait(2.5);
    await waitFor(async () => (await fieldInput(sub,'fontSize').inputValue()) === '60', 'local-time interpolation displayed');
    await fieldInput(sub,'fontSize').fill('70');
    await fieldInput(sub,'fontSize').press('Enter');
    await waitFor(async () => JSON.parse(await readFile(join(project, 'document.json'), 'utf8')).instances[sub].tracks.fontSize.keyframes.length === 3, 'UI inserted current-time keyframe');
    let animated = await mutate('edit', { instanceId: sub, parameter: 'fontSize', time: 2.5, value: 72 });
    assert.deepEqual(animated.instances[sub].tracks.fontSize.keyframes.map(frame => [frame.time, frame.value]), [[0, 20], [.5, 72], [1, 100]]);
    const middleId = animated.instances[sub].tracks.fontSize.keyframes[1].id;
    const moved=JSON.parse(await command(process.execPath, [cli, "keyframe", 'edit', sub, 'fontSize', middleId, "--time", '2.6', "--easing", 'ease-out', "--project", project]));
    await waitFor(async()=>Number(await page.locator('main').getAttribute('data-document-revision'))===moved.revision,'moved key displayed');
    await page.getByRole('button',{name:'适配时间轴',exact:true}).click();
    const expand=page.locator(`[data-timeline-instance="${sub}"]:not([data-property-row]):visible`).locator('button.studio-timeline-expand');if(await expand.getAttribute('aria-expanded')==='false')await expand.click();
    const track=page.getByRole('region',{name:'Timeline',exact:true}).getByTestId(`timeline-property-${sub}:${JSON.stringify([null,'fontSize',null,null])}`);
    await track.getByRole('button', {name:`Timeline keyframe ${middleId}`,exact:true}).click({button:'right'});await page.getByRole('menuitem',{name:'编辑时间与数值',exact:true}).click();
    const keyTime=page.getByRole('spinbutton',{name:'选中关键帧起始时间',exact:true});
    await waitFor(async () => Math.abs(Number(await keyTime.inputValue()) - 2.6) < 1e-6, 'Agent keyframe shown at its composition time');
    assert(Math.abs(JSON.parse(await readFile(join(project, 'document.json'), 'utf8')).instances[sub].tracks.fontSize.keyframes[1].time - .6) < 1e-6,'stored key remains local to instance');
    await keyTime.fill('2.5'); await keyTime.press('Enter');
    await waitFor(async () => JSON.parse(await readFile(join(project, 'document.json'), 'utf8')).instances[sub].tracks.fontSize.keyframes[1].time === .5, 'composition-time edit maps to instance-local key');
    await page.keyboard.press('Escape');await page.getByRole('dialog',{name:'编辑时间与数值',exact:true}).waitFor({state:'hidden'});
    const beforeDelete=JSON.parse(await readFile(join(project,'document.json'),'utf8')).instances[sub].tracks.fontSize;
    await track.getByRole('button',{name:`Timeline keyframe ${middleId}`,exact:true}).click({button:'right'});await page.getByRole('menuitem',{name:'删除选中关键帧',exact:true}).click();
    await waitFor(async()=>JSON.parse(await readFile(join(project,'document.json'),'utf8')).instances[sub].tracks.fontSize.keyframes.length===2,'context menu deletion committed');
    await command(process.execPath,[cli, "history", "undo", "--project", project]);assert.deepEqual(JSON.parse(await readFile(join(project,'document.json'),'utf8')).instances[sub].tracks.fontSize,beforeDelete);
    await selectInstance(sub);
    animated = JSON.parse(await readFile(join(project, 'document.json'), 'utf8'));
    const before = structuredClone(animated.instances[sub].tracks);
    await command(process.execPath, [cli, "project", "settings", "--json", JSON.stringify({ fps: 60 }), "--project", project]);
    animated = JSON.parse(await readFile(join(project, 'document.json'), 'utf8'));
    assert.deepEqual(animated.instances[sub].tracks, before);
    await waitFor(async () => (await fieldInput(sub,'fontSize').inputValue()) === '72', 'FPS did not change animation position');
    for (const frame of animated.instances[sub].tracks.fontSize.keyframes) animated = await mutate('keyframe/remove', { instanceId: sub, parameter: 'fontSize', keyframeId: frame.id, time: 2.5 });
    assert.equal(animated.instances[sub].tracks.fontSize, undefined);
    assert.equal(animated.instances[sub].values.fontSize, 100);
    await mutate('edit', { instanceId: sub, parameter: 'fontSize', value: 32 });
    await mutate('timing', { instanceId: sub, timing: { start: 0 } });
    report.steps.push('M2 slice: local-time keyframes, UI insertion, Agent same-time update, FPS invariance, and last-keyframe static conversion');
  }
  if (capture) {
    await page.goto(session.url + '/probe'); await page.bringToFront();
    await page.exposeFunction('recordCaptureState', value => report.captureStates.push(value));
    await page.evaluate(() => {
      new MutationObserver(() => { const text = document.querySelector('output')?.textContent; if (text) void globalThis.recordCaptureState(text); }).observe(document.getElementById('root'), { childList: true, subtree: true, characterData: true });
    });
    const download = page.waitForEvent('download', { timeout: 60000 });download.catch(()=>{});
    await page.getByRole('button', { name: 'Capture PNG', exact: true }).click();
    await page.getByRole('button', { name: 'Allow capture', exact: true }).click();
    await (await download).saveAs(join(root, 'composition.png'));
    const bytes = await readFile(join(root, 'composition.png'));
    assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16), 800); assert.equal(bytes.readUInt32BE(20), 450);
    report.capture = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), width: 800, height: 450 };
    report.steps.push('actual host screenshot renderer produced an 800×450 PNG from the Composition Runtime');
  }
  if (lists) {
    if (capture) { await page.goto(session.url); await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor(); }
    const saved = async () => JSON.parse(await readFile(join(project, 'document.json'), 'utf8'));
    const rendered = async () => {
      const expected = (await saved()).revision;
      await waitFor(async () => Number(await page.locator('main').getAttribute('data-document-revision')) === expected, 'latest saved revision displayed');
    };
    let current = await saved();
    const [first, second] = current.instances[current.rootInstanceId].values.cards.map(reference => reference.$instance);
    const originalTracks = structuredClone(current.instances[first].tracks);
    await rendered();
    await selectInstance(current.rootInstanceId);
    await page.locator(`[data-list-instance="${first}"]`).getByRole('button',{name:/在排列中后移$/}).click();
    await waitFor(async () => (await saved()).instances[current.rootInstanceId].values.cards[0].$instance === second, 'card reorder persisted');
    current = await saved(); assert.deepEqual(current.instances[first].tracks, originalTracks);
    await rendered();
    await page.locator(`[data-list-instance="${first}"]`).getByRole('button',{name:/^复制/}).click();
    await waitFor(async () => (await saved()).instances[current.rootInstanceId].values.cards.length === 3, 'card copy persisted');
    current = await saved();
    const copy = current.instances[current.rootInstanceId].values.cards[2].$instance;
    assert.notEqual(copy, first);
    assert.notEqual(current.instances[copy].tracks.reveal.keyframes[0].id, current.instances[first].tracks.reveal.keyframes[0].id);
    await selectInstance(copy);
    await fieldInput(copy,'text').fill('Independent copy');
    await fieldInput(copy,'text').press('Enter');
    await waitFor(async () => (await saved()).instances[copy].values.text === 'Independent copy', 'copied card edit persisted');
    assert.equal((await saved()).instances[first].values.text, 'First card');
    await selectInstance(current.rootInstanceId);
    await page.locator(`[data-list-instance="${copy}"]`).getByRole('button',{name:/^删除/}).click();
    await waitFor(async () => !(await saved()).instances[copy], 'copied card removed');
    await rendered();
    await command(process.execPath, [cli, "list", 'add', current.rootInstanceId, 'cards', "--project", project]);
    await waitFor(async () => (await saved()).instances[current.rootInstanceId].values.cards.length === 3, 'new card created from current component defaults');
    current = await saved();
    const added = current.instances[current.rootInstanceId].values.cards[2].$instance;
    assert.equal(current.instances[added].values.text, '新的默认标题');
    report.steps.push('M2 slice: Studio card reorder retained identity and tracks; duplicate received new subtree/key identities and independent values; remove/add used current defaults');
  }
  if (canvas) {
    if (capture) { await page.goto(session.url); await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor(); }
    const saved = async () => JSON.parse(await readFile(join(project, 'document.json'), 'utf8'));
    const rendered = () => waitForDisplayed(0.8);
    await seekAndWait(0.8);
    const scene = page.frameLocator('iframe[data-mh-composition-viewport]:visible');
    const decoration = scene.locator('[data-mh-preview-buffer="visible"]').getByText('Decoration', { exact: true });
    assert.equal(await decoration.evaluate(element => element.closest('[data-mh-layer]')?.getAttribute('data-mh-layer')), 'readonly');
    const readonlyBefore = await saved(), decorationBounds = await decoration.boundingBox();
    await page.mouse.move(decorationBounds.x + 10, decorationBounds.y + 5); await page.mouse.down(); await page.mouse.move(decorationBounds.x + 40, decorationBounds.y + 20); await page.mouse.up();
    assert.deepEqual(await saved(), readonlyBefore, 'ordinary JSX did not gain a persistent editable instance');
    const readonlyNotice=page.getByRole('button',{name:'关闭编辑提示',exact:true});
    if(await readonlyNotice.isVisible())await readonlyNotice.click();
    const layer = scene.locator(`[data-mh-preview-buffer="visible"] [data-mh-layer="${main}"][data-mh-parameter="placement"]`);
    // Measure the composed ancestor transform, including Studio's fitted viewport.
    const screenDelta = async (dx, dy) => { const local = await layer.evaluate((element, delta) => {
      let matrix = new DOMMatrixReadOnly();
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const transform = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform);
        const zoom = style.zoom === 'normal' ? 1 : Number(style.zoom);
        if (!transform.is2D || !Number.isFinite(zoom) || zoom <= 0) throw new Error('Unsupported test ancestor transform');
        matrix = transform.scale(zoom).multiply(matrix);
      }
      return { x: matrix.a * delta.dx + matrix.c * delta.dy, y: matrix.b * delta.dx + matrix.d * delta.dy, width:element.getBoundingClientRect().width };
    }, { dx, dy });
      const scale = (await layer.boundingBox()).width / local.width;
      return {x:local.x*scale,y:local.y*scale};
    };
    const initial = await saved(), moveDelta = await screenDelta(50, 20);
    let bounds = await layer.boundingBox(); assert(bounds);
    let x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + moveDelta.x, y + moveDelta.y, { steps: 6 });
    assert.equal((await saved()).revision, initial.revision, 'gesture preview must not persist each pointer move');
    await page.mouse.up();
    await waitFor(async () => (await saved()).revision === initial.revision + 1, 'one canvas edit saved'); await rendered();
    let value = (await saved()).instances[main].values.placement;
    assert(Math.abs(value.x - 50) < .1); assert(Math.abs(value.y - 20) < .1);
    assert.deepEqual((await saved()).instances[sub].values.placement, { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 });
    bounds = await layer.boundingBox(); x = bounds.x + bounds.width / 2; y = bounds.y + bounds.height / 2;
    const scaleHandle = await page.getByRole('button', { name: '调整位置角点 3', exact: true }).boundingBox();
    assert(scaleHandle, 'scale handle is visible');
    const sx = scaleHandle.x + scaleHandle.width / 2, sy = scaleHandle.y + scaleHandle.height / 2;
    await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(x + (sx - x) * 1.5, y + (sy - y) * 1.5, { steps: 5 }); await page.mouse.up();
    await waitFor(async () => Math.abs((await saved()).instances[main].values.placement.scaleX - 1.5) < .03, 'canvas scale saved'); await rendered();
    bounds = await layer.boundingBox(); x = bounds.x + bounds.width / 2; y = bounds.y + bounds.height / 2;
    const rotateHandle = await page.getByRole('button', { name: '旋转位置', exact: true }).boundingBox();
    assert(rotateHandle, 'rotation handle is visible');
    const rx = rotateHandle.x + rotateHandle.width / 2, ry = rotateHandle.y + rotateHandle.height / 2;
    await page.mouse.move(rx, ry); await page.mouse.down(); await page.mouse.move(x - (ry - y), y + (rx - x), { steps: 6 }); await page.mouse.up();
    await waitFor(async () => Math.abs((await saved()).instances[main].values.placement.rotation - 90) < 1, 'canvas rotation saved'); await rendered();
    value = (await saved()).instances[main].values.placement;
    const stateBeforeKey = await saved();
    const response = await fetch(session.url + session.api + '/keyframe/set', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instanceId: main, parameter: 'placement', time: 0, value, expectedRevision: stateBeforeKey.revision }) });
    assert(response.ok); await rendered();
    await selectInstance(main);
    bounds = await layer.boundingBox(); x = bounds.x + bounds.width / 2; y = bounds.y + bounds.height / 2;
    const animatedDelta = await screenDelta(20, 0);
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + animatedDelta.x, y + animatedDelta.y, { steps: 4 }); await page.mouse.up();
    await waitFor(async () => (await saved()).instances[main].tracks.placement.keyframes.length === 2, 'canvas edit inserted current keyframe'); await rendered();
    const track = (await saved()).instances[main].tracks.placement;
    assert.equal(track.keyframes[1].time, .8); assert(Math.abs(track.keyframes[1].value.x - (value.x + 20)) < .1);
    await page.getByRole('button', { name: '适配时间轴', exact: true }).click();
    const expand=page.locator(`[data-timeline-instance="${main}"]:not([data-property-row]):visible`).locator('button.studio-timeline-expand');if(await expand.getAttribute('aria-expanded')==='false')await expand.click();
    const placementRail=page.getByRole('region',{name:'Timeline',exact:true}).getByTestId(`timeline-property-${main}:${JSON.stringify([null,'placement',null,null])}`);
    const marker = placementRail.getByRole('button', { name: `Timeline keyframe ${track.keyframes[1].id}`, exact: true });
    await marker.scrollIntoViewIfNeeded();
    const rail = await placementRail.boundingBox(), markerBounds = await marker.boundingBox();
    await page.mouse.move(markerBounds.x + markerBounds.width / 2, markerBounds.y + markerBounds.height / 2); await page.mouse.down();
    await page.mouse.move(rail.x + rail.width * 1.2 / (await saved()).settings.duration, markerBounds.y + markerBounds.height / 2, { steps: 5 }); await page.mouse.up();
    await waitFor(async () => Math.abs((await saved()).instances[main].tracks.placement.keyframes[1].time - 1.2) < .01, 'timeline moved keyframe in project seconds'); await rendered();
    await selectInstance(main);
    const beforeCancel = await saved();
    bounds = await layer.boundingBox(); x = bounds.x + bounds.width / 2; y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 20, y); await page.keyboard.press('Escape'); await page.mouse.up();
    assert.deepEqual(await saved(), beforeCancel);
    await page.getByTestId('composition-stage').screenshot({ path: join(root, 'canvas-edited.png') });
    report.steps.push('M2 slice: explicit Layer move/scale/rotate through a scaled parent, ordinary JSX remains read-only, one commit per gesture, independent instances, animated transform insertion, timeline keyframe drag, and Escape cancellation');
  }
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = error.stack; process.exitCode = 1;
  if (page && !page.isClosed()) {
    report.visibleFailure = await page.locator('body').innerText().catch(() => 'unavailable');
    await page.screenshot({ path: join(root, 'failure.png') }).catch(() => {});
  }
}
finally {
  await browser?.close(); await stop();
  await writeFile(join(root, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
