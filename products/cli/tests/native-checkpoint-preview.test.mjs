import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

test('Standard Checkpoint replacements decode cached images and retire the previous scene', {timeout:120000},async t=>{
 const f=await nativeFixture(t,'checkpoint-preview'),project=join(f.root,'project');
 await f.run('new',project);
 await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:3,fps:30}));
 const image=new PNG({width:64,height:64});for(let at=0;at<image.data.length;at+=4)image.data.set([190,40,70,255],at);
 await mkdir(join(project,'assets'),{recursive:true});
 await writeFile(join(project,'assets/reference.png'),PNG.sync.write(image));
 await writeFile(join(project,'src/scene.js'),`import reference from '../assets/reference.png';
 export default ({root})=>{
  const images=Array.from({length:24},()=>{const image=new Image();image.src=reference;root.append(image);return image;});
  const ready=Promise.all(images.map(image=>image.decode()));
  return {async prepareFrame(time){await ready;root.dataset.decoded=String(time);},dispose(){root.replaceChildren();}};
 };`);
 const session=await f.run('open',project),checkpoint=(await f.run('checkpoint','create','Image scene','--project',project)).checkpoint;
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 const page=await browser.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
 await f.run('studio','seek','1.25','--project',project);
 for(let round=0;round<3;round++){
  const restored=await f.run('checkpoint','restore',checkpoint.id,'--project',project);
  await page.waitForFunction(revision=>{
   const main=document.querySelector('main');
   if(main.dataset.previewError)throw Error(main.dataset.previewError);
   return main.dataset.previewCurrent==='true'&&Number(main.dataset.previewRevision)===revision;
  },restored.state.document.revision,{timeout:15000});
  await f.run('studio','seek','1.5','--project',project);
  const preview=page.frameLocator('iframe[data-mh-preview]');
  await preview.frameLocator('iframe[style*="opacity: 1"]').locator('#root[data-decoded="1.5"]').waitFor();
  assert.equal(await page.locator('iframe[data-mh-preview]').count(),1,'the obsolete preview is removed');
  assert.equal(page.frames().length,4,'only the Studio, preview owner and two scene buffers remain');
 }
 const output=join(f.root,'restored.png');await f.run('preview','--time','1.5','--output',output,'--project',project);
 const rendered=PNG.sync.read(await readFile(output)),at=(8*rendered.width+8)*4;
 assert(Math.abs(rendered.width/rendered.height-320/180)<.01,'the display-sized preview preserves the project aspect ratio');
 assert.deepEqual([...rendered.data.subarray(at,at+4)],[190,40,70,255],'capturing the restored frame retains the decoded image pixels');
 assert.deepEqual(errors,[]);
});
