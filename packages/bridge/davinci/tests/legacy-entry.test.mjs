import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fixture, adoptFixture, scope } from './helpers.mjs';
import { Bridge } from '../dist/core/bridge.js';
import { execute } from '../dist/runner.js';
import { digest } from '../dist/core/hash.js';
import { resolveLegacyEntry, legacyEntryRegistration } from '../dist/legacy-entry.js';
const envelope=(f,input,workspace)=>({operation:'migrate',workspace,input,configRoot:join(f.root,'config'),componentRoot:join(f.root,'component'),cliPath:'/fixture/mh',workerMode:'manual'});
async function setup(t){
  const f=await fixture(t),{artifact}=await adoptFixture(f);
  await f.bridge.store.mutate(c=>{Object.assign(c.bindings[f.binding.id],{artifactId:artifact.id,state:'manual-pinned'});});
  const destination=join(f.root,'migrated'),migration=envelope(f,{legacyWorkspace:f.bridge.store.root,apply:true},destination);
  const migrated=await execute(migration),bridge=new Bridge(destination,f.mh,f.host,f.media);
  const selected={scope,timelineId:'legacy-timeline',selectedCount:1,fingerprint:'legacy-selection',item:{id:'legacy-item',name:'Old title',mediaPoolItemId:f.binding.resolve.mediaPoolItemId,
    bridgeMetadata:JSON.stringify({schemaVersion:1,bindingId:f.binding.id,sourceId:f.source.id,artifactId:artifact.id})}};
  let reads=0;f.host.selection=async()=>{reads++;return structuredClone(selected);};
  f.host.media=f.host.timeline=async()=>{throw new Error('Legacy entry must not perform a full scan');};
  f.mh.inspect=f.mh.projectPath=f.mh.openStudio=async()=>{throw new Error('Resolution must not open the source');};
  const request={action:'edit',workspaceKey:digest(f.bridge.store.root),sourceId:f.source.id,bindingId:f.binding.id};
  return {...f,artifact,destination,migration,migrated,copy:bridge,selected,request,reads:()=>reads};
}
test('legacy workspace identity hashes the JSON string and preserves a proven lexical alias',async t=>{
  const f=await fixture(t),alias=join(f.root,'workspace-alias');await symlink(f.bridge.store.root,alias,'dir');
  const result=await execute(envelope(f,{legacyWorkspace:alias,apply:true},join(f.root,'copy')));
  const oldKey=path=>'sha256:'+createHash('sha256').update(JSON.stringify(path)).digest('hex');
  assert.deepEqual(new Set(result.legacyEntry.workspaceKeys),new Set([oldKey(alias),oldKey(f.bridge.store.root)]));
  assert.equal(result.legacyEntry.legacyRoot,f.bridge.store.root);assert.notEqual(oldKey(alias),'sha256:'+createHash('sha256').update(alias).digest('hex'));
  assert.deepEqual(legacyEntryRegistration(f.bridge.store.root,alias),result.legacyEntry);
});
test('legacy entry resolves one native target without opening source or changing catalogs',async t=>{
  const f=await setup(t),before=await readFile(f.copy.store.path('catalog.json')),original=await readFile(f.bridge.store.path('catalog.json'));
  const resolved=await resolveLegacyEntry(f.copy,f.request);assert.equal(resolved.action,'edit');assert.equal(resolved.request.bindingId,f.binding.id);
  assert.deepEqual(resolved.request.selection,{scope,timelineId:'legacy-timeline',itemId:'legacy-item',mediaPoolItemId:f.binding.resolve.mediaPoolItemId,bindingId:f.binding.id,sourceId:f.source.id,artifactId:f.artifact.id});
  await rm(f.project,{recursive:true});const more=await resolveLegacyEntry(f.copy,{...f.request,action:'more'});
  assert.equal(more.action,'manage');assert.deepEqual(Object.keys(more.request),['selection']);
  assert.deepEqual(await readFile(f.copy.store.path('catalog.json')),before);assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')),original);assert.equal(f.reads(),2);
});
test('unknown workspace and copied native identity never redirect an old button',async t=>{
  const f=await setup(t);await assert.rejects(resolveLegacyEntry(f.copy,{...f.request,workspaceKey:'sha256:'+'0'.repeat(64)}),{code:'LEGACY_ENTRY_UNREGISTERED'});
  await assert.rejects(resolveLegacyEntry(f.copy,{...f.request,sourceId:'another-source'}),{code:'VERSION_CONFLICT'});assert.equal(f.reads(),0);
  const original=structuredClone(f.selected);
  for(const change of [value=>{value.scope={...scope,projectId:'another-project'};},value=>{value.item.mediaPoolItemId='copied-media';},value=>{value.selectedCount=2;},value=>{value.item.bridgeMetadata=JSON.stringify({schemaVersion:1,bindingId:f.binding.id,sourceId:f.source.id,artifactId:'stale-artifact'});}]){
    Object.assign(f.selected,structuredClone(original));change(f.selected);await assert.rejects(resolveLegacyEntry(f.copy,f.request),{code:'SELECTION_UNAVAILABLE'});
  }
});
test('legacy resolution checks backup integrity and concurrent native-read changes',async t=>{
  const f=await setup(t);f.host.selection=async()=>{await f.copy.store.mutate(c=>{c.sources[f.source.id].name='concurrent edit';});return structuredClone(f.selected);};
  await assert.rejects(resolveLegacyEntry(f.copy,f.request),{code:'VERSION_CONFLICT'});f.host.selection=async()=>{throw new Error('Damaged backup must fail before host access');};
  const backup=JSON.parse(await readFile(f.migrated.backup,'utf8'));backup.revision++;await writeFile(f.migrated.backup,JSON.stringify(backup));
  await assert.rejects(resolveLegacyEntry(f.copy,f.request),{code:'MIGRATION_BACKUP_CONFLICT'});
});
test('older migration receipts are changed only by explicit registration',async t=>{
  const f=await setup(t),key=Object.keys((await f.copy.store.read()).idempotency).find(value=>value.startsWith('legacy-migration:'));
  await f.copy.store.mutate(c=>{delete c.idempotency[key].result.legacyEntry;});const before=await readFile(f.copy.store.path('catalog.json'));
  assert.equal((await execute(f.migration)).reused,true);assert.deepEqual(await readFile(f.copy.store.path('catalog.json')),before);
  await assert.rejects(resolveLegacyEntry(f.copy,f.request),{code:'LEGACY_ENTRY_UNREGISTERED'});
  const original=await f.copy.store.read(),registered=await execute({...f.migration,input:{...f.migration.input,registerLegacyEntry:true}});
  assert.equal(registered.reused,true);assert(registered.legacyEntry.workspaceKeys.includes(f.request.workspaceKey));const after=await f.copy.store.read();
  for(const field of ['sources','bindings','artifacts','jobs'])assert.deepEqual(after[field],original[field]);
  const stable=await readFile(f.copy.store.path('catalog.json'));await execute({...f.migration,input:{...f.migration.input,registerLegacyEntry:true}});assert.deepEqual(await readFile(f.copy.store.path('catalog.json')),stable);assert.equal((await resolveLegacyEntry(f.copy,f.request)).resolved,true);
});
test('legacy click pins the exact instance before asynchronous routing',async t=>{
  const f=await setup(t),clicked={projectId:scope.projectId,timelineId:'legacy-timeline',itemId:'legacy-item'};
  assert.equal((await resolveLegacyEntry(f.copy,{...f.request,clicked})).resolved,true);
  const before=await readFile(f.copy.store.path('catalog.json'));
  for(const key of ['projectId','timelineId','itemId'])await assert.rejects(resolveLegacyEntry(f.copy,{...f.request,clicked:{...clicked,[key]:'another'}}),{code:'VERSION_CONFLICT'});
  assert.deepEqual(await readFile(f.copy.store.path('catalog.json')),before);
});
