import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeFixture } from './native-harness.mjs';
const source=`import {defineComponent,defineComposition} from '@motionharness/sdk';const Scene=defineComponent({id:'perf',parameters:{},component(){return <div style={{width:320,height:180,background:'#79abdc'}}>Performance</div>;}});export default defineComposition({id:'perf',component:Scene,width:320,height:180,fps:10,duration:10});`;
test('ordinary exports collect complete frame timings, leave disabled jobs untouched, retain partial cancellation and reopen reports',{timeout:180000},async t=>{
 const f=await nativeFixture(t,'export-performance');f.env.MH_PERF='0';const p=await f.project('project',source);
 const post=async(path,body)=>{const r=await fetch(p.url+p.api+'/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
 const start=async(recordPerformance,duration=.5,format='mp4')=>{
  const state=await f.run('inspect','--view','full','--project',p.directory);
  return post('exports/start',{recordPerformance,expectedRevision:state.document.revision,expectedBuildId:state.buildId,request:{format,width:320,height:180,fps:10,start:1,duration,quality:'high'}});
 };
 const finish=async job=>f.until(async()=>{const s=await(await fetch(`${p.url}${p.api}/exports/${job.id}/state`)).json();return !s.locked&&s;},'export complete',60000);
 const first=await start(true);assert.equal((await finish(first)).phase,'completed');
 const report=await(await fetch(`${p.url}${p.api}/exports/${first.id}/performance`)).json();
 assert.equal(report.status,'completed');assert.equal(report.frames.length,5);assert(report.totalMs>0);assert(report.outputBytes>0);assert(report.environment.browser.includes('Chrome'));assert(report.environment.cliBuild.length===64);
 for(const [index,row]of report.frames.entries()){
  assert.equal(row.index,index);assert.equal(row.time,1+index/10);
  for(const key of ['totalMs','prepareMs','reactMs','readyMs','captureMs','hostCaptureMs','queueWaitMs','submitMs','pngBytes'])assert(Number.isFinite(row[key])&&row[key]>=0,`${key}: ${JSON.stringify(row)}`);
  assert.equal(report.environment.exportPipeline,'native-ffmpeg');assert.equal(row.encodedAtMs,undefined);assert(row.captureMs>=row.hostCaptureMs);
 }
 const unauthorized=await fetch(`${p.url}${p.api}/exports/${first.id}/performance`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({runner:'wrong',frames:[],stages:{}})});assert.equal(unauthorized.status,409);
 await f.run('close',p.directory);const reopened=await f.run('open',p.directory);
 assert.deepEqual(await(await fetch(`${reopened.url}${reopened.api}/exports/${first.id}/performance`)).json(),report);Object.assign(p,reopened);
 const plain=await start(false);assert.equal((await finish(plain)).phase,'completed');assert.equal((await fetch(`${p.url}${p.api}/exports/${plain.id}/performance`)).status,409);
 const png=await start(true,.1,'png');assert.equal((await finish(png)).phase,'completed');
 const pngReport=await(await fetch(`${p.url}${p.api}/exports/${png.id}/performance`)).json();assert.equal(pngReport.frames.length,1);assert(pngReport.frames[0].totalMs>0);assert.equal(pngReport.frames[0].encodedAtMs,undefined);
 for(const format of ['apng','wav']){
  const job=await start(true,.2,format);assert.equal((await finish(job)).phase,'completed');
  const measured=await(await fetch(`${p.url}${p.api}/exports/${job.id}/performance`)).json();
  assert.equal(measured.environment.exportPipeline,'native');assert.equal(measured.expectedFrames,format==='wav'?0:2);
  assert.equal(measured.frames.length,measured.expectedFrames);
  if(format==='wav'){assert(measured.stages.audioMixMs>0);assert.equal(measured.stages.firstCaptureMs,undefined);assert.equal(measured.outputBytes,44+9600*6);}
  else {assert(measured.frames.every(frame=>frame.submitMs>=0&&frame.totalMs>0&&frame.encodedAtMs===undefined));}
 }
 const cancelled=await start(true,8);
 await f.until(async()=>{const r=await(await fetch(`${p.url}${p.api}/exports/${cancelled.id}/performance`)).json();return r.frames?.length>=2;},'partial frames',30000);
 await post(`exports/${cancelled.id}/cancel`,{});assert.equal((await finish(cancelled)).phase,'cancelled');
 const partial=await(await fetch(`${p.url}${p.api}/exports/${cancelled.id}/performance`)).json();assert.equal(partial.status,'cancelled');assert(partial.frames.length>0&&partial.frames.length<80);
 await f.run('project','rename','Editable after export','--project',p.directory);
 const faultSource=source.replace('defineComponent,defineComposition','defineComponent,defineComposition,useTime').replace('component(){return','component(){if(useTime()>1.29&&useTime()<1.31)throw new Error("intentional frame fault");return');
 const faultProject=await f.project('fault-project',faultSource);Object.assign(p,faultProject);
 const failed=await start(true);assert.equal((await finish(failed)).phase,'failed');
 const failedReport=await(await fetch(`${p.url}${p.api}/exports/${failed.id}/performance`)).json();assert.equal(failedReport.status,'failed');assert(failedReport.frames.length>0);assert.match(failedReport.error,/intentional frame fault/);

});

test('normal hosts hide diagnostics until the shortcut and record only explicitly enabled exports',{timeout:90000},async t=>{
 const f=await nativeFixture(t,'performance-shortcut');f.env.MH_PERF='0';
 const p=await f.project('project',source);
 assert.equal(Boolean((await f.run('inspect','--view','full','--project',p.directory)).export?.locked),false);
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable(),env:f.env});t.after(()=>browser.close());
 const page=await browser.newPage();await page.goto(p.url);await page.locator('[data-telemetry-id="toolbar.export"]').waitFor();
 assert.equal(await page.locator('[data-telemetry-id="performance.open"]').count(),0);
 await page.locator('[data-telemetry-id="toolbar.export"]').click();
 assert.equal(await page.getByText('性能报告',{exact:true}).count(),0);
 assert.equal(await page.getByRole('checkbox',{name:/记录性能/}).count(),0);
 await page.keyboard.press('Escape');
 await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
 await page.locator('[data-project-menu-group="help"]').press('ArrowRight');
 const toggle=page.locator('[data-telemetry-id="topbar.performance"]');assert.equal(await toggle.getAttribute('aria-checked'),'false');
 assert(['⌘⌥⇧P','Ctrl+Alt+Shift+P'].includes(await toggle.locator('[data-slot="dropdown-menu-shortcut"]').textContent()));
 await toggle.click();
 await page.locator('[data-telemetry-id="performance.open"]').click();
 await f.run('studio','seek','9.2','--project',p.directory);
 await page.locator('[data-telemetry-id="performance.start-current"]').click();
 await page.waitForTimeout(1100);
 await page.locator('[data-telemetry-id="performance.open"]').click();await page.getByTestId('performance-report').waitFor();
 const previewDownload=page.waitForEvent('download');await page.locator('[data-telemetry-id="performance.export"]').click();
 const previewFile=join(f.root,'pro-preview-performance.json');await(await previewDownload).saveAs(previewFile);
 const preview=JSON.parse(await readFile(previewFile,'utf8'));
 assert.equal(preview.context.projectType,'pro');assert.equal(preview.context.sampleStartTime,9.2);
 assert(preview.preview.commits>0&&preview.preview.ready>0);assert(preview.stages.some(stage=>stage.name==='preview.ready-wait'&&stage.count>0));
 await page.getByRole('tab',{name:'导出性能',exact:true}).click();
 assert.equal(await page.getByRole('switch',{name:'记录导出性能',exact:true}).getAttribute('aria-checked'),'false');
 await page.getByRole('switch',{name:'记录导出性能',exact:true}).click();
 await page.keyboard.press('Control+Alt+Shift+KeyP');
 assert.equal(await page.locator('[data-telemetry-id="performance.open"]').count(),0);
 await page.reload();await page.locator('[data-telemetry-id="toolbar.export"]').waitFor();
 assert.equal(await page.locator('[data-telemetry-id="performance.open"]').count(),0);

});
