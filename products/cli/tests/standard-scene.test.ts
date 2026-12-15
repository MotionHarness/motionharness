// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {mountScene} from '@motionharness/core/standard-scene';
import {mountStandardHost as mountExecutionHost} from '../node/standard/execution.js';
const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:320,height:180,duration:4,fps:30} as const;
const paramConfig={...config,parameters:{title:{kind:'text',default:'Default'},rows:{kind:'table',identity:'id',columns:{id:{kind:'text',default:'a'},amount:{kind:'number',default:1}},default:[{id:'a',amount:1}]}}} as const;
Object.defineProperty(document,'fonts',{value:{ready:Promise.resolve()},configurable:true});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();document.head.replaceChildren();document.body.replaceChildren();});
it('keeps one author scene mounted and serializes asynchronous absolute-time frames',async()=>{
 const root=document.createElement('div'),events:string[]=[];let mounts=0,release!:()=>void;
 const barrier=new Promise<void>(resolve=>release=resolve);
 const scene=await mountScene({config,buildId:'test',createScene(){mounts++;return {async prepareFrame(time){events.push(`start:${time}`);if(time===2)await barrier;root.textContent=String(time);events.push(`end:${time}`);},dispose(){events.push('dispose');}};}},root);
 const a=scene.prepareFrame(2),b=scene.prepareFrame(.5);await Promise.resolve();expect(events).toEqual(['start:2']);release();await Promise.all([a,b]);
 await scene.prepareFrame(2);expect(root.textContent).toBe('2');expect(mounts).toBe(1);expect(events.slice(0,4)).toEqual(['start:2','end:2','start:0.5','end:0.5']);
 await scene.dispose();await scene.dispose();expect(events.filter(event=>event==='dispose')).toHaveLength(1);await expect(scene.prepareFrame(0)).rejects.toThrow(/disposed/);
});
it('does not dispose author resources while an asynchronous frame still owns them',async()=>{
 let release!:()=>void,disposed=false;const barrier=new Promise<void>(resolve=>release=resolve);
 const scene=await mountScene({config,buildId:'test',createScene:()=>({prepareFrame:()=>barrier,dispose(){disposed=true;}})},document.createElement('div'));
 const preparing=scene.prepareFrame(1);await Promise.resolve();const closing=scene.dispose();await Promise.resolve();expect(disposed).toBe(false);release();await preparing;await closing;expect(disposed).toBe(true);
});
it('keeps host dimensions after cssText replacement and lets ordinary author CSS override them',async()=>{
 const root=document.createElement('div');document.body.append(root);
 const scene=await mountScene({config,buildId:'style',createScene({root}){
  root.style.cssText='position:relative;overflow:hidden;background:red';
  const canvas=document.createElement('canvas');canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%';root.append(canvas);
  return {prepareFrame(){},dispose(){}};
 }},root);
 expect(getComputedStyle(root).width).toBe('320px');expect(getComputedStyle(root).height).toBe('180px');
 root.style.cssText='width:160px;height:90px';expect(getComputedStyle(root).height).toBe('90px');
 const token=root.getAttribute('data-mh-scene-root');await scene.dispose();
 expect(root.hasAttribute('data-mh-scene-root')).toBe(false);expect(document.head.textContent).not.toContain(token);
 root.remove();
});
it('releases scoped defaults on setup failure and throwing disposal',async()=>{
 const root=document.createElement('div');root.setAttribute('data-mh-scene-root','previous');document.body.append(root);
 const styles=document.head.querySelectorAll('style').length;
 await expect(mountScene({config,buildId:'bad',createScene(){throw Error('setup failed');}},root)).rejects.toThrow('setup failed');
 expect(root.getAttribute('data-mh-scene-root')).toBe('previous');expect(document.head.querySelectorAll('style').length).toBe(styles);
 const scene=await mountScene({config,buildId:'close',createScene:()=>({prepareFrame(){},dispose(){throw Error('close failed');}})},root);
 await expect(scene.dispose()).rejects.toThrow('close failed');expect(document.head.querySelectorAll('style').length).toBe(styles);root.remove();
});
it('passes saved document values into execution trial setup and frames',async()=>{
 document.head.innerHTML='<meta name="mh-api" content="http://127.0.0.1:4000/api"><meta name="mh-candidate" content="cand-1">';
 document.body.innerHTML='<div id="root"></div>';
 const saved={title:'Candidate Title',rows:[{id:'r1',amount:7}]};
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue({
  ok:true,
  json:async()=>({buildId:'trial-b',times:[0,1.5],document:{revision:3,settings:paramConfig,audio:[],values:saved}}),
 }));
 let initial:unknown;
 const frames:Array<{time:number;values:unknown}>=[];
 const result=await mountExecutionHost({
  config:paramConfig,
  buildId:'trial-b',
  audio:[],
  createScene(context){
   initial=context.values;
   return {prepareFrame(time,values){frames.push({time,values});},dispose(){}};
  },
 });
 expect(result).toEqual({buildId:'trial-b',revision:3,times:[0,1.5]});
 expect(initial).toEqual(saved);
 expect(frames).toEqual([{time:0,values:saved},{time:1.5,values:saved}]);
 expect(frames[0].values).toBe(initial);
 expect(frames[1].values).toBe(initial);
});
