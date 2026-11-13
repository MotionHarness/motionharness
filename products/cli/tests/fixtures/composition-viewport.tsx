import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { CompositionView } from '@motionharness/core/composition-runtime';
import { createViewportController, projectToViewport, viewportToProject, viewportTransform, type ViewportOperation } from '@motionharness/studio/viewport';
const Point=defineComponent({id:'point',parameters:{x:field.number({label:'X',default:400}),y:field.number({label:'Y',default:200})},component({x,y}){return <div style={{position:'relative',width:1600,height:900,background:'#e2e8f0'}}><div data-marker style={{position:'absolute',left:x,top:y,width:20,height:20,background:'#00a060'}}/></div>;}});
const composition=defineComposition({id:'viewport',component:Point,width:1600,height:900,fps:30,duration:2}),schema=discoverComposition(composition),work=createCompositionDocument(schema),before=JSON.stringify(work);
const controller=createViewportController(),second=createViewportController();
const plane=document.getElementById('plane')!,preview=createRoot(plane),output=createRoot(document.getElementById('output')!);
flushSync(()=>{preview.render(<CompositionView composition={composition} schema={schema} document={work} time={0}/>);output.render(<CompositionView composition={composition} schema={schema} document={work} time={0}/>);});
controller.subscribe(()=>{plane.style.transform=viewportTransform(controller.read().view);});
const api={
 read:()=>controller.read(),
 dispatch:(operation:ViewportOperation,revision?:number)=>controller.dispatch(operation,revision),
 roundtrip:(point:{x:number;y:number})=>viewportToProject(controller.read().view,projectToViewport(controller.read().view,point)),
 at:(point:{x:number;y:number})=>viewportToProject(controller.read().view,point),
 check:()=>({unchanged:JSON.stringify(work)===before,revision:work.revision,second:second.read()}),
 close:()=>{controller.dispose();second.dispose();preview.unmount();output.unmount();},
};
Object.assign(globalThis,{viewportTest:api});
