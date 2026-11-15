import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { seekTime } from './native-verification-ui.mjs';
import { createVerifier } from './verification-harness.mjs';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'E02',scope:'video time controls backend; new UI deferred',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
async function at(time,target,red){await seekTime(page,session,String(time));await until(async()=>page.locator('[data-mh-preview-buffer="visible"] video[data-mh-video]').evaluate((video,{target,red})=>{if(video.seeking||video.readyState<2||Math.abs(Number(video.dataset.mhPreparedTime)-target)>1e-5)return false;const canvas=document.createElement('canvas');canvas.width=160;canvas.height=120;const c=canvas.getContext('2d');c.drawImage(video,0,0);const pixel=c.getImageData(20,20,1,1).data;return video.paused&&Math.abs(pixel[0]-red)<6&&pixel[3]===255;},{target,red}),'decoded video target and pixels');}
try{
 await prepareProject(root,project);
 await mkdir(join(project,'src/assets'));await cp('products/cli/tests/fixtures/frame-colors.mp4',join(project,'src/assets/video.mp4'));
 const source=`import {defineComponent,defineComposition,field,Video} from '@motionharness/sdk';import video from './assets/video.mp4';const Poster=defineComponent({id:'poster',parameters:{rate:field.number({label:'Rate',default:1,min:-4,max:4,animatable:true}),offset:field.number({label:'Offset',default:0,min:0}),hold:field.boolean({label:'Hold',default:false}),holdTime:field.number({label:'Hold time',default:.6,min:0}),loop:field.boolean({label:'Loop',default:false})},component({rate,offset,hold,holdTime,loop}){return <Video asset={video} playbackRate={rate} startFrom={offset} holdAt={hold?holdTime:undefined} loop={loop} style={{width:160,height:120,display:'block'}}/>}});export default defineComposition({id:'video-time',component:Poster,width:160,height:120,fps:30,duration:3});`;
 await writeFile(join(project,'src/project.tsx'),source);await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);
 let state=await run(["inspect", "--view", "full", "--project", project]);const id=state.document.rootInstanceId;const edit=(name,value)=>run(["param", "set", id, name, "--value", JSON.stringify(value), "--project", project]);
 await at(.2,.2,51);await edit('rate',2);await at(.2,.4,102);await at(.1,.2,51);await at(.2,.4,102);await edit('loop',true);await at(.7,.4,102);
 await edit('hold',true);await at(.1,.6,153);await at(2.2,.6,153);await page.waitForTimeout(250);assert.equal(await page.locator('[data-mh-preview-buffer="visible"] video[data-mh-video]').evaluate(v=>v.currentTime),.6);
 await edit('hold',false);await edit('rate',0);await edit('offset',.4);await at(2,.4,102);await edit('rate',-1);await edit('offset',.8);await at(.2,.6,153);await at(2,0,0);
 report.steps.push('real decoded frames verify normal/double/zero/reverse rates, offsets, modulo loops, explicit hold and negative-target clamp; backward seek and wall-clock waiting do not advance playback');
 await edit('rate',2);await edit('offset',0);await edit('hold',true);await run(["project", "settings", "--json", '{"fps":60}', "--project", project]);await at(1.7,.6,153);
 const before=await readFile(join(project,'document.json'),'utf8');await assert.rejects(edit('holdTime',-1));assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
 await run(["render", join(root,'held-video.png'), "--json", '{"start":1.7}', "--project", project]);const bytes=await readFile(join(root,'held-video.png'));const pixel=await page.evaluate(async data=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=160;canvas.height=120;const c=canvas.getContext('2d');c.drawImage(image,0,0);return [...c.getImageData(20,20,1,1).data];},bytes.toString('base64'));assert(Math.abs(pixel[0]-153)<6&&pixel[3]===255);
 report.steps.push('FPS changes preserve held source time; invalid hold input is atomic; real PNG export contains the expected decoded held frame');
 await run(["checkpoint", 'create', 'Video control', "--project", project]);await run(["pack", join(root,'video.vmg'), "--project", project]);await stop();const opened=join(root,'opened');await run(["unpack", join(root,'video.vmg'), opened]);await launch(opened);await page.goto(session.url);await at(.2,.6,153);
 report.steps.push('Checkpoint validation and package/open/recompile retain control parameters and original video bytes, reproducing the held decoded frame');assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
