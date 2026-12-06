import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';import {createCompositionDocument} from '@motionharness/core/composition';import {CompositionView} from '@motionharness/core/composition-runtime';
import {createPlaybackController,type PlaybackOperation} from '@motionharness/studio/playback';
const Point=defineComponent({id:'point',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:3,value:300}]}})},component({x}){return <div data-testid="point" data-x={x} style={{position:'absolute',left:x,top:20,width:20,height:20,background:'#00ff00'}}/>;}});
const composition=defineComposition({id:'playback',component:Point,width:400,height:100,fps:30,duration:3}),schema=discoverComposition(composition),work=createCompositionDocument(schema),before=JSON.stringify(work),root=createRoot(document.getElementById('scene')!);
const controller=createPlaybackController({duration:3}),other=createPlaybackController({duration:3});let fps=30;
function draw(){flushSync(()=>root.render(<CompositionView composition={composition} schema={schema} document={{...work,settings:{...work.settings,fps}}} time={controller.read().view.time}/>));}
controller.subscribe(draw);draw();
Object.assign(globalThis,{playbackTest:{read:()=>controller.read(),dispatch:(operation:PlaybackOperation,revision?:number)=>controller.dispatch(operation,revision),fps:(value:number)=>{fps=value;draw();},check:()=>({unchanged:JSON.stringify(work)===before,other:other.read()}),close:()=>{controller.dispose();other.dispose();root.unmount();}}});
