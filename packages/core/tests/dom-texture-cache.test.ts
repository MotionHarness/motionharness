// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {createDomTextureCache} from '../src/composition/dom-texture-cache.js';
afterEach(()=>vi.restoreAllMocks());
it('only retains immutable blob resources and evicts by byte budget',()=>{
 const cache=createDomTextureCache(100);
 cache.storeResource('https://example.com/image','old');expect(cache.resource('https://example.com/image')).toBeUndefined();
 cache.storeResource('blob:a','first');expect(cache.resource('blob:a')).toBe('first');
 cache.storeResource('blob:b','x'.repeat(40));expect(cache.resource('blob:a')).toBeUndefined();
 cache.dispose();expect(cache.resource('blob:b')).toBeUndefined();
});
it('copies cached pixels so consumer frame cleanup cannot invalidate another frame',()=>{
 const copies:HTMLCanvasElement[]=[];
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:(source:HTMLCanvasElement)=>copies.push(source)} as never);
 const cache=createDomTextureCache(),source=document.createElement('canvas');source.width=10;source.height=10;
 cache.storeRaster('resolved styles + content + fonts',source);source.width=source.height=0;
 const output=document.createElement('canvas');expect(cache.raster('resolved styles + content + fonts',output)).toBe(true);
 const owned=copies[1];expect(owned.width).toBe(10);output.width=0;
 expect(cache.raster('different style',output)).toBe(false);
 expect(cache.raster('resolved styles + content + fonts',output)).toBe(true);
 cache.dispose();expect(owned.width).toBe(0);expect(cache.raster('resolved styles + content + fonts',output)).toBe(false);
});
it('skips oversized raster entries and releases evicted canvases',()=>{
 const copies:HTMLCanvasElement[]=[];
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:(source:HTMLCanvasElement)=>copies.push(source)} as never);
 const cache=createDomTextureCache(450),source=document.createElement('canvas');source.width=source.height=10;
 cache.storeRaster('a',source);const out=document.createElement('canvas');expect(cache.raster('a',out)).toBe(true);const owned=copies[1];
 cache.storeRaster('b',source);expect(owned.width).toBe(0);expect(cache.raster('a',out)).toBe(false);expect(cache.raster('b',out)).toBe(true);
 source.width=100;cache.storeRaster('oversized',source);expect(cache.raster('oversized',out)).toBe(false);cache.dispose();
});
