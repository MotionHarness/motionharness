import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, mkdir, readFile, rename, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execute, nativeFixture } from './native-harness.mjs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { decodeVideo } from './fixtures/decode-render.mjs';

const sdkManifest=JSON.parse(await readFile(new URL('../../sdk/package.json',import.meta.url),'utf8'));

const source = `import {defineComponent,defineComposition,field,Instance,Canvas} from '@motionharness/sdk';
const Item=defineComponent({id:'item',parameters:{progress:field.number({label:'Progress',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1},{time:2,value:2}]}})},component(){return null;}});
const Scene=defineComponent({id:'scene',parameters:{background:field.color({label:'Background',default:'#00ff00'}),motion:field.component({label:'Motion',component:Item,timing:{start:0.5},editableTiming:true}),unrelated:field.component({label:'Other',component:Item})},component({background,motion,unrelated}){
 return <><Canvas width={64} height={48} draw={async({context:ctx,pixelWidth,pixelHeight,time})=>{
   await new Promise(resolve=>setTimeout(resolve,20));
   ctx.fillStyle=background;ctx.fillRect(0,0,pixelWidth,pixelHeight);
   ctx.fillStyle='blue';ctx.beginPath();ctx.arc((5+time*10)*pixelWidth/64,8*pixelHeight/48,3*pixelWidth/64,0,Math.PI*2);ctx.fill();
 }}/><Instance value={motion}/><Instance value={unrelated}/></>;
}});export default defineComposition({id:'composition',component:Scene,width:64,height:48,fps:10,duration:4});`;

function assertColor(actual,expected){assert(actual.every((v,i)=>Math.abs(v-expected[i])<=1),`${actual} != ${expected}`);}
function pixel(png,x,y){x=Math.floor(x*png.width/64);y=Math.floor(y*png.height/48);const offset=(y*png.width+x)*4;return [...png.data.subarray(offset,offset+4)];}
async function previewManifest(result){
 // Receipts name images and deviations; the disk manifest keeps versions and paths.
 assert.equal(result.userMarkers,undefined,'an empty marker snapshot stays out of ordinary receipts');
 for(const key of ['buildId','revision','manifest','studioUrl'])assert.equal(result[key],undefined);
 const directory=resolve(result.directory),manifest=JSON.parse(await readFile(join(directory,'manifest.json'),'utf8'));
 assert.equal(result.complete,manifest.complete);
 assert.deepEqual(result.frames.map(frame=>frame.file),manifest.frames.map(frame=>basename(frame.output)));
 if(result.contactSheet)assert.equal(join(directory,result.contactSheet),manifest.contactSheet.output);
 return manifest;
}

test('focused public queries discover and scale keys, then capture a consistent preview sequence', {timeout:180000}, async t=>{
 const f=await nativeFixture(t,'authoring-friction');const project=await f.project('project',source);const args=['--project',project.directory];
 const summary=await f.run('inspect','--view','summary',...args);assert.equal(summary.animatedTrackCount,2);assert.equal(summary.keyframeCount,6);
 const guide=await f.run('skill','--output-format','json','--reference','authoring','--section','SVG path trim and endpoint binding',...args);
 assert.match(guide.content,/TrimPath/);assert(!guide.content.includes('Three.js and React Three Fiber'));
 assert.equal((await f.run('skill','--output-format','json','--reference','audio',...args)).file,'pro/references/audio.md');
 // Pro discovery starts from its guide; the index carries the Pro notice instead of Standard topics.
 const index=await f.run('skill','--output-format','json','--list',...args);assert.match(index.content,/This is a Pro project/);assert.match(index.content,/--section "Common edits"/);assert.deepEqual(index.index,[]);assert.equal(index.file,null);
 await assert.rejects(f.run('skill','--reference','unknown',...args),/possible values: pro, materials, audio, rendering\]/);
 const pathApi=await f.run('skill','--output-format','json','--symbol','TrimPath',...args);assert.match(pathApi.signature,/strokeDasharray/);assert.match(pathApi.documentation,/Owns pathLength/);assert.equal(pathApi.sdk.version,sdkManifest.version);
 const tableApi=await f.run('skill','--output-format','json','--symbol','field.table',...args);assert.match(tableApi.signature,/minItems/);assert.match(tableApi.documentation,/minimum row count/);
 assert(tableApi.related.some(row=>row.name==='TableRow'));
 assert.match(tableApi.content.split('\n').slice(0,60).join('\n'),/interface TableRow/);
 assert.match(tableApi.tags,/row.values.year/);
 const targets=await f.run('inspect','--view','instances','--query','Motion',...args);assert.equal(targets.total,1);const id=targets.items[0].id;
 const other=(await f.run('inspect','--view','instances','--query','Other',...args)).items[0].id;
 const unrelated=await f.run('keyframe','list','--instance',other,...args);
 const parameters=await f.run('inspect','--view','parameters','--instance',id,...args);assert.equal(parameters.items[0].driver,'keyframes');
 const listing=await f.run('keyframe','list','--instance',id,'--parameter','progress',...args);assert.equal(listing.keys[0].time,.5);assert.equal(listing.keys[0].localTime,0);
 const keys=listing.keys.map(({instanceId,parameter,keyframeId})=>({instanceId,parameter,keyframeId})).reverse();
 const descriptor=await f.run('describe','batch','--type','keyframes/selection',...args);assert.equal(descriptor.operationSchema.properties.type.const,'keyframes/selection');assert(descriptor.operationSchema.properties.operation.enum.includes('scale'));
 const scaled=await f.run('keyframe','apply','--json',JSON.stringify({operation:'scale',anchor:.5,factor:.5,keys}),...args);assert.equal(scaled.saved,true);assert.equal(scaled.retiming.changedKeyframeCount,2);
 const after=await f.run('keyframe','list','--instance',id,...args);assert.deepEqual(after.keys.map(k=>k.time),[.5,1,1.5]);
 assert.deepEqual((await f.run('keyframe','list','--instance',other,...args)).keys,unrelated.keys);
 assert.equal(await readFile(join(project.directory,'src/project.tsx'),'utf8'),source,'ordinary retiming preserves source defaults');
 const poses=join(f.root,'poses');const manifest=await previewManifest(await f.run('preview','--times','[0.2,1.2,0.2]','--output-dir',poses,...args));
 assert.equal(manifest.complete,true);assert.equal(manifest.frames.length,3);assert.equal(new Set(manifest.frames.map(frame=>frame.buildId+':'+frame.revision)).size,1);
 assert.equal(manifest.manifest,join(poses,'manifest.json'));
 const images=await Promise.all(manifest.frames.map(async frame=>PNG.sync.read(await readFile(frame.output))));
 const deltas=[...images[0].data].map((v,i)=>Math.abs(v-images[2].data[i]));assert(Math.max(...new Set(deltas))<=1,'reverse seek reproduces the frame within browser screenshot rounding');
 for(const image of images)assertColor(pixel(image,1,1),[0,255,0,255]);
 assertColor(pixel(images[0],7,8),[0,0,255,255]);assertColor(pixel(images[1],17,8),[0,0,255,255]);
 const png=join(f.root,'export.png');await f.run('render',png,'--json','{"start":1.2}',...args);
 const afterExport=await f.run('preview','--times','[1.2,0.2]','--output-dir',join(f.root,'after-export'),...args);assert.equal(afterExport.complete,true,'a completed export dialog must not block independent previews');
 await assert.rejects(f.run('preview','--times','[0]','--output-dir',poses,...args),/already exists/);
 await assert.rejects(f.run('preview','--time','0','--times','[0]','--output','x.png',...args));
 // Save and preview immediately, without sleeps or waiting for a watcher event.
 const changed=source.replace('ctx.fillStyle=background;',"ctx.fillStyle='#ff0000';");
 await writeFile(join(project.directory,'src/project.tsx'),changed);
 const immediate=await f.run('preview','--time','.2','--output',join(f.root,'immediate.png'),...args);
 assert.equal(immediate.currentSource,true);assert.notEqual(immediate.buildId,manifest.buildId);
 const immediatePixels=PNG.sync.read(await readFile(immediate.output));
 assertColor(pixel(immediatePixels,1,1),[255,0,0,255]);assertColor(pixel(immediatePixels,32,24),[255,0,0,255]);
 await mkdir(join(project.directory,'.tmp'),{recursive:true});await writeFile(join(project.directory,'.tmp','scratch.ts'),'deliberately invalid scratch file');
 const grid=await previewManifest(await f.run('preview','--times','[0.2,1.2,0.2]','--contact-sheet','--columns','2',...args));
 assert.equal(grid.complete,true);assert.equal(grid.buildId,immediate.buildId);assert.equal(grid.frames.length,3);
 assert(grid.manifest.startsWith(join(project.directory,'.tmp','previews')));
 const sheet=PNG.sync.read(await readFile(grid.contactSheet.output));assert.equal(sheet.width,960);assert.equal(sheet.height,784);
 assertColor([...sheet.data.subarray(((32+180)*sheet.width+240)*4,((32+180)*sheet.width+240)*4+4)],[255,0,0,255]);
 const another=await previewManifest(await f.run('preview','--times','[0.2]','--contact-sheet',...args));assert.notEqual(another.manifest,grid.manifest);assert.equal(another.buildId,grid.buildId);
 const singleSheet=PNG.sync.read(await readFile(another.contactSheet.output));assert.equal(singleSheet.width,480);assert.equal(singleSheet.height,392);
 const packed=join(f.root,'with-previews.vmg');await f.run('pack',packed,...args);
 const restored=join(f.root,'without-previews');await f.run('unpack',packed,restored);await assert.rejects(access(join(restored,'.tmp')));
 await writeFile(join(project.directory,'src/project.tsx'),'invalid source syntax');
 await assert.rejects(f.run('preview','--time','.2','--output',join(f.root,'broken.png'),...args),/preview_source_error[\s\S]*retry/);
 await assert.rejects(access(join(f.root,'broken.png')));
 await writeFile(join(project.directory,'src/project.tsx'),source);
 const recovered=await f.run('preview','--times','[0.2]',...args);assert.equal(recovered.complete,true);
 assert.deepEqual(recovered.frames[0],{time:.2,file:'frame-0000.png'},'current frames carry no per-frame flags');
});

test('oversized preview offers executable independent batches without losing times', {timeout:180000, skip:process.platform==='win32'},async t=>{
 const f=await nativeFixture(t,'preview-split-retry');
 const project=await f.project('project',source), args=['--project',project.directory];
 const times=Array.from({length:33},(_,i)=>i%2 ? .2 : 1.2);
 const out=join(f.root,'never-claimed');let failure;
 try { await f.run('preview','--times',JSON.stringify(times),'--contact-sheet','--output-dir',out,...args); }
 catch(error) { failure=error; }
 assert(failure, 'oversized sequence must fail before capture');
 const jsonLine=failure.message.split('\n').find(line=>line.startsWith('{"error"'));
 const report=JSON.parse(jsonLine);assert.equal(report.manifest,null);assert.equal(report.retry.split(' && ').length,2);
 await assert.rejects(access(out));
 const binary=process.env.MH_NATIVE_TEST_BINARY||fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));
 const result=await execute('sh',['-c','mh() { "$MH_NATIVE_TEST_BINARY" "$@"; }; '+report.retry],{...f.env,MH_NATIVE_TEST_BINARY:binary});
 // Each invocation emits its own receipt; inspect its full saved manifest.
 const receipts=result.trim().split('\n').map(line=>JSON.parse(line));assert.equal(receipts.length,2);
 const manifests=await Promise.all(receipts.map(previewManifest));
 assert.deepEqual(manifests.flatMap(manifest=>manifest.requestedTimes),times);
 assert(manifests.every(manifest=>manifest.complete));
 assert.notEqual(manifests[0].manifest,manifests[1].manifest);
});

test('multi-frame failure preserves a marked partial manifest and rejects invalid ranges before capture', {timeout:120000},async t=>{
 const f=await nativeFixture(t,'preview-partial');
 const failing=source.replace('await new Promise(resolve=>setTimeout(resolve,20));','if(Math.abs(time-1.2)<1e-6)throw new Error("test frame failure");');
 const project=await f.project('project',failing);const args=['--project',project.directory],out=join(f.root,'partial');
 await assert.rejects(f.run('preview','--times','[0.2,1.2,0.2]','--contact-sheet','--output-dir',out,...args),/test frame failure[\s\S]*manifest[\s\S]*retry/);
 const manifest=JSON.parse(await readFile(join(out,'manifest.json'),'utf8'));assert.equal(manifest.complete,false);assert.equal(manifest.status,'failed');assert.equal(manifest.frames.length,1);assert.match(manifest.error,/test frame failure/);
 const firstFrame=await readFile(manifest.frames[0].output), manifestBefore=await readFile(join(out,'manifest.json'));
 assertColor(pixel(PNG.sync.read(firstFrame),7,8),[0,0,255,255]);
 await assert.rejects(f.run('preview','--times','[0.2,1.2,0.2]','--contact-sheet','--output-dir',out,...args),/preview_output_exists[\s\S]*retry/);
 assert.deepEqual(await readFile(join(out,'manifest.json')),manifestBefore);
 assert.deepEqual(await readFile(manifest.frames[0].output),firstFrame);
 await assert.rejects(access(join(out,'contact-sheet.png')));
 await assert.rejects(f.run('preview','--times','[0.2,9]','--output-dir',join(f.root,'invalid'),...args),/project times/);
 // A clean source rebuild must not be affected by the failed preview browser.
 await writeFile(join(project.directory,'src/project.tsx'),source);
 const next=await f.run('preview','--times','[1.2]','--output-dir',join(f.root,'recovered'),...args);assert.equal(next.complete,true);
});

for(const change of ['data','source'])test(`a ${change} edit during a later frame aborts the sequence instead of mixing revisions`, {timeout:120000},async t=>{
 const f=await nativeFixture(t,'preview-version-change-'+change);
 let waiting,release=false;
 const server=createServer((_request,response)=>{response.setHeader('Access-Control-Allow-Origin','*');if(release)response.end('released');else waiting=response;});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{waiting?.end();server.closeAllConnections();server.close();});
 const port=server.address().port;
 const held=source.replace('await new Promise(resolve=>setTimeout(resolve,20));',`if(Math.abs(time-1.2)<1e-6)await fetch('http://127.0.0.1:${port}/hold');`);
 const project=await f.project('project',held,{'guard.bin':'aaaa'}),args=['--project',project.directory];
 const initial=await f.run('inspect','--view','summary',...args),out=join(f.root,'version-change');
 const pending=f.run('preview','--times','[0.2,1.2,0.2]','--output-dir',out,...args);pending.catch(()=>{});
 await f.until(()=>Boolean(waiting),'second preview frame awaiting test response');
 if(change==='data'){
  await f.run('param','set',initial.rootInstanceId,'background','--value','"#ff0000"',...args);
 }else{
  const file=join(project.directory,'guard.bin'),original=await stat(file),replacement=join(f.root,'replacement.bin');
  await writeFile(replacement,'bbbb');await utimes(replacement,original.atime,original.mtime);await rename(replacement,file);
 }
 release=true;waiting.end('released');
 await assert.rejects(pending,/preview_version_changed/);
 const manifest=JSON.parse(await readFile(join(out,'manifest.json'),'utf8'));
 assert.equal(manifest.complete,false);assert.equal(manifest.revision,initial.revision);assert.equal(manifest.frames.length,1);
 assert.equal(manifest.frames[0].revision,initial.revision);assert.match(manifest.error,/changed|cancel|abort/i);
 if(change==='source')assert.match(manifest.error,/current source differs at guard\.bin/);
 else assert.doesNotMatch(manifest.error,/current source differs at/);
});

test('stored row bounds reject edits while legacy timing and geometry validators are ignored', {timeout:120000},async t=>{
 const f=await nativeFixture(t,'timing-bounds');
 const scene=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';
 const Scene=defineComponent({id:'timing',parameters:{
   eras:field.table({label:'Eras',identity:'year',minItems:2,columns:{
    year:field.number({label:'Year',default:2000}),
    bodyWidth:field.number({label:'Body width',default:30,min:0.1}),bodyHeight:field.number({label:'Body height',default:30,min:0.1}),
    screenX:field.number({label:'Screen X',default:5,min:0}),screenY:field.number({label:'Screen Y',default:5,min:0}),
    screenWidth:field.number({label:'Screen width',default:12,min:0.1}),screenHeight:field.number({label:'Screen height',default:14,min:0.1}),
    ratio:field.number({label:'Percentage',default:50,min:0,max:100})
   },initialRows:[2000,2004,2007,2012,2017,2018,2019,2024,2026].map(year=>({year,bodyWidth:30,bodyHeight:30,screenX:5,screenY:5,screenWidth:12,screenHeight:14,ratio:50}))}),
   step:field.number({label:'Era duration',default:2.2,min:0.8,max:6}),firstMorph:field.number({label:'Start',default:2,min:0,max:10})
 },...{validate(){throw new Error('Legacy validate executed');}},component({eras}){const screen=eras[0].values;return <svg width={64} height={48}><rect width={64} height={48} fill="#00ff00"/><rect x={4+screen.screenX} y={4+screen.screenY} width={screen.screenWidth} height={screen.screenHeight} fill="#0000ff"/></svg>;}});
 export default defineComposition({id:'timing',component:Scene,width:64,height:48,fps:10,duration:30});`;
 const project=await f.project('project',scene),args=['--project',project.directory];
 const state=await f.run('inspect','--view','full',...args),id=state.document.rootInstanceId;
 await f.run('param','set',id,'step','--value','4',...args);
 assert.equal((await f.run('inspect','--view','full',...args)).document.instances[id].values.step,4);
 const afterTiming=await readFile(join(project.directory,'document.json'),'utf8');
 await assert.rejects(f.run('table','import','--json',JSON.stringify({instanceId:id,parameter:'eras',rows:[{year:2000}]}),...args),/min|row|length|items|count/i);
 assert.equal(await readFile(join(project.directory,'document.json'),'utf8'),afterTiming);
 await f.run('param','set',id,'step','--value','2',...args);
 const edited=await f.run('inspect','--view','full',...args);assert.equal(edited.document.instances[id].values.step,2);
 const rows=edited.document.instances[id].values.eras.map(row=>row.values);
 const before=await readFile(join(project.directory,'document.json'),'utf8');
 for(const change of [{bodyWidth:-10},{screenWidth:-1},{ratio:120}]){
  await assert.rejects(f.run('table','import','--json',JSON.stringify({instanceId:id,parameter:'eras',rows:rows.map((row,index)=>index===0?{...row,...change}:row)}),...args),/screen must fit inside body|Invalid parameter value: (bodyWidth|screenWidth|ratio)/);
  assert.equal(await readFile(join(project.directory,'document.json'),'utf8'),before,'invalid table edits preserve saved work');
 }
 const preview=await f.run('preview','--time','0','--output',join(f.root,'before-table.png'),...args);
 assertColor(pixel(PNG.sync.read(await readFile(preview.output)),29,12),[0,255,0,255]);
 await f.run('table','import','--json',JSON.stringify({instanceId:id,parameter:'eras',rows:rows.map((row,index)=>index===0?{...row,screenWidth:22}:row)}),...args);
 const after=await f.run('preview','--time','0','--output',join(f.root,'after-table.png'),...args);
 assertColor(pixel(PNG.sync.read(await readFile(after.output)),29,12),[0,0,255,255]);
 await f.run('project','settings','--json','{"duration":60}',...args);
 await f.run('param','set',id,'step','--value','5',...args);
 const extended=await f.run('inspect','--view','full',...args);assert.equal(extended.document.settings.duration,60);assert.equal(extended.document.instances[id].values.step,5);
});

test('saved duration edits reach CLI, Studio writes, previews and exports without legacy validators', {timeout:120000}, async t => {
 const f=await nativeFixture(t,'validation-settings');
 const scene=`import {defineComponent,defineComposition,field,useCompositionSettings} from '@motionharness/sdk';
 const Scene=defineComponent({id:'budget',parameters:{needed:field.number({label:'Needed seconds',default:35.9})},
 ...{validate(){throw new Error('Legacy validate executed');}},component(){const {duration}=useCompositionSettings();return <div style={{width:64,height:48,background:duration===40?'#00ff00':'#ff0000'}}/>;}});
 export default defineComposition({id:'budget',component:Scene,width:64,height:48,fps:10,duration:36});`;
 const project=await f.project('project',scene),args=['--project',project.directory];
 const inspect=()=>f.run('inspect','--view','full',...args);
 const initial=await inspect(),id=initial.document.rootInstanceId;
 await f.run('project','settings','--json','{"duration":30}',...args);
 assert.equal((await inspect()).document.settings.duration,30);
 await f.run('project','settings','--json','{"duration":40}',...args);
 const extended=await inspect();
 const studioWrite=async(route,body)=>fetch(project.url+project.api+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,origin:'studio',expectedRevision:(await inspect()).document.revision,expectedBuildId:extended.buildId})});
 const shortened=await studioWrite('/settings',{settings:{duration:30}});
 assert.equal(shortened.status,200);assert.equal((await inspect()).document.settings.duration,30);
 await f.run('project','settings','--json','{"duration":40}',...args);
 const accepted=await studioWrite('/edit',{instanceId:id,parameter:'needed',value:37.1});
 assert.equal(accepted.status,200,await accepted.text());
 const edited=await inspect();assert.equal(edited.document.settings.duration,40);assert.equal(edited.document.instances[id].values.needed,37.1);
 const preview=await f.run('preview','--time','0','--output',join(f.root,'preview.png'),...args);
 assertColor(pixel(PNG.sync.read(await readFile(preview.output)),1,1),[0,255,0,255]);
 const output=join(f.root,'export.png');
 await f.run('render',output,'--json','{"start":0,"width":128,"height":96}',...args);
 const png=PNG.sync.read(await readFile(output));assert.equal(png.width,128);assert.equal(png.height,96);
 assertColor(pixel(png,1,1),[0,255,0,255]);
 const video=join(f.root,'export.mp4');
 await f.run('render',video,'--json','{"start":0,"duration":0.2,"fps":24,"width":128,"height":96}',...args);
 const bytes=await readFile(video);assert(bytes.length>0);
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
 try{
  const page=await browser.newPage();await page.goto(project.url);
  const frames=await decodeVideo(page,bytes,{preview:true});
  assert.equal(frames.length,5);assert(frames.every(frame=>frame.width===128&&frame.height===96));
  assert.equal(frames[0].timestamp,0);assert(frames.at(-1).timestamp<200000);
  const decoded=PNG.sync.read(Buffer.from(frames[0].png.split(',')[1],'base64'));
  // H.264 is lossy. Strong green dominance still rejects the red frame produced
  // by stale composition settings without requiring lossless RGB equality.
  const color=pixel(decoded,32,24);
  assert(color[1]>230&&color[0]<40&&color[2]<40&&color[3]===255,`Decoded duration-dependent color: ${color}`);
 }finally{await browser.close();}
 assert.deepEqual((await inspect()).document,edited.document,'output options leave saved settings and parameters intact');
 assert.equal(await readFile(join(project.directory,'src/project.tsx'),'utf8'),scene);
});
