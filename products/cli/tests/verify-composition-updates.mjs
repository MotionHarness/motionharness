import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { tmpdir } from 'node:os';
import { packSdk } from './sdk-package-fixture.mjs';
import {writeLegacyTestProject,legacyTitleSource} from './legacy-title-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from './verification-process.mjs';
import { mkdir, mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const temporary = fileURLToPath(new URL('../../../.tmp/', import.meta.url));
await mkdir(temporary, { recursive: true });
const root = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(temporary, 'mh-update-proof-'));
await mkdir(root, { recursive: true });
const project = join(root, 'project'), cli = resolve('products/cli/tests/native-verification-driver.mjs');
const report = { status: 'running', root, steps: [], errors: [], timingsMs: {} };
let child, browser, page;
async function command(program, args, cwd = process.cwd(), env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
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
  child = spawn(process.execPath, [cli, "open", project], { stdio: ['ignore', 'pipe', 'pipe'] });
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
  await writeLegacyTestProject(project);
  await writeFile(join(project, 'src/Title.tsx'), legacyTitleSource);
  await command('pnpm', ['install', '--ignore-workspace', '--offline'], project);
  let session = await launch();
  const state = async () => (await fetch(session.url + session.api + '/state')).json();
  const edit = async (baseline, value) => fetch(session.url + session.api + '/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instanceId: main, parameter: 'text', value, expectedRevision: baseline.document.revision, expectedBuildId: baseline.buildId }) });
  const reused = JSON.parse(await command(resolve('products/cli/target/debug/MotionHarness'), ['open', project], process.cwd(), {...process.env, MH_DAEMON_DIR:join(tmpdir(),`mh-verifier-${process.pid}`,'daemon')}));
  assert.equal(reused.sessionId, session.sessionId);
  assert.equal(reused.pid, session.pid);
  report.steps.push('a second open reused the same daemon/session instead of creating a second workspace writer');
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }); page.setDefaultTimeout(30000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(session.url + '/?lang=zh-CN'); await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor();
  const initial = await state(), main = initial.document.instances[initial.document.rootInstanceId].values.main.$instance;
  await page.locator(`[data-effect-drop-instance="${main}"]`).first().locator('button.studio-timeline-heading').click();
  await page.locator('[data-telemetry-id="dock.properties"]').click();
  const titleInput=page.getByTestId(`field-${main}-text`).locator('input,textarea').first();
  await page.getByLabel('Time (seconds)', { exact: true }).fill('0.8');
  await page.getByLabel('Time (seconds)', { exact: true }).press('Enter');
  await titleInput.evaluate(element => element.dataset.studioIdentity = 'retained');
  await page.evaluate(() => { globalThis.__studioSentinel = 'retained'; });
  await waitFor(async () => (await state()).displayed?.time === .8, 'displayed frame acknowledged');
  const sourcePath = join(project, 'src/Title.tsx'), original = await readFile(sourcePath, 'utf8');
  const slow = original.replace('export const Title', 'await new Promise(resolve => setTimeout(resolve, 3000));\nexport const Title').replace('<h2 ', '<h2 data-implementation="old" ');
  await writeFile(sourcePath, slow);
  await waitFor(async () => (await state()).buildPhase === 'discovering', 'old version entered delayed browser discovery');
  const start = performance.now();
  await titleInput.fill('秋季发布会');
  await titleInput.press('Enter');
  await waitFor(async () => (await state()).document.instances[main].values.text === '秋季发布会', 'user edit saved during source preparation');
  report.timingsMs.editDuringBuild = Math.round(performance.now() - start);
  assert(report.timingsMs.editDuringBuild < 1000, 'source preparation must not hold the data transaction queue');
  const newer = original.replace('<h2 ', '<h2 data-implementation="new" ').replace('{text}</h2>', '{Array.from(text).map((letter, index) => <span key={index} style={{ opacity: Math.min(1, Math.max(0, localTime * 18 - index)) }}>{letter}</span>)}</h2>');
  await writeFile(sourcePath, newer);
  await waitFor(async () => (await state()).sourceCurrent && (await state()).buildId !== initial.buildId, 'newest source activated');
  const accepted = await state();
  await page.frameLocator('iframe[data-mh-composition-viewport]:visible').locator('h2[data-implementation="new"]').first().waitFor();
  assert.equal((await state()).document.instances[main].values.text, '秋季发布会');
  await waitFor(async () => (await state()).buildsInFlight === 0, 'older pending build finished');
  assert.equal((await state()).buildId, accepted.buildId);
  assert.equal(await page.frameLocator('iframe[data-mh-composition-viewport]:visible').locator('h2[data-implementation="old"]').count(), 0);
  assert.equal(await page.evaluate(() => globalThis.__studioSentinel), 'retained');
  assert.equal(await titleInput.getAttribute('data-studio-identity'), 'retained');
  assert.equal(await page.getByLabel('Time (seconds)', { exact: true }).inputValue(), '0.8');
  report.steps.push('parameter edits remained live during browser discovery; latest data won, late old builds were discarded, and Studio DOM/window/playback position survived code updates');
  const withSpeed = newer.replace('  parameters: {', "  parameters: {\n    speed: field.number({ label: 'Speed', default: 18, min: 1, max: 100 }),").replace('component({ ', 'component({ speed, ').replace('localTime * 18', 'localTime * speed');
  await writeFile(sourcePath, withSpeed);
  await waitFor(async () => (await state()).document.instances[main].values.speed === 18, 'new field initialized');
  assert.equal((await state()).document.instances[main].values.text, '秋季发布会');
  await command(process.execPath, [cli, "param", "set", main, 'reveal', "--value", '0.7', "--time", '0.5', "--project", project]);
  const beforeRename = await state();
  const renamed = withSpeed.replaceAll('reveal', 'progress');
  await writeFile(sourcePath, renamed);
  await waitFor(async () => Boolean((await state()).migration), 'rename requires explicit intent');
  assert.equal((await state()).buildId, beforeRename.buildId);
  await command(process.execPath, [cli, "project", "migrate", 'rename', 'title', 'reveal', 'progress', "--project", project]);
  const afterRename = await state();
  assert.deepEqual(afterRename.document.instances[main].tracks.progress, beforeRename.document.instances[main].tracks.reveal);
  assert.equal(afterRename.document.instances[main].values.reveal, undefined);
  assert.equal(afterRename.document.instances[main].values.text, '秋季发布会');
  report.steps.push('new defaults were added without resetting data; an explicit rename preserved animated values, frame times and frame IDs');
  const from = renamed.indexOf('    progress: field.number('), to = renamed.indexOf('\n  },\n  component', from);
  assert(from >= 0 && to > from);
  const textProgress = (renamed.slice(0, from) + "    progress: field.text({ label: 'Progress text', default: '1', animatable: true })," + renamed.slice(to)).replace('(1 - progress)', '(1 - Number(progress))');
  await writeFile(sourcePath, textProgress);
  await waitFor(async () => Boolean((await state()).migration), 'type change requires migration');
  await command(process.execPath, [cli, "project", "migrate", 'convert', 'title', 'progress', 'text', "--project", project]);
  const afterConversion = await state();
  assert(afterConversion.document.instances[main].tracks.progress.keyframes.every(frame => typeof frame.value === 'string'));
  assert.deepEqual(afterConversion.document.instances[main].tracks.progress.keyframes.map(frame => frame.id), afterRename.document.instances[main].tracks.progress.keyframes.map(frame => frame.id));
  report.steps.push('explicit type conversion preserved keyframe identity and converted every saved animated value');
  const obsoleteGeneration = afterConversion.generation;
  const cssPath = join(project, 'src/title.css');
  await writeFile(cssPath, (await readFile(cssPath, 'utf8')).replace('letter-spacing: 1px', 'letter-spacing: 3px'));
  await waitFor(async () => (await state()).sourceCurrent && (await state()).generation !== obsoleteGeneration, 'new stylesheet activated');
  await waitFor(async () => (await page.frameLocator('iframe[data-mh-composition-viewport]:visible').locator('[data-mh-preview-buffer="visible"] .motion-title').first().evaluate(element => getComputedStyle(element).letterSpacing)) === '3px', 'new stylesheet displayed');
  assert.equal(await titleInput.getAttribute('data-studio-identity'), 'retained');
  assert.equal(await page.getByLabel('Time (seconds)', { exact: true }).inputValue(), '0.8');
  await waitFor(async () => (await fetch(`${session.url}/build/${obsoleteGeneration}/discovery.js`)).status === 404, 'retired author generation released');
  report.steps.push('styles updated in place and unused author build files were released after the displayed generation advanced');
  const beforeRuntimeFailure = await state();
  await writeFile(sourcePath, textProgress.replace('    const localTime = useTime();', "    const localTime = useTime();\n    if (localTime > 0.79 && localTime < 0.81) throw new Error('Deliberate render failure');"));
  await waitFor(async () => String((await state()).error).includes('Deliberate render failure'), 'runtime failure rejected before activation');
  assert.equal((await state()).buildId, beforeRuntimeFailure.buildId);
  assert.equal(await page.evaluate(() => globalThis.__studioSentinel), 'retained');
  report.steps.push('actual Runtime validation rejected a compiling but throwing component before it replaced the accepted preview');
  await writeFile(sourcePath, 'export const broken =');
  await waitFor(async () => Boolean((await state()).error), 'invalid source reported');
  const validBuild = beforeRuntimeFailure.buildId;
  assert.equal((await state()).buildId, validBuild);
  const response = await edit(await state(), 'During broken source'); assert.equal(response.ok, true);
  assert.equal(await readFile(sourcePath, 'utf8'), 'export const broken =');
  await waitFor(async () => (await state()).displayed?.revision === (await state()).document.revision, 'edited broken-source preview acknowledged');
  const savedBeforeCrash = (await state()).document;
  const previousSession = JSON.parse(await readFile(join(project, '.mh/session.json'), 'utf8'));
  process.kill(previousSession.pid, 'SIGKILL');
  await waitFor(() => { try { process.kill(previousSession.pid, 0); return false; } catch (error) { if (error.code !== 'ESRCH') throw error; return true; } }, 'Rust daemon killed');
  await stop();
  session = await launch();
  await assert.rejects(stat(previousSession.scratch), { code: 'ENOENT' });
  await page.goto(session.url); await page.getByRole('heading', { name: 'MotionHarness Studio' }).waitFor();
  const restored = await state();
  assert.equal(restored.recovered, true); assert.equal(restored.sourceCurrent, false);
  assert.deepEqual(restored.document, savedBeforeCrash);
  assert.equal(await readFile(sourcePath, 'utf8'), 'export const broken =');
  await page.getByLabel('Time (seconds)', { exact: true }).fill('0.8');
  await page.getByLabel('Time (seconds)', { exact: true }).press('Enter');
  await waitFor(async () => {
    const current = await state();
    return current.displayed?.time === .8 && current.displayed?.revision === current.document.revision && current.displayed?.buildId === current.buildId;
  }, 'recovered Studio frame acknowledged');
  await assert.rejects(command(process.execPath, [cli, "preview", "--time", '0.8', "--output", join(root, 'recovery.png'), "--project", project]), /Current source cannot be previewed|preview_source_error/);
  await assert.rejects(stat(join(root, 'recovery.png')), { code: 'ENOENT' });
  report.steps.push('after a real SIGKILL with invalid source, Studio retained a marked recovery preview; synchronous CLI capture diagnosed current source instead of saving the recovery frame, preserving source and latest data');

  await writeFile(sourcePath, textProgress);
  await waitFor(async () => (await state()).sourceCurrent && !(await state()).error, 'source repaired');
  assert.equal((await state()).document.instances[main].values.text, 'During broken source');
  report.steps.push('compile errors retained the accepted generation; data edits saved while source was invalid and survived repair');
  const baseline = await state();
  const competing = await Promise.all([edit(baseline, 'First writer'), edit(baseline, 'Second writer')]);
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
  const external = structuredClone((await state()).document); external.instances[main].values.text = 'External file edit';
  const disk = JSON.stringify(external, null, 2);
  await writeFile(join(project, 'document.json'), disk);
  await waitFor(async () => Boolean((await state()).documentConflict), 'external document conflict detected');
  assert.equal((await edit(await state(), 'Must not overwrite')).status, 409);
  assert.equal(await readFile(join(project, 'document.json'), 'utf8'), disk);
  await command(process.execPath, [cli, "project", "reload", "--project", project]);
  assert.equal((await state()).document.instances[main].values.text, 'External file edit');
  assert.equal((await state()).documentConflict, undefined);
  report.steps.push('same-revision writes conflict; unmanaged data changes are preserved and adopted only by explicit reload');
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = error.stack; process.exitCode = 1;
  if (page && !page.isClosed()) { report.visibleFailure = await page.locator('body').innerText().catch(() => 'unavailable'); await page.screenshot({ path: join(root, 'failure.png') }).catch(() => {}); }
} finally {
  await browser?.close(); await stop();
  await writeFile(join(root, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
}
