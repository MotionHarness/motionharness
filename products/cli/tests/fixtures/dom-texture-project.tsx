import {useRef,useCallback} from 'react';
import {Canvas,Video,Image,Mask,defineComponent,defineComposition,defineFont,field,useFont,type CanvasFrameContext} from '@motionharness/sdk';
import './texture.css';
import fontFile from './assets/font.ttf';import picture from './assets/picture.svg';import clip from './assets/video.mp4';
const font=defineFont({family:'Texture font',faces:[{asset:fontFile,weight:500}]});
const programs=new WeakMap<WebGL2RenderingContext,{program:WebGLProgram;texture:WebGLTexture}>();
function program(gl:WebGL2RenderingContext){let stored=programs.get(gl);if(stored)return stored;const compile=(type:number,source:string)=>{const shader=gl.createShader(type)!;gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader)!);return shader;};const p=gl.createProgram()!;const vertex=compile(gl.VERTEX_SHADER,'#version 300 es\nout vec2 uv;void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);uv=p;gl_Position=vec4(p*2.0-1.0,0,1);}');const fragment=compile(gl.FRAGMENT_SHADER,'#version 300 es\nprecision highp float;in vec2 uv;uniform sampler2D source;out vec4 color;void main(){vec4 c=texture(source,uv);color=vec4(c.rgb*c.a,c.a);}');gl.attachShader(p,vertex);gl.attachShader(p,fragment);gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p)!);gl.deleteShader(vertex);gl.deleteShader(fragment);stored={program:p,texture:gl.createTexture()!};programs.set(gl,stored);return stored;}
const Demo=defineComponent({id:'textures',parameters:{text:field.text({label:'Text',default:'MMMM'}),mode:field.select({label:'Mode',default:'normal',options:[{label:'Normal',value:'normal'},{label:'Self',value:'self'},{label:'Cycle',value:'cycle'},{label:'Foreign',value:'foreign'}]})},component({text,mode}){
 const cycleA=useRef<HTMLDivElement>(null),cycleB=useRef<HTMLDivElement>(null),source=useRef<HTMLDivElement>(null),scene=useRef<HTMLDivElement>(null),outputs=useRef<HTMLDivElement>(null),foreground=useRef<HTMLDivElement>(null),fontFamily=useFont(font);
 const draw=useCallback(async({context:gl,texture}:CanvasFrameContext<WebGL2RenderingContext>)=>{
  if(mode==='self'){await texture(scene.current);return;}if(mode==='foreign'){await texture(document.body);return;}
  const input=await texture(source.current);const owned=program(gl);gl.useProgram(owned.program);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,owned.texture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,input.source);gl.uniform1i(gl.getUniformLocation(owned.program,'source'),0);gl.drawArrays(gl.TRIANGLES,0,3);outputs.current!.dataset.textureTime=String(input.time);outputs.current!.dataset.texturePixels=String(input.pixelWidth);(outputs.current as any).borrowed=input.source;
 },[mode]);
 return <div ref={scene} style={{position:'relative',width:600,height:300,background:'#000'}}>
  <div ref={source} data-testid="input" style={{position:'absolute',left:0,top:0,width:240,height:160,background:'#123456',color:'#fff',fontFamily,fontWeight:500}}>
   <span style={{position:'absolute',left:10,top:0,fontFamily,fontWeight:500,fontSize:40,lineHeight:'50px'}}>{text}</span>
   <div style={{position:'absolute',left:0,top:80}}><Canvas width={40} height={40} draw={async({context,time})=>{await new Promise(resolve=>setTimeout(resolve,25));context.fillStyle=`rgb(${Math.round(time*100)},50,0)`;context.fillRect(0,0,40,40);}}/></div>
   <Video asset={clip} style={{position:'absolute',left:40,top:80,width:40,height:40}}/>
   <Image asset={picture} style={{position:'absolute',left:90,top:80,width:32,height:32}}/>
   <span className="css-font" style={{position:'absolute',left:10,top:60,fontSize:20,lineHeight:'20px'}}>MMMM</span>
   <span className="pseudo" style={{position:'absolute',left:10,top:130,fontSize:20,lineHeight:'20px'}}/>
   <div style={{position:'absolute',left:180,top:80}}><Mask width={40} height={40} mask={<circle cx={20} cy={20} r={15} fill="white"/>}><div style={{width:40,height:40,background:'#ffff00'}}/></Mask></div>
   <svg width="40" height="40" style={{position:'absolute',left:140,top:80}}><circle cx="20" cy="20" r="15" fill="#ff00ff"/></svg>
  </div>
  <div ref={outputs} data-testid="outputs" style={{position:'absolute',left:300,top:0}}>
   {mode==='cycle'&&<><div ref={cycleA}><Canvas width={10} height={10} draw={async({texture})=>{await texture(cycleB.current);}}/></div><div ref={cycleB}><Canvas width={10} height={10} draw={async({texture})=>{await texture(cycleA.current);}}/></div></>}
   <Canvas mode="webgl2" width={240} height={160} draw={draw}/>
   <div style={{position:'absolute',top:180}}><Canvas width={100} height={60} draw={async({context,texture})=>{const input=await texture(scene.current,{width:600,height:300,region:{x:0,y:0,width:100,height:60},exclude:[outputs.current!,foreground.current!]});context.drawImage(input.source,0,0,100,60);}}/></div>
  </div>
  <div ref={foreground} style={{position:'absolute',left:0,top:0,width:8,height:8,background:'#0000ff'}}/>
 </div>;
}});
export default defineComposition({id:'dom-textures',component:Demo,fonts:[font],width:600,height:300,fps:30,duration:1});
