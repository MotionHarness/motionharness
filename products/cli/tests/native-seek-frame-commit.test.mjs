import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {nativeFixture} from './native-harness.mjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';

test('Standard and Pro seek receipts wait for their own committed frame', {timeout:180000},async t=>{
  const f=await nativeFixture(t,'seek-frame-commit');
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  for(const type of ['standard','pro']){
    let session,project;
    if(type==='standard'){
      project=join(f.root,type);await f.run('new',project);
      await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:type,runtimeVersion:1,entry:'src/scene.js',width:160,height:90,duration:2,fps:30}));
      await writeFile(join(project,'src/scene.js'),`export default ({root})=>({async prepareFrame(t){if(t>0&&globalThis.__seekTest)await fetch('http://seek.test/gate');root.textContent=String(t);},dispose(){root.replaceChildren()}});`);
      session=await f.run('open',project);
    }else{
      session=await f.project(type,`import {defineComponent,defineComposition,useFrame,useTime} from '@motionharness/sdk';
        const Scene=defineComponent({id:'scene',parameters:{},component(){const time=useTime();useFrame(async()=>{if(time>0&&(globalThis as any).__seekTest)await fetch('http://seek.test/gate');},[time]);return <div>{time}</div>;}});
        export default defineComposition({id:'seek-commit',component:Scene,width:160,height:90,duration:2,fps:30});`);
      project=session.directory;
    }
    const page=await browser.newPage();await page.addInitScript(()=>{globalThis.__seekTest=true;});
    let release,arrived;const gate=new Promise(resolve=>release=resolve),requested=new Promise(resolve=>arrived=resolve);
    await page.route('http://seek.test/gate',async route=>{arrived();await gate;await route.fulfill({body:'ready',headers:{'access-control-allow-origin':'*'}});});
    await page.goto(session.url);
    await page.waitForSelector('[data-preview-current="true"]');
    const reports=[];page.on('request',request=>{if(request.url().endsWith('/studio/report'))reports.push(request.postDataJSON());});
    let settled=false;
    const seek=f.run('studio','seek','1.125','--project',project).finally(()=>settled=true);
    void seek.catch(()=>{});
    try{
      await Promise.race([requested,seek.then(()=>{throw new Error('Seek finished before its frame preparation gate');})]);
      await page.waitForRequest(request=>request.url().endsWith('/studio/report')&&request.postDataJSON()?.state?.playback?.time===1.125);
      assert.equal(settled,false,`${type} must not finish while its frame is blocked`);
      assert.equal(reports.some(report=>report.ack),false,`${type} must not acknowledge transport time alone`);
      release();const receipt=await seek;
      const displayed=receipt.state.preview.displayed;
      assert.equal(displayed.time,1.125);assert.equal(displayed.buildId,receipt.state.buildId);assert.equal(displayed.revision,receipt.state.documentRevision);
      assert.equal(await page.locator('[data-preview-current]').first().getAttribute('data-preview-current'),'true');
    }finally{release();await seek.catch(()=>{});await page.close();await f.run('close',project);}
  }
});

test('Studio controls wait for the addressed view to load a prepared source update and pause survives invalid source', {timeout:180000},async t=>{
  const f=await nativeFixture(t,'control-source-ready');
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  for(const kind of ['standard','pro']){
    let project,session,file,source;
    if(kind==='standard'){
      project=join(f.root,kind);await f.run('new',project);
      await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:160,height:90,duration:2,fps:30}));
      file=join(project,'src/scene.js');source=`export default ({root})=>({prepareFrame(t){root.style.background='red';root.textContent=String(t)},dispose(){root.replaceChildren()}});`;
      await writeFile(file,source);session=await f.run('open',project);
    }else{
      source=`import {defineComponent,defineComposition,useTime} from '@motionharness/sdk';const Scene=defineComponent({id:'scene',parameters:{},component(){return <div style={{background:'red'}}>{useTime()}</div>}});export default defineComposition({id:'control-ready',component:Scene,width:160,height:90,duration:2,fps:30});`;
      session=await f.project(kind,source);project=session.directory;file=join(project,'src/project.tsx');
    }
    const page=await browser.newPage();await page.goto(session.url);await page.waitForSelector('[data-preview-current="true"]');
    const api=new URL(`${session.url}${session.api}/state`);
    const readState=async()=>{const response=await fetch(api);assert.equal(response.ok,true,`${response.status} while reading ${api}`);return response.json();};
    const first=await readState();
    // A delayed read must not consume the 15-second interactive view lease or
    // prevent independent pause/seek acknowledgements on the unchanged source.
    let releaseSlowRead,seenSlowRead;
    const slowGate=new Promise(resolve=>releaseSlowRead=resolve),slowRequested=new Promise(resolve=>seenSlowRead=resolve);
    const slowMatch=url=>url.pathname.endsWith('/api/state');
    const slowRoute=async route=>{seenSlowRead();await slowGate;await route.continue().catch(()=>{});};
    await page.route(slowMatch,slowRoute);
    try{
      await slowRequested;await new Promise(resolve=>setTimeout(resolve,16050));
      const views=(await f.run('studio','sessions','--project',project)).sessions;
      const active=views.find(view=>view.purpose==='interactive');
      assert.equal(active.connected,true,`${kind} heartbeat continues independently of the held read`);
      assert(active.heartbeatAgeMs<5000);
      assert.equal((await f.run('studio','pause','--client',active.clientId,'--project',project)).state.playback.playing,false);
      assert.equal((await f.run('studio','seek','.125','--client',active.clientId,'--project',project)).state.preview.displayed.time,.125);
    }finally{releaseSlowRead();await page.unroute(slowMatch,slowRoute);}
    // A valid asynchronous module keeps the old build visible while the CLI
    // request starts. The CLI must not inject that old build as a condition,
    // and the interactive host must await the same module as trial preparation.
    await writeFile(file,source.replace("'red'","'blue'")+"\nawait new Promise(resolve=>setTimeout(resolve,800));\n");
    const immediate=await f.run('studio','seek','0.25','--project',project);
    assert.notEqual(immediate.state.buildId,first.buildId);
    assert.equal(immediate.state.preview.displayed.time,0.25);
    await assert.rejects(f.run('studio','control','--project',project,'--json',JSON.stringify({expectedBuildId:first.buildId,operation:{type:'playback',operation:{type:'seek',time:0.5}}})),/Work changed/);
    await assert.rejects(f.run('studio','control','--project',project,'--json',JSON.stringify({expectedGeneration:first.generation,operation:{type:'playback',operation:{type:'seek',time:0.5}}})),/Work changed/);
    assert.equal((await f.run('studio','sessions','--project',project)).sessions.find(view=>view.purpose==='interactive').state.playback.time,0.25,'a stale generation cannot seek the current work');
    const original=await readState();let held=false,release,arrived;
    const gate=new Promise(resolve=>release=resolve),requested=new Promise(resolve=>arrived=resolve);
    await page.route(url=>url.pathname.endsWith('/api/state'),async route=>{
      if(held){arrived();await gate;}await route.continue();
    });
    const delayedFrame=kind==='standard'?source.replace('prepareFrame(t){','async prepareFrame(t){await new Promise(resolve=>setTimeout(resolve,800));'):source.replace('useTime}','useTime,useFrame}').replace('component(){return','component(){useFrame(async()=>{await new Promise(resolve=>setTimeout(resolve,800));},[]);return');
    held=true;await writeFile(file,delayedFrame.replace("'red'","'green'"));await requested;
    const prepared=await f.until(async()=>{const value=await readState();return value.sourceCurrent&&value.buildId!==original.buildId?value:null;},'updated source prepared while interactive view is delayed');
    let settled=false;const seek=f.run('studio','seek','0.75','--project',project).finally(()=>settled=true);void seek.catch(()=>{});
    try{
      // Reading the pending view confirms it is still old; the new host keeps
      // this one control waiting instead of making the author issue it again.
      await f.until(async()=>{const value=await f.run('studio','sessions','--project',project);return value.sessions.some(view=>view.purpose==='interactive'&&view.state.buildId===original.buildId);},'view remains on old work');
      assert.equal(settled,false);
      held=false;release();const receipt=await seek;
      assert.equal(receipt.state.buildId,prepared.buildId);assert.equal(receipt.state.generation,prepared.generation);
      assert.equal(receipt.state.preview.displayed.time,0.75);assert.equal(receipt.state.preview.displayed.buildId,prepared.buildId);
      assert.equal((await f.run('studio','play','--project',project)).state.playback.playing,true);
      await writeFile(file,'export default function( {');
      await f.until(async()=>{const value=await readState();return value.error&&value.sourceCurrent===false;},'invalid updated source reported');
      const paused=await f.run('studio','pause','--project',project);assert.equal(paused.state.playback.playing,false);assert.notEqual(paused.state.playback.starting,true);
      const zoomed=await f.run('studio','control','--project',project,'--json',JSON.stringify({operation:{type:'timeline',operation:{type:'zoom',pixelsPerSecond:1000,anchorPixel:0}}}));
      assert.equal(zoomed.state.buildId,prepared.buildId,'view navigation remains usable on the last valid preview');
      if(kind==='pro')assert.equal(zoomed.state.timeline.pixelsPerSecond,1000);
      await assert.rejects(f.run('studio','seek','1','--project',project),/Current source is not runnable|Source-contract migration/);
    }finally{held=false;release();await seek.catch(()=>{});await page.close();await f.run('close',project);}
  }
});
