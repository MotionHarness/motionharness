import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile,chmod,stat,readdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {publishNativeFiles,finishNativeInstall} from '../dist/native-transaction.js';
import {fixture} from './helpers.mjs';

async function setup(t) {
  const f=await fixture(t),root=join(f.root,'native-transaction');await mkdir(root);
  const helper=join(root,'helper'),obsolete=join(root,'obsolete'),added=join(root,'new-menu');
  await writeFile(helper,'old helper');await chmod(helper,0o755);await writeFile(obsolete,'old menu');
  const oldToken=randomUUID();await writeFile(join(root,'installation.json'),JSON.stringify({manifestSha256:'same-version',nativeTransactionToken:oldToken}));
  return {root,helper,obsolete,added,changes:[{path:helper,bytes:'new helper',mode:0o755},{path:added,bytes:'new menu',mode:0o600},{path:obsolete,bytes:null}]};
}
async function noScratch(root) {assert(!(await readdir(root)).some(p=>p.startsWith('.hotion-install-')||p==='native-install.pending.json'));}

test('staged publication denied before commit keeps all old native files', {skip:process.platform==='win32'||process.getuid?.()===0},async t=>{
  const f=await setup(t),protectedDir=join(f.root,'protected');await mkdir(protectedDir);const config=join(protectedDir,'config');await writeFile(config,'old config');await chmod(protectedDir,0o555);
  try {await assert.rejects(publishNativeFiles(f.root,[...f.changes,{path:config,bytes:'new config'}]),{code:'EACCES'});}
  finally {await chmod(protectedDir,0o755);}
  assert.equal(await readFile(f.helper,'utf8'),'old helper');assert.equal(await readFile(f.obsolete,'utf8'),'old menu');assert.equal(await readFile(config,'utf8'),'old config');await assert.rejects(access(f.added),{code:'ENOENT'});await noScratch(f.root);await noScratch(protectedDir);
});
test('repair restores published files if component activation never happened, including same-version repair',async t=>{
  const f=await setup(t),token=randomUUID();await publishNativeFiles(f.root,f.changes,token);
  assert.equal(await readFile(f.helper,'utf8'),'new helper');await assert.rejects(access(f.obsolete),{code:'ENOENT'});
  assert.deepEqual(await finishNativeInstall(f.root),{recovered:true,committed:false});
  assert.equal(await readFile(f.helper,'utf8'),'old helper');assert.equal((await stat(f.helper)).mode&0o777,0o755);assert.equal(await readFile(f.obsolete,'utf8'),'old menu');await assert.rejects(access(f.added),{code:'ENOENT'});await noScratch(f.root);
});
test('confirmed activation retains new native files and repeated cleanup is safe',async t=>{
  const f=await setup(t),token=randomUUID();await publishNativeFiles(f.root,f.changes,token);
  await writeFile(join(f.root,'installation.json'),JSON.stringify({manifestSha256:'same-version',nativeTransactionToken:token}));
  assert.deepEqual(await finishNativeInstall(f.root),{recovered:true,committed:true});assert.deepEqual(await finishNativeInstall(f.root),{recovered:false});
  assert.equal(await readFile(f.helper,'utf8'),'new helper');assert.equal(await readFile(f.added,'utf8'),'new menu');await assert.rejects(access(f.obsolete),{code:'ENOENT'});await noScratch(f.root);
});
test('interrupted installation recovery preserves external edits and retains the original backup',async t=>{
  const f=await setup(t);await publishNativeFiles(f.root,f.changes,randomUUID());await writeFile(f.helper,'user edit');
  await assert.rejects(finishNativeInstall(f.root),{code:'INSTALL_RECOVERY_REQUIRED'});assert.equal(await readFile(f.helper,'utf8'),'user edit');
  const journal=JSON.parse(await readFile(join(f.root,'native-install.pending.json'),'utf8'));const change=journal.changes.find(c=>c.path===f.helper);assert.equal(await readFile(change.backup,'utf8'),'old helper');
  assert.equal(await readFile(f.obsolete,'utf8'),'old menu');await assert.rejects(access(f.added),{code:'ENOENT'});
  await writeFile(f.helper,'new helper');await finishNativeInstall(f.root);assert.equal(await readFile(f.helper,'utf8'),'old helper');await noScratch(f.root);
});

test('validated state cannot be replaced by a later user edit during preparation',async t=>{
  const f=await setup(t);await writeFile(f.helper,'user edit before staging');
  await assert.rejects(publishNativeFiles(f.root,[{path:f.helper,bytes:'new helper',mode:0o755,expectedBefore:{sha256:'not-the-current-user-edit',mode:0o755}}]),{code:'INSTALL_CONFLICT'});
  assert.equal(await readFile(f.helper,'utf8'),'user edit before staging');await noScratch(f.root);
});

test('an interrupted journal preparation never masquerades as a published transaction',async t=>{
  const f=await setup(t),unfinished=join(f.root,`.native-install-${randomUUID()}.writing`);await writeFile(unfinished,'{"version":1,"changes":[');
  assert.deepEqual(await finishNativeInstall(f.root),{recovered:false});assert.equal(await readFile(f.helper,'utf8'),'old helper');
  await publishNativeFiles(f.root,f.changes);assert.equal(await readFile(f.helper,'utf8'),'new helper');
  assert.equal(await readFile(unfinished,'utf8'),'{"version":1,"changes":[');await assert.rejects(access(join(f.root,'native-install.pending.json')),{code:'ENOENT'});
});
