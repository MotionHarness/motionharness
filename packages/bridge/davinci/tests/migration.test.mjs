import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, rm, rename, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { execute } from '../dist/runner.js';
import { Store } from '../dist/core/store.js';
import { fixture, spec, adoptFixture } from './helpers.mjs';
const request=(f,apply=false,target=join(f.root,'new-workspace'))=>({operation:'migrate',workspace:target,input:{legacyWorkspace:f.bridge.store.root,apply},configRoot:join(f.root,'config'),componentRoot:join(f.root,'component'),cliPath:'/fixture/mh',workerMode:'manual'});
const absent=path=>assert.rejects(access(path),{code:'ENOENT'});
const bytes=store=>readFile(store.path('catalog.json'));

test('migration refuses a genuinely locked legacy workspace with queued work without deleting history',async t=>{
  const f=await fixture(t); await adoptFixture(f);
  const job=await f.bridge.submit('send',{projectPath:f.project,outputSpec:spec,idempotencyKey:'legacy-active'});
  const before=await bytes(f.bridge.store), target=join(f.root,'new-workspace');
  await f.bridge.store.withLock('operations',async()=>{
    const preview=await execute(request(f));
    assert.equal(preview.canApply,false);
    assert.ok(preview.blockers.some(b=>b.code==='TASK_BUSY'&&b.taskIds?.includes(job.taskId)));
    assert.ok(preview.blockers.some(b=>b.locks?.includes('operations')));
    await assert.rejects(execute(request(f,true)),{code:'TASK_BUSY'}); await absent(target);
  });
  assert.deepEqual(await bytes(f.bridge.store),before);
  assert.equal((await f.bridge.store.read()).jobs[job.taskId].phase,'queued');
});
test('unknown legacy outcomes must be reconciled in the old version before migration',async t=>{
  const f=await fixture(t),job=await f.bridge.submit('send',{projectPath:f.project,outputSpec:spec,idempotencyKey:'legacy-unknown'});
  await f.bridge.store.mutate(c=>{c.jobs[job.taskId].phase='outcome-unknown';});
  const before=await bytes(f.bridge.store),preview=await execute(request(f));
  assert.equal(preview.canApply,false);assert.ok(preview.blockers.some(b=>b.code==='APPLY_OUTCOME_UNKNOWN'&&b.taskIds?.includes(job.taskId)));
  await assert.rejects(execute(request(f,true)),{code:'APPLY_OUTCOME_UNKNOWN'});
  assert.deepEqual(await bytes(f.bridge.store),before);await absent(join(f.root,'new-workspace'));
});
test('legacy operations and catalog locks block apply even when recorded jobs are terminal',async t=>{
  const f=await fixture(t);await adoptFixture(f);const before=await bytes(f.bridge.store);
  for(const name of ['operations','catalog'])await f.bridge.store.withLock(name,async()=>{
    const preview=await execute(request(f));assert.equal(preview.canApply,false);assert.ok(preview.blockers.some(b=>b.locks?.includes(name)));
    await assert.rejects(execute(request(f,true)),{code:'TASK_BUSY'});await absent(join(f.root,'new-workspace'));
  });
  assert.deepEqual(await bytes(f.bridge.store),before);
});
test('preview and path rejection do not initialize either workspace',async t=>{
  const f=await fixture(t),before=await bytes(f.bridge.store);
  await rm(f.bridge.store.path('logs'),{recursive:true,force:true});
  const preview=await execute(request(f));assert.equal(preview.applied,false);assert.equal(preview.canApply,true);
  await absent(f.bridge.store.path('logs'));await absent(join(f.root,'new-workspace'));
  const nested=f.bridge.store.path('nested-target'),alias=join(f.root,'alias');await symlink(f.bridge.store.root,alias,'dir');
  for(const target of [f.bridge.store.root,nested,f.root,alias,'/'])await assert.rejects(execute(request(f,true,target)),{code:'INVALID_REQUEST'});
  await absent(nested);await absent(join(f.root,'catalog.json'));await absent(join(f.root,'logs'));
  await absent(f.bridge.store.path('logs'));assert.deepEqual(await bytes(f.bridge.store),before);
});
for(const side of ['legacy','target'])test(`migration detects ${side} edits after artifact copy and preserves the newer catalog`,async t=>{
  const f=await fixture(t),adopted=await adoptFixture(f),destination=join(f.root,'new-workspace'),target=new Store(destination);
  const original=lockfile.lock;let injected=false,newer;
  t.mock.method(lockfile,'lock',async function(file,options){
    if(!injected&&file===f.bridge.store.path('locks/operations')){
      injected=true;await access(target.artifactPath(adopted.artifact.relativePath));
      if(side==='legacy'){await f.bridge.store.mutate(c=>{c.sources[f.source.id].name='newer legacy name';});newer=await bytes(f.bridge.store);}
      else{await target.mutate(c=>{c.sources['concurrent-source']={...f.source,id:'concurrent-source',name:'concurrent target source'};c.idempotency['concurrent-bind']={hash:'concurrent-hash',result:{sourceId:'concurrent-source'}};});newer=await bytes(target);}
    }
    return original.call(lockfile,file,options);
  });
  await assert.rejects(execute(request(f,true)),{code:'VERSION_CONFLICT'});assert.equal(injected,true);
  if(side==='legacy'){assert.deepEqual(await bytes(f.bridge.store),newer);assert.deepEqual((await target.read()).bindings,{});assert.deepEqual((await target.read()).sources,{});}
  else{assert.deepEqual(await bytes(target),newer);assert.equal((await target.read()).sources[f.source.id],undefined);}
});
test('partial target associations and receipts cannot be overwritten by migration',async t=>{
  for(const field of ['bindings','idempotency','receipts']){
    const f=await fixture(t),target=new Store(join(f.root,'new-workspace'));
    await target.mutate(c=>{(c[field]??={})['existing']={hash:'existing',result:{preserved:true}};});const before=await bytes(target);
    await assert.rejects(execute(request(f,true)),{code:'TARGET_OCCUPIED'});assert.deepEqual(await bytes(target),before);
  }
});
test('exact migration replay preserves newer target edits and relocates its backup after a workspace move',async t=>{
  const f=await fixture(t);await adoptFixture(f);
  const oldBytes=await bytes(f.bridge.store),destination=join(f.root,'new-workspace');
  const result=await execute(request(f,true));assert.equal(result.applied,true);assert.deepEqual(await readFile(result.backup),oldBytes);
  const target=new Store(destination);await target.mutate(c=>{c.sources[f.source.id].name='edited after migration';});
  const before=await bytes(target),replay=await execute(request(f,true));assert.equal(replay.reused,true);assert.equal(replay.backup,result.backup);assert.deepEqual(await bytes(target),before);
  const moved=join(f.root,'moved-workspace');await rename(destination,moved);
  const movedReplay=await execute(request(f,true,moved));assert.equal(movedReplay.reused,true);assert.ok(movedReplay.backup.startsWith(moved+'/'));
  assert.deepEqual(await readFile(movedReplay.backup),oldBytes);assert.deepEqual(await bytes(new Store(moved)),before);
  await f.bridge.store.mutate(c=>{c.sources[f.source.id].name='new old-source revision';});
  await assert.rejects(execute(request(f,true,moved)),{code:'TARGET_OCCUPIED'});assert.deepEqual(await bytes(new Store(moved)),before);
});
test('apply rejects a changed preview fingerprint before target initialization',async t=>{
  const f=await fixture(t),preview=await execute(request(f));await f.bridge.store.mutate(c=>{c.sources[f.source.id].name='changed after preview';});
  const input=request(f,true);input.input.expectedLegacyFingerprint=preview.legacyFingerprint;
  await assert.rejects(execute(input),{code:'VERSION_CONFLICT'});await absent(join(f.root,'new-workspace'));
});
