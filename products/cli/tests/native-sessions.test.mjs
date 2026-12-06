import { writeTestProject } from './test-project.mjs';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeEnvironment } from './fixtures/native-environment.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from './verification-process.mjs';
import { access, mkdtemp, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { processSnapshot, descendants } from './process-snapshot.mjs';

const binary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
const sdk = process.env.MH_NATIVE_TEST_SDK || fileURLToPath(new URL('../../sdk', import.meta.url));
function execute(program,args,env,cwd) {
  return new Promise((resolve,reject)=>{
    const child=spawn(program,args,{env,cwd,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
    child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.on('data',bytes=>stderr+=bytes);
    child.once('error',reject);child.once('exit',code=>code===0?resolve(stdout):reject(new Error(`${program} ${args.join(' ')} (${code}): ${stderr}\n${stdout}`)));
  });
}

test('projects share a native daemon and port; canonical aliases reuse session and close is isolated', { timeout: 240000 }, async t=>{
  const root=await mkdtemp(join(tmpdir(),'mh-native-sessions-'));
  const dependencies=await nativeEnvironment(root);
  const env={...dependencies.env,MH_DAEMON_DIR:join(root,'daemon'),MH_TELEMETRY_DATA_DIR:join(root,'telemetry'),MH_TELEMETRY_ENDPOINT:''};
  const run=async(...args)=>JSON.parse(await execute(binary,args,env));
  t.after(async()=>{
    try{await run('daemon','stop');}
    finally{try{await dependencies.close();}finally{await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}}
  });
  const a=join(root,'Project A'),b=join(root,'Project B');
  for(const project of [a,b]){
    await run("new", project, '--type', 'pro', '--sdk', `file:${sdk}`, "--no-install");
    await writeTestProject(project);
    await execute('pnpm',['install','--ignore-workspace','--ignore-scripts',...(project===b?['--lockfile-only']:[])],env,project);
  }
  await assert.rejects(access(join(b,'node_modules/@motionharness/sdk')));
  let sessions;
  const open=async directory=>{const receipt=await run('open',directory,'--local-only');return {...receipt,url:receipt.urls[0]};};
  try{sessions=await Promise.all([open(a),open(b),open(a)]);}
  catch(error){const log=await readFile(join(root,'daemon/daemon.log'),'utf8').catch(()=>'(no daemon log)');throw new Error(`${error.message}\n${log}`);}
  const [sa,sb,again]=sessions;
  await access(join(b,'node_modules/@motionharness/sdk'));
  assert.equal(sa.pid,sb.pid);
  assert.equal(new URL(sa.url).origin,new URL(sb.url).origin);
  assert.notEqual(sa.sessionId,sb.sessionId);
  assert.equal(sa.sessionId,again.sessionId);
  const alias=join(root,'alias');await symlink(a,alias,process.platform==='win32'?'junction':'dir');
  assert.equal((await run("open", alias)).sessionId,sa.sessionId);
  assert.equal((await run("daemon", "status")).sessions.length,2);
  const owned=descendants(await processSnapshot(),sa.pid);
  assert.deepEqual(owned.filter(row=>/(?:^|[\\/])node(?:\.exe)?(?:"|\s|$)/i.test(row.command)),[],'No resident Node under the daemon after compilation');
  const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const page=await context.newPage(),pageB=await context.newPage();const pageErrors=[],studioTraffic=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  pageB.on('pageerror',error=>pageErrors.push(error.message));
  page.on('response',async response=>{if(/\/(studio\/(report|sessions)|clients\/release)$/.test(response.url())){studioTraffic.push({path:new URL(response.url()).pathname.split('/').slice(3).join('/'),status:response.status(),body:await response.text().catch(()=>'(unavailable)')});}});
  await page.goto(sa.url+'/');
  await pageB.goto(sb.url+'/');
  await page.waitForFunction(()=>document.querySelector('main')?.getAttribute('data-preview-current')==='true');
  await pageB.waitForFunction(()=>document.querySelector('main')?.getAttribute('data-preview-current')==='true');
  const readyDeadline=Date.now()+15000;
  for(;;){
    const result=await (await fetch(`${sa.url}${sa.api}/studio/sessions`)).json();
    if(result.sessions?.length===1)break;
    assert(Date.now()<readyDeadline,`Studio did not report: ${JSON.stringify({result,pageErrors,studioTraffic})}`);
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  const control=await fetch(`${sa.url}${sa.api}/studio/control`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:{type:'playback',operation:{type:'seek',time:1}}})});
  assert.equal(control.status,200,`${await control.clone().text()}\n${JSON.stringify(studioTraffic)}`);
  assert.deepEqual(pageErrors,[]);
  for(const session of [sa,sb]){
    const page=await fetch(session.url+'/');assert.equal(page.status,200);
    const html=await page.text();assert(html.includes(new URL(session.url).pathname));
    assert.match(html,/mh-base/);
    const state=await run("inspect", "--view", "full", "--project", session.directory);
    assert.equal(state.document.version,1);assert.equal(state.sourceCurrent,true);
    const build=await fetch(`${session.url}/build/${state.generation}/discovery.js`);assert.equal(build.status,200);
  }
  const before=await run("inspect", "--view", "full", "--project", a);
  const response=await fetch(`${sa.url}${sa.api}/rename`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Native A',origin:'studio',expectedRevision:before.document.revision,expectedBuildId:before.buildId})});
  assert.equal(response.status,200,await response.clone().text());
  assert.equal((await run("inspect", "--view", "full", "--project", a)).document.title,'Native A');
  assert.equal((await run("inspect", "--view", "full", "--project", b)).document.title,undefined);
  const main=before.document.instances[before.document.rootInstanceId].values.main.$instance;
  await run("param", "set", main, 'text', "--value", JSON.stringify('Native agent edit'), "--project", a);
  await run("history", "undo", "--project", a);
  const undone=await run("inspect", "--view", "full", "--project", a);assert.equal(undone.document.title,undefined);
  assert.equal(undone.document.instances[main].values.text,'Native agent edit');
  await run("history", "redo", "--project", a);assert.equal((await run("inspect", "--view", "full", "--project", a)).document.title,'Native A');
  const waitState=async(predicate)=>{
    const deadline=Date.now()+30000;let state;
    while(Date.now()<deadline){state=await run("inspect", "--view", "full", "--project", a);if(predicate(state))return state;await new Promise(resolve=>setTimeout(resolve,100));}
    throw new Error(`State did not converge: ${JSON.stringify({error:state?.error,sourceCurrent:state?.sourceCurrent,buildId:state?.buildId})}`);
  };
  const originalBuild=(await run("inspect", "--project", a)).buildId;
  const css=join(a,'src/test-scene.css');await writeFile(css,(await readFile(css,'utf8')).replace('1px','2px'));
  await run("project", "rename", 'Edit during rebuild', "--project", a);
  const updated=await waitState(state=>state.sourceCurrent&&state.buildId!==originalBuild);
  await page.waitForFunction(build=>document.querySelector('main')?.getAttribute('data-preview-build-id')===build,updated.buildId);
  assert.equal((await run("inspect", "--view", "full", "--project", a)).document.title,'Edit during rebuild');
  const title=join(a,'src/TestLabel.tsx'),source=await readFile(title,'utf8');
  await writeFile(title,source+'\nTHIS IS NOT VALID TYPESCRIPT;\n');
  await waitState(state=>Boolean(state.error)&&!state.sourceCurrent);
  await writeFile(title,source);
  await waitState(state=>state.sourceCurrent&&!state.error);
  const added=source.replace('  parameters: {',"  parameters: {\n    note: field.text({label:'Note',default:'new parameter'}),");
  await writeFile(title,added);
  await waitState(state=>state.sourceCurrent&&state.schema.components['test-label'].parameters.note);
  assert.equal((await run("inspect", "--view", "full", "--project", a)).document.instances[main].values.note,'new parameter');
  const renamed=added.replace('    note:', '    annotation:');
  await writeFile(title,renamed);
  await waitState(state=>Boolean(state.migration)&&!state.sourceCurrent);
  await run("project", "migrate", 'rename', 'test-label', 'note', 'annotation', "--project", a);
  await waitState(state=>state.sourceCurrent&&!state.migration);
  assert.equal((await run("inspect", "--view", "full", "--project", a)).document.instances[main].values.annotation,'new parameter');
  await run("project", "rename", 'Native A', "--project", a);
  await page.frameLocator('iframe[data-mh-composition-viewport]').first().locator('[data-mh-preview-buffer="visible"]').getByText('Native agent edit',{exact:true}).waitFor();
  assert.equal(await pageB.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"]').getByText('Native agent edit',{exact:true}).count(),0);
  assert.deepEqual(pageErrors,[]);
  await page.close();await pageB.close();
  await writeFile(title,renamed+'\nTHIS IS NOT VALID TYPESCRIPT;\n');
  await waitState(state=>Boolean(state.error)&&!state.sourceCurrent);
  await run("close", sa.directory);
  assert.equal((await run("daemon", "status")).sessions.length,1);
  assert.equal((await fetch(sa.sessionUrl+'/')).status,404);
  const entry=await fetch(sa.url+'/');assert.equal(entry.status,200);assert.match(await entry.text(),/重新打开工程/);
  assert.equal((await fetch(sb.url+'/')).status,200);
  const reopened=await open(a);assert.notEqual(reopened.sessionId,sa.sessionId);
  assert.equal(new URL(reopened.url).pathname.split('/').at(-1),new URL(sa.url).pathname.split('/').at(-1));
  assert.equal(new URL(reopened.url).pathname.split('/')[2],'native-a');
  assert.equal((await fetch(sa.url+sa.api+'/state')).status,410);
  const recovered=await run("inspect", "--view", "full", "--project", a);
  assert.equal(recovered.document.title,'Native A');assert.equal(recovered.recovered,true);assert.equal(recovered.sourceCurrent,false);
  assert.match(await readFile(title,'utf8'),/THIS IS NOT VALID TYPESCRIPT/);
  await writeFile(title,renamed);
  await waitState(state=>state.sourceCurrent&&!state.recovered);
});
