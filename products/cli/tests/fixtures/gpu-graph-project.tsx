import { useRef } from 'react';
import { Canvas, defineComponent, defineComposition, field, GpuCanvas, useTime, type GpuGraph } from '@motionharness/sdk';
const Demo = defineComponent({
  id: 'gpu-graph', parameters: {
    gain: field.number({label:'Gain',default:.25,animatable:true}),
    bad: field.boolean({label:'Bad shader',default:false}),
  },
  component({gain,bad}) {
    const time=useTime();
    const source = useRef<HTMLCanvasElement>(null), mask = useRef<HTMLCanvasElement>(null), first = useRef<HTMLCanvasElement>(null);
    const background = useRef<HTMLDivElement>(null);
    const graph: GpuGraph = {passes:[
      {id:'combine', textures:{small:{pass:'small'},original:{input:'color'},mask:{input:'mask'}},
        uniforms:{gain,count:1,weights:[.25,.75],basis:[1,0,0,0,1,0,0,0,1],useMask:true},fragmentShader:bad?'#version 300 es\ninvalid shader':`#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D small, original, mask;
uniform float gain;
uniform int count; uniform float weights[2]; uniform mat3 basis; uniform bool useMask;
out vec4 color;
void main(){vec2 uv=(basis*vec3(vUV,1.0)).xy;vec4 c=texture(small,uv);vec4 o=texture(original,uv);color=vec4(c.r,gain*float(count)*(weights[0]+weights[1]),useMask?texture(mask,uv).r*0.5:0.0,o.a);}`},
      {id:'small', alphaMode:'premultiplied', vertexShader:`#version 300 es
out vec2 customUV;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);customUV=p;gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`, textures:{source:{input:'color'}},size:{width:16,height:16},fragmentShader:`#version 300 es
precision highp float;
in vec2 customUV;
uniform sampler2D source;
out vec4 color;
void main(){color=texture(source,customUV);}`},
    ],output:{pass:'combine'}};
    return <div style={{position:'relative',width:256,height:160,background:'#000'}}>
      <Canvas ref={source} width={64} height={64} draw={({context})=>{context.fillStyle='rgba(128,0,0,.5)';context.fillRect(0,0,64,64);}} style={{position:'absolute'}}/>
      <Canvas ref={mask} width={64} height={64} draw={({context})=>{context.fillStyle='#000';context.fillRect(0,0,64,64);context.fillStyle='#fff';context.fillRect(0,0,32,32);}} style={{position:'absolute',left:192}}/>
      <div style={{position:'absolute',left:64}}><GpuCanvas ref={first} width={64} height={64} inputs={{color:source,mask}} textureOptions={{color:{source:'bitmap'},mask:{source:'bitmap'}}} graph={graph}/></div>
      <div style={{position:'absolute',left:128}}><GpuCanvas width={64} height={64} inputs={{source:first}} textureOptions={{source:{source:'bitmap'}}} graph={{passes:[{id:'time',fragmentShader:'#version 300 es\nprecision highp float;in vec2 vUV;uniform sampler2D source;out vec4 color;uniform float time;void main(){vec4 c=texture(source,vUV);color=vec4(c.r,c.g+time*.25,c.ba);}',textures:{source:{input:'source'}},uniforms:{time}}],output:{pass:'time'}}}/></div>
      <div style={{position:'absolute',top:80,width:256,height:64,background:'#000'}}>
        <div ref={background} style={{position:'relative',zIndex:5,display:'flex',width:64,height:64}}><div style={{flex:1,background:'#400000'}}/></div>
        <div style={{position:'absolute',left:80,top:0,width:64,height:64}}>
          <GpuCanvas width={64} height={64} inputs={{background}} textureOptions={{background:{region:{x:0,y:0,width:64,height:64}}}} graph={{passes:[],output:{input:'background'}}}/>
        </div>
        <div style={{position:'absolute',left:0,top:0,zIndex:10,width:64,height:64,background:'#00ff00'}}/>
      </div>
    </div>;
  },
});
export default defineComposition({id:'gpu-graph',component:Demo,width:256,height:160,fps:30,duration:2});
