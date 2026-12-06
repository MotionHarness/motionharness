import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

function tone(){const rate=48000,n=rate*4,b=Buffer.alloc(44+n*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);for(let i=0;i<n;i++)b.writeInt16LE(Math.round(Math.sin(i*440*2*Math.PI/rate)*900),44+i*2);return b;}

test('Standard notes persist attachments, ranges, types and batch policy; export preview owns its clock and audio', {timeout:120000},async t=>{
 const f=await nativeFixture(t,'standard-dialog-contracts'),project=join(f.root,'project');await f.run('new',project);
 await writeFile(join(project,'tone.wav'),tone());const config=JSON.parse(await readFile(join(project,'mh.json'),'utf8'));config.audio=[{src:'tone.wav',duration:4}];await writeFile(join(project,'mh.json'),JSON.stringify(config));
 const session=await f.run('open',project),api=session.sessionUrl+'/api';
 const request=async(path,body)=>{const response=await fetch(api+'/'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await response.json();assert(response.ok,JSON.stringify(value));return value;};
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'}),errors=[];page.on('pageerror',error=>errors.push(String(error)));
 await page.addInitScript(()=>{window.showSaveFilePicker=undefined;});await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
 // A note written in the To Agent row becomes a marker at the current time; its card in 修改单 edits the rest.
 const compose=page.locator('[data-telemetry-id="markers.compose"]');
 await compose.fill('Preserve this attachment and interval');
 await page.locator('.studio-agent-input [data-telemetry-id="markers.attachment.file"]').setInputFiles({name:'reference.txt',mimeType:'text/plain',buffer:Buffer.from('A real marker attachment')});
 await page.locator('[data-telemetry-id="markers.compose.save"]:enabled').waitFor();await compose.press('Enter');
 const card=page.locator('.studio-note').first();await card.waitFor();
 await card.locator('[data-telemetry-id="markers.manager.edit"]').click();
 await card.locator('[data-telemetry-id="markers.delete"]:enabled').waitFor();
 await page.getByLabel('AI 标记时间',{exact:true}).fill('0.5');await page.getByLabel('AI 标记范围时长',{exact:true}).fill('0.75');
 await card.locator('[data-telemetry-id="markers.type.rename"]').click();await page.getByLabel('AI 标记类型名称',{exact:true}).fill('需要调整');await card.locator('[data-telemetry-id="markers.save"]').click();await card.locator('.studio-note-editor').waitFor({state:'detached'});
 let state=await request('state'),marker=Object.values(state.document.timeMarkers)[0];assert.equal(marker.start,.5);assert.equal(marker.end,1.25);assert.equal(marker.onResolve,'delete');assert.equal(marker.notes,'Preserve this attachment and interval');assert.equal(marker.number,1);assert.equal(state.document.markerTypes[marker.color],'需要调整');assert.equal(marker.attachments[0].name,'reference.txt');
 const attachment=await fetch(api+'/assets/'+marker.attachments[0].$asset);assert.equal(await attachment.text(),'A real marker attachment');
 assert.match(marker.screenshot.name,/^marked-frame-/,'manual attachments retain separate frame context');
 const flag=page.locator(`.studio-time-marker[data-time-marker-id="${marker.id}"]`);assert.equal(await flag.getAttribute('data-interval'),'true');await flag.click();
 // A clicked marker opens in place; the conflict-aware full form is in 修改单.
 await page.locator('[data-telemetry-id="markers.quick-edit"] .studio-point-note').waitFor();await page.keyboard.press('Escape');
 await page.locator('[data-telemetry-id="markers.quick-edit"]').waitFor({state:'detached'});
 await card.locator('[data-telemetry-id="markers.manager.edit"]').click();
 const comment=page.getByLabel('AI 标记评论',{exact:true});await comment.fill('Unsaved local draft');
 state=await request('state');await request('markers',{operation:'upsert',expectedRevision:state.document.revision,markers:[{id:marker.id,notes:'External update'}]});
 await page.getByRole('alert').filter({hasText:'草稿已保留'}).waitFor();assert.equal(await comment.inputValue(),'Unsaved local draft');
 await page.locator('[data-telemetry-id="markers.reload"]').click();assert.equal(await comment.inputValue(),'External update');
 await card.locator('[data-telemetry-id="markers.save"]').click();await card.locator('.studio-note-editor').waitFor({state:'detached'});
 await page.locator('[data-telemetry-id="markers.settings"]').click();await page.getByLabel('显示时间线 AI 标记',{exact:true}).uncheck();assert.equal(await page.locator('.studio-time-marker').count(),0);await page.getByLabel('显示时间线 AI 标记',{exact:true}).check();
 assert.equal(await page.locator('[data-telemetry-id="markers.settings.default-policy"]').count(),0);
 await page.locator('[data-slot="select-content"]').waitFor({state:'detached'});
 await page.locator('.studio-notes-settings').getByRole('button',{name:'完成',exact:true}).click();await page.locator('.studio-notes-settings').waitFor({state:'hidden'});
 // A second note, then both cards selected together for a batch policy.
 await compose.fill('Second request');await compose.press('Enter');await page.locator('.studio-note').nth(1).waitFor();
 const second=await f.until(async()=>Object.values((await request('state')).document.timeMarkers).find(item=>item.id!==marker.id),'second note saved');assert.equal(second.number,2);assert.equal(second.onResolve,'delete','each new note starts with auto-resolution');
 assert.equal(second.screenshot.name,`marked-frame-${Number(second.start.toFixed(3))}s.jpg`);assert.equal(second.attachments,undefined);
 const jpeg=new Uint8Array(await (await fetch(api+'/assets/'+second.screenshot.$asset)).arrayBuffer());assert.deepEqual([...jpeg.slice(0,2)],[0xff,0xd8]);
 await page.locator(`.studio-note[data-note-id="${marker.id}"] [data-telemetry-id="markers.manager.edit"]`).click();
 await page.locator(`.studio-note[data-note-id="${second.id}"] [data-telemetry-id="markers.manager.edit"]`).click({modifiers:['Shift']});
 await page.locator('.studio-notes-batch [data-telemetry-id="markers.manager.keep"]').click();
 await f.until(async()=>Object.values((await request('state')).document.timeMarkers).every(item=>item.onResolve==='keep'),'batch retention enabled');
 await f.until(async()=>await page.locator('.studio-notes-batch [data-telemetry-id="markers.manager.keep"]').getAttribute('aria-checked')==='true','batch retention painted');
 await page.locator('.studio-notes-batch [data-telemetry-id="markers.manager.keep"]').click();
 await f.until(async()=>{const markers=(await request('state')).document.timeMarkers;return markers[marker.id].onResolve==='delete'&&markers[second.id].onResolve==='delete';},'batch policy persisted');
 const mainTime=await page.locator('main[data-preview-time]').getAttribute('data-preview-time');
 await page.getByRole('button',{name:'导出视频',exact:true}).click();await page.locator('.studio-export-preview-viewport[aria-busy="false"]').waitFor();
 await page.locator('[data-telemetry-id="export.preview.play"]').click();
 await f.until(async()=>await page.locator('.studio-export-preview-state,.studio-export-live-preview [role="status"]').innerText().then(value=>/画面时间/.test(value)&&!value.includes('：0 秒')),'independent export preview advances with real audio');
 assert.equal(await page.locator('main[data-preview-time]').getAttribute('data-preview-time'),mainTime);
 assert.equal(await page.locator('.studio-export-deck-controls [role="alert"]').count(),0);
 await page.getByRole('button',{name:'暂停预览',exact:true}).click();
 await page.getByRole('button',{name:'放大预览',exact:true}).click();await page.locator('.studio-export-preview-dialog .studio-export-preview-viewport[aria-busy="false"]').waitFor();await page.locator('.studio-export-preview-dialog').evaluate(node=>Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{}))));await page.keyboard.press('Escape');await page.locator('.studio-export-preview-dialog').waitFor({state:'hidden'});
 await page.getByRole('button',{name:'取消',exact:true}).click();await page.locator('.studio-export-dialog').waitFor({state:'hidden'});assert.equal(await page.locator('.studio-export-live-preview').count(),0);
 assert.deepEqual(errors,[]);
});
