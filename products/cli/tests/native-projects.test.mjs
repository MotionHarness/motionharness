import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeFixture } from './native-harness.mjs';

test('Studio project launch uses the shared daemon and external documents require explicit reload', {timeout:180000},async t=>{
  const f=await nativeFixture(t,'projects');const a=await f.project('A');
  const launch=async request=>{const response=await fetch(a.url+a.api+'/project/launch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;};
  const b=await launch({operation:'create',projectType:'pro',directory:join(f.root,'B')});assert.equal(b.pid,a.pid);assert.equal(new URL(b.url).origin,new URL(a.url).origin);
  assert.equal((await launch({operation:'open',directory:b.directory})).sessionId,b.sessionId);
  const packagePath=join(f.root,'project.vmg');await f.run("pack", packagePath, "--project", b.directory);
  const c=await launch({operation:'import',packagePath,directory:join(f.root,'C')});assert.equal(c.pid,a.pid);
  await f.run("close", a.directory);assert.equal((await fetch(b.url+'/')).status,200);assert.equal((await fetch(c.url+'/')).status,200);
  const before=await f.run("inspect", "--view", "full", "--project", b.directory),path=join(b.directory,'document.json');
  const changed=JSON.parse(await readFile(path,'utf8'));changed.title='External data';await writeFile(path,JSON.stringify(changed));
  await assert.rejects(f.run("project", "rename", 'Must not overwrite', "--project", b.directory),/outside this session/);
  const conflict=await f.run("inspect", "--view", "full", "--project", b.directory);assert(conflict.documentConflict.actualHash);
  await f.run("project", "reload", "--project", b.directory);const reloaded=await f.run("inspect", "--view", "full", "--project", b.directory);assert.equal(reloaded.document.title,'External data');assert.equal(reloaded.document.revision,before.document.revision+1);assert.equal(reloaded.documentConflict,undefined);
});
