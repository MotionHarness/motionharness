import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { nativeFixture } from './native-harness.mjs';

function tone() {
  const rate=48000,length=rate,bytes=Buffer.alloc(44+length*2);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
  bytes.write('data',36);bytes.writeUInt32LE(length*2,40);
  for(let i=0;i<length;i++)bytes.writeInt16LE(Math.round(Math.sin(i*440*2*Math.PI/rate)*1200),44+i*2);
  return bytes;
}

async function realAudioFixture(t,name) {
  const f=await nativeFixture(t,name),project=join(f.root,'project');
  await f.run('new',project);await mkdir(join(project,'assets'));
  await writeFile(join(project,'assets/tone.wav'),tone());
  await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:30,fps:30,audio:[{src:'assets/tone.wav',loop:true,duration:30}]}));
  const session=await f.run('open',project),api=session.sessionUrl+'/api';
  // A fresh browser/context uses normal autoplay policy, without a permission
  // override or a previous page interaction granting this origin audio access.
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'}),errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  const cdp=await page.context().newCDPSession(page);
  const observe=async expression=>{
    const result=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,userGesture:false});
    assert.equal(result.exceptionDetails,undefined,'Non-activating browser observation must succeed');
    return result.result.value;
  };
  const view=async()=>{
    const response=await fetch(api+'/studio/sessions');assert.equal(response.status,200);
    const result=await response.json();return result.sessions.find(value=>value.purpose==='interactive');
  };
  const ready=()=>f.until(async()=>{const current=await view();return current?.state?.preview?.displayed&&current;},'Complete interactive preview without browser input');
  const meter=()=>observe('[...document.querySelectorAll(".studio-monitor-meters [role=meter]")].map(node=>Number(node.getAttribute("aria-valuenow")))');
  return {f,project,session,page,observe,view,ready,meter,errors};
}

test('Standard preserves a truly cold CLI audio failure until trusted playback activates the page', {timeout:120000}, async t=>{
  const {f,project,session,page,observe,view,ready,meter,errors}=await realAudioFixture(t,'standard-real-cold-audio');
  await page.goto(session.url,{waitUntil:'commit'});await ready();
  // Playwright evaluate/query helpers may send userGesture:true. Before this
  // assertion and the cold CLI command, use only Node HTTP and explicit CDP.
  assert.deepEqual(await observe('({active:navigator.userActivation.isActive,sticky:navigator.userActivation.hasBeenActive})'),{active:false,sticky:false});
  await assert.rejects(f.run('studio','play','--project',project),error=>{
    assert.match(error.message,/点击/);assert.doesNotMatch(error.message,/acknowledgement timed out/);return true;
  });
  const blocked=(await view()).state.playback;
  assert.equal(blocked.playing,false);assert.equal(blocked.starting,undefined);assert.equal(blocked.time,0);assert.match(blocked.error,/点击/);
  assert.equal(await observe('navigator.userActivation.hasBeenActive'),false,'Cold playback must not acquire an implicit browser gesture');
  await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();
  await f.until(async()=>{const current=(await view()).state.playback;return current.playing&&!current.starting&&!current.error&&current.time>.1;},'Trusted click starts the actual audio clock');
  await f.until(async()=>(await meter()).some(value=>value>-60),'Actual audio produces a nonzero monitor level');
  const started=(await view()).state.playback;
  assert.equal(started.error,undefined);assert.deepEqual(started.lastFailure,blocked.lastFailure);
  assert.equal((await f.run('studio','pause','--project',project)).state.playback.playing,false);
  const paused=(await view()).state.playback;
  const resumed=await f.run('studio','play','--project',project);
  assert.equal(resumed.state.playback.playing,true);assert.equal(resumed.state.playback.error,undefined);
  await f.until(async()=>{const current=(await view()).state.playback;return current.playing&&current.time>paused.time+.1;},'Later CLI playback advances the activated audio clock');
  await f.until(async()=>(await meter()).some(value=>value>-60),'Later CLI playback retains real audio output');
  await f.run('studio','pause','--project',project);await page.close();assert.deepEqual(errors,[]);
});

for(const sequential of [false,true])test(`Standard activates the same audio context before its main-frame scene module is ready (sequential=${sequential})`, {timeout:120000}, async t=>{
  const {f,project,session,page,observe,view,ready,meter,errors}=await realAudioFixture(t,'standard-held-audio-module');
  await page.addInitScript(sequential=>{
    localStorage.setItem('mh.studio.frame-playback',String(sequential));
    window.audioTrace={contexts:[],resumes:[],starts:[],worklets:[]};window.audioContexts=[];
    let trustedInput=false;
    for(const name of ['click','keydown']){
      document.addEventListener(name,event=>{trustedInput=event.isTrusted;},true);
      document.addEventListener(name,()=>{trustedInput=false;});
    }
    const Original=window.AudioContext;
    window.AudioContext=class extends Original {
      constructor(options){
        super(options);this.traceId=window.audioContexts.push(this);
        window.audioTrace.contexts.push({id:this.traceId,state:this.state,trustedInput,active:navigator.userActivation?.isActive});
      }
      resume(){window.audioTrace.resumes.push({id:this.traceId,trustedInput,active:navigator.userActivation?.isActive});return super.resume();}
      createBufferSource(){
        const source=super.createBufferSource(),start=source.start.bind(source),id=this.traceId;
        source.start=(...args)=>{window.audioTrace.starts.push({id});return start(...args);};return source;
      }
    };
    const Worklet=window.AudioWorkletNode;
    window.AudioWorkletNode=class extends Worklet {
      constructor(context,...args){super(context,...args);window.audioTrace.worklets.push({id:context.traceId});}
    };
  },sequential);
  let releaseModule,heldRequests=0;
  const held=new Promise(resolve=>{releaseModule=resolve;});
  // Timeline waveforms can request this import before the first picture arrives.
  // Install the gate before navigation, while allowing the iframe's same URL.
  await page.route('**/build/*/project.js',async route=>{
    if(route.request().frame()===page.mainFrame()){heldRequests++;await held;}
    await route.continue();
  });
  try{
    await page.goto(session.url,{waitUntil:'commit'});await ready();
    await f.until(()=>heldRequests>0,'Main-frame audio scene import is held');
    assert.deepEqual(await observe('({active:navigator.userActivation.isActive,sticky:navigator.userActivation.hasBeenActive})'),{active:false,sticky:false});
    assert.equal((await view()).state.playback.time,0);
    assert.deepEqual(await observe('window.audioTrace'),{contexts:[],resumes:[],starts:[],worklets:[]});
    await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();
    await f.until(async()=>(await view()).state.playback.starting,'Play waits for its held audio scene');
    const before=await observe('({trace:window.audioTrace,states:window.audioContexts.map(context=>context.state)})');
    assert.equal(before.trace.contexts.length,1,'Play activates its device before awaiting the scene import');
    const id=before.trace.contexts[0].id;
    assert.equal(before.trace.contexts[0].trustedInput,true,'Device activation belongs to the actual input event');
    assert.equal(before.trace.contexts[0].active,true);
    assert(before.states[0]==='running'||before.trace.resumes.some(call=>call.id===id&&call.trustedInput&&call.active),'The device is already running or resume was requested synchronously');
    assert.deepEqual(before.trace.starts,[],'PCM must not start before the audio scene is ready');
    assert.deepEqual(before.trace.worklets,[],'Sequential PCM must also wait for the audio scene');
    assert.equal((await view()).state.playback.time,0,'Preparing audio must not advance the project clock');
    releaseModule();
    await f.until(async()=>{const current=(await view()).state.playback;return current.playing&&!current.starting&&!current.error&&current.time>.1;},'Released audio scene starts real playback');
    await f.until(async()=>(await meter()).some(value=>value>-60),'Released audio scene produces a nonzero monitor level');
    const after=await observe('window.audioTrace');
    assert.equal(after.contexts.length,1,'Playback reuses the context activated by Play');
    const outputs=sequential?after.worklets:after.starts;
    assert(outputs.length>0);assert(outputs.every(output=>output.id===id));assert(after.resumes.every(call=>call.id===id));
    await f.run('studio','pause','--project',project);assert.deepEqual(errors,[]);
  }finally{
    // The old implementation intentionally fails before release; always unblock
    // the route first so the red regression run can close cleanly as well.
    releaseModule();await page.unrouteAll({behavior:'wait'});await page.close();
  }
});

test('Standard keeps reporting during blocked audio, acknowledges failure, cancels stale starts and recovers with monitor Retry', {timeout:120000}, async t=>{
  const f=await nativeFixture(t,'standard-playback'),project=join(f.root,'project');
  await f.run('new',project);await mkdir(join(project,'assets'));
  await writeFile(join(project,'assets/tone.wav'),tone());
  await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:3,fps:30,audio:[{src:'assets/tone.wav',loop:true,duration:3}]}));
  const session=await f.run('open',project),api=session.sessionUrl+'/api';
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>{
    const resume=AudioContext.prototype.resume;window.resumeMode='blocked';window.resumeCalls=0;window.resumeReleases=[];
    AudioContext.prototype.resume=function(){window.resumeCalls++;if(window.resumeMode==='blocked')return new Promise(resolve=>window.resumeReleases.push(resolve));return resume.call(this);};
  });
  let reports=0;page.on('request',request=>{if(request.url().endsWith('/studio/report'))reports++;});
  await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
  const sessions=async()=>await(await fetch(api+'/studio/sessions')).json();
  await f.until(async()=> (await sessions()).sessions.some(view=>view.state?.playback),'Studio report');
  const control=async (type,extra={})=>{const response=await fetch(api+'/studio/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:{type:'playback',operation:{type,...extra}}})});return {status:response.status,body:await response.json()};};
  const before=reports;
  await assert.rejects(f.run('studio','play','--project',project),error=>{assert.match(error.message,/点击/);assert.doesNotMatch(error.message,/acknowledgement timed out/);return true;});
  assert(reports-before>=3,'Audio startup must not hold the heartbeat');
  assert.equal(await page.evaluate(()=>window.resumeCalls),1,'Repeated command delivery must not restart audio');
  let view=(await sessions()).sessions[0];assert.equal(view.state.playback.playing,false);assert.match(view.state.playback.error,/点击/);
  const failure=view.state.playback.lastFailure;
  assert.equal(failure.operation,'play');assert.equal(failure.message,view.state.playback.error);assert.equal(typeof failure.occurredAt,'number');
  assert.equal((await control('seek',{time:.5})).status,200);
  view=(await sessions()).sessions[0];assert.equal(view.state.playback.time,.5);assert.equal(view.state.playback.playing,false);
  assert.deepEqual(view.state.playback.lastFailure,failure);assert.equal(view.state.playback.error,failure.message);
  assert((await page.locator('[data-monitor-state="error"]').textContent()).includes(failure.message));
  await page.evaluate(()=>window.resumeReleases.splice(0).forEach(resolve=>resolve()));
  assert.equal(await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').count(),1);
  await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();
  await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();
  await page.evaluate(()=>window.resumeReleases.splice(0).forEach(resolve=>resolve()));
  await f.until(async()=>!(await sessions()).sessions[0].state.playback.starting,'Cancelled start');
  assert.equal((await sessions()).sessions[0].state.playback.playing,false);
  await page.evaluate(()=>{window.resumeMode='normal';});
  await page.locator('[data-telemetry-id="monitor.retry"]').click();
  await f.until(async()=>{const state=(await sessions()).sessions[0].state.playback;return state.playing&&state.time>.1;},'Monitor Retry starts the actual audio clock');
  view=(await sessions()).sessions[0];assert.equal(view.state.playback.error,undefined);assert.deepEqual(view.state.playback.lastFailure,failure);
  await page.locator('[data-monitor-state="error"]').waitFor({state:'detached'});
  assert.equal((await f.run('studio','pause','--project',project)).state.playback.playing,false);
  assert.equal((await sessions()).sessions[0].state.playback.playing,false);
  // A pending decode also respects the existing command expiry. A late asset
  // response must not turn an expired request into playback.
  let releaseAudio,arrivedAudio;
  const heldAudio=new Promise(resolve=>{releaseAudio=resolve;}),audioRequested=new Promise(resolve=>{arrivedAudio=resolve;});
  await page.route('**/api/studio/report',async route=>{
    const response=await route.fetch(),data=await response.json();
    if(data.command?.operation?.operation?.type==='play')data.command.expiresAt=Date.now()+1100;
    await route.fulfill({response,json:data});
  });
  await page.route('**/assets/**',async route=>{arrivedAudio();await heldAudio;await route.continue();});
  await page.reload();await page.waitForSelector('main[data-preview-current="true"]');
  await page.evaluate(()=>{window.resumeMode='normal';});
  // The real click grants browser audio permission; then pause before the asset
  // is ready so the following CLI request owns the pending start.
  await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();await audioRequested;
  // Muting during preparation keeps the play intent while sound remains blocked.
  await page.locator('[data-telemetry-id="timeline.audio.monitor-mute"]').click();
  await f.until(async()=>{const value=(await sessions()).sessions[0].state.playback;return value.playing&&!value.starting&&value.time>.1;},'Muted preparation continues silently');
  await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();
  await page.locator('[data-telemetry-id="timeline.audio.monitor-mute"]').click();
  const expired=await control('play');assert.notEqual(expired.status,200);assert.match(expired.body.error,/控制请求/);
  releaseAudio();
  await f.until(async()=>!(await sessions()).sessions[0].state.playback.starting,'Expired start remains cancelled');
  assert.equal((await sessions()).sessions[0].state.playback.playing,false);
  assert.equal(await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').count(),1);
  await page.unrouteAll({behavior:'wait'});await page.close();
  assert.deepEqual(errors,[]);
});

test('Standard cold-load audio starts from an actual Play click without audio-policy overrides', {timeout:120000}, async t=>{
  const f=await nativeFixture(t,'standard-cold-audio'),project=join(f.root,'project');
  await f.run('new',project);await mkdir(join(project,'assets'));
  await writeFile(join(project,'assets/tone.wav'),tone());
  await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:10,fps:30,audio:[{src:'assets/tone.wav',loop:true,duration:10}]}));
  const session=await f.run('open',project),api=session.sessionUrl+'/api';
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'});await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
  const state=async()=>await(await fetch(api+'/state')).json();
  const playback=async()=>{const views=await(await fetch(api+'/studio/sessions')).json();return views.sessions[0]?.state?.playback;};
  const original=await state(),config=await readFile(join(project,'mh.json'),'utf8'),source=await readFile(join(project,'src/scene.js'),'utf8');
  const monitor=page.locator('[data-telemetry-id="timeline.audio.monitor-mute"]');
  assert(await monitor.isVisible());assert.equal(await monitor.getAttribute('aria-pressed'),'false');
  await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();
  await f.until(async()=>{const current=await playback();return current?.playing&&current.time>.1&&!current.error;},'Cold-load click advances actual audio clock');
  for(const muted of [true,false]){
    const previous=await playback();
    await monitor.click();
    await f.until(async()=>await monitor.getAttribute('aria-pressed')===String(muted),`Monitor mute becomes ${muted}`);
    await f.until(async()=>{const current=await playback();return current?.playing&&!current.starting&&!current.error&&current.time>previous.time+.1;},`Playback keeps advancing with monitor mute ${muted}`);
    const current=await state();
    assert.equal(current.sourceHash,original.sourceHash,'Monitoring does not change source inputs');
    assert.deepEqual(current.document,original.document,'Monitoring does not edit audio or other document data');
  }
  assert.equal(await readFile(join(project,'mh.json'),'utf8'),config);
  assert.equal(await readFile(join(project,'src/scene.js'),'utf8'),source);
  const screenshots=join(f.root,'screenshots');
  await mkdir(screenshots,{recursive:true});
  await page.screenshot({path:join(screenshots,'with-audio.png'),mask:[page.locator('.standard-stage')],maskColor:'#d8d8d5'});
});
