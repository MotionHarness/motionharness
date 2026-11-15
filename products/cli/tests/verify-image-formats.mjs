import {selectGlobal} from './native-verification-ui.mjs';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { packSdk } from './sdk-package-fixture.mjs';
import { seekTime } from './native-verification-ui.mjs';
import assert from 'node:assert/strict';
import { spawn } from './verification-process.mjs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root = resolve(process.argv[2]); await mkdir(root, { recursive: true });
const project = join(root, 'project'), cli = resolve('products/cli/tests/native-verification-driver.mjs');
let host, browser, page, session;
const report = { capability: 'E01', status: 'running', steps: [], errors: [] };
function command(program, args, cwd = process.cwd()) { return new Promise((resolve, reject) => {
  const child = spawn(program, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
  child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
  child.once('error', reject); child.once('exit', code => code === 0 ? resolve(output) : reject(new Error(output)));
}); }
const run = async args => JSON.parse(await command(process.execPath, [cli, ...args]));
async function until(check, label, timeout = 60000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 80)); } throw new Error('Timed out: ' + label); }
async function launch(project) {
  host = spawn(process.execPath, [cli, "open", project], { stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
  host.stdout.on('data', data => output += data); host.stderr.on('data', data => output += data);
  await until(() => { if (host.exitCode !== null) throw new Error(output); const line = output.split('\n').find(line => line.startsWith('{') && line.includes('project-opened')); if (line) { session = JSON.parse(line); return true; } }, 'host ready');
}
async function stop() { if (!host || host.exitCode !== null) return; await new Promise((resolve, reject) => { const timer = setTimeout(() => { host.kill('SIGKILL'); reject(new Error('shutdown timeout')); }, 20000); host.once('exit', () => { clearTimeout(timer); resolve(); }); host.kill('SIGTERM'); }); }
async function displayed() { await until(async () => await page.locator('main').getAttribute('data-preview-current') === 'true', 'prepared displayed frame'); }
async function pixels() { return page.getByTestId('composition-stage').locator('img').evaluateAll(async images => {
  await Promise.all(images.map(image => image.decode()));
  return images.map(image => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; const c = canvas.getContext('2d'); c.drawImage(image, 0, 0, 1, 1); return { width: image.naturalWidth, height: image.naturalHeight, pixel: [...c.getImageData(0, 0, 1, 1).data] }; });
}); }
try {
  const sdkTarball = await packSdk(root);
  await run(["new", project, '--type', 'pro', '--sdk', 'file:./vendor/mh-sdk.tgz', "--no-install"]);
  await mkdir(join(project, 'vendor')); await cp(sdkTarball, join(project, 'vendor/mh-sdk.tgz'));
  await cp('products/cli/tests/fixtures/image-formats', join(project, 'src/assets'), { recursive: true });
  await writeFile(join(project, 'mh.json'), JSON.stringify({ version: 2, entry: 'src/project.tsx' }));
  await writeFile(join(project, 'src/project.tsx'), `import {defineComponent,defineComposition,field,Image} from '@motionharness/sdk';
import a from './assets/preview.svg';import b from './assets/preview.gif';import c from './assets/preview.avif';import d from './assets/animated.gif';
const Poster=defineComponent({id:'formats',parameters:{a:field.asset({label:'SVG',accept:'image',default:a}),b:field.asset({label:'GIF',accept:'image',default:b}),c:field.asset({label:'AVIF',accept:'image',default:c}),d:field.asset({label:'Animated GIF',accept:'image',default:d})},component(props){return <div style={{display:'flex',background:'#ffffff',width:320,height:80}}>{[props.a,props.b,props.c,props.d].map((asset,index)=><Image key={index} asset={asset} style={{width:80,height:60,objectFit:'fill',imageRendering:'pixelated'}}/>)}</div>}});
export default defineComposition({id:'formats',component:Poster,width:320,height:80,fps:30,duration:1});`);
  await command('pnpm', ['install', '--ignore-workspace', '--ignore-scripts'], project);
  await launch(project);
  browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable() });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(session.url);await selectGlobal(page); await displayed();
  const initial = await run(["inspect", "--view", "full", "--project", project]), id = initial.document.rootInstanceId;
  for (const [name,mime] of [['a','image/svg+xml'],['b','image/gif'],['c','image/avif'],['d','image/gif']]) {
    const ref = initial.document.instances[id].values[name]; assert.equal(ref.kind, 'image'); assert.equal(initial.assets.find(a => a.reference.$asset === ref.$asset).mime, mime);
  }
  const first = await pixels(); assert.equal(first.length, 4); assert(first.every(image => image.width > 0)); assert.deepEqual(first[3].pixel, [255,0,0,255]);
  await new Promise(resolve => setTimeout(resolve, 500)); assert.deepEqual(await pixels(), first);
  await seekTime(page,session,.8); await displayed(); const later=await pixels(); assert.deepEqual(later.slice(0,3),first.slice(0,3)); assert.deepEqual(later[3].pixel,[0,0,255,255]);
  // The current picker advertises formats through its file input, not legacy notes.
  for(const name of ['a','b','c','d']) { const accepted=await page.getByTestId(`field-${id}-${name}`).locator('input[type="file"]').getAttribute('accept');for(const mime of ['image/svg+xml','image/gif','image/avif'])assert(accepted.includes(mime)); }
  report.steps.push('source SVG/GIF/AVIF imports discover as images; all decode; animated GIF remains stable while paused and follows MotionHarness seeks');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByTestId(`field-${id}-c`).locator('[data-telemetry-id="components.assets.asset-picker.button.003"]').click()]);await chooser.setFiles(join(project,'src/assets/animated.gif'));
  await until(async () => (await run(["inspect", "--view", "full", "--project", project])).document.instances[id].values.c.$asset === initial.document.instances[id].values.d.$asset, 'Studio replacement saved');
  await run(["asset", "bind", id, 'c', join(project, 'src/assets/preview.avif'), "--project", project]);
  await until(async () => (await run(["inspect", "--view", "full", "--project", project])).document.instances[id].values.c.$asset === initial.document.instances[id].values.c.$asset, 'CLI AVIF replacement saved');
  await displayed();
  report.steps.push('Studio GIF replacement and CLI AVIF replacement preserve image kinds and saved instance values');
  const invalid = join(root, 'animated.svg'); await writeFile(invalid, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"><animate attributeName="x" values="0;1" dur="1s"/></rect></svg>');
  const beforeInvalid = (await run(["inspect", "--view", "full", "--project", project])).document.revision;
  await assert.rejects(run(["asset", "bind", id, 'a', invalid, "--project", project]), /static|MotionHarness time/);
  assert.equal((await run(["inspect", "--view", "full", "--project", project])).document.revision, beforeInvalid);
  report.steps.push('the shared SVG validation rejects an independent animation clock before changing saved data');
  const result = await run(["render", join(root, 'formats.png'), "--json", JSON.stringify({start:.8}), "--project", project]); assert.equal(result.saved, true);
  const output = await readFile(join(root,'formats.png')); assert.equal(output.readUInt32BE(16),320); assert.equal(output.readUInt32BE(20),80);
  const captured = await page.evaluate(async data => {const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const c=document.createElement('canvas');c.width=320;c.height=80;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);return [...ctx.getImageData(280,30,1,1).data];},output.toString('base64')); assert(captured[2] >= 253 && captured[1] <= 2 && captured[0] <= 2 && captured[3] === 255, 'captured requested GIF frame survives capture color conversion');
  await run(["pack", join(root,'formats.vmg'), "--project", project]); await stop();
  const opened=join(root,'opened');await run(["unpack", join(root,'formats.vmg'), opened]);await launch(opened);await page.goto(session.url);await displayed();assert.deepEqual(await pixels(),first);
  report.steps.push('real PNG capture contains the MH-selected GIF frame; source/data/originals survive package/open/recompile with the same decoded image pixels');
  assert.deepEqual(report.errors,[]);report.status='passed';
} catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}
finally {await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
