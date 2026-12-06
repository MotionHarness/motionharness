import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { nativeFixture, execute } from './native-harness.mjs';

const binary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));

test('Standard guide commands read the intended reference and recover path and command-name mistakes', { timeout: 60000 }, async t => {
  const f = await nativeFixture(t, 'standard-guidance');
  const project = join(f.root, 'standard');
  await f.run('new', project);
  const guide = await f.run('skill', '--output-format', 'json', '--project', project);
  assert.equal(guide.file, 'SKILL.md');
  // Guides print as text by default; JSON stays available on explicit request.
  assert.match(await execute(binary, ['skill', '--project', project], f.env), /^Source: /);
  const commands = [...guide.content.matchAll(/`mh skill --reference (\S+)(?: --section (?:"([^"]+)"|(\S+)))?`/g)]
    .map(([, reference, quotedSection, section]) => ({ reference, section: quotedSection ?? section }));
  const references = [...new Set(commands.map(command => command.reference))];
  assert.deepEqual([...references].sort(), ['audio', 'conversion', 'hub', 'materials', 'pro', 'rendering']);
  for (const reference of references) {
    await assert.rejects(f.run('skill', '--reference', `standard/${reference}.md`, '--project', project),
      error => error.message.includes(`Use mh skill --reference ${reference}.`));
    const focused = await f.run('skill', '--output-format', 'json', '--reference', reference, '--project', project);
    assert.equal(focused.file, reference === 'pro' ? 'pro/guide.md' : reference === 'conversion' ? 'pro/conversion.md' : reference === 'hub' ? 'hub.md' : `standard/${reference}.md`);
    assert.match(focused.content, reference === 'pro' ? /^# MotionHarness Pro/ : reference === 'conversion' ? /^# Convert Standard/ : reference === 'hub' ? /^# Template community/ : /^# Standard/);
    const text = await execute(binary, ['skill', '--reference', reference, '--output-format', 'text', '--project', project], f.env);
    const source = text.match(/^Source: (.+)$/m)?.[1];
    assert.equal(source, join(focused.root, focused.file));
    assert(text.trim().endsWith(focused.content.trim()));
    if (reference === 'conversion') {
      const example = focused.content.match(/\[selected title\]\(([^)]+)\)/)?.[1];
      assert(example);
      await access(join(dirname(source), example));
    }
  }
  const index = await f.run('skill', '--output-format', 'json', '--list', '--project', project);
  for (const command of commands.filter(command => command.section)) {
    if (command.reference !== 'pro') assert(index.index.find(entry => entry.name === command.reference)?.sections.includes(command.section));
    const args = ['skill', '--reference', command.reference, '--section', command.section, '--project', project];
    const focused = await f.run(...args, '--output-format', 'json');
    assert.equal(focused.section, command.section);
    assert.equal(focused.content.split('\n')[0], `## ${command.section}`);
    assert.equal(focused.content.match(/^## /gm)?.length, 1);
    const text = await execute(binary, [...args, '--output-format', 'text'], f.env);
    assert.equal(text.match(/^Source: (.+)$/m)?.[1], join(focused.root, focused.file));
    assert(text.trim().endsWith(focused.content.trim()));
  }
  // A creator can retain the Standard guide after moving to its new Pro project.
  // Shared delivery commands must still resolve in that project context.
  const pro = join(f.root, 'pro');
  await f.run('new', pro, '--type', 'pro', '--no-install');
  for (const command of commands.filter(command => command.reference === 'rendering' && command.section)) {
    const focused = await f.run('skill', '--output-format', 'json', '--reference', command.reference, '--section', command.section, '--project', pro);
    assert.equal(focused.projectType, 'pro');
    assert.equal(focused.content.split('\n')[0], `## ${command.section}`);
  }
  await assert.rejects(f.run('describe', 'project.settings', '--project', project), /mh describe "project settings"/);
  assert.deepEqual(await f.run('describe', 'studio', 'control', '--project', project),
    await f.run('describe', 'studio control', '--project', project));
  const completion = await f.run('describe', 'marker complete', '--project', project);
  assert.deepEqual(await f.run('describe', 'marker', 'complete', '--project', project), completion);
  assert.match(completion.cli, /marker complete/);
  assert.deepEqual(Object.keys(completion.cliRequestSchema.properties), ['operation', 'completions']);
  assert.deepEqual(completion.cliRequestSchema.required, ['completions']);
  assert.equal(completion.cliRequestSchema.properties.operation.const, 'complete');
  assert(completion.cliRequestSchema.properties.completions.items.required.includes('requestVersion'));
  assert.equal((await f.run('daemon', 'status')).running, false);
});

test('discovery starts with Standard and opens Pro only through a requested topic or command', { timeout: 60000 }, async t => {
  const f = await nativeFixture(t, 'discovery-entry');
  const project = join(f.root, 'project');
  await mkdir(project);
  const args = ['--project', project];
  const base = await f.run('describe', 'render', ...args);
  assert.equal(base.projectType, 'standard');
  assert.equal(base.requestSchema, undefined);
  assert.equal(base.cliRequestSchema.properties.format.type, 'string');
  assert.equal((await f.run('skill', '--output-format', 'json', ...args)).file, 'SKILL.md');
  const configPath = join(project, 'mh.json');
  for (const config of [
    { version: 3, projectType: 'standard', runtimeVersion: 1 },
    { version: 3, projectType: 'pro', runtimeVersion: 1 },
    { version: 2 },
  ]) {
    await writeFile(configPath, JSON.stringify(config));
    const kind = config.projectType ?? 'pro';
    const catalog = await f.run('capabilities', ...args);
    assert.equal(catalog.projectType, kind);
    assert(catalog.actions.some(action => action.id === 'render'));
    assert(!catalog.actions.some(action => action.id === 'edit' || action.id.startsWith('keyframe.')));
    const help = await execute(binary, ['--help', ...args], f.env);
    assert(!/^  (param|keyframe|instance)\s/m.test(help));
    // Standard has audio/config; only the Pro sound operations stay hidden.
    assert.match(help, /^  audio\s/m);
    const audioHelp = await execute(binary, ['audio', '--help', ...args], f.env);
    assert.match(audioHelp, /^  config\s/m);
    assert(!/^  (context|edit)\s/m.test(audioHelp));
    if (kind === 'standard') {
      const audioConfig = await f.run('describe', 'audio config', ...args);
      assert.equal(audioConfig.id, 'audio.config');
      assert.equal(audioConfig.requiresProjectType, undefined);
      for (const operation of ['audio context', 'audio edit']) {
        const proAudio = await f.run('describe', operation, ...args);
        assert.equal(proAudio.available, false);
        assert.equal(proAudio.requiresProjectType, 'pro');
        assert.match(proAudio.reason, /requires Pro/);
      }
    }
    assert.match(help, /mh skill --reference pro/);
    const skillHelp = await execute(binary, ['skill', '--help', ...args], f.env);
    assert(!skillHelp.includes('--symbol'));
    assert(!skillHelp.includes('time-remapping'));
    const proHelp = await execute(binary, ['param', '--help', ...args], f.env);
    assert.match(proHelp, /^  set\s/m);
    const guide = await f.run('skill', '--output-format', 'json', ...args);
    assert.equal(guide.projectType, kind);
    if (kind === 'pro') {
      assert.match(guide.content, /This is a Pro project/);
      assert(!guide.content.includes('prepareFrame'));
      assert(!guide.content.includes('defineComponent'));
      const sections = [...guide.content.matchAll(/mh skill --reference pro --section "([^"]+)"/g)].map(match => match[1]);
      assert.deepEqual(sections, ['Common edits', 'Authoring rules']);
      for (const section of sections) {
        const focused = await f.run('skill', '--output-format', 'json', '--reference', 'pro', '--section', section, ...args);
        assert.equal(focused.section, section);
        assert.equal(focused.content.split('\n')[0], `## ${section}`);
        assert.equal(focused.content.match(/^## /gm)?.length, 1);
      }
    } else {
      assert(guide.content.includes('prepareFrame'));
      assert(!guide.content.includes('defineComponent'));
    }
    const expanded = await f.run('skill', '--output-format', 'json', '--reference', 'pro', ...args);
    assert.equal(expanded.file, 'pro/guide.md');
    assert(expanded.content.includes('basicTransformParameters'));
    const edit = await f.run('describe', 'param set', ...args);
    assert.equal(edit.projectType, kind);
    assert(edit.cliRequestSchema.properties.value);
    assert.equal(edit.requestSchema, undefined);
    assert.equal(edit.available, false);
    if (kind === 'standard') assert.equal(edit.requiresProjectType, 'pro');
    assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')), config);
    const render = await f.run('describe', 'render', ...args);
    assert.deepEqual(render.cliRequestSchema, base.cliRequestSchema);
  }
  await rename(configPath, join(project, 'vmg.json'));
  assert.equal((await f.run('skill', '--output-format', 'json', ...args)).projectType, 'pro');
  assert.equal((await f.run('capabilities', ...args)).projectType, 'pro');
  await writeFile(configPath, '{broken');
  await assert.rejects(f.run('capabilities', ...args), /Cannot read/);
  const repairGuide = await f.run('skill', '--output-format', 'json', ...args);
  assert.match(repairGuide.diagnostic, /Cannot read/);
  assert(repairGuide.diagnostic.includes(configPath));
  assert(repairGuide.content.startsWith(repairGuide.diagnostic));
  assert.equal(repairGuide.file, 'SKILL.md');
  assert.equal(await readFile(configPath, 'utf8'), '{broken');
  assert.equal((await f.run('daemon', 'status')).running, false);
});

test('agent guidance recovers SDK lookup, JSX preview and flat export payloads', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'agent-guidance');
  const empty = join(f.root, 'empty');
  await mkdir(empty);
  await assert.rejects(f.run('skill', '--symbol', '*', '--project', empty), error => {
    assert(error.message.includes(empty));
    assert.match(error.message, /SDK symbols apply to Pro projects/);
    return true;
  });
  const unprepared = join(f.root, 'unprepared');
  await f.run('new', unprepared, '--type', 'pro', '--no-install');
  await assert.rejects(f.run('skill', '--symbol', 'evaluateEasing', '--project', unprepared), error => {
    assert(error.message.includes(unprepared));
    assert.match(error.message, /pnpm install --ignore-workspace --ignore-scripts/);
    return true;
  });

  const description = await f.run('describe', 'render');
  assert(description.cliExamples.some(example => example.includes('--json')));
  assert.equal(description.cliRequestSchema.additionalProperties, false);
  assert.deepEqual(description.cliRequestSchema.required, []);
  assert.equal(description.requestSchema, undefined);
  const planDescription = await f.run('describe', 'render plan');
  assert.equal(planDescription.cliRequestSchema.properties.format.default, 'mp4');
  assert.equal((await f.run('daemon', 'status')).running, false);

  const source = `import {defineComponent,defineComposition} from '@motionharness/sdk'; import {Draw} from './draw'; const Poster=defineComponent({id:'poster',parameters:{},component:Draw}); export default defineComposition({id:'guidance',component:Poster,width:160,height:90,fps:30,duration:1});`;
  const project = (await f.project('work', source, { 'src/draw.tsx': `export function Draw() {return <div style={{width:160,height:90,background:'red'}}/>;}` })).directory;
  const symbol = await f.run('skill', '--output-format', 'json', '--symbol', 'evaluateEasing', '--project', project);
  assert.match(symbol.signature, /evaluateEasing/);
  await assert.rejects(f.run('skill', '--symbol', '*', '--project', f.root), error => {
    assert(error.message.includes(f.root));
    assert.match(error.message, /--project/);
    return true;
  });
  const initial = await f.run('preview', '--time', '0.2', '--output', join(f.root, 'initial.png'), '--project', project);
  await rename(join(project, 'src/draw.tsx'), join(project, 'src/draw.ts'));
  await writeFile(join(project, 'src/draw.ts'), `export function Draw() {return <div style={{width:160,height:90,background:'blue'}}/>;}`);
  const failed = join(f.root, 'failed.png');
  await assert.rejects(f.run('preview', '--time', '0.2', '--output', failed, '--project', project), error => {
    assert.match(error.message, /Rename src[\\/]draw.ts to src[\\/]draw.tsx/);
    assert.match(error.message, /Complete diagnostics/);
    return true;
  });
  await assert.rejects(access(failed), { code: 'ENOENT' });
  await rename(join(project, 'src/draw.ts'), join(project, 'src/draw.tsx'));
  const repaired = await f.run('preview', '--time', '0.2', '--output', join(f.root, 'repaired.png'), '--project', project);
  assert.equal(repaired.currentSource, true);
  assert.notEqual(repaired.buildId, initial.buildId);
  const pixel = image => Array.from(image.data.subarray((20 * image.width + 20) * 4, (20 * image.width + 20) * 4 + 3));
  // Export capture may round RGB channels during browser color conversion.
  const blue = image => pixel(image).forEach((channel, index) => assert(Math.abs(channel - [0, 0, 255][index]) <= 2));
  assert.deepEqual(pixel(PNG.sync.read(await readFile(initial.output))), [255, 0, 0]);
  assert.deepEqual(pixel(PNG.sync.read(await readFile(repaired.output))), [0, 0, 255]);

  const run = (args, input) => new Promise((resolve, reject) => {
    const child = spawn(binary, [...args, '--project', project], { env: f.env, cwd: project, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', bytes => stdout += bytes);
    child.stderr.on('data', bytes => stderr += bytes);
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr)));
    child.stdin.end(input);
  });
  const options = { start: 0.2, width: 160, height: 90 };
  const payload = JSON.stringify(options), file = join(f.root, 'export.json');
  await writeFile(file, payload);
  for (const [name, transport, input] of [['json', ['--json', payload]], ['file', ['--file', file]], ['stdin', ['--stdin'], payload]]) {
    const output = join(f.root, `${name}.png`);
    const exported = await run(['render', output, ...transport], input);
    assert.equal(exported.saved, true);
    blue(PNG.sync.read(await readFile(output)));
  }
  const before = await readFile(join(project, 'document.json'));
  await assert.rejects(run(['render', join(f.root, 'wrapped.mp4'), '--json', JSON.stringify({ request: { format: 'mp4', fps: 30 } })]), /without a request wrapper/);
  await assert.rejects(run(['render', 'bad.mp4', '--json', '{"fpps":30}']), /fpps/);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', project)).export.locked, false);
  assert.deepEqual(await readFile(join(project, 'document.json')), before);
  const video = { format: 'mp4', duration: 0.1, fps: 30, quality: 'high' };
  const plan = await run(['render', 'plan', '--json', JSON.stringify(video)]);
  const exported = await run(['render', join(f.root, 'short.mp4'), '--json', JSON.stringify(video)]);
  assert.equal(plan.frameCount, 3);
  assert.equal(exported.progress.total, plan.frameCount);
  assert.equal(exported.saved, true);
  assert((await readFile(exported.output)).includes(Buffer.from('ftyp')));
});

test('the linked shared Canvas example honors opacity keys, layer visibility, local time and skew', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'shared-canvas-guide');
  const guide = await execute(binary, ['skill', '--reference', 'conversion', '--output-format', 'text'], f.env);
  const sourcePath = guide.match(/^Source: (.+)$/m)?.[1];
  const example = guide.match(/\[selected title\]\(([^)]+)\)/)?.[1];
  assert(sourcePath && example);
  const source = await readFile(join(dirname(sourcePath), example), 'utf8');
  const project = await f.project('shared-canvas', source);
  const run = (...args) => f.run(...args, '--project', project.directory);
  const request = async (path, body) => {
    const response = await fetch(project.url + project.api + '/' + path, body ? {
      method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
    } : {});
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const initial = await request('state');
  const title = initial.document.instances[initial.document.rootInstanceId].values.title.$instance;
  const mutate = async (path, body) => {
    const state = await request('state');
    return request(path, {...body, instanceId: title, expectedRevision: state.document.revision, expectedBuildId: state.buildId});
  };
  const render = async (name, time) => {
    const output = join(f.root, name + '.png');
    await run('render', output, '--json', JSON.stringify({format: 'png', start: time}));
    const image = PNG.sync.read(await readFile(output));
    // The moving background sits above y=120 and the SVG icon sits at x=404..436,
    // so crop to the title area (x=40..400, y=120..220) to compare only title pixels.
    const titleRegion = new PNG({width: 360, height: 100});
    PNG.bitblt(image, titleRegion, 40, 120, 360, 100, 0, 0);
    return titleRegion.data;
  };
  const visible = await render('visible', 0.125);
  const { keys } = await run('keyframe', 'list', '--instance', title, '--parameter', 'opacity');
  assert.deepEqual(keys.map(({localTime, value}) => [localTime, value]), [[0, 0], [0.4, 1]]);
  const setEndOpacity = value => run('keyframe', 'set', title, 'opacity', '--time', '0.4', '--value', String(value));
  await setEndOpacity(0);
  const zeroOpacity = await render('zero-opacity-key', 0.125);
  await setEndOpacity(1);
  await mutate('visibility', {visible: false});
  const hidden = await render('hidden', 0.125);
  assert(!hidden.equals(visible), 'hiding the declared layer removes its Canvas drawing');
  assert(zeroOpacity.equals(hidden), 'editing a saved key changes the Canvas fade between its keys');
  await mutate('visibility', {visible: true});
  assert((await render('shown', 0.125)).equals(visible), 'showing the layer restores the same picture');
  await run('instance', 'timing', title, '--time', '0.5', '--edge', 'start', '--timeSpace', 'project');
  assert((await render('before-start', 0.125)).equals(hidden), 'the object is absent before its new start');
  const shifted = await render('local-time', 0.625);
  assert(shifted.equals(visible), 'moving the start preserves the drawing at the same instance-local time');
  await mutate('edit', {parameter: 'skew', value: 30, time: 0.625});
  assert(!(await render('skewed', 0.625)).equals(shifted), 'the declared skew control changes actual pixels');
  await mutate('edit', {parameter: 'skew', value: 0, time: 0.625});
  assert((await render('reset-skew', 0.625)).equals(shifted), 'resetting skew restores the original transform');
});
