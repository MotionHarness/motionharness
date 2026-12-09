import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chmod,readFile,writeFile,mkdir,stat,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {processSnapshot as processes,descendants,sameProcess} from './process-snapshot.mjs';
import {nativeFixture,execute} from './native-harness.mjs';
const binary=fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));
const sdk=fileURLToPath(new URL('../../sdk',import.meta.url));
const cliRequire=createRequire(new URL('../package.json',import.meta.url));
const typecheckerBinary=()=>join(dirname(cliRequire.resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`)),'lib',process.platform==='win32'?'tsc.exe':'tsc');
const browsers=rows=>rows.filter(row=>!row.command.includes('--internal-process-guard')&&!row.command.includes('--type=')&&row.command.includes('--remote-debugging-port=0')&&row.command.includes('--user-data-dir='));
test('SIGKILL daemon reaps validation Chrome and blocked build descendants before restart', {timeout:90000},async t=>{
  const f=await nativeFixture(t,'crash-cleanup');
  const blocked=join(f.root,'blocked'),ready=join(f.root,'ready'),blocker=join(f.root,'fake-tsc.sh');
  const realTsc=f.env.MH_TYPECHECKER_PATH||typecheckerBinary();
  await writeFile(blocker,`#!/bin/sh
if [ -f ${JSON.stringify(blocked)} ]; then
  ${JSON.stringify(process.execPath)} -e "setInterval(()=>{},1000)" mh-crash-test-worker &
  echo $$ > ${JSON.stringify(ready)}
  while true; do sleep 1; done
fi
exec ${JSON.stringify(realTsc)} "$@"
`);
  await chmod(blocker,0o755);
  f.env.MH_TYPECHECKER_PATH=blocker;
  const a=await f.project('a');
  const b=join(f.root,'b');await f.run("new", b, '--type', 'pro', '--sdk', 'file:'+sdk, "--no-install");
  await execute('pnpm',['install','--ignore-workspace','--ignore-scripts'],f.env,b);
  await writeFile(blocked,'block next compiler');
  const opening=f.run("open", b);opening.catch(()=>{});
  await f.until(()=>readFile(ready).then(value=>/^\d+\s*$/.test(value),()=>false),'blocked build');
  const bSession=JSON.parse(await readFile(join(b,'.mh/session.json')));
  const status=await f.run('daemon','status');
  const snapshot=await processes(),owned=descendants(snapshot,status.pid);
  assert(owned.some(row=>row.command.includes('--internal-process-guard')));
  assert(owned.some(row=>!row.command.includes('--internal-process-guard')&&row.command.includes('--remote-debugging-port=0')&&row.command.includes('--user-data-dir=')));
  assert(owned.some(row=>row.command.includes('mh-crash-test-worker')));
  process.kill(status.pid,'SIGKILL');await assert.rejects(opening);
  const identities=[snapshot.find(row=>row.pid===status.pid),...owned];
  await f.until(async()=>!(await processes()).some(row=>identities.some(owner=>sameProcess(owner,row))),'all crash-owned processes reaped',15000);
  await rm(blocked);
  const reopened=await f.run("open", a.directory);assert.notEqual(reopened.pid,status.pid);
  await assert.rejects(stat(a.scratch),{code:'ENOENT'});
  await f.run("open", b);await assert.rejects(stat(bSession.scratch),{code:'ENOENT'});
  assert.equal((await f.run("daemon", "status")).sessions.length,2);
  const validationPids=new Set(browsers(descendants(await processes(),reopened.pid)).map(row=>row.pid));
  const output=join(f.root,'interrupted.mp4');
  const exporting=f.run("render", output, "--json", '{"fps":60}', "--project", a.directory);exporting.catch(()=>{});
  await f.until(async()=>{const job=await f.run("render", "status", "--project", a.directory);return job?.locked&&job.phase==='rendering';},'active renderer',30000);
  const renderSnapshot=await processes(),renderOwned=descendants(renderSnapshot,reopened.pid);
  assert(browsers(renderOwned).some(row=>!validationPids.has(row.pid)), 'export owns a separate screenshot browser');
  process.kill(reopened.pid,'SIGKILL');await assert.rejects(exporting);
  const renderIdentities=[renderSnapshot.find(row=>row.pid===reopened.pid),...renderOwned];
  await f.until(async()=>!(await processes()).some(row=>renderIdentities.some(owner=>sameProcess(owner,row))),'export crash cleanup',15000);
  await f.run("open", a.directory);
  const interrupted=await f.run("render", "status", "--project", a.directory);
  assert.equal(interrupted.phase,'failed');assert.equal(interrupted.locked,false);assert.match(interrupted.error,/interrupted/);
  await assert.rejects(stat(output),{code:'ENOENT'});
  const restarted=await f.run('daemon','status');
  assert.equal(browsers(descendants(await processes(),restarted.pid)).length,1,'only the reopened validation browser remains; interrupted exports are not restarted');
});
