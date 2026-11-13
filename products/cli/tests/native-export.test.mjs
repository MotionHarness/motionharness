import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { nativeFixture } from './native-harness.mjs';
import { PNG } from 'pngjs';

const source=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Scene=defineComponent({id:'scene',parameters:{color:field.color({label:'Color',default:'#00ff00'})},component({color}){return <div style={{position:'relative',width:64,height:48,background:color}}><div style={{position:'absolute',left:0,top:4,width:64,height:4,background:'#ff0000'}}/><div style={{position:'absolute',left:0,top:36,width:64,height:4,background:'#0000ff'}}/></div>;}});
export default defineComposition({id:'export',component:Scene,width:64,height:48,fps:10,duration:5});`;

test('native export produces PNG/MP4, isolates projects and retains its export slot through cleanup while editing continues', {timeout:180000},async t=>{
  const f=await nativeFixture(t,'export');const [a,b]=await Promise.all([f.project('A',source),f.project('B',source)]);
  const png=join(f.root,'frame.png'),mp4=join(f.root,'clip.mp4');
  const rendered=await Promise.allSettled([f.run("render", png, "--json", '{"start":0.1}', "--project", a.directory),f.run("render", mp4, "--json", '{"duration":0.3}', "--project", b.directory)]);
  for(const [index,result] of rendered.entries())assert.equal(result.status,'fulfilled',`${index===0?'PNG':'MP4'}: ${result.reason}\n${JSON.stringify(await f.run("render", "status", "--project", index===0?a.directory:b.directory))}`);
  const [image,video]=rendered.map(result=>result.value);
  assert.equal(image.saved,true);assert.equal(video.saved,true);
  const bytes=await readFile(png);assert(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));assert.equal(bytes.readUInt32BE(16),64);assert.equal(bytes.readUInt32BE(20),48);
  const movie=await readFile(mp4);assert.equal(movie.subarray(4,8).toString(),'ftyp');
  const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
  const page=await browser.newPage();
  const pngPixel=await page.evaluate(async data=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=64;canvas.height=48;const context=canvas.getContext('2d');context.drawImage(image,0,0);return [...context.getImageData(32,24,1,1).data];},bytes.toString('base64'));
  assert(pngPixel[1]>245&&pngPixel[0]<10&&pngPixel[2]<10,`PNG pixel: ${pngPixel}`);
  const bands=await page.evaluate(async data=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=64;canvas.height=48;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);return [2,6,10,34,38,42].map(y=>[...ctx.getImageData(32,y,1,1).data]);},bytes.toString('base64'));
  for(const [index,channel] of [1,0,1,1,2,1].entries()) assert(bands[index][channel]>245&&bands[index].slice(0,3).every((value,component)=>component===channel||value<10),`PNG preserves vertical position and scale: ${JSON.stringify(bands)}`);
  const decoded=await page.evaluate(async data=>{
    const video=document.createElement('video');video.muted=true;document.body.append(video);video.src='data:video/mp4;base64,'+data;
    await new Promise((resolve,reject)=>{video.onloadeddata=resolve;video.onerror=reject;});
    await new Promise(async(resolve,reject)=>{video.requestVideoFrameCallback(resolve);try{await video.play();}catch(error){reject(error);}});video.pause();
    const canvas=document.createElement('canvas');canvas.width=64;canvas.height=48;canvas.getContext('2d').drawImage(video,0,0);
    return {width:video.videoWidth,height:video.videoHeight,duration:video.duration,pixel:[...canvas.getContext('2d').getImageData(32,24,1,1).data],bands:[2,6,10,34,38,42].map(y=>[...canvas.getContext('2d').getImageData(32,y,1,1).data])};
  },movie.toString('base64'));
  assert.equal(decoded.width,64);assert.equal(decoded.height,48);assert(Math.abs(decoded.duration-.3)<.05);assert(decoded.pixel[1]>245&&decoded.pixel[0]<10&&decoded.pixel[2]<10,JSON.stringify(decoded));
  // H.264 chroma subsampling softens these four-pixel bands. Require clear
  // channel dominance at each position; shifted/stretched bands still fail.
  for(const [index,channel] of [1,0,1,1,2,1].entries()) assert(decoded.bands[index][channel]>150&&decoded.bands[index].slice(0,3).every((value,component)=>component===channel||decoded.bands[index][channel]-value>100),`MP4 preserves vertical position and scale: ${JSON.stringify(decoded.bands)}`);
  // Both axes exceed the old 1440x1000 capture window. A complete screenshot
  // must preserve the scene at every edge, without tile rails or resampling.
  const large = join(f.root, 'frame-4k.png');
  await f.run('render', large, '--json', '{"start":0.1,"width":3840,"height":2160}', '--project', a.directory);
  const full = PNG.sync.read(await readFile(large));
  assert.equal(full.width, 3840); assert.equal(full.height, 2160);
  for (const x of [0, 1414, 1920, 2828, 3839]) {
    for (const [logicalY, channel] of [[2,1],[6,0],[10,1],[34,1],[38,2],[42,1]]) {
      const y = Math.floor(logicalY * 2160 / 48), offset = (y * full.width + x) * 4;
      const pixel = [...full.data.subarray(offset, offset + 4)];
      assert(pixel[channel] > 245 && pixel.slice(0,3).every((value,index) => index === channel || value < 10), `Full-size screenshot at ${x},${y}: ${pixel}`);
    }
  }
  await assert.rejects(f.run("render", png, "--project", a.directory),/exists/i);assert.deepEqual(await readFile(png),bytes);
  const pending=f.run("render", join(f.root,'cancelled.mp4'), "--json", '{"duration":5,"fps":60}', "--project", a.directory);pending.catch(()=>{});
  await f.until(async()=>{const state=await f.run("render", "status", "--project", a.directory);return state?.locked&&state;} ,'export locked');
  await assert.rejects(f.run("close", a.directory), /busy/);
  await f.run("project", "rename", 'Edited while exporting', "--project", a.directory);
  await f.run("project", "rename", 'Other project stays editable', "--project", b.directory);
  await f.run("render", "cancel", "--project", a.directory);await assert.rejects(pending,/cancelled/i);
  const cancelled=await f.run("render", "status", "--project", a.directory);assert.equal(cancelled.locked,false);assert.equal(cancelled.phase,'cancelled');assert(['scene-complete','browser-terminated'].includes(cancelled.cleanup));
  await f.run("project", "rename", 'Editable after cleanup', "--project", a.directory);
});
