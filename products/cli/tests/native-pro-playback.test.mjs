import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { nativeFixture, openBrowserPage, sessionApi } from './native-harness.mjs';
import { testTone } from './synthetic-media.mjs';

test('Pro waits for real audio startup, retains a failed play through seek and recovers with monitor Retry', {timeout:180000}, async t=>{
  const f=await nativeFixture(t,'pro-playback');
  const project=await f.project('project',`import {defineComponent,defineComposition} from '@motionharness/sdk';
    const Scene=defineComponent({id:'scene',parameters:{},component:()=> <div style={{width:'100%',height:'100%',background:'blue'}}/>});
    export default defineComposition({id:'playback',component:Scene,width:320,height:180,duration:3,fps:30});`,{'tone.wav':testTone({seconds:1,amplitude:1200})});
  const state=await f.run('inspect','--view','full','--project',project.directory);
  const imported=await f.run('asset','import',join(project.directory,'tone.wav'),'--project',project.directory);
  await f.run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:state.document.rootInstanceId,asset:imported.reference.$asset,duration:3}),'--project',project.directory);
  const api=sessionApi(project);
  const {page,errors}=await openBrowserPage(t,{initScript:()=>{
    const resume=AudioContext.prototype.resume;window.resumeMode='blocked';window.resumeCalls=0;window.resumeReleases=[];
    AudioContext.prototype.resume=function(){window.resumeCalls++;if(window.resumeMode==='blocked')return new Promise(resolve=>window.resumeReleases.push(resolve));return resume.call(this);};
  }});
  let reports=0;page.on('request',request=>{if(request.url().endsWith('/studio/report'))reports++;});
  await page.goto(project.url);await page.waitForSelector('[data-preview-current="true"]');
  const sessions=()=>api.get('/studio/sessions');
  await f.until(async()=> (await sessions()).sessions.some(view=>view.state?.playback),'Pro Studio report');
  const control=(type,extra={})=>api.control({type:'playback',operation:{type,...extra}});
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
