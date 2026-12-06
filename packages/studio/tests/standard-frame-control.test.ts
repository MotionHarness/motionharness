// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {mountStandardStudio} from '../src/standard/index.js';
const mocks=vi.hoisted(()=>({prepare:vi.fn()}));
vi.mock('@motionharness/core/standard-preview',()=>({createStandardPreview:(_node:any,_base:any,state:any,callbacks:any)=>({
  setTarget(target:any){void mocks.prepare(target.time,()=>true).then((presented:boolean)=>{if(presented)callbacks.presented({...target,id:1,buildId:state.buildId,generation:state.generation});});},invalidate(){},dispose:async()=>{},
})}));
afterEach(()=>{window.dispatchEvent(new Event('pagehide'));vi.unstubAllGlobals();vi.useRealTimers();document.head.replaceChildren();document.body.replaceChildren();});
it.each(['commit','source-change'])('Standard seek waits for a committed frame: %s',async outcome=>{
  vi.useFakeTimers();vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>0);Object.defineProperty(navigator,'sendBeacon',{value:vi.fn(),configurable:true});
  document.head.innerHTML='<meta name="mh-api" content="/api"><meta name="mh-base" content="/base"><meta name="mh-client" content="test">';document.body.innerHTML='<div id="root"></div>';
  const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:320,height:180,duration:4,fps:30} as const;
  const state={projectType:'standard',schema:config,buildId:'b',generation:'1',styles:[],sourceCurrent:true,document:{version:2,projectType:'standard',revision:1,settings:{width:320,height:180,duration:4,fps:30},audio:[]}};
  const command={id:'seek',operation:{type:'playback',operation:{type:'seek',time:1.125}},expiresAt:Date.now()+5000};
  const reports:any[]=[];let remote=state;
  vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{let result:unknown=remote;if(url.endsWith('agent-sync'))result={enabled:false,agents:[]};if(url.endsWith('exports/capabilities'))result={proRes:false};if(url.endsWith('studio/report')){reports.push(JSON.parse(init!.body as string));result={command};}return {ok:true,json:async()=>result};}));
  let release!:()=>void;const barrier=new Promise<void>(resolve=>release=resolve);
  mocks.prepare.mockImplementation(async(time:number,current:()=>boolean)=>{if(time===1.125)await barrier;return current();});
  await mountStandardStudio({config,buildId:'b'});await vi.advanceTimersByTimeAsync(800);
  expect(reports.some(report=>report.ack)).toBe(false);expect(reports.length).toBeGreaterThan(1);
  if(outcome==='source-change'){remote={...state,buildId:'next',generation:'2'};await vi.advanceTimersByTimeAsync(400);}
  release();await vi.advanceTimersByTimeAsync(400);
  const acknowledged=reports.find(report=>report.ack?.id==='seek');
  if(outcome==='source-change'){expect(acknowledged.ack.error).toMatch(/changed/);return;}
  expect(acknowledged.ack.error).toBeUndefined();
  expect(acknowledged.state.preview.displayed).toMatchObject({buildId:'b',generation:'1',revision:1,time:1.125});
});
