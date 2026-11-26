import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture,selectExportFormat} from './native-harness.mjs';

async function assertOpeningReflection(note) {
  assert(await note.evaluate(node=>{
    const rim=node.getAnimations({subtree:true}).find(a=>a.effect?.target===node&&a.effect.pseudoElement==='::before');
    if(!rim)return false;
    const {delay,duration,iterations}=rim.effect.getTiming();
    rim.pause();rim.currentTime=delay+duration*.45;
    const moving=getComputedStyle(node,'::before').backgroundImage;
    rim.finish();
    const settled=getComputedStyle(node,'::before').backgroundImage;
    return iterations===1&&moving!==settled&&settled!=='none';
  }),'the glass reflection travels once and settles on a visible rim');
}

test('Standard supports normal keyboard editing and retains marker focus and completion feedback', {timeout:120000}, async t=>{
  const f=await nativeFixture(t,'standard-usability');
  const project=join(f.root,'project');await f.run('new',project);const session=await f.run('open',project);
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN',reducedMotion:'no-preference'});await page.addInitScript(()=>{window.showSaveFilePicker=undefined;});await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
  const api=session.sessionUrl+'/api';
  const request=async(path,body)=>{const response=await fetch(api+'/'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await response.json();assert(response.ok,JSON.stringify(value));return value;};
  const input=page.getByLabel('Time (seconds)',{exact:true}),timeBox=await input.boundingBox();
  const x=timeBox.x+timeBox.width/2,y=timeBox.y+timeBox.height/2;
  await page.mouse.move(x,y);await page.mouse.down();
  try{
    await page.mouse.move(x+24,y);
    // Check the displayed frame while the button is still held, not just the field's draft.
    await page.waitForFunction(()=>Number(document.querySelector('main[data-preview-current="true"]')?.dataset.previewTime)>.1);
  }finally{await page.mouse.up();}
  await input.focus();await input.press('ControlOrMeta+A');await input.pressSequentially('1.25');await input.press('Enter');
  await page.waitForSelector('main[data-preview-time="1.25"]');assert.equal(await input.inputValue(),'1.25');
  // Enter keyboard navigation after the mouse drag, as a user tabbing to the menu would.
  await page.keyboard.press('Tab');
  const projectButton=page.locator('[data-telemetry-id="topbar.project-menu"]');await projectButton.press('Space');await page.getByRole('menu').waitFor({state:'visible'});
  // The shared modal menu hides background controls from the accessibility
  // tree; Space must still leave the transport paused while opening it.
  assert.equal(await page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').count(),1);
  await page.keyboard.press('Escape');await f.until(()=>projectButton.evaluate(node=>node===document.activeElement),'project menu returns keyboard focus');
  // Clicking into To Agent starts a note at the current moment: a draft marker appears on the
  // timeline at the playhead, a thread runs to it from a lit dot under the bar, and nothing is
  // saved until the note is sent.
  const compose=page.locator('[data-telemetry-id="markers.compose"]'),beforeDraft=(await request('state')).document;
  await page.getByText('TO AGENT',{exact:true}).click();
  assert(await compose.evaluate(node=>node===document.activeElement),'clicking To Agent puts the caret in the note');
  await page.keyboard.type('A timed draft');
  const link=page.locator('[data-timeline-link]'),draft=page.locator('[data-time-marker-draft]');
  await link.waitFor({state:'visible'});await draft.first().waitFor();
  assert.equal(await link.getAttribute('data-timeline-link'),'under');
  // The dot stays on the bottom centre of the bar; the other end follows the draft at the playhead.
  const reachesDraft=()=>link.evaluate(svg=>{
   const path=svg.querySelector('path');
   if(!path?.getAttribute('d'))return false;
   const screen=path.getScreenCTM(),end=path.getPointAtLength(path.getTotalLength()).matrixTransform(screen);
   if(svg.dataset.timelineLink==='under'){
    const start=path.getPointAtLength(0).matrixTransform(screen),dot=svg.querySelector('circle').getBoundingClientRect(),bar=svg.parentElement.querySelector('.studio-agent-pair').getBoundingClientRect();
    if(Math.hypot(start.x-(dot.left+dot.width/2),start.y-(dot.top+dot.height/2))>=1||Math.hypot(start.x-(bar.left+bar.width/2),start.y-bar.bottom)>=1)return false;
   }
   const mark=[...svg.parentElement.querySelectorAll('[data-time-marker-draft]')].find(node=>node.getBoundingClientRect().height>0);
   const tip=mark?.querySelector('.studio-mark-tip')?.getBoundingClientRect(),plate=mark?.querySelector('.studio-mark-body')?.getBoundingClientRect();
   return Boolean(tip&&plate)&&Math.hypot(end.x-(tip.left+tip.width/2),end.y-plate.top)<1.5;
  });
  await f.until(reachesDraft,'the guide connects the bottom centre of the bar to the draft marker');
  const draftAt=await draft.first().evaluate(node=>node.getBoundingClientRect().left+node.getBoundingClientRect().width/2),
   headAt=await page.locator('.studio-standard-playhead').evaluate(node=>node.getBoundingClientRect().left+node.getBoundingClientRect().width/2);
  assert(Math.abs(draftAt-headAt)<1.5,'the draft marker sits at the current moment');
  await page.getByRole('button',{name:'收起时间线',exact:true}).click();
  await f.until(reachesDraft,'the guide follows the draft into the playback bar');
  await page.getByRole('button',{name:'展开时间线',exact:true}).click();
  assert.deepEqual((await request('state')).document,beforeDraft);
  await compose.fill('');await compose.press('Escape');await link.waitFor({state:'detached'});
  assert.equal(await draft.count(),0,'an emptied draft is dropped');
  await projectButton.click();await page.locator('[data-telemetry-id="topbar.theme"]').click();
  await page.locator('[data-studio-shell][data-studio-theme="light"]').waitFor();
  // 点选标记, then a click on the picture: the card opens there to take the note.
  await page.locator('[data-telemetry-id="markers.point"]').click();
  const stage=page.locator('.standard-stage');await stage.click({position:{x:60,y:40}});
  await f.until(()=>page.locator('.studio-point-note [data-telemetry-id="markers.compose"]').evaluate(node=>node===document.activeElement),'a placed point opens its note on the picture');
  await assertOpeningReflection(page.locator('.studio-point-note-body'));
  await f.until(reachesDraft,'the picture note is tied to its moment on the timeline');
  // from the picked point itself
  assert.equal(await link.getAttribute('data-timeline-link'),'point');
  assert(await link.evaluate(svg=>{const path=svg.querySelector('path'),start=path.getPointAtLength(0),box=svg.parentElement.getBoundingClientRect(),point=document.querySelector('.studio-pending-point').getBoundingClientRect();
   return Math.abs(start.x-(point.left-box.left))<1.5&&Math.abs(start.y-(point.top-box.top))<4;}),'the thread leaves from the picked point');
  assert.equal(await page.locator('[data-telemetry-id="markers.point"]').getAttribute('aria-pressed'),'false','pointing ends after one point');
  await compose.pressSequentially('Check title');await compose.press('Enter');
  const flag=page.locator('.studio-time-marker[data-time-marker-id]').first();await flag.waitFor();
  assert.equal(await page.locator('.studio-canvas-marker[data-time-marker-id]').count(),1,'the placed point is on the picture');
  // Picture and timeline share the numbered glass card; hovering opens the card itself to show the note.
  const pictureFlag=page.locator('.studio-canvas-marker[data-time-marker-id]');
  assert.match(await pictureFlag.locator('.studio-mark-body>b').textContent(),/^\d{2}$/);
  const opened=locator=>locator.locator('.studio-mark-body').evaluate(node=>node.getBoundingClientRect().width>40&&getComputedStyle(node.querySelector('.studio-mark-note')).opacity==='1');
  await pictureFlag.hover();await f.until(()=>opened(pictureFlag),'the picture card opens on hover');
  await projectButton.hover();await f.until(async()=>!await opened(pictureFlag),'the picture card closes when the pointer leaves');
  const savedId=await flag.getAttribute('data-time-marker-id');
  await f.until(async()=>(await request('state')).document.timeMarkers?.[savedId]?.notes==='Check title','the point is saved before comparing hover state');
  const savedBeforeHover=(await request('state')).document;
  await flag.hover();await f.until(()=>opened(flag),'the timeline card opens on hover');
  assert.equal(await page.getByLabel('AI 标记信息',{exact:true}).count(),0,'hover opens no separate preview');
  assert.deepEqual((await request('state')).document,savedBeforeHover);
  await projectButton.hover();await f.until(async()=>!await opened(flag),'the timeline card closes when the pointer leaves');
  // A picture mark opens in place, tied by a thread to its moment on the timeline.
  await pictureFlag.click();await page.locator('[data-telemetry-id="markers.quick-edit"] .studio-point-note').waitFor();
  await assertOpeningReflection(page.locator('.studio-quick-edit .studio-point-note-body'));
  await page.locator('[data-timeline-link="point"]').waitFor({state:'visible'});
  await page.keyboard.press('Escape');await page.locator('[data-telemetry-id="markers.quick-edit"]').waitFor({state:'detached'});
  await link.waitFor({state:'detached'});
  await flag.focus();await page.waitForTimeout(900);assert(await flag.evaluate(node=>node===document.activeElement));
  await page.keyboard.press('Enter');
  // The marker opens in place with its note; the full form is one step further, in 修改单.
  const quick=page.locator('[data-telemetry-id="markers.quick-edit"] .studio-point-note');await quick.waitFor();assert.equal(await quick.getByLabel('AI 标记评论',{exact:true}).inputValue(),'Check title');
  assert.equal(await link.count(),0,'a mark opened on the timeline already stands on its moment');
  await page.keyboard.press('Escape');await quick.waitFor({state:'detached'});
  await page.locator('.studio-note [data-telemetry-id="markers.manager.edit"]').first().click();
  const comment=page.getByLabel('AI 标记评论',{exact:true});await comment.waitFor();assert.equal(await comment.inputValue(),'Check title');
  // Keep it after completion so the confirmation stays visible on its card.
  await page.locator('.studio-note-editor [data-telemetry-id="markers.details.keep"]').click();
  await page.locator('.studio-note-editor [data-telemetry-id="markers.save"]').click();await comment.waitFor({state:'detached'});
  let state=await request('state');const marker=Object.values(state.document.timeMarkers)[0];assert.equal(marker.onResolve,'keep');assert(marker.anchor);
  await request('markers',{operation:'complete',expectedRevision:state.document.revision,completions:[{id:marker.id,requestVersion:marker.requestVersion,summary:'Title corrected'}]});
  // 修改单 shows what is still pending first; a completed request is under 全部 or 已完成.
  await page.locator('[data-telemetry-id="notes.filter.all"]').click();
  await page.locator('.studio-note-summary',{hasText:'Title corrected'}).waitFor();
  await page.locator('.studio-canvas-marker[data-done] .studio-marker-token-check').waitFor();
  state=await request('state');await request('markers',{operation:'upsert',expectedRevision:state.document.revision,markers:[{id:'future',timeSpace:'project',start:99,label:'Future scene'}]});
  await page.getByRole('button',{name:'编辑 AI 标记：Future scene',exact:true}).waitFor();assert.equal(await page.locator('[data-time-marker-id="future"]').count(),0);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.getByRole('button',{name:'导出视频',exact:true}).click();await selectExportFormat(page,'png');
  assert.equal(await page.getByLabel('画面时间（秒）',{exact:true}).inputValue(),'1.25');assert.equal(await page.getByLabel('导出终点（秒）',{exact:true}).count(),0);
  await page.getByRole('button',{name:'开始导出',exact:true}).click();await page.keyboard.press('m');
  await page.getByRole('link',{name:'下载导出文件',exact:true}).waitFor();assert.equal(await comment.count(),0);
  assert.equal(await page.locator('[data-telemetry-id="markers.point"]').getAttribute('aria-pressed'),'false','M does nothing while an export holds the editor');
  state=await request('state');assert.equal(state.export.request.start,1.25);assert.equal(state.export.request.format,'png');
  await page.locator('[data-telemetry-id="studio.export-panel.settings"]').click();await selectExportFormat(page,'mp4');
  await page.getByLabel('导出起点（秒）',{exact:true}).fill('1.5');await page.getByLabel('导出起点（秒）',{exact:true}).press('Tab');assert(await page.getByText('选区时长：2.5 秒',{exact:true}).isVisible());
});
