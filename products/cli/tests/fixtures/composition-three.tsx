import React, {createContext, useContext, useLayoutEffect, useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {useFrame as useThreeFrame, useLoader, useThree, _roots} from '@react-three/fiber';
import {TextureLoader, SRGBColorSpace, type Mesh, type MeshBasicMaterial} from 'three';
import {defineComponent, defineComposition, discoverComposition, field, Instance, Layer, GpuCanvas, useAsset, useFrame, useTime} from '@motionharness/sdk';
import {ThreeCanvas,materialColor} from '@motionharness/sdk/three';
import {CompositionView} from '../../../../packages/core/src/composition/runtime';
import {createCompositionFrameScope} from '../../../../packages/core/src/composition/frames';
import {createCompositionDocument, setCompositionKeyframe} from '../../../../packages/core/src/composition/document';
import {MhRenderResolutionProvider} from '../../../../packages/core/src/graphics/resolution';

const Tint=createContext('#22ee77');
const probes:Record<string,unknown>={};
const renderers:ReturnType<typeof useThree>['gl'][]=[];
let textureUrl='/texture.png',fail=false,invalidLayer=false,badShader=false,asyncDelay=0;
const asset={$asset:'a'.repeat(64),kind:'image' as const,name:'grid.png'};
function Box({name,texture=false}:{name:string;texture?:boolean}) {
  const time=useTime(),tint=useContext(Tint),mesh=useRef<Mesh>(null);
  const renderer=useThree(s=>s.gl);
  useLayoutEffect(()=>{renderers.push(renderer);},[renderer]);
  useFrame(async({time,signal})=>{
    if(asyncDelay)await new Promise(resolve=>setTimeout(resolve,asyncDelay));
    signal.throwIfAborted();probes[name+'Ready']=time;
  });
  useThreeFrame(({clock},delta)=>{
    probes[name]={time,clock:clock.getElapsedTime(),delta,tint,rgb:(mesh.current?.material as MeshBasicMaterial)?.color?.getHexString(),ready:probes[name+'Ready']};
    if(mesh.current)mesh.current.rotation.y=time*.7;
  });
  if(fail)throw new Error('Intentional ThreeCanvas fixture failure');
  if(invalidLayer)return <Layer value={{x:0}} />;
  if(badShader)return <mesh><planeGeometry/><shaderMaterial vertexShader="void main(){gl_Position=vec4(position,1.0);}" fragmentShader="void main(){gl_FragColor=missingSymbol;}"/></mesh>;
  return <mesh ref={mesh}>
    <boxGeometry args={[1.3,1.3,1.3]}/>
    {texture?<Texture/>:<meshBasicMaterial {...materialColor(tint)} transparent opacity={materialColor(tint).opacity*.7}/>}
  </mesh>;
}
function Texture(){const url=useAsset(asset),map=useLoader(TextureLoader,url);map.colorSpace=SRGBColorSpace;return <meshBasicMaterial map={map}/>;}
const Child=defineComponent({id:'three-child',parameters:{},component:()=> <Box name="child"/>});
const Root=defineComponent({id:'three-root',parameters:{
  color:field.color({label:'Color',default:'#22ee77',animatable:true}),
  width:field.number({label:'Width',default:160}),
  texture:field.boolean({label:'Texture',default:false}),
  multiple:field.boolean({label:'Multiple',default:false}),
  gpu:field.boolean({label:'GPU consumer',default:false}),
  child:field.component({label:'Child',component:Child,timing:{start:1,offset:.5}}),
},component:({color,width,texture,multiple,gpu,child})=>{
  const time=useTime(),input=useRef<HTMLCanvasElement>(null);
  return <Tint.Provider value={color}><div data-time={time}>
    <ThreeCanvas ref={input} width={width} height={100} camera={{position:[0,0,4]}}>
      <group position={[-.8,0,0]}><Box name="root" texture={texture}/></group>
      <group position={[.8,0,0]}><Instance value={child}/></group>
    </ThreeCanvas>
    {multiple&&<ThreeCanvas width={80} height={80}><Box name="second"/></ThreeCanvas>}
    {gpu&&<GpuCanvas width={160} height={100} inputs={{source:input}} textureOptions={{source:{source:'bitmap'}}} graph={{passes:[{id:'copy',fragmentShader:'#version 300 es\nprecision highp float; in vec2 vUV; uniform sampler2D source; out vec4 color; void main(){color=texture(source,vUV);}',textures:{source:{input:'source'}}}],output:{pass:'copy'}}}/>}
  </div></Tint.Provider>;
}});
const composition=defineComposition({id:'three-proof',component:Root,width:320,height:180,fps:30,duration:10});
const schema=discoverComposition(composition);
let root:ReturnType<typeof createRoot>,frames:ReturnType<typeof createCompositionFrameScope>,document:ReturnType<typeof createCompositionDocument>;
let ratio=1;
async function close(){if(root){flushSync(()=>root.unmount());await frames.dispose();}return {canvases:window.document.querySelectorAll('canvas').length};}
async function open(){if(root)await close();let id=0;document=createCompositionDocument(schema,()=>String(++id));
  document.layerOrder=Object.keys(document.instances);frames=createCompositionFrameScope();root=createRoot(window.document.getElementById('root')!);
  fail=false;invalidLayer=false;badShader=false;asyncDelay=0;ratio=1;renderers.length=0;
}
async function frame(time:number,values:Record<string,unknown>={}){
  const instance=document.instances[document.rootInstanceId];
  document={...document,instances:{...document.instances,[document.rootInstanceId]:{...instance,values:{...instance.values,...values} as typeof instance.values}}};
  flushSync(()=>root.render(<React.StrictMode><MhRenderResolutionProvider pixelRatio={ratio}><CompositionView composition={composition} schema={schema} document={document} time={time} frames={frames}
    resources={{url:()=>textureUrl,fontFamily:()=>''} as any}/></MhRenderResolutionProvider></React.StrictMode>));
  await frames.wait();
  return {probes:structuredClone(probes),domTime:window.document.querySelector('[data-time]')?.getAttribute('data-time'),
    pixels:[...window.document.querySelectorAll('canvas')].map(c=>c.toDataURL()),
    dimensions:[...window.document.querySelectorAll('canvas')].map(c=>[c.width,c.height])};
}
Object.assign(window,{threeProof:{open,frame,close,
  animate(){for(const [time,value]of [[0,'#ff0000'],[2,'#0000ff']] as const)document=setCompositionKeyframe(document,schema,{instanceId:document.rootInstanceId,parameter:'color',time,value,expectedRevision:document.revision});},
  options(options:{url?:string;fail?:boolean;invalidLayer?:boolean;badShader?:boolean;asyncDelay?:number;ratio?:number}){
    if(options.url!==undefined)textureUrl=options.url;if(options.fail!==undefined)fail=options.fail;
    if(options.invalidLayer!==undefined)invalidLayer=options.invalidLayer;if(options.asyncDelay!==undefined)asyncDelay=options.asyncDelay;
    if(options.badShader!==undefined)badShader=options.badShader;
    if(options.ratio!==undefined)ratio=options.ratio;
  },
  lose(){renderers.at(-1)!.forceContextLoss();},
  alpha(){const c=window.document.querySelector('canvas')!,p=c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;let transparent=0,partial=0;for(let i=3;i<p.length;i+=4){if(p[i]===0)transparent++;else if(p[i]<255)partial++;}return {transparent,partial};},
  compare(){const [a,b]=[...window.document.querySelectorAll('canvas')].map(c=>c.getContext('2d')!.getImageData(0,0,c.width,c.height).data);let max=0;for(let i=0;i<a.length;i++)max=Math.max(max,Math.abs(a[i]-b[i]));return max;},
  stats(){return renderers.map(r=>({lost:r.getContext().isContextLost(),geometries:r.info.memory.geometries,
    livePrograms:r.info.programs?.filter(p=>r.getContext().isProgram(p.program)).length??0,roots:_roots.size}));},
}});
