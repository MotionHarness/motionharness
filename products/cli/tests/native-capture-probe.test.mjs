import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeFixture} from './native-harness.mjs';

test('capture probe is opt-in per session and does not silently reconfigure existing sessions', {timeout:60000},async t=>{
  const f=await nativeFixture(t,'capture-probe');
  const project=await f.project('project');
  const before=await readFile(join(project.directory,'document.json'));
  assert.equal((await fetch(project.url+'/probe')).status,404);
  await assert.rejects(f.run("open", project.directory, '--capture-probe'),/Close this session/);
  assert.deepEqual(await readFile(join(project.directory,'document.json')),before);
  await f.run("close", project.directory);
  const enabled=await f.run("open", project.directory, '--capture-probe');
  const response=await fetch(enabled.url+'/probe');assert.equal(response.status,200);
  const html=await response.text();assert.match(html,/\/capture\.js/);assert(html.includes(new URL(enabled.sessionUrl).pathname+'/api'));
  const reused=await f.run("open", project.directory);assert.equal(reused.sessionId,enabled.sessionId);
  assert.equal((await fetch(enabled.url+'/probe')).status,200);
  assert.deepEqual(await readFile(join(project.directory,'document.json')),before);
});
