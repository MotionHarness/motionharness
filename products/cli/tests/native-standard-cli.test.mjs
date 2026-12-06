import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

test('Standard CLI exposes relevant arguments and current results without Pro state', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'standard-cli');
  const project = join(f.root, 'project'), args = ['--project', project];
  await f.run('new', project);
  await writeFile(join(project, 'mh.json'), JSON.stringify({ version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'src/scene.js', width: 64, height: 48, duration: 2, fps: 10 }));
  const source = `export default function({root}) { return { prepareFrame(time) { root.style.background = time < 1 ? '#ff0000' : '#0000ff'; }, dispose() { root.replaceChildren(); } }; }`;
  await writeFile(join(project, 'src/scene.js'), source);

  const unopened = await f.run('capabilities', ...args);
  assert.equal(unopened.projectType, 'standard');
  assert(unopened.actions.some(action => action.id === 'markers'));
  assert(!unopened.actions.some(action => action.id.startsWith('keyframe.') || action.id === 'audio.context'));
  // Packaging reads current work directly and is available without a session.
  assert.deepEqual(unopened.actions.filter(action => action.available).map(action => action.id), ['project.pack']);
  assert(unopened.actions.filter(action => action.id !== 'project.pack').every(action => action.available === false));
  const completion = await f.run('describe', 'marker complete', ...args);
  assert.deepEqual(completion.cliRequestSchema.required, ['completions']);
  assert.equal(completion.cliRequestSchema.properties.operation.const, 'complete');
  assert(completion.cliRequestSchema.properties.completions.items.required.includes('requestVersion'));
  assert.equal(completion.requestSchema, undefined);
  const proOnly = await f.run('describe', 'param set', ...args);
  assert.equal(proOnly.available, false); assert.match(proOnly.reason, /requires Pro/);
  assert.equal(proOnly.requestSchema, undefined);
  assert.equal((await f.run('daemon', 'status')).running, false, 'offline descriptions do not start a session');

  for (const time of ['-1', 'NaN', 'inf', '-inf', '1e999', 'oops']) {
    await assert.rejects(f.run('studio', 'seek', time, ...args), /finite, non-negative/);
  }
  for (const invalid of [['seek'], ['play', '1'], ['pause', '--json', '{}'], ['seek', '1', '--client']]) {
    await assert.rejects(f.run('studio', ...invalid, ...args));
  }
  await assert.rejects(f.run('studio', 'pause', '--client', '', ...args), /non-empty Studio client ID/);
  assert.equal((await f.run('daemon', 'status')).running, false, 'invalid Studio arguments do not start a host');

  const session = await f.run('open', project);
  const summary = await f.run('inspect', ...args);
  const full = await f.run('inspect', '--view', 'full', ...args);
  assert.equal(summary.view, 'summary'); assert.equal(summary.sourceCurrent, true);
  assert.equal(summary.document, undefined); assert.equal(summary.schema, undefined); assert.equal(summary.history, undefined);
  assert.equal(summary.buildId, full.buildId); assert.equal(summary.revision, full.document.revision);
  assert.equal(summary.userMarkers, undefined, 'ordinary receipts omit an empty marker snapshot');
  const http = await (await fetch(`${session.sessionUrl}/api/describe?action=markers`)).json();
  assert.equal(http.available, true);
  assert(http.requestSchema.required.includes('expectedRevision'));
  assert.deepEqual(http.requestSchema.properties.markers.items.properties.timeSpace.enum, ['project', 'none']);
  assert.equal(http.requestSchema.properties.markers.items.properties.target, undefined);
  const render = await f.run('describe', 'render', ...args);
  assert.equal(render.requestSchema, undefined);
  assert.equal(render.cliRequestSchema.properties.request, undefined);
  assert.equal(render.cliRequestSchema.properties.expectedBuildId, undefined);
  await assert.rejects(f.run('audio', 'context', ...args), /Standard audio is declared in mh\.json[\s\S]*mh skill --reference audio/);
  await assert.rejects(f.run('marker', 'list', '--instance', 'not-a-layer', ...args), /without --instance/);

  await f.run('marker', 'edit', '--json', JSON.stringify({ operation: 'upsert', markers: [{ id: 'note', start: 1, label: 'Frame review', notes: 'Check the blue frame', onResolve: 'keep' }] }), ...args);
  const old = (await f.run('marker', 'list', ...args)).markers[0];
  await f.run('marker', 'edit', '--json', JSON.stringify({ operation: 'upsert', markers: [{ id: 'note', notes: 'Check the blue frame and retain the red opening' }] }), ...args);
  await assert.rejects(f.run('marker', 'complete', '--json', JSON.stringify({ completions: [{ id: old.id, requestVersion: old.requestVersion }] }), ...args), /instruction changed/);
  const current = (await f.run('marker', 'list', ...args)).markers[0];
  const completed = await f.run('marker', 'complete', '--json', JSON.stringify({ completions: [{ id: current.id, requestVersion: current.requestVersion }] }), ...args);
  assert.equal(completed.userMarkers.pendingCount, 0, 'marker receipts still confirm an empty snapshot');
  assert.equal((await f.run('inspect', ...args)).userMarkers, undefined);

  const receipt = await f.run('preview', '--times', '[0.2,1.2,0.2]', '--contact-sheet', ...args);
  assert.equal(receipt.complete, true);
  for (const key of ['buildId', 'revision', 'manifest', 'studioUrl', 'userMarkers']) assert.equal(receipt[key], undefined);
  const directory = resolve(receipt.directory);
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  assert.equal(join(directory, receipt.contactSheet), manifest.contactSheet.output);
  for (const [index, frame] of receipt.frames.entries()) {
    assert.deepEqual(frame, { time: manifest.frames[index].time, file: basename(manifest.frames[index].output) }, 'current frames carry no flags or versions');
    assert.equal(manifest.frames[index].currentSource, true); assert.equal(manifest.frames[index].currentData, true);
    assert.equal(manifest.frames[index].buildId, manifest.buildId);
    assert.equal(manifest.frames[index].revision, manifest.revision);
  }
  const pixel = async file => {
    const image = PNG.sync.read(await readFile(file));
    return [...image.data.subarray((10 * image.width + 10) * 4, (10 * image.width + 10) * 4 + 3)];
  };
  assert.deepEqual(await pixel(join(directory, receipt.frames[0].file)), [255, 0, 0]);
  assert.deepEqual(await pixel(join(directory, receipt.frames[1].file)), [0, 0, 255]);
  assert.deepEqual(await pixel(join(directory, receipt.frames[2].file)), [255, 0, 0]);
  await writeFile(join(project, 'src/scene.js'), source.replace('#ff0000', '#00ff00'));
  const refreshed = await f.run('preview', '--time', '0.2', '--output', join(f.root, 'current.png'), ...args);
  assert.notEqual(refreshed.buildId, manifest.buildId); assert.equal(refreshed.currentSource, true);
  assert.deepEqual(await pixel(refreshed.output), [0, 255, 0]);
  await writeFile(join(project, 'src/scene.js'), 'invalid JavaScript source');
  const missing = join(f.root, 'broken.png');
  await assert.rejects(f.run('preview', '--time', '0.2', '--output', missing, ...args), /preview_source_error/);
  await assert.rejects(access(missing), { code: 'ENOENT' });
  const failed = await f.run('inspect', ...args);
  assert.equal(failed.sourceCurrent, false); assert(failed.error);
  assert.equal(failed.document, undefined); assert.notEqual(failed.buildId, null);
});

test('Standard control descriptions support CLI navigation acknowledged by Studio', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'standard-control');
  const project = join(f.root, 'project'), args = ['--project', project];
  await f.run('new', project);
  await writeFile(join(project, 'mh.json'), JSON.stringify({ version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'src/scene.js', width: 64, height: 48, duration: 2, fps: 10 }));
  await writeFile(join(project, 'src/scene.js'), `export default function({root}) { return { prepareFrame(time) { root.style.background = time < 1 ? '#ff0000' : '#0000ff'; }, dispose() { root.replaceChildren(); } }; }`);
  const controls = description => {
    assert.equal(description.id, 'studio.control');
    assert.equal(description.actions, undefined);
    assert.equal(description.requestSchema, undefined);
    const schema = description.cliRequestSchema;
    assert.equal(schema.type, 'object');
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, ['operation']);
    assert.deepEqual(Object.keys(schema.properties), ['clientId', 'operation']);
    assert.equal(schema.properties.clientId.type, 'string');
    const operations = schema.properties.operation.oneOf;
    assert.deepEqual(operations.map(operation => operation.properties.type.const), ['playback', 'timeline']);
    for (const operation of operations) {
      assert.deepEqual(operation.required, ['type', 'operation']);
      assert.equal(operation.additionalProperties, false);
    }
    const [playback, timeline] = operations;
    assert.equal(playback.properties.operation.oneOf.length, 2);
    assert.deepEqual(playback.properties.operation.oneOf[0].properties.type.enum, ['play', 'pause']);
    const seek = playback.properties.operation.oneOf.find(operation => operation.properties.type.const === 'seek');
    assert.deepEqual(seek.required, ['type', 'time']);
    assert.equal(seek.properties.time.type, 'number');
    assert.equal(timeline.properties.operation.oneOf, undefined);
    assert.deepEqual(timeline.properties.operation.properties.type.enum, ['seek', 'step']);
    assert.deepEqual(Object.keys(timeline.properties.operation.properties), ['type', 'time', 'snap', 'direction']);
    assert.deepEqual(timeline.properties.operation.properties.direction.enum, [-1, 1]);
    return { schema, playback, seek, timeline };
  };
  const offline = [];
  for (const command of ['studio.control', 'studio control']) {
    const description = await f.run('describe', command, ...args);
    assert.equal(description.available, false);
    offline.push(controls(description).schema);
  }
  assert.equal((await f.run('daemon', 'status')).running, false);

  const session = await f.run('open', project);
  const browser = await chromium.launch({ executablePath: findBrowserExecutable(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', error => errors.push(String(error)));
  await page.goto(session.url);
  await page.waitForSelector('main[data-preview-current="true"]');
  const connected = await f.until(async () => (await f.run('studio', 'sessions', ...args)).sessions.find(session => session.state?.playback), 'Studio report');
  for (const [index, command] of ['studio.control', 'studio control'].entries()) {
    const description = await f.run('describe', command, ...args);
    assert.equal(description.available, true);
    const { schema, playback, seek, timeline } = controls(description);
    assert.deepEqual(schema, offline[index]);
    const control = operation => f.run('studio', 'control', '--json', JSON.stringify({ clientId: connected.clientId, operation }), ...args);
    const positioned = await control({ type: playback.properties.type.const, operation: { type: seek.properties.type.const, time: 0.6 } });
    assert.equal(positioned.state.playback.time, 0.6);
    assert.equal(Number(await page.getByLabel('Time (seconds)', { exact: true }).inputValue()), 0.6);
    const stepped = await control({ type: timeline.properties.type.const, operation: { type: timeline.properties.operation.properties.type.enum.find(type => type === 'step'), direction: 1 } });
    assert.equal(stepped.state.playback.time, 0.7);
    assert.equal(Number(await page.getByLabel('Time (seconds)', { exact: true }).inputValue()), 0.7);
  }
  const http = await (await fetch(`${session.sessionUrl}/api/describe?action=studio.control`)).json();
  assert.equal(http.cliRequestSchema, undefined);
  assert.equal(http.requestSchema.properties.expectedBuildId.type, 'string');
  assert.deepEqual(http.requestSchema.required, ['operation']);
  assert.deepEqual(http.requestSchema.properties.operation, offline[0].properties.operation);
  assert.deepEqual(errors, []);
});
