import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeFixture } from './native-harness.mjs';

const source = `import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Scene=defineComponent({id:'scene',parameters:{text:field.text({label:'Text',default:'Hello'})},component:({text})=><div>{text}</div>});
export default defineComposition({id:'memory',component:Scene,width:64,height:48,fps:10,duration:1});`;

async function edit(f, directory, operation, input) {
  const opened = await f.run('open', directory);
  const state = await f.run('inspect', '--view', 'full', '--project', directory);
  const response = await fetch(opened.url + opened.api + '/' + operation, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, origin: 'studio', expectedRevision: state.document.revision, expectedBuildId: state.buildId }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

test('closed histories stay project-scoped and invalidate after data or contract changes', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'session-memory');
  f.env.MH_SOFTWARE_UPDATE_DIR = join(f.root, 'software-updates');
  const first = await f.project('first', source), second = await f.project('second', source);
  await edit(f, first.directory, 'rename', { title: 'Saved first' });
  await edit(f, second.directory, 'rename', { title: 'Saved second' });
  await f.run('close', first.directory);
  await f.run('close', second.directory);
  assert.equal((await f.run('daemon', 'status')).historyCache.projects, 2);

  const file = join(first.directory, 'document.json');
  const document = JSON.parse(await readFile(file, 'utf8'));
  document.title = 'External first'; document.revision++;
  await writeFile(file, JSON.stringify(document));
  await f.run('open', first.directory);
  const changed = await f.run('inspect', '--view', 'full', '--project', first.directory);
  assert.equal(changed.document.title, 'External first');
  assert.deepEqual(changed.undoHistory, { undo: 0, redo: 0 });
  assert.equal((await f.run('daemon', 'status')).historyCache.projects, 1);

  await f.run('open', second.directory);
  assert.deepEqual((await f.run('inspect', '--view', 'full', '--project', second.directory)).undoHistory, { undo: 1, redo: 0 });
  await f.run('history', 'undo', '--project', second.directory);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', second.directory)).document.title, undefined);
  await f.run('history', 'redo', '--project', second.directory);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', second.directory)).document.title, 'Saved second');
  await f.run('close', second.directory);
  await writeFile(join(second.directory, 'src/project.tsx'), source.replace("label:'Text'", "label:'Changed label'"));
  await f.run('open', second.directory);
  const contractChanged = await f.run('inspect', '--view', 'full', '--project', second.directory);
  assert.equal(contractChanged.document.instances[contractChanged.document.rootInstanceId].values.text, 'Hello');
  assert.deepEqual(contractChanged.undoHistory, { undo: 0, redo: 0 });
});

test('undo and redo retain deleted originals through session recreation and Checkpoint collection', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'session-memory-assets');
  f.env.MH_SOFTWARE_UPDATE_DIR = join(f.root, 'software-updates');
  const project = await f.project('project', source);
  const original = join(f.root, 'blue.svg');
  const bytes = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="blue"/></svg>';
  await writeFile(original, bytes);
  const imported = await f.run('asset', 'import', original, '--project', project.directory);
  const hash = imported.reference.$asset;
  await edit(f, project.directory, 'library', { operation: 'remove', assetId: hash });
  await f.run('close', project.directory);
  await f.run('open', project.directory);
  assert.deepEqual((await f.run('inspect', '--view', 'full', '--project', project.directory)).undoHistory, { undo: 1, redo: 0 });
  await f.run('checkpoint', 'gc', '--project', project.directory);
  await access(join(project.directory, '.mh/objects', hash));
  await f.run('history', 'undo', '--project', project.directory);
  const restored = await f.run('inspect', '--view', 'full', '--project', project.directory);
  assert.equal(restored.document.assetLibrary[hash].reference.$asset, hash);
  assert.equal((await f.run('asset', 'info', hash, '--project', project.directory)).width, 32);
  await f.run('close', project.directory);
  await f.run('open', project.directory);
  assert.deepEqual((await f.run('inspect', '--view', 'full', '--project', project.directory)).undoHistory, { undo: 0, redo: 1 });
  await f.run('history', 'redo', '--project', project.directory);
  assert.equal((await f.run('inspect', '--view', 'full', '--project', project.directory)).document.assetLibrary?.[hash], undefined);
});
