import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import { createCompositionPackage, inspectCompositionPackage } from '@motionharness/project-format';
import { nativeFixture } from './native-harness.mjs';

test('native packages interoperate with the existing format and reject unsafe payloads before extraction', {timeout:180000},async t=>{
  const f=await nativeFixture(t,'package');const project=await f.project('project');
  await f.run("project", "rename", 'Packaged native project', "--project", project.directory);await f.run("checkpoint", 'create', 'Not part of package', "--project", project.directory);
  const localCopy=join(project.directory,'.tmp','copy.vmg');await f.run('pack',localCopy,'--project',project.directory);
  const output=join(f.root,'native.vmg');await f.run("pack", output, "--project", project.directory);
  const packed=await inspectCompositionPackage(await readFile(output));assert.equal(packed.manifest.format,'mh-project');assert.equal(packed.manifest.version,2);assert.equal(packed.manifest.projectType,'pro');assert.equal(packed.manifest.workState,'unverified');
  assert(packed.manifest.files.every(file=>!file.path.split('/').some(part=>['.mh','.git','node_modules'].includes(part))));
  const opened=join(f.root,'opened');const unpacked=await f.run("unpack", output, opened);
  assert.equal(unpacked.delivery.config,'mh.json');assert.equal(unpacked.delivery.entry,'src/project.tsx');
  assert.match(unpacked.delivery.renderPurpose,/no open command/);
  const session=await f.run("open", opened);
  assert.equal(session.pid,project.pid);const state=await f.run("inspect", "--view", "full", "--project", opened);assert.equal(state.document.title,'Packaged native project');assert.equal(state.history.entries.length,0);
  const files=[...packed.files].filter(([path])=>path!=='manifest.json').map(([path,bytes])=>({path,bytes}));
  const legacy=await createCompositionPackage(files,'unverified');const legacyFile=join(f.root,'legacy.vmg');await writeFile(legacyFile,legacy.bytes);
  const legacyOpened=join(f.root,'legacy-opened');await f.run("unpack", legacyFile, legacyOpened);assert.deepEqual(JSON.parse(await readFile(join(legacyOpened,'document.json'),'utf8')),state.document);
  // Pre-rename export: config stored as work/vmg.json with the legacy format marker.
  const renamed=files.map(({path,bytes})=>path==='work/mh.json'?{path:'work/vmg.json',bytes:new TextEncoder().encode(JSON.stringify({version:2,entry:JSON.parse(new TextDecoder().decode(bytes)).entry}))}:{path,bytes});
  const encoder=new TextEncoder();
  const renamedManifest={format:'vmg-react-project',version:1,workState:'unverified',files:renamed.map(({path,bytes})=>({path,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}))};
  const preRename=zipSync(Object.fromEntries([...renamed.map(({path,bytes})=>[path,bytes]),['manifest.json',encoder.encode(JSON.stringify(renamedManifest))]]),{level:0});
  const preRenameFile=join(f.root,'pre-rename.vmg');await writeFile(preRenameFile,preRename);
  const preRenameOpened=join(f.root,'pre-rename-opened');const preRenameReceipt=await f.run("unpack", preRenameFile, preRenameOpened);
  assert.equal(preRenameReceipt.delivery.config,'vmg.json');assert.equal(preRenameReceipt.delivery.entry,'src/project.tsx');
  assert.equal(preRenameReceipt.delivery.createdWithMh,undefined);
  assert.deepEqual(JSON.parse(await readFile(join(preRenameOpened,'document.json'),'utf8')),state.document);assert(JSON.parse(await readFile(join(preRenameOpened,'vmg.json'),'utf8')).version===2);
  await f.run("open", preRenameOpened);const preRenameState=await f.run("inspect", "--view", "full", "--project", preRenameOpened);assert.equal(preRenameState.document.title,'Packaged native project');
  const downloaded=await fetch(project.url+project.api+'/project/download');assert.equal(downloaded.status,200);await inspectCompositionPackage(new Uint8Array(await downloaded.arrayBuffer()));
  await assert.rejects(f.run("pack", output, "--project", project.directory),/exists/i);await assert.rejects(f.run("pack", join(project.directory,'inside.vmg'), "--project", project.directory),/outside/);
  await f.run("close", project.directory);await f.run("pack", join(f.root,'offline.vmg'), "--project", project.directory);
  function unsafePackage(path){
    const payload=Object.fromEntries([...packed.files].map(([path,bytes])=>[path,new Uint8Array(bytes)]));const bytes=new TextEncoder().encode('unsafe');payload[path]=bytes;
    const manifest=JSON.parse(new TextDecoder().decode(payload['manifest.json']));manifest.files.push({path,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});payload['manifest.json']=new TextEncoder().encode(JSON.stringify(manifest));return zipSync(payload,{level:0});
  }
  for(const [index,path]of ['work/../escaped.txt','work/.ＧＩＴ/config','work/SRC/new.txt','work/con.txt'].entries()){
    const file=join(f.root,`unsafe-${index}.vmg`),destination=join(f.root,`unsafe-${index}`);await writeFile(file,unsafePackage(path));
    await assert.rejects(f.run("unpack", file, destination));await assert.rejects(access(destination));
  }
  const corruptFiles=Object.fromEntries([...packed.files].map(([path,bytes])=>[path,new Uint8Array(bytes)]));
  assert(corruptFiles['work/mh.json'].length>0);
  corruptFiles['work/mh.json'][0]^=1;
  await writeFile(join(f.root,'corrupt.vmg'),zipSync(corruptFiles,{level:0}));
  await assert.rejects(f.run("unpack", join(f.root,'corrupt.vmg'), join(f.root,'corrupt')));await assert.rejects(access(join(f.root,'corrupt')));
});
