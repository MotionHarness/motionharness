import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {inspectCompositionPackage} from '../../../packages/project-format/dist/index.js';
import {nativeFixture} from './native-harness.mjs';

function tone(seconds){
 const rate=48000,length=rate*seconds,buffer=Buffer.alloc(44+length*2);buffer.write('RIFF');buffer.writeUInt32LE(buffer.length-8,4);buffer.write('WAVEfmt ',8);buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);buffer.writeUInt32LE(rate,24);buffer.writeUInt32LE(rate*2,28);buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);buffer.write('data',36);buffer.writeUInt32LE(length*2,40);
 for(let i=0;i<length;i++)buffer.writeInt16LE(Math.round(Math.sin(i*440*2*Math.PI/rate)*6000),44+i*2);return buffer;
}

test('Pro audio rows survive deleting a sound, row drags, reopening and packing',{timeout:180000},async t=>{
 const f=await nativeFixture(t,'pro-audio-layout');
 const project=await f.project('project',`import {defineComponent,defineComposition} from '@motionharness/sdk';
  const Scene=defineComponent({id:'scene',parameters:{},component:()=> <div style={{width:'100%',height:'100%',background:'#123'}}/>});
  export default defineComposition({id:'rows',component:Scene,width:320,height:180,duration:8,fps:30});`,{'tone.wav':tone(4)});
 const path=project.directory,run=(...args)=>f.run(...args,'--project',path);
 const root=(await run('inspect','--view','full')).document.rootInstanceId,asset=(await run('asset','import',join(path,'tone.wav'))).reference.$asset;
 // A long bed with overlapping effects, as an Agent would place music, voice and hits.
 const placements={bed:[0,3],voice:[.5,1],hit:[1,1],second:[3,3],tail:[3.5,1]},ids={};
 for(const [name,[start,duration]] of Object.entries(placements)){
  const before=new Set((await run('inspect','--view','full')).document.instances[root].sounds?.map(ref=>ref.$instance)??[]);
  await run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:root,asset,start,duration,name}));
  ids[name]=(await run('inspect','--view','full')).document.instances[root].sounds.map(ref=>ref.$instance).find(id=>!before.has(id));
 }
 const state=async()=>{const response=await fetch(`${project.sessionUrl}/api/state`);assert(response.ok);return response.json();};
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 const errors=[];
 const open=async url=>{
  const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});page.on('pageerror',error=>errors.push(String(error)));
  await page.goto(url);await page.waitForSelector('[data-preview-current="true"]');
  await page.locator(`[data-audio-clip-id="${ids.tail}"]`).first().waitFor({state:"attached"});return page;
 };
 const rows=async(page,names=Object.keys(ids))=>Object.fromEntries(await Promise.all(names.map(async name=>[name,
  await page.locator(`[data-audio-clip-id="${ids[name]}"]`).first().evaluate(clip=>clip.closest('[data-audio-lane]')?.getAttribute('data-audio-lane'))])));
 let page=await open(project.url);
 const initial=await rows(page);
 assert.equal(initial.bed,'0','the long bed settles on the top row');
 await f.until(async()=>(await state()).audioLayout?.clips.length===5,'first layout saved');
 // Deleting the first sound leaves every other clip on its row.
 await run('audio','edit','--json',JSON.stringify({operation:'remove',instanceId:ids.bed}));
 await page.locator(`[data-audio-clip-id="${ids.bed}"]`).waitFor({state:'detached'});
 const remaining=['voice','hit','second','tail'];
 const {bed:_removed,...expected}=initial;
 assert.deepEqual(await rows(page,remaining),expected);
 // A vertical drag changes only the display row; the document is untouched.
 const documentBefore=await readFile(join(path,'document.json'),'utf8');
 const clip=page.locator(`[data-audio-clip-id="${ids.tail}"] [data-slot="audio-clip-move"]`).first();await clip.scrollIntoViewIfNeeded();
 // Grab the clip body away from its name and tool buttons.
 const box=await clip.boundingBox(),x=box.x+box.width*.75,y=box.y+box.height*.75;
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+3*47,{steps:8});await page.mouse.up();
 await f.until(async()=>(await rows(page,['tail'])).tail==='3','tail dragged down to the fourth row');
 const key=`${root}/${ids.tail}`;
 await f.until(async()=>(await state()).audioLayout?.clips.find(item=>item.key===key)?.row===3,'row drag saved');
 assert.equal(await readFile(join(path,'document.json'),'utf8'),documentBefore,'a row drag never writes the document');
 const arranged=await rows(page,remaining);
 // Reopening and packing keep the rows.
 await page.close();page=await open(project.url);
 assert.deepEqual(await rows(page,remaining),arranged);await page.close();
 const output=join(f.root,'rows.vmg');await run('pack',output);
 const packed=await inspectCompositionPackage(await readFile(output));
 assert.equal(packed.manifest.editor?.audioLayout?.clips.find(item=>item.key===key)?.row,3);
 const restored=join(f.root,'restored');await f.run('unpack',output,restored);const reopened=await f.run('open',restored);
 page=await open(reopened.url);assert.deepEqual(await rows(page,remaining),arranged);
 assert.deepEqual(errors,[]);
});
