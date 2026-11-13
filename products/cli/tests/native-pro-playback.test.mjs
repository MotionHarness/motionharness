import assert from 'node:assert/strict';
import { test } from 'node:test';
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

test('Pro waits for real audio startup, retains a failed play through seek and recovers with monitor Retry', {timeout:180000}, async t=>{
  const f=await nativeFixture(t,'pro-playback');
  const project=await f.project('project',`import {defineComponent,defineComposition} from '@motionharness/sdk';
    const Scene=defineComponent({id:'scene',parameters:{},component:()=> <div style={{width:'100%',height:'100%',background:'blue'}}/>});
    export default defineComposition({id:'playback',component:Scene,width:320,height:180,duration:3,fps:30});`,{'tone.wav':tone()});
  const state=await f.run('inspect','--view','full','--project',project.directory);
  const imported=await f.run('asset','import',join(project.directory,'tone.wav'),'--project',project.directory);
  await f.run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:state.document.rootInstanceId,asset:imported.reference.$asset,duration:3}),'--project',project.directory);
  const api=project.sessionUrl+'/api';
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>{
    const resume=AudioContext.prototype.resume;window.resumeMode='blocked';window.resumeCalls=0;window.resumeReleases=[];
    AudioContext.prototype.resume=function(){window.resumeCalls++;if(window.resumeMode==='blocked')return new Promise(resolve=>window.resumeReleases.push(resolve));return resume.call(this);};
  });
  let reports=0;page.on('request',request=>{if(request.url().endsWith('/studio/report'))reports++;});
  await page.goto(project.url);await page.waitForSelector('[data-preview-current="true"]');
  const sessions=async()=>await(await fetch(api+'/studio/sessions')).json();
  await f.until(async()=> (await sessions()).sessions.some(view=>view.state?.playback),'Pro Studio report');
  const control=async(type,extra={})=>{const response=await fetch(api+'/studio/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:{type:'playback',operation:{type,...extra}}})});return {status:response.status,body:await response.json()};};
  const before=reports;
  await assert.rejects(f.run('studio','play','--project',project.directory),error=>{assert.match(error.message,/点击/);assert.doesNotMatch(error.message,/acknowledgement timed out/);return true;});
  assert(reports-before>=3,'Audio startup must not hold the heartbeat');
  assert.equal(await page.evaluate(()=>window.resumeCalls),1);
  const failed=(await sessions()).sessions[0].state.playback;assert.equal(failed.playing,false);assert.match(failed.error,/点击/);
  assert.equal((await control('seek',{time:.2})).status,200);
  const sought=(await sessions()).sessions[0].state.playback;assert.equal(sought.time,.2);assert.equal(sought.error,failed.error);assert.deepEqual(sought.lastFailure,failed.lastFailure);
  await page.evaluate(()=>{window.resumeMode='normal';window.resumeReleases.splice(0).forEach(resolve=>resolve());});
  await page.locator('[data-telemetry-id="monitor.retry"]').click();
  await f.until(async()=>{const state=(await sessions()).sessions[0].state.playback;return state.playing&&!state.starting&&state.time>.3&&!state.error;},'Pro monitor Retry starts the audio clock');
  await page.locator('[data-monitor-state="error"]').waitFor({state:'detached'});
  const recovered=(await sessions()).sessions[0].state.playback;assert.deepEqual(recovered.lastFailure,failed.lastFailure);
  assert.equal((await f.run('studio','pause','--project',project.directory)).state.playback.playing,false);assert.deepEqual(errors,[]);
});
