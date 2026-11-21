// Explicit end-to-end acceptance for the Standard project path. All artifacts
// remain under .tmp; this is not part of every local unit-test run.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,writeFile,cp} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {inspectCompositionPackage} from '@motionharness/project-format';
const repository=resolve('.'),temporary=join(repository,'.tmp/standard-pro/acceptance');await mkdir(temporary,{recursive:true});
const root=await mkdtemp(join(temporary,'run-')),binary=join(repository,'products/cli/target/debug/MotionHarness');
const env={...process.env,MH_DAEMON_DIR:join(root,'daemon'),TMPDIR:root,MH_TELEMETRY_ENDPOINT:'',MH_TELEMETRY_DATA_DIR:join(root,'telemetry'),MH_DEVICE_LIBRARY_PATH:join(root,'device-assets')};
process.env.TMPDIR=root;
const report={root,passed:[],errors:[]};
const execute=(program,args,cwd=repository)=>new Promise((ok,fail)=>{const child=spawn(program,args,{cwd,env,stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',data=>out+=data);child.stderr.on('data',data=>err+=data);child.on('error',fail);child.on('exit',code=>code===0?ok(out):fail(new Error(`${program} ${args.join(' ')}\n${err}\n${out}`)));});
const cli=async(...args)=>JSON.parse(await execute(binary,args));
const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true,args:['--autoplay-policy=no-user-gesture-required']});
const until=async(test,label,timeout=45000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await test())return;await new Promise(resolve=>setTimeout(resolve,100));}throw new Error(`Timed out: ${label}`);};
try{
 for(const name of ['standard-three','standard-gsap']){
  const project=join(root,name);await cp(join(repository,'examples',name),project,{recursive:true,filter:path=>!path.includes('node_modules')&&!path.includes('/.mh')});
  if(name==='standard-three'){const configPath=join(project,'mh.json'),config=JSON.parse(await readFile(configPath,'utf8'));config.entry='./'+config.entry;await writeFile(configPath,JSON.stringify(config));}
  const session=await cli('open',project),api=session.sessionUrl+'/api';
  const request=async(route,input)=>{const response=await fetch(api+'/'+route,input===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});const value=await response.json();if(!response.ok)throw new Error(value.error);return value;};
  const page=await browser.newPage({viewport:{width:1280,height:900}});const errors=[],requests=[];page.on('request',request=>requests.push(request.url()));page.on('pageerror',error=>errors.push(String(error)));
  await page.goto(session.urls[0]);await page.waitForSelector('main[data-preview-current="true"]');
  let state=await request('state');assert.equal(state.projectType,'standard');assert.equal(state.document.instances,undefined);assert.equal(state.schema.components,undefined);assert(!requests.some(url=>url.includes('/platform/')),'Standard must not load the Pro authoring platform');
  const seek=async time=>{await page.getByLabel('Time (seconds)',{exact:true}).fill(String(time));await page.getByLabel('Time (seconds)',{exact:true}).press('Enter');await page.waitForFunction(time=>document.querySelector('main')?.dataset.previewTime===String(time),time);return page.locator('[data-mh-viewport]').last().screenshot();};
  await seek(0);await seek(3.5);const a=await seek(1.25);await seek(.2);const b=await seek(1.25);assert.deepEqual(a,b,'Repeated seek must reproduce pixels');
  await page.screenshot({path:join(root,name+'.png')});
  await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();await until(async()=>Number(await page.locator('main').getAttribute('data-preview-time'))>1.5,'real-time playback');await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();
  await seek(1.25);
  // Real UI creation; CLI sees and completes the same unbound instruction.
  await page.locator('[data-telemetry-id="markers.compose"]').fill('Check orange');await page.locator('[data-telemetry-id="markers.compose.save"]').click();
  await until(async()=>{state=await request('state');return Object.keys(state.document.timeMarkers??{}).length===1;},'marker save');
  const markers=await cli('--project',project,'marker','list');assert.equal(markers.markers.length,1);
  const marker=markers.markers[0];await request('markers',{expectedRevision:state.document.revision,operation:'complete',completions:[{id:marker.id,requestVersion:marker.requestVersion}]});assert.equal(Object.keys((await request('state')).document.timeMarkers??{}).length,0);
  state=await request('state');const version=()=>({expectedRevision:state.document.revision,expectedBuildId:state.buildId});
  const checkpoint=await request('checkpoints/create',{...version(),label:'Initial scene'});
  const sourcePath=join(project,'src/scene.js'),source=await readFile(sourcePath,'utf8');
  const initialBuild=state.buildId;
  await writeFile(sourcePath,source+'\nthis is invalid JavaScript !!!\n');await until(async()=>{state=await request('state');return Boolean(state.error);},'source failure');
  assert.equal(state.buildId,initialBuild);await until(async()=>/显示的是/.test(await page.getByRole('alert').filter({hasText:'显示的是'}).textContent()),'old preview notice');
  await assert.rejects(()=>request('exports/start',{...version(),owner:'acceptance',request:{format:'mp4',duration:.2}}),/current|runnable|source/i);
  const brokenPackage=join(root,name+'-unfinished.vmg');await cli('--project',project,'pack',brokenPackage);const archived=await inspectCompositionPackage(await readFile(brokenPackage));assert.equal(archived.manifest.projectType,'standard');assert.match(new TextDecoder().decode(archived.files.get('work/src/scene.js')),/invalid JavaScript/);
  await request('checkpoints/restore',{...version(),id:checkpoint.checkpoint.id});assert.equal(await readFile(sourcePath,'utf8'),source);state=await request('state');assert.equal(state.projectType,'standard');
  await until(async()=>await page.locator('main').getAttribute('data-preview-current')==='true','restored preview');
  const configPath=join(project,'mh.json'),config=await readFile(configPath,'utf8');await writeFile(configPath,JSON.stringify({...JSON.parse(config),projectType:'pro'}));await until(async()=>{state=await request('state');return Boolean(state.error);},'type change rejection');assert.equal(state.projectType,'standard');await writeFile(configPath,config);await until(async()=>{state=await request('state');return state.sourceCurrent===true;},'config recovery');
  await page.close();
  const result=await cli('--project',project,'render',join(root,name+'.mp4'),'--json',JSON.stringify({start:1,duration:.5,width:960,height:540}));assert.equal(result.saved,true);
  const packed=join(root,name+'.vmg');await cli('--project',project,'pack',packed);const reopened=join(root,name+'-reopened');await cli('unpack',packed,reopened);const opened=await cli('open',reopened);const reopenedState=await(await fetch(opened.sessionUrl+'/api/state')).json();assert.equal(reopenedState.projectType,'standard');assert.equal(reopenedState.document.instances,undefined);assert.equal(reopenedState.history.entries.length,0);
  assert.equal(errors.length,0,errors.join('\n'));report.passed.push(name+': seek/repeat/playback, marker UI+CLI, source failure/export guard, VMG current work/reopen, checkpoint restore, type guard, MP4');console.log(report.passed.at(-1));
 }
}catch(error){report.errors.push(String(error.stack??error));process.exitCode=1;}finally{await browser.close();await cli('daemon','stop').catch(error=>report.errors.push(String(error)));await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
