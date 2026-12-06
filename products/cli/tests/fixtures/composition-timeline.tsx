import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { CompositionView } from '@motionharness/core/composition-runtime';
import { createTimelineController, timelineTimeToPixel, timelinePixelToTime, timelineTicks, type TimelineOperation } from '@motionharness/studio/timeline';
const Point=defineComponent({id:'point',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100}]}})},component({x}){return <div data-testid="timed-point" data-x={x} style={{position:'absolute',left:x,top:20,width:20,height:20,background:'#00aa66'}}/>;}});
const composition=defineComposition({id:'timeline',component:Point,width:200,height:100,fps:30,duration:2}),schema=discoverComposition(composition),work=createCompositionDocument(schema),before=JSON.stringify(work);
const controller=createTimelineController({duration:2,fps:30,width:600}),other=createTimelineController({duration:2,fps:30,width:600});
const root=createRoot(document.getElementById('scene')!),rail=document.getElementById('rail')!,key=document.getElementById('key')!,ticks=document.getElementById('ticks')!;
function draw(){const view=controller.read().view;rail.style.width=`${view.width}px`;key.style.left=`${timelineTimeToPixel(view,1)}px`;ticks.textContent=timelineTicks(view).map(tick=>tick.label).join(' · ');flushSync(()=>root.render(<CompositionView composition={composition} schema={schema} document={work} time={view.time}/>));}
controller.subscribe(draw);draw();
Object.assign(globalThis,{timelineTest:{
 read:()=>controller.read(),dispatch:(operation:TimelineOperation,revision?:number)=>controller.dispatch(operation,revision),
 at:(pixel:number)=>timelinePixelToTime(controller.read().view,pixel),ticks:()=>timelineTicks(controller.read().view),
 check:()=>({unchanged:JSON.stringify(work)===before,times:work.instances[work.rootInstanceId].tracks.x.keyframes.map(frame=>frame.time),other:other.read()}),
 close:()=>{controller.dispose();other.dispose();root.unmount();},
}});
