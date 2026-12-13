import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nativeFixture,openBrowserPage,sessionApi} from './native-harness.mjs';
import {testTone} from './synthetic-media.mjs';

for(const withAudio of [false,true])test(`Standard recovers a lost preview channel without refreshing, bounds retries and accepts a new Play (audio=${withAudio})`, {timeout:120000}, async t=>{
  const f=await nativeFixture(t,'standard-preview-recovery');
  const session=await f.standardProject('project',{
    config:{width:320,height:180,duration:120,fps:30,...(withAudio?{audio:[{src:'assets/tone.wav',loop:true,duration:120}]}:{})},
    scene:`export default function createScene({root}){
    root.style.background='#182a43';root.style.color='white';
    return {prepareFrame(time){root.textContent=time.toFixed(3);},dispose(){root.replaceChildren();}};
  }`,
    files:withAudio?{'assets/tone.wav':testTone({seconds:.1,amplitude:1200})}:{},
  });
  const api=sessionApi(session);
  const {page,errors}=await openBrowserPage(t,{
    viewport:{width:1280,height:800},
    locale:'zh-CN',
    initScript:()=>{
      if(window===window.top){
        window.testDocumentId=crypto.randomUUID();window.fastPreviewDeadlines=false;
        const original=window.setTimeout;
        window.setTimeout=function(callback,delay,...args){
          if(window.fastPreviewDeadlines){if(delay===60000)delay=600;else if(delay===30000)delay=3000;}
          return original(callback,delay,...args);
        };
      }else{
        window.addEventListener('message',event=>{
          if(event.data?.type==='connect'&&event.data?.protocol==='mh-standard-preview-v1')window.testPreviewPort=event.ports[0];
        });
      }
    },
  });
  let loads=0;
  page.on('request',request=>{if(request.isNavigationRequest()&&new URL(request.url()).pathname.includes('/preview/'))loads++;});
  await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
  const documentId=await page.evaluate(()=>window.testDocumentId),initial=await api.state();
  const report=async()=>(await api.get('/studio/sessions')).sessions.find(view=>view.state?.playback)?.state;
  const currentHost=()=>page.frames().find(frame=>new URL(frame.url()).hostname==='localhost'&&new URL(frame.url()).pathname.includes('/preview/'));
  const disconnect=async()=>{
    await currentHost().evaluate(()=>{if(!window.testPreviewPort)throw new Error('Missing preview channel');window.testPreviewPort.close();});
  };
  const play=page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]');
  let release;
  const held=new Promise(resolve=>{release=resolve;});t.after(()=>release());
  await page.route('**/preview/*',async route=>{if(route.request().isNavigationRequest())await held;await route.continue();});
  await disconnect();await page.evaluate(()=>{window.fastPreviewDeadlines=true;});await play.click();
  await page.waitForSelector('main[data-preview-recovering="true"]');
  assert.equal(await page.locator('iframe[data-mh-preview]').count(),1);
  const layers=await page.locator('.standard-scene-layer').evaluateAll(nodes=>nodes.map(node=>({visibility:getComputedStyle(node).visibility,opacity:getComputedStyle(node).opacity})));
  assert.deepEqual(layers,[{visibility:'visible',opacity:'0'}],'the previous scene is detached before its transparent replacement loads');
  await page.locator('[data-monitor-state="loading"]').waitFor();
  assert.equal(await page.locator('main').getAttribute('data-preview-current'),'false');
  assert.equal(await play.getAttribute('data-playing'),'true','The pending play intent remains cancellable in the transport');
  await f.until(async()=>!(await report()).playback.playing,'Playback waits for the replacement');
  release();await page.waitForSelector('main:not([data-preview-recovering])');
  await f.until(async()=>{const state=await report();return state.playback.playing&&!state.playback.starting&&state.preview.displayed.time>.7;},'The original play intent resumes after a new complete frame',10000).catch(async error=>{
    throw new Error(`${error.message}: ${JSON.stringify({state:await report(),loads,errors,preview:await page.locator('main').evaluate(node=>({...node.dataset}))})}`);
  });
  assert.equal(loads,2);assert.equal(await page.locator('iframe[data-mh-preview]').count(),1);
  assert.equal(await page.evaluate(()=>window.testDocumentId),documentId);
  await play.click();await f.until(async()=>!(await report()).playback.playing,'Pause after recovery');
  await page.unrouteAll({behavior:'wait'});

  await page.route('**/preview/*',route=>route.request().isNavigationRequest()?route.fulfill({contentType:'text/html',body:'<!doctype html><title>Unresponsive preview</title>'}):route.continue());
  await disconnect();await play.click();
  await page.waitForSelector('main[data-preview-error]');
  const failedLoads=loads;assert.equal(failedLoads,3);
  await page.waitForTimeout(3500);assert.equal(loads,failedLoads,'A permanent failure must not loop');
  assert.equal((await report()).playback.playing,false);
  assert.equal(await page.evaluate(()=>window.testDocumentId),documentId);
  await page.unrouteAll({behavior:'wait'});
  await page.evaluate(()=>{window.fastPreviewDeadlines=false;});await play.click();
  await f.until(async()=>{const state=await report();return state.playback.playing&&!state.preview.error;},'An explicit Play retries without reloading the document');
  await page.waitForFunction(()=>document.querySelectorAll('iframe[data-mh-preview]').length===1);
  assert.equal(loads,4);assert.equal(await page.evaluate(()=>window.testDocumentId),documentId);
  const final=await api.state();
  assert.equal(final.sourceHash,initial.sourceHash);assert.deepEqual(final.document,initial.document);
  assert.deepEqual(errors,[]);
});
