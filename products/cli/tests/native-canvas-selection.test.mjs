import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const source=`import {createContext,useContext,useState} from 'react';
import {createPortal} from 'react-dom';
import {defineComponent,defineComposition,field,Instance,Layer,Canvas,basicTransformParameters} from '@motionharness/sdk';
const Host=createContext({host:null,setHost:()=>{}});
const Box=defineComponent({id:'box',parameters:{...basicTransformParameters(),name:field.text({label:'Name',default:'Box'}),depth:field.number({label:'Depth',default:1})},component:values=><Layer value={values} bindings="parameters" data-pick-name={values.name} style={{position:'absolute',width:180,height:120,zIndex:values.depth,background:values.depth===3?'#ba6b53':values.depth===2?'#597b9a':'#73935e',color:'white',padding:12}}>{values.name}</Layer>});
const Surface=defineComponent({id:'surface',parameters:{drawingOnly:field.boolean({label:'Drawing only',default:false})},component:({drawingOnly})=>{const {host}=useContext(Host);return host?createPortal(<Canvas data-pick-surface width={200} height={120} mode="webgl2" renderOnly={drawingOnly} style={{pointerEvents:drawingOnly?'auto':'none'}} draw={({context:gl})=>{gl.clearColor(.2,.6,.7,1);gl.clear(gl.COLOR_BUFFER_BIT);}}/>,host):null;}});
const SurfaceHost=defineComponent({id:'surface-host',parameters:basicTransformParameters({defaults:{x:420,y:200}}),component:values=>{const {setHost}=useContext(Host);return <Layer value={values} bindings="parameters" style={{position:'absolute',width:200,height:120}}><div ref={setHost} data-pick-host style={{width:200,height:120}}/></Layer>;}});
const Drawing=defineComponent({id:'drawing',parameters:basicTransformParameters({defaults:{x:420,y:350}}),component:values=><Layer value={values} bindings="parameters" style={{position:'absolute',width:200,height:100}}><Canvas data-bound-surface width={200} height={100} draw={({context:ctx})=>{ctx.fillStyle='#da985f';ctx.fillRect(0,0,200,100);}}/></Layer>});
const Root=defineComponent({id:'selection-root',parameters:{items:field.componentList({label:'Layers',component:Box,initialItems:[{name:'Front',depth:3,x:60,y:20},{name:'Middle',depth:2,x:60,y:20},{name:'Back',depth:1,x:60,y:20}]}),surface:field.component({label:'WebGL surface',component:Surface}),surfaceHost:field.component({label:'Portal host',component:SurfaceHost}),drawing:field.component({label:'Bound drawing',component:Drawing}),composited:field.boolean({label:'Composited',default:false})},component:({items,surface,surfaceHost,drawing,composited})=>{
 const [host,setHost]=useState(null);
 return <Host.Provider value={{host,setHost}}><div data-selection-scene style={{position:'relative',width:760,height:500,background:'#25313d'}}>
  <div data-compositor-source style={{position:'absolute',inset:0,opacity:composited?0:1}}><div style={{position:'absolute',left:0,top:160,width:340,height:230,perspective:700}}><div style={{position:'absolute',inset:0,transform:'rotateY(18deg)'}}>{items.map(item=><Instance key={item.$instance} value={item}/>)}</div></div></div>
  <Instance value={surfaceHost}/><Instance value={surface}/><Instance value={drawing}/>
  <Canvas data-root-compositor width={760} height={500} style={{position:'absolute',inset:0,zIndex:20,pointerEvents:'none'}} draw={({context:ctx})=>{ctx.clearRect(0,0,760,500);if(composited){ctx.fillStyle='#ba6b53';ctx.fillRect(60,180,180,120);}}}/>
 </div></Host.Provider>;
}});
export default defineComposition({id:'canvas-selection',component:Root,width:760,height:500,fps:10,duration:1});`;

test('native Studio keeps CSS 3D and surface selection separate from bound Layer editing',{timeout:180000},async t=>{
 const f=await nativeFixture(t,'canvas-selection'),project=await f.project('project',source);
 const run=(...args)=>f.run(...args,'--project',project.directory),initial=await run('inspect','--view','full');
 const rootId=initial.document.rootInstanceId,ids=initial.document.instances[rootId].values.items.map(ref=>ref.$instance),surfaceId=initial.document.instances[rootId].values.surface.$instance;
 const drawingId=initial.document.instances[rootId].values.drawing.$instance,hostId=initial.document.instances[rootId].values.surfaceHost.$instance;
 const output=fileURLToPath(new URL('../../../.tmp/canvas-selection-browser/',import.meta.url));await mkdir(output,{recursive:true});
 const state=await(await fetch(project.url+project.api+'/state')).json();
 const report={status:'running',checks:[],errors:[],buildId:state.buildId};
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
 try{
  const page=await browser.newPage({viewport:{width:1600,height:1100}});page.setDefaultTimeout(15000);
  page.on('pageerror',error=>report.errors.push(error.message));
  await page.goto(project.url+'/?lang=en');await page.getByRole('heading',{name:'MotionHarness Studio',exact:true}).waitFor();
  // This fixture is already a Pro project. The PRO badge opens project-type
  // information; it is no longer an editor-mode switch.
  const front=page.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"] [data-pick-name="Front"]');await front.waitFor();
  await page.waitForFunction(buildId=>document.querySelector('main')?.getAttribute('data-preview-build-id')===buildId,report.buildId);
  report.url=page.url();
  const selected=id=>page.waitForFunction(id=>Boolean(document.querySelector('[data-timeline-instance="'+id+'"][data-selected="true"]')),id);
  const ruler=page.getByRole('slider',{name:'Timeline position',exact:true});
  const background=locator=>locator.evaluate(element=>getComputedStyle(element).backgroundColor);
  const rulerBackground=await background(ruler);
  await ruler.press('Shift+Tab');await page.keyboard.press('Tab');
  assert(await ruler.evaluate(element=>element.matches(':focus-visible')));
  assert.equal(await background(ruler),rulerBackground,'Tab leaves the ruler background intact');
  assert.equal(await ruler.evaluate(element=>getComputedStyle(element).outlineWidth),'1px');
  await page.keyboard.press('ArrowRight');
  assert.equal(Number(await ruler.getAttribute('aria-valuenow')),0.1);
  await page.keyboard.press('Home');
  await ruler.click({position:{x:1,y:10}});
  assert.equal(await background(ruler),rulerBackground,'Scrubbing leaves the ruler background intact');
  await page.keyboard.press('Space');
  assert.equal(await ruler.evaluate(element=>getComputedStyle(element).outlineStyle),'none','Space after pointer click does not show a focus ring');
  await page.keyboard.press('Space');
  const range=page.locator(`[data-timeline-instance="${ids[0]}"] [data-slot="timeline-range"]`);
  const move=range.locator('[data-slot="timeline-range-move"]');
  const face=range.locator('[data-slot="timeline-range-visible"]');
  await move.press('Shift+Tab');await page.keyboard.press('Tab');
  assert(await move.evaluate(element=>element.matches(':focus-visible')));
  assert.equal(await range.getAttribute('data-selected'),null,'Tab focuses the range without selecting it');
  assert.equal(await background(move),'rgba(0, 0, 0, 0)','The focused hit area stays transparent');
  assert.equal(await face.evaluate(element=>getComputedStyle(element).outlineWidth),'1px');
  const point=async locator=>{const bounds=await locator.boundingBox();assert(bounds);return {x:bounds.x+bounds.width*.8,y:bounds.y+bounds.height*.8};};
  const hit=await point(front),before=join(f.root,'before.png');await run('preview','--time','0','--output',before);
  await page.mouse.click(hit.x,hit.y);await selected(ids[0]);
  assert.equal(await range.getAttribute('data-selected'),'true');
  assert.equal(await background(ruler),rulerBackground);
  report.checks.push('Tab focuses the ruler and ranges without a background tint or changing layer selection; keyboard seeking and canvas selection still work');
  const outline=page.getByLabel('Canvas selection');await outline.locator('polygon[stroke-dasharray]').waitFor();
  assert.equal(await outline.locator('button').count(),0);await page.getByText(/This is a 3D layer/).waitFor();
  const viewport=page.locator('.studio-monitor-notices'),monitor=page.locator('.studio-board-shell');
  assert.equal(await viewport.evaluate(element=>getComputedStyle(element).position),'absolute');
  const noticeBounds=await viewport.boundingBox(),monitorBounds=await monitor.boundingBox();assert(noticeBounds&&monitorBounds);
  assert(Math.abs(noticeBounds.x-monitorBounds.x-12)<1&&Math.abs(noticeBounds.y-monitorBounds.y-12)<1,'shared notice positions itself without a themed ancestor');
  assert(noticeBounds.y+noticeBounds.height<monitorBounds.y+monitorBounds.height-60,'selection notice stays above the monitor controls');
  await page.screenshot({path:join(output,'css-3d-selected.png')});report.checks.push('ordinary click selects projected 3D with a dashed outline, shared notice and no invalid handles');
  for(const id of [ids[1],ids[2],ids[2]]){await page.mouse.dblclick(hit.x,hit.y);await selected(id);}
  await page.mouse.click(hit.x,hit.y);await selected(ids[0]);
  report.checks.push('repeated real double-clicks descend overlaps, stop at the back and ordinary click returns to front');
  const canvas=page.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"] canvas[data-pick-surface]');
  assert.equal(await canvas.getAttribute('data-mh-owner'),surfaceId);
  const surfacePoint=await point(canvas);await page.mouse.click(surfacePoint.x,surfacePoint.y);await selected(surfaceId);
  await page.getByText(/3D \/ WebGL drawing surface/).waitFor();assert.equal(await canvas.evaluate(element=>element.style.pointerEvents),'none');
  await page.mouse.move(surfacePoint.x,surfacePoint.y);await page.mouse.down();await page.mouse.move(surfacePoint.x+20,surfacePoint.y+10,{steps:3});await page.mouse.up();await selected(surfaceId);
  assert.equal(await outline.locator('button').count(),0);
  await page.screenshot({path:join(output,'portal-webgl-selected.png')});report.checks.push('SDK WebGL canvas retains its instance across a portal and preserves authored pointer-events');
  const drawing=page.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"] canvas[data-bound-surface]'),drawingPoint=await point(drawing);
  await page.mouse.click(drawingPoint.x,drawingPoint.y);await selected(drawingId);
  await page.waitForFunction(()=>document.querySelectorAll('.studio-selection-overlay button').length===6);
  assert.equal(await outline.locator('polygon[stroke-dasharray]').count(),0);
  for(const expected of [true,false]){
   await page.keyboard.down('Shift');await page.mouse.click(surfacePoint.x,surfacePoint.y);await page.keyboard.up('Shift');
   await page.waitForFunction(({id,expected})=>Boolean(document.querySelector('[data-timeline-instance="'+id+'"][data-selected="true"]'))===expected,{id:surfaceId,expected});
   await selected(drawingId);
  }
  report.checks.push('bound Canvas retains Layer handles; Shift toggles a portaled surface without selecting or moving its host');
  const frameDocument = page.frameLocator('iframe[data-mh-composition-viewport]');
  await frameDocument.locator('html').evaluate(element => element.ownerDocument.addEventListener('pointerdown', event => { element.dataset.testPointer=String(event.pointerId); }, {once:true,capture:true}));
  await page.mouse.move(drawingPoint.x,drawingPoint.y);await page.mouse.down();
  await page.mouse.move(drawingPoint.x+20,drawingPoint.y+8,{steps:3});
  await page.keyboard.press('Escape');
  assert.equal(await frameDocument.locator('html').evaluate(element=>element.hasPointerCapture(Number(element.dataset.testPointer))),false,'Escape releases the child document pointer capture');
  await page.mouse.up();
  report.checks.push('Escape cancels a frame-originated drag and releases its actual pointer capture');
  const after=join(f.root,'after.png');await run('preview','--time','0','--output',after);
  assert.deepEqual((await run('inspect','--view','full')).document,initial.document);assert.deepEqual((await run('inspect','--view','full')).editHistory,initial.editHistory);
  assert.deepEqual(PNG.sync.read(await readFile(after)).data,PNG.sync.read(await readFile(before)).data);
  report.checks.push('selection leaves document/history and authored preview pixels unchanged');
  await run('param','set',rootId,'composited','--value','true');
  await page.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"] [data-compositor-source][style*="opacity: 0"]').waitFor({state:'attached'});
  const composited=(await run('inspect','--view','full')).document;
  await page.mouse.click(hit.x,hit.y);await selected(ids[0]);await page.mouse.dblclick(hit.x,hit.y);await selected(ids[1]);
  assert.equal(await page.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"] canvas[data-root-compositor]').evaluate(element=>element.style.pointerEvents),'none');
  assert.deepEqual((await run('inspect','--view','full')).document,composited);report.checks.push('transparent unowned GPU source wrappers retain Layer picking and the root compositor never captures selection');
  await page.mouse.click(drawingPoint.x,drawingPoint.y);await selected(drawingId);
  const rotate=outline.locator('[data-telemetry-id="studio.selection-overlay.button.002"]'),rotatePoint=await point(rotate);
  await page.mouse.move(rotatePoint.x,rotatePoint.y);await page.mouse.down();await page.mouse.move(rotatePoint.x+30,rotatePoint.y+12,{steps:3});await page.mouse.up();
  const edited=await f.until(async()=>{const current=(await run('inspect','--view','full')).document;return current.revision>composited.revision?current:null;},'bound Canvas rotation committed');
  assert.notEqual(edited.instances[drawingId].values.rotation,composited.instances[drawingId].values.rotation);
  for(const id of Object.keys(composited.instances).filter(id=>id!==drawingId))assert.deepEqual(edited.instances[id],composited.instances[id]);
  report.checks.push('the restored rotation handle commits only to the explicitly bound drawing instance');
  const originalSurfaceFrame=join(f.root,'surface-before.png'),renderOnlyFrame=join(f.root,'surface-render-only.png');
  await run('preview','--time','0','--output',originalSurfaceFrame);
  await run('param','set',surfaceId,'drawingOnly','--value','true');
  await canvas.and(frameDocument.locator('[data-mh-render-only]')).waitFor();
  await run('preview','--time','0','--output',renderOnlyFrame);
  assert.deepEqual(PNG.sync.read(await readFile(renderOnlyFrame)).data,PNG.sync.read(await readFile(originalSurfaceFrame)).data);
  await page.locator('[data-timeline-instance="'+surfaceId+'"]').getByText('WebGL surface',{exact:true}).click();await selected(surfaceId);
  await outline.locator('polygon').waitFor({state:'detached'});
  const passedPoint=await point(canvas);
  await page.mouse.click(passedPoint.x,passedPoint.y);await selected(hostId);
  await outline.locator('polygon:not([stroke-dasharray])').waitFor();
  assert.equal(await canvas.evaluate(element=>element.style.pointerEvents),'auto');
  await page.mouse.click(passedPoint.x,passedPoint.y,{button:'right'});
  await page.locator('[data-telemetry-id="canvas.menu.select"]').waitFor();
  assert.equal(await page.locator('[data-telemetry-id="canvas.menu.overlap"]').count(),0);
  await page.keyboard.press('Escape');
  report.checks.push('a render-only WebGL surface retains its pixels and panel row while clicking through to the bound host, without an extra outline or overlap target');
  await page.getByRole('button',{name:'Layers',exact:true}).click();
  await page.locator('[data-telemetry-id="components.layers.layer-tree.button.008"]').click();
  const thumbnail=page.locator('.studio-layer-thumbnail canvas[style*="display: block"]').first();
  await thumbnail.waitFor();
  assert(await thumbnail.evaluate(canvas=>canvas.width===320&&canvas.height===200&&canvas.getContext('2d').getImageData(0,0,320,200).data.some((value,index)=>index%4===3&&value>0)),'Layer gallery receives a drawn thumbnail from the logical viewport');
  report.checks.push('layer gallery snapshots render through the same logical viewport');
  assert.deepEqual(report.errors,[]);report.status='passed';
 }catch(error){report.status='failed';report.errors.push(String(error.stack??error));throw error;}
 finally{await browser.close();await writeFile(join(output,'report.json'),JSON.stringify(report,null,2));}
});
