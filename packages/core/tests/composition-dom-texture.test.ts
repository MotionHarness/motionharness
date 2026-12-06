// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {rasterizeDomTexture} from '../src/composition/dom-texture.js';

afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();vi.unstubAllGlobals();delete (document as any).fonts;delete (HTMLImageElement.prototype as any).decode;});
it('resolves SVG definitions inside the captured scene when preview and snapshot use the same IDs',async()=>{
 document.body.innerHTML='<section><svg><defs><linearGradient id="shared-paint"><stop stop-color="red"/></linearGradient></defs></svg></section><section data-snapshot><svg><defs><linearGradient id="shared-paint"><stop stop-color="blue"/></linearGradient></defs></svg><div data-target style="width:100px;height:50px;box-sizing:border-box"><svg width="100" height="50"><rect width="100" height="50" style="fill:url(#shared-paint)"/></svg></div></section>';
 Object.defineProperty(document,'fonts',{configurable:true,value:{ready:Promise.resolve()}});
 Object.defineProperty(HTMLImageElement.prototype,'decode',{configurable:true,value:vi.fn(async()=>{})});
 vi.stubGlobal('SVGImageElement',class {});vi.stubGlobal('SVGUseElement',class {});
 const computed=window.getComputedStyle.bind(window);
 vi.stubGlobal('getComputedStyle',(element:Element,pseudo?:string)=>pseudo?{content:'none'}:computed(element));
 const images:string[]=[];
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:(image:HTMLImageElement)=>images.push(decodeURIComponent(image.src)),getImageData:()=>({data:new Uint8ClampedArray(4)})} as never);
 const scene=document.querySelector('[data-snapshot]')!,target=scene.querySelector('[data-target]')!;
 const frame=await rasterizeDomTexture(target,{}, {version:0,time:0,pixelRatio:1,signal:new AbortController().signal,sceneRoot:scene});
 expect(images).toHaveLength(2);for(const captured of images){expect(captured).toContain('stop-color="blue"');expect(captured).not.toContain('stop-color="red"');}expect(frame.pixelWidth).toBe(100);frame.source.width=frame.source.height=0;
});
it('reuses identical HTML pixels but invalidates inherited styles, text, crop and fonts',async()=>{
 const {createDomTextureCache}=await import('../src/composition/dom-texture-cache.js');
 const fonts=Object.assign(new Set<object>(),{ready:Promise.resolve()});Object.defineProperty(document,'fonts',{configurable:true,value:fonts});
 const decode=vi.fn(async()=>{});Object.defineProperty(HTMLImageElement.prototype,'decode',{configurable:true,value:decode});
 vi.stubGlobal('SVGImageElement',class {});vi.stubGlobal('SVGUseElement',class {});
 const computed=window.getComputedStyle.bind(window);vi.stubGlobal('getComputedStyle',(element:Element,pseudo?:string)=>pseudo?{content:'none'}:computed(element));
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage(){},getImageData:()=>({data:new Uint8ClampedArray(4)})} as never);
 document.body.innerHTML='<section style="color:red"><div style="width:100px;height:50px;box-sizing:border-box"><span>9:41</span></div></section>';
 const root=document.querySelector('div')!,cache=createDomTextureCache(),context={version:1,time:0,pixelRatio:1,signal:new AbortController().signal,cache};
 const first=await rasterizeDomTexture(root,{},context);first.source.width=0;
 const second=await rasterizeDomTexture(root,{}, {...context,time:1});expect(second.time).toBe(1);expect(decode).toHaveBeenCalledTimes(1);
 root.parentElement!.style.color='blue';await rasterizeDomTexture(root,{},context);expect(decode).toHaveBeenCalledTimes(2);
 root.querySelector('span')!.textContent='10:42';await rasterizeDomTexture(root,{},context);expect(decode).toHaveBeenCalledTimes(3);
 await rasterizeDomTexture(root,{region:{x:1,y:0,width:50,height:50}},context);expect(decode).toHaveBeenCalledTimes(4);
 fonts.add({family:'replacement',status:'loaded'});await rasterizeDomTexture(root,{},context);expect(decode).toHaveBeenCalledTimes(5);cache.dispose();
});
it('awaits each unready source image once instead of again during recursive cloning',async()=>{
 Object.defineProperty(document,'fonts',{configurable:true,value:{ready:Promise.resolve()}});
 const decode=vi.fn(async()=>{});Object.defineProperty(HTMLImageElement.prototype,'decode',{configurable:true,value:decode});
 vi.stubGlobal('SVGImageElement',class {});vi.stubGlobal('SVGUseElement',class {});
 const computed=window.getComputedStyle.bind(window);vi.stubGlobal('getComputedStyle',(element:Element,pseudo?:string)=>pseudo?{content:'none'}:computed(element));
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage(){},getImageData:()=>({data:new Uint8ClampedArray(4)})} as never);
 document.body.innerHTML='<div style="width:100px;height:50px;box-sizing:border-box"><img src="data:image/png;base64,test" /></div>';
 await rasterizeDomTexture(document.querySelector('div')!,{}, {version:1,time:0,pixelRatio:1,signal:new AbortController().signal});
 expect(decode).toHaveBeenCalledTimes(2);
});
it('rejects an unreadable image and releases both the check surface and output',async()=>{
 Object.defineProperty(document,'fonts',{configurable:true,value:{ready:Promise.resolve()}});
 Object.defineProperty(HTMLImageElement.prototype,'decode',{configurable:true,value:vi.fn(async()=>{})});
 vi.stubGlobal('SVGImageElement',class {});vi.stubGlobal('SVGUseElement',class {});
 const computed=window.getComputedStyle.bind(window);vi.stubGlobal('getComputedStyle',(element:Element,pseudo?:string)=>pseudo?{content:'none'}:computed(element));
 const canvases:HTMLCanvasElement[]=[];
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockImplementation(function(this:HTMLCanvasElement){canvases.push(this);return {drawImage(){},getImageData(){throw new DOMException('Unreadable pixels','SecurityError');}} as never;});
 document.body.innerHTML='<div style="width:100px;height:50px;box-sizing:border-box">Text</div>';
 await expect(rasterizeDomTexture(document.querySelector('div')!,{}, {version:1,time:0,pixelRatio:1,signal:new AbortController().signal})).rejects.toMatchObject({name:'SecurityError'});
 expect(canvases).toHaveLength(2);expect(canvases.every(canvas=>canvas.width===0&&canvas.height===0)).toBe(true);
});
it('skips stylesheet enumeration only when the document has no web font faces',async()=>{
 Object.defineProperty(document,'fonts',{configurable:true,value:Object.assign(new Set(),{ready:Promise.resolve()})});
 Object.defineProperty(HTMLImageElement.prototype,'decode',{configurable:true,value:vi.fn(async()=>{})});
 vi.stubGlobal('SVGImageElement',class {});vi.stubGlobal('SVGUseElement',class {});
 vi.stubGlobal('getComputedStyle',(_element:Element,pseudo?:string)=>pseudo?{content:'none'}:{fontFamily:'Arial',width:'100px',height:'50px',boxSizing:'border-box',display:'block',length:0,getPropertyValue:()=>''});
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage(){},getImageData:()=>({data:new Uint8ClampedArray(4)})} as never);
 document.body.innerHTML='<div>System text</div>';
 const sheets=vi.spyOn(document,'styleSheets','get').mockImplementation(()=>{throw new Error('Unexpected stylesheet traversal');});
 await rasterizeDomTexture(document.querySelector('div')!,{}, {version:1,time:0,pixelRatio:1,signal:new AbortController().signal});
 expect(sheets).not.toHaveBeenCalled();
});
it('reads live CSS font rules when faces exist, including same-length CSSOM replacements',async()=>{
 document.body.innerHTML='<style>@font-face{font-family:Custom;src:url(data:font/woff2;base64,YQ==)}</style><div>Custom text</div>';
 const rule=document.styleSheets[0].cssRules[0] as CSSFontFaceRule;
 vi.stubGlobal('CSSFontFaceRule',rule.constructor);
 Object.defineProperty(document,'fonts',{configurable:true,value:Object.assign(new Set([{family:'Custom',status:'loaded'}]),{ready:Promise.resolve()})});
 Object.defineProperty(HTMLImageElement.prototype,'decode',{configurable:true,value:vi.fn(async()=>{})});
 vi.stubGlobal('SVGImageElement',class {});vi.stubGlobal('SVGUseElement',class {});
 vi.stubGlobal('getComputedStyle',(_element:Element,pseudo?:string)=>pseudo?{content:'none'}:{fontFamily:'Custom',width:'100px',height:'50px',boxSizing:'border-box',display:'block',length:0,getPropertyValue:()=>''});
 const captured:string[]=[];
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:(image:HTMLImageElement)=>captured.push(decodeURIComponent(image.src)),getImageData:()=>({data:new Uint8ClampedArray(4)})} as never);
 const source=document.querySelector('div')!,context={version:1,time:0,pixelRatio:1,signal:new AbortController().signal};
 await rasterizeDomTexture(source,{},context);expect(captured.at(-1)).toContain('base64,YQ==');
 rule.style.setProperty('src','url(data:font/woff2;base64,Yg==)');
 await rasterizeDomTexture(source,{},context);expect(captured.at(-1)).toContain('base64,Yg==');expect(captured.at(-1)).not.toContain('base64,YQ==');
});
