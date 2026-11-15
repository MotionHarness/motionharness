import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

for(const dependency of ['none','config','config-case-alias'])test(`Standard audio edits preserve author semantics (${dependency})`,{timeout:120000},async t=>{
 const dependent=dependency!=='none',configPath=dependency==='config-case-alias'?'../MH.json':'../mh.json';
 const f=await nativeFixture(t,`standard-audio-refresh-${dependency}`),project=join(f.root,'project');
 await f.run('new',project);await mkdir(join(project,'assets'));
 const wave=Buffer.alloc(44+48000*6*2);wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(48000,24);wave.writeUInt32LE(96000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(wave.length-44,40);
 for(let at=44;at<wave.length;at+=2)wave.writeInt16LE(8192,at);
 await writeFile(join(project,'assets/tone.wav'),wave);
 const config=JSON.parse(await readFile(join(project,'mh.json'),'utf8'));
 Object.assign(config,{width:320,height:180,duration:8,audio:[{src:'assets/tone.wav',start:1,offset:.5,duration:2}]});
 await writeFile(join(project,'mh.json'),JSON.stringify(config));
 if(dependency==='config-case-alias'&&!await readFile(join(project,'MH.json')).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;})){t.skip('Requires a case-insensitive filesystem');return;}
 const scene=`${dependent?`import config from '${configPath}';`:''}const emit=type=>top.postMessage({audioRefreshTest:true,type},'*');export default({root})=>{emit('create');return {prepareFrame(time){emit('frame');root.textContent=${dependent?'String(config.audio[0].start)':'"picture"'}+':'+time;},dispose(){emit('dispose');root.replaceChildren();}};};`;
 await writeFile(join(project,'src/scene.js'),scene);
 const opened=await f.run('open',project),run=(...args)=>f.run(...args,'--project',project);
 const state=async()=>{const response=await fetch(`${opened.sessionUrl}/api/state`);assert(response.ok);return response.json();};
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true,args:['--mute-audio']});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'}),errors=[];page.on('pageerror',error=>errors.push(String(error)));
 await page.addInitScript(()=>{if(window!==top)return;window.audioRefreshEvents=[];addEventListener('message',event=>{if(event.data?.audioRefreshTest)window.audioRefreshEvents.push(event.data.type);});});
 await page.goto(opened.url);await page.locator('main[data-preview-current="true"]').waitFor();
 const picture=()=>page.frameLocator('[data-mh-preview]').frameLocator('iframe[title="Standard scene"]').locator('#root');
 assert.equal((await state()).standardAudioMutable,!dependent);
 const toggle=page.locator('.studio-timeline-toggle');if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
 await page.getByRole('button',{name:'解锁全部音频',exact:true}).click();
 const events=()=>page.evaluate(()=>window.audioRefreshEvents);
 async function ready(revision){await page.locator(`main[data-preview-current="true"][data-preview-revision="${revision}"]`).waitFor();await page.locator('[data-telemetry-id="timeline.standard.audio.lock"]:enabled').waitFor();}
 for(const mode of dependent?['start']:['start','move','end']){
  await page.locator('[data-audio-waveform="0"][data-waveform-status="ready"]').waitFor();
  const before=await state(),previous=await events();
  const handle=page.locator(`[data-audio-clip="0"] ${mode==='move'?'.studio-audio-clip-move':`[data-edge="${mode}"]`}`),box=await handle.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+(mode==='end'?-30:45),y,{steps:30});
  assert.deepEqual(await events(),previous,'audio draft does not prepare scene frames');
  const released=Date.now();await page.mouse.up();await ready(before.document.revision+1);const acknowledged=Date.now();
  await page.waitForTimeout(350);const after=await state();
  if(dependent){assert.notEqual(after.generation,before.generation);assert.equal(await picture().textContent(),`${after.document.audio[0].start}:0`);}
  else{assert.equal(after.generation,before.generation);assert.equal(after.buildId,before.buildId);assert.deepEqual(await events(),previous,'saving and its delayed watcher notifications retain the complete frame');}
  t.diagnostic(`${mode}: current preview after ${acknowledged-released}ms, retained=${!dependent}`);
 }
 if(!dependent){
  const before=await state();let previous=await events();
  await run('history','undo');await ready(before.document.revision+1);
  await run('history','redo');await ready(before.document.revision+2);assert.deepEqual(await events(),previous);
  const meters=()=>page.locator('.studio-monitor-meters [role="meter"]').evaluateAll(nodes=>nodes.map(node=>Number(node.getAttribute('aria-valuenow'))));
  const play=()=>page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]').click();
  // Warm the playback mixer before editing, then move the sound completely
  // outside its old window. The next play must discard that cached schedule.
  await run('studio','seek',String(before.document.audio[0].start+.1));await play();
  await f.until(async()=>(await meters()).some(value=>value>-50),'initial audio is audible');
  await run('studio','pause');await ready(before.document.revision+2);previous=await events();
  await run('audio','config','--json',JSON.stringify({index:0,patch:{start:5,volume:-6}}));await ready(before.document.revision+3);
  assert.equal((await state()).generation,before.generation);assert.deepEqual(await events(),previous,'Agent CLI edits share the same retained scene');
  await f.until(async()=>(await meters()).every(value=>value<=-60),'paused audio meter clears');
  await run('studio','seek','5.1');await play();
  await f.until(async()=>(await meters()).some(value=>value>-50),'edited audio is audible at its new time');
  await run('studio','pause');await ready(before.document.revision+3);
  const wav=join(f.root,'edited.wav');await run('render',wav,'--json',JSON.stringify({start:5.1,duration:.05}));assert((await readFile(wav)).subarray(44).some(byte=>byte!==0));
  await run('checkpoint','create','Audio edit');
 }else{
  const before=await state();await writeFile(join(project,'src/scene.js'),scene.replace("+':'+time","+':updated:'+time"));
  await f.until(async()=>(await state()).sourceCurrent&&(await state()).generation!==before.generation,'Agent source edit activated');
  await page.locator('main[data-preview-current="true"]').waitFor();
  await f.until(async()=>(await picture().textContent()).includes(':updated:'),'updated author scene is visible');
 }
 assert.equal(await readFile(join(project,'src/scene.js'),'utf8'),dependent?scene.replace("+':'+time","+':updated:'+time"):scene);
 assert.deepEqual(errors,[]);
});
