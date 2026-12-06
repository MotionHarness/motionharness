// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {createRef} from 'react';
import {Canvas,GpuCanvas,Image,Video,Layer,Mask,EffectStack,TrimPath} from '@motionharness/sdk';
import {RuntimeProvider,type AuthoringRuntime,type FrameScopePort} from '@motionharness/sdk/host';
afterEach(cleanup);

it('DOM presentation APIs forward refs, events and attributes while retaining host-owned properties',async()=>{
 const work:Promise<unknown>[]=[],dispose=vi.fn(async()=>{});
 const draw=vi.fn(async()=>{}),releaseVideo=vi.fn(async()=>{}),releaseImage=vi.fn();
 const frames:FrameScopePort={signal:new AbortController().signal,track:promise=>{work.push(promise);},cleanup:promise=>{work.push(promise);},canvas:()=>({draw,dispose}),gpu:()=>({draw,dispose}),video:async()=>{},releaseVideo};
 const runtime:AuthoringRuntime={time:0,frames,renderInstance:()=>null,resources:{url:()=>'/prepared-image.png',fontFamily:()=> 'sans-serif',isAnimatedImage:asset=>asset.name==='animated.gif',imageFrame:async()=>{},releaseImage}};
 const layer=createRef<HTMLDivElement>(),canvas=createRef<HTMLCanvasElement>(),gpu=createRef<HTMLCanvasElement>(),image=createRef<HTMLImageElement>(),animated=createRef<HTMLImageElement>(),video=createRef<HTMLVideoElement>(),mask=createRef<HTMLDivElement>(),effects=createRef<HTMLDivElement>(),path=createRef<SVGPathElement>();
 const asset={$asset:'a'.repeat(64),kind:'image' as const,name:'image.png'},onClick=vi.fn();
 const common=(name:string)=>({'data-testid':name,'data-author':'yes','aria-label':name,onClick,tabIndex:0,style:{color:'red'}});
 const view=render(<RuntimeProvider value={runtime}>
  <Layer {...common('layer')} ref={layer} value={{scaleX:-1,scaleY:0}} style={{color:'red',transform:'scale(100)'}}/>
  <Canvas {...common('canvas')} ref={canvas} width={40} height={20} draw={()=>{}}/>
  <GpuCanvas {...common('gpu')} ref={gpu} width={40} height={20} inputs={{}} graph={{passes:[{id:'output',fragmentShader:'#version 300 es\nprecision highp float;out vec4 color;void main(){color=vec4(1.0);}'}],output:{pass:'output'}}}/>
  <Image {...common('image')} ref={image} asset={asset} alt="static"/>
  <Image {...common('animated')} ref={animated} asset={{...asset,name:'animated.gif'}} alt="animated"/>
  <Video {...common('video')} ref={video} asset={{...asset,kind:'video',name:'clip.mp4'}}/>
  <Mask {...common('mask')} ref={mask} width={40} height={20} mask={<rect width={40} height={20}/>}/>
  <EffectStack {...common('effects')} ref={effects} width={40} height={20} effects={[]}/>
  <svg><TrimPath {...common('path')} ref={path} d="M0 0 L40 20" trim={{end:.5}}/></svg>
 </RuntimeProvider>);
 await waitFor(()=>expect(draw).toHaveBeenCalledTimes(2));await Promise.all(work);
 for(const [name,ref,tag] of [['layer',layer,'DIV'],['canvas',canvas,'CANVAS'],['gpu',gpu,'CANVAS'],['image',image,'IMG'],['animated',animated,'IMG'],['video',video,'VIDEO'],['mask',mask,'DIV'],['effects',effects,'DIV'],['path',path,'path']] as const){
  const element=screen.getByTestId(name);expect(ref.current).toBe(element);expect(element.tagName).toBe(tag);
  expect(element.getAttribute('aria-label')).toBe(name);expect(element.getAttribute('data-author')).toBe('yes');expect(element.style.color).toBe('red');fireEvent.click(element);
 }
 expect(onClick).toHaveBeenCalledTimes(9);expect(layer.current!.style.transform).toContain('scale(-1, 0)');
 expect(video.current!.autoplay).toBe(false);expect(video.current!.controls).toBe(false);
 view.unmount();await Promise.all(work);
 for(const ref of [layer,canvas,gpu,image,animated,video,mask,effects,path])expect(ref.current).toBeNull();
 expect(dispose).toHaveBeenCalledTimes(2);expect(releaseVideo).toHaveBeenCalledOnce();expect(releaseImage).toHaveBeenCalledOnce();
});
