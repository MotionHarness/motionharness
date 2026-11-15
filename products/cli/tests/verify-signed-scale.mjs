import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {createVerifier} from './verification-harness.mjs';
import {seekTime} from './native-verification-ui.mjs';

// CSS scale(-1, 1) mirrors; scale(0, 1) collapses. These remain ordinary
// renderable/persistable values even when pointer inversion is unavailable.
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});
const project=join(root,'project'),report={status:'running',steps:[],errors:[]};
const {run,prepareProject,launch,stop,until}=createVerifier();
let browser,page;
try {
 await prepareProject(root,project);
 await writeFile(join(project,'src/project.tsx'),`import {defineComponent,defineComposition,field,Layer} from '@motionharness/sdk';
 const Box=defineComponent({id:'box',parameters:{box:field.geometry({label:'Box',default:{x:100,y:50,width:100,height:40},animatable:true})},component:({box})=><div style={{width:240,height:140,background:'#000'}}><Layer value={box} binding="box"><div style={{width:100,height:40,background:'linear-gradient(to right,#f00 50%,#0f0 50%)'}}/></Layer></div>});
 export default defineComposition({id:'signed-scale',component:Box,width:240,height:140,fps:30,duration:2});`);
 await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));
 const session=await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
 page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);
 const state=await run(["inspect", "--view", "full", "--project", project]),id=state.document.rootInstanceId,base=state.document.instances[id].values.box;
 const layer=()=>page.locator('[data-mh-preview-buffer="visible"] [data-mh-geometry][data-mh-parameter="box"]');
 const pixels=async file=>page.evaluate(async bytes=>{
  const image=new Image();image.src='data:image/png;base64,'+bytes;await image.decode();
  const canvas=document.createElement('canvas');canvas.width=240;canvas.height=140;const context=canvas.getContext('2d');context.drawImage(image,0,0);
  return [25,75,125,175].map(x=>[...context.getImageData(x,70,1,1).data].slice(0,3));
 },(await readFile(file)).toString('base64'));
 const black=[0,0,0],red=[255,0,0],green=[0,255,0];
 const expectColors=(actual,expected)=>actual.forEach((pixel,i)=>pixel.forEach((channel,j)=>assert(Math.abs(channel-expected[i][j])<=2,`pixel ${i} channel ${j}: ${channel} versus ${expected[i][j]}`)));
 for(const [scaleX,expected] of [[-1,[green,red,black,black]],[0,[black,black,black,black]],[1,[black,black,red,green]]]){
  await run(["param", "set", id, 'box', "--value", JSON.stringify({...base,scaleX}), "--project", project]);
  await until(()=>layer().evaluate((el,x)=>new DOMMatrixReadOnly(getComputedStyle(el).transform).a===x,scaleX),'preview scale');
  const rect=await layer().boundingBox();assert(rect);const zoom=await layer().evaluate(el=>el.parentElement.getBoundingClientRect().width/el.parentElement.offsetWidth);assert(Math.abs(rect.width/zoom-Math.abs(scaleX)*100)<.01);
  const file=join(root,`scale-${scaleX}.png`);await run(["render", file, "--json", '{"start":0}', "--project", project]);expectColors(await pixels(file),expected);
 }
 report.steps.push('Preview CSS bounds and exported PNG colors agree for positive, mirrored and collapsed scales.');
 await run(["keyframe", 'set', id, 'box', "--time", '0', "--value", JSON.stringify({...base,scaleX:-1}), "--project", project]);
 await run(["keyframe", 'set', id, 'box', "--time", '1', "--value", JSON.stringify({...base,scaleX:1}), "--project", project]);
 await page.reload();await layer().waitFor();
 await seekTime(page,session,.5);
 await until(()=>layer().evaluate(el=>new DOMMatrixReadOnly(getComputedStyle(el).transform).a===0),'zero crossing');
 const middle=join(root,'zero-crossing.png');await run(["render", middle, "--json", '{"start":0.5}', "--project", project]);expectColors(await pixels(middle),[black,black,black,black]);
 const snapshot=await run(["inspect", "--view", "full", "--project", project]),before=snapshot.document;
 const edited=await fetch(session.url+session.api+'/batch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({origin:'studio',expectedRevision:before.revision,expectedBuildId:snapshot.buildId,operations:[{type:'edit',instanceId:id,parameter:'box',value:{...base,scaleX:-2},time:.5}]})});
 assert.equal(edited.status,200,await edited.text());
 await run(["history", "undo", "--project", project]);assert.deepEqual((await run(["inspect", "--view", "full", "--project", project])).document.instances,before.instances);
 await run(["checkpoint", 'create', 'Signed scales', "--project", project]);await run(["pack", join(root,'signed-scale.vmg'), "--project", project]);await stop();
 const opened=join(root,'opened');await run(["unpack", join(root,'signed-scale.vmg'), opened]);const reopened=await launch(opened);await page.goto(reopened.url);
 const saved=(await run(["inspect", "--view", "full", "--project", opened])).document;assert.deepEqual(saved.instances,before.instances);
 for(const [time,expected] of [[0,[green,red,black,black]],[.5,[black,black,black,black]],[1,[black,black,red,green]]]){
  const file=join(root,`reopened-${time}.png`);await run(["render", file, "--json", JSON.stringify({start:time}), "--project", opened]);expectColors(await pixels(file),expected);
 }
 report.steps.push('Animation crosses exactly through zero; undo and checkpoint/package/reopen preserve signed keys and the expected exported colors (maximum 2/255 capture rounding).');
 assert.deepEqual(report.errors,[]);report.status='passed';
} catch(error){report.status='failed';report.failure=error.stack;report.preview=await page?.evaluate(()=>({time:document.querySelector('[aria-label="Time (seconds)"]')?.value,layers:[...document.querySelectorAll('[data-mh-geometry]')].map(el=>({transform:getComputedStyle(el).transform,buffer:el.closest('[data-mh-preview-buffer]')?.getAttribute('data-mh-preview-buffer')}))})).catch(()=>null);process.exitCode=1;}
finally {await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
