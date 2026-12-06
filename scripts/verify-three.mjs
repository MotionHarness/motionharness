import { findBrowserExecutable } from './browser-executable.mjs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url)),output=resolve(process.argv[2]??resolve(root,'.tmp/mh-three-proof'));
await mkdir(output,{recursive:true});
const sdk=JSON.parse(await readFile(resolve(root,'products/sdk/package.json'),'utf8'));
const alias=Object.fromEntries(Object.entries(sdk.exports).filter(([,v])=>v.import).map(([k,v])=>['@motionharness/sdk'+(k==='.'?'':k.slice(1)),resolve(root,'products/sdk',v.import)]));
await build({entryPoints:[resolve(root,'products/cli/tests/fixtures/composition-three.tsx')],bundle:true,format:'esm',jsx:'automatic',outfile:resolve(output,'proof.js'),alias,
  nodePaths:[resolve(root,'products/sdk/node_modules')],define:{'process.env.NODE_ENV':JSON.stringify(process.argv.includes('--development')?'development':'production')}});
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
const server=createServer(async(req,res)=>{
  if(req.url.startsWith('/texture.png')){if(req.url.includes('slow'))await new Promise(r=>setTimeout(r,400));res.setHeader('Content-Type','image/png');res.end(png);return;}
  if(req.url==='/missing.png'){res.writeHead(404).end();return;}
  if(req.url==='/proof.js'){res.setHeader('Content-Type','text/javascript');res.end(await readFile(resolve(output,'proof.js')));return;}
  res.setHeader('Content-Type','text/html');res.end('<html><body style="margin:0;background:#151923"><div id="root"></div><script type="module" src="/proof.js"></script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;const report={status:'running',checks:[],errors:[]};
try{
  browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
  const page=await browser.newPage({viewport:{width:640,height:360}});page.on('pageerror',e=>report.errors.push(e.message));
  page.on('console',message=>{if(message.type()==='error')console.error(message.text());});
  await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>window.threeProof);
  await page.evaluate(()=>window.threeProof.open());
  const a=await page.evaluate(()=>window.threeProof.frame(1.5));
  assert.equal(await page.locator('canvas[data-mh-canvas="three"]').getAttribute('data-mh-owner'),'1');
  report.checks.push('ThreeCanvas retains the owning composition instance for whole-surface Studio selection');
  assert.equal(a.probes.root.time,1.5);assert.equal(a.probes.root.clock,1.5);assert.equal(a.probes.child.time,1);
  assert.equal(a.probes.root.ready,1.5);assert.equal(a.domTime,'1.5');
  const b=await page.evaluate(()=>window.threeProof.frame(4));assert.notDeepEqual(a.pixels,b.pixels);
  const again=await page.evaluate(()=>window.threeProof.frame(1.5));assert.deepEqual(a.pixels,again.pixels);assert.equal(again.probes.root.delta,-2.5);
  const repeat=await page.evaluate(()=>window.threeProof.frame(1.5));assert.equal(repeat.probes.root.delta,0);
  report.checks.push('DOM/3D frame time, nested Instance start/offset with layerOrder, repeat/reverse seek and R3F clock/delta');
  const alpha=await page.evaluate(()=>window.threeProof.alpha());assert(alpha.transparent>0&&alpha.partial>0);
  await page.evaluate(()=>window.threeProof.frame(2.5,{gpu:true}));
  assert((await page.evaluate(()=>window.threeProof.compare()))<=2);
  await page.evaluate(()=>window.threeProof.frame(1.5,{gpu:false}));
  report.checks.push('transparent output and same-frame ThreeCanvas bitmap input to GpuCanvas');
  const changed=await page.evaluate(()=>window.threeProof.frame(1.5,{color:'#ff3355',multiple:true}));
  assert.equal(changed.probes.root.tint,'#ff3355');assert.equal(changed.pixels.length,2);assert.notEqual(changed.pixels[0],a.pixels[0]);
  await page.evaluate(()=>window.threeProof.options({asyncDelay:30}));
  const asyncFrame=await page.evaluate(()=>window.threeProof.frame(2));assert.equal(asyncFrame.probes.child.ready,1.5);
  report.checks.push('custom React context, independent R3F roots, MotionHarness async frame work finishes before R3F draw');
  const resized=await page.evaluate(()=>window.threeProof.frame(2,{width:192,multiple:false}));assert.deepEqual(resized.dimensions,[[192,100]]);
  await page.evaluate(()=>window.threeProof.frame(2,{width:160}));
  await page.evaluate(()=>window.threeProof.options({url:'/texture.png?slow',asyncDelay:0}));
  const start=Date.now();await page.evaluate(()=>window.threeProof.frame(3,{texture:true,multiple:false}));assert(Date.now()-start>=350);
  report.checks.push('managed asset URL and useLoader/Suspense block presentation until texture is ready');
  await page.screenshot({path:resolve(output,'texture.png')});
  await page.evaluate(()=>window.threeProof.options({ratio:2}));
  const scaled=await page.evaluate(()=>window.threeProof.frame(3));assert.deepEqual(scaled.dimensions,[[320,200]]);
  await page.evaluate(()=>window.threeProof.lose());
  await page.evaluate(()=>window.threeProof.frame(3));
  const stats=await page.evaluate(()=>window.threeProof.stats());assert(stats.length>=3);assert.equal(stats.at(-1).lost,false);
  report.checks.push('DPR resize and context-loss reconstruction');
  await page.evaluate(()=>window.threeProof.options({url:'/texture.png?slow=cancel'}));
  const cancelled=await page.evaluate(async()=>{
    const first=window.threeProof.frame(5).catch(e=>String(e));
    await new Promise(r=>setTimeout(r,40));const last=await window.threeProof.frame(6,{texture:false});await first;return last;
  });assert.equal(cancelled.domTime,'6');assert.equal(cancelled.probes.root.time,6);
  report.checks.push('overlapping seeks cancel stale resource work without presenting an old frame');
  await page.evaluate(()=>window.threeProof.options({fail:true}));
  await assert.rejects(()=>page.evaluate(()=>window.threeProof.frame(7)),/Intentional ThreeCanvas fixture failure/);
  await page.evaluate(()=>window.threeProof.options({fail:false}));await page.evaluate(()=>window.threeProof.frame(7));
  await page.evaluate(()=>window.threeProof.open());
  await page.evaluate(()=>window.threeProof.options({invalidLayer:true}));
  await assert.rejects(()=>page.evaluate(()=>window.threeProof.frame(1)),/Layer renders DOM/);
  await page.evaluate(()=>window.threeProof.open());
  await page.evaluate(()=>window.threeProof.options({url:'/missing.png'}));
  await assert.rejects(()=>page.evaluate(()=>window.threeProof.frame(1,{texture:true})),/load|image|texture/i);
  report.checks.push('component, renderer-boundary and loader errors reach the shared frame barrier');
  await page.evaluate(()=>window.threeProof.open());await page.evaluate(()=>window.threeProof.options({badShader:true}));
  await assert.rejects(()=>page.evaluate(()=>window.threeProof.frame(1)),/shader compilation failed/);
  await page.evaluate(()=>window.threeProof.options({badShader:false}));await page.evaluate(()=>window.threeProof.frame(1));
  report.checks.push('shader diagnostics include the frame context; corrected component/shader frames recover without remounting the parent');
  await page.evaluate(()=>window.threeProof.open());await page.evaluate(()=>window.threeProof.animate());
  const red=await page.evaluate(()=>window.threeProof.frame(0)),blue=await page.evaluate(()=>window.threeProof.frame(2)),middle=await page.evaluate(()=>window.threeProof.frame(1));
  assert.notDeepEqual(red.pixels,blue.pixels);assert.notDeepEqual(middle.pixels,red.pixels);assert.notDeepEqual(middle.pixels,blue.pixels);
  assert.equal(red.probes.root.rgb,'ff0000');assert.equal(blue.probes.root.rgb,'0000ff');assert.equal(middle.probes.root.rgb,'800080');
  const redAgain=await page.evaluate(()=>window.threeProof.frame(0));
  if(redAgain.pixels[0]!==red.pixels[0]){
    await writeFile(resolve(output,'keyframe-first.png'),Buffer.from(red.pixels[0].split(',')[1],'base64'));
    await writeFile(resolve(output,'keyframe-again.png'),Buffer.from(redAgain.pixels[0].split(',')[1],'base64'));
    console.log('keyframe probes',red.probes,redAgain.probes);
  }
  assert.deepEqual(redAgain.pixels,red.pixels);
  report.checks.push('logical-size changes and edit-kernel color keyframes drive R3F props under reverse seek');
  for(let i=0;i<3;i++){await page.evaluate(()=>window.threeProof.open());await page.evaluate(()=>window.threeProof.frame(1));await page.evaluate(()=>window.threeProof.close());}
  // R3F releases JSX resources on the scheduler's idle queue. Three r180 keeps
  // stale program descriptors after renderer.dispose(), so inspect native GL
  // program liveness and root ownership, not the descriptor array length.
  await page.waitForFunction(()=>window.threeProof.stats().every(x=>x.lost&&x.geometries===0&&x.livePrograms===0&&x.roots===0));
  report.disposed=await page.evaluate(()=>window.threeProof.stats());
  report.checks.push('repeated mount/unmount releases R3F roots, GPU geometries/programs and contexts');
  assert.equal(report.errors.length,3);
  assert.match(report.errors[0],/Intentional ThreeCanvas fixture failure/);
  assert.match(report.errors[1],/Layer renders DOM/);
  assert.match(report.errors[2],/Could not load \/missing.png/);
  report.expectedErrors=report.errors;report.errors=[];
  report.status='passed';console.log(JSON.stringify(report,null,2));
}catch(error){report.status='failed';report.errors.push(String(error));throw error;}
finally{await writeFile(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();await new Promise(r=>server.close(r));}
