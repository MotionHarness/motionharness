import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const source=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Scene=defineComponent({id:'scene',parameters:{label:field.text({label:'Source label',default:'Original'})},component:()=> <div style={{position:'relative',width:480,height:270,background:'#132238'}}/>});
export default defineComposition({id:'canvas-text',component:Scene,width:480,height:270,fps:10,duration:1});`;

test('canvas text can be added and edited in Studio, exported and reopened without source edits',{timeout:180000},async t=>{
  const f=await nativeFixture(t,'canvas-text');
  f.env.MH_SOFTWARE_UPDATE_DIR=join(f.root,'software-updates');
  const project=await f.project('project',source),run=(...args)=>f.run(...args,'--project',project.directory);
  const inspect=()=>run('inspect','--view','full');
  const edit=async(route,input)=>{
    const state=await inspect();
    const response=await fetch(project.url+project.api+'/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...input,origin:'studio',expectedRevision:state.document.revision,expectedBuildId:state.buildId})});
    assert.equal(response.status,200,await response.clone().text());return response.json();
  };
  const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable(),env:f.env});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1500,height:1000}});page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(project.url+'/?lang=en');await page.getByRole('heading',{name:'MotionHarness Studio',exact:true}).waitFor();
  await page.locator('[data-telemetry-id="mode.pro"]').click();
  await page.locator('[data-telemetry-id="toolrail.components"]').click();
  await page.locator('[data-telemetry-id="components.text.add"]').click();
  const added=await f.until(async()=>{const state=await inspect();return state.document.instances[state.document.rootInstanceId].elements?.length===1&&state;},'text created');
  const root=added.document.rootInstanceId,id=added.document.instances[root].elements[0].$instance;
  const input=page.getByRole('textbox',{name:'Text content',exact:true}).first();
  assert(await input.evaluate(element=>element===element.ownerDocument.activeElement),'new text receives keyboard focus');
  await input.fill('自由文字\nEditable');await input.blur();
  await f.until(async()=>(await inspect()).document.instances[id].values.text==='自由文字\nEditable','text saved');
  await run('history','undo');assert.equal((await inspect()).document.instances[id].values.text,'Text');
  await run('history','redo');assert.equal((await inspect()).document.instances[id].values.text,'自由文字\nEditable');
  assert.equal(await readFile(join(project.directory,'src/project.tsx'),'utf8'),source);

  const layer=page.frameLocator('iframe[data-mh-composition-viewport]').locator(`[data-mh-preview-buffer="visible"] [data-mh-layer="${id}"]`);
  await layer.waitFor();
  const bounds=await layer.boundingBox();assert(bounds);
  const origin=(await inspect()).document.instances[id].values;
  await page.mouse.move(bounds.x+30,bounds.y+30);await page.mouse.down();
  await page.mouse.move(bounds.x+70,bounds.y+50,{steps:6});await page.mouse.up();
  await f.until(async()=>{const value=(await inspect()).document.instances[id].values;return value.x!==origin.x&&value.y!==origin.y;},'canvas text drag saved');
  const report=fileURLToPath(new URL('../../../.tmp/canvas-text-browser/',import.meta.url));await mkdir(report,{recursive:true});
  await page.screenshot({path:join(report,'studio-editing.png'),fullPage:true});

  await run('batch','--json',JSON.stringify([{type:'elements',operation:'duplicate',instanceId:id}]));
  const copied=(await inspect()).document.instances[root].elements[1].$instance;assert.notEqual(copied,id);
  await run('batch','--json',JSON.stringify([{type:'instances/delete',instanceIds:[copied]}]));
  assert.equal((await inspect()).document.instances[root].elements.length,1);

  const font=await run('asset','import',fileURLToPath(new URL('./fixtures/fonts/BarlowCondensed-Medium.ttf',import.meta.url)));
  await edit('batch',{operations:[{type:'edit',instanceId:id,parameter:'font',value:font.reference},{type:'edit',instanceId:id,parameter:'text',value:'Canvas text\nEditable'},{type:'edit',instanceId:id,parameter:'fontSize',value:36},{type:'edit',instanceId:id,parameter:'x',value:50},{type:'edit',instanceId:id,parameter:'y',value:60}]});
  await edit('timing',{instanceId:id,timing:{start:.1,duration:.6}});
  await edit('batch',{operations:[{type:'keyframe/set',instanceId:id,parameter:'opacity',time:.1,value:1},{type:'keyframe/set',instanceId:id,parameter:'opacity',time:.6,value:.5}]});
  const before=join(f.root,'before.png'),visible=join(f.root,'text.png');
  await run('render',before,'--json','{"start":0}');await run('render',visible,'--json','{"start":0.3}');
  const bright=bytes=>{const {data}=PNG.sync.read(bytes);let count=0;for(let i=0;i<data.length;i+=4)if(data[i]>140&&data[i+1]>140&&data[i+2]>140)count++;return count;};
  assert.equal(bright(await readFile(before)),0);assert(bright(await readFile(visible))>100);
  const movie=join(f.root,'text.mp4');await run('render',movie);
  const mediaPage=await browser.newPage();
  const decoded=await mediaPage.evaluate(async bytes=>{
    const video=document.createElement('video');video.muted=true;video.src='data:video/mp4;base64,'+bytes;
    await new Promise((resolve,reject)=>{video.onloadeddata=resolve;video.onerror=()=>reject(new Error('MP4 decode failed'));});
    await new Promise(resolve=>{video.onseeked=resolve;video.currentTime=.3;});
    const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;
    const context=canvas.getContext('2d');context.drawImage(video,0,0);const data=context.getImageData(0,0,canvas.width,canvas.height).data;
    let bright=0;for(let i=0;i<data.length;i+=4)if(data[i]>140&&data[i+1]>140&&data[i+2]>140)bright++;
    return {width:canvas.width,height:canvas.height,duration:video.duration,bright};
  },(await readFile(movie)).toString('base64'));
  await mediaPage.close();assert.equal(decoded.width,480);assert.equal(decoded.height,270);assert(Math.abs(decoded.duration-1)<.05);assert(decoded.bright>100);
  await copyFile(visible,join(report,'export.png'));
  const close=page.getByRole('button',{name:'Close',exact:true});if(await close.count()){await close.last().click();await page.getByRole('dialog').waitFor({state:'hidden'});}
  const clock=page.getByLabel('Time (seconds)',{exact:true});await clock.fill('0.3');await clock.blur();
  await layer.waitFor();await page.screenshot({path:join(report,'studio.png'),fullPage:true});

  const originalText=structuredClone((await inspect()).document.instances[id]);
  const changed=source.replace('Source label','Source label updated');
  await writeFile(join(project.directory,'src/project.tsx'),changed);
  await f.until(async()=>{const state=await inspect();return state.sourceCurrent&&!state.preparing&&state.schema.components.scene.parameters.label.label==='Source label updated'&&state;},'source update');
  assert.deepEqual((await inspect()).document.instances[id],originalText);
  const archive=join(f.root,'text.vmg'),restored=join(f.root,'restored');await run('pack',archive);await f.run('unpack',archive,restored);await f.run('open',restored);
  const reopened=(await f.run('inspect','--view','full','--project',restored)).document;
  assert.deepEqual(reopened.instances[id],originalText);assert.equal(reopened.version,4);
  const reopenedPng=join(f.root,'reopened.png');await f.run('render',reopenedPng,'--json','{"start":0.3}','--project',restored);
  assert.deepEqual(PNG.sync.read(await readFile(reopenedPng)).data,PNG.sync.read(await readFile(visible)).data);
  assert.equal(await readFile(join(project.directory,'src/project.tsx'),'utf8'),changed);
  assert.deepEqual(errors,[]);
});
