// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {createHash,webcrypto} from 'node:crypto';
import {defineFont} from '@motionharness/sdk';
import {createCompositionResources} from '../src/composition/resources.js';
afterEach(()=>vi.unstubAllGlobals());
it('registers shared families with descriptors, scoped CSS bindings, deduplication and cleanup',async()=>{
 const bytes=new TextEncoder().encode('wOF2mockfont');
 const asset={$asset:createHash('sha256').update(bytes).digest('hex'),kind:'font' as const,name:'mock.woff2'};
 const registered=new Set<any>();
 class Face{family:string;weight:string;style:string;constructor(family:string,_source:unknown,options:any={}){this.family=family;this.weight=options.weight??'normal';this.style=options.style??'normal';}async load(){return this;}}
 vi.stubGlobal('FontFace',Face);vi.stubGlobal('crypto',webcrypto);vi.stubGlobal('fetch',async()=>({ok:true,arrayBuffer:async()=>bytes.buffer}));
 vi.stubGlobal('URL',{createObjectURL:vi.fn(()=> 'blob:test'),revokeObjectURL:vi.fn()});
 Object.defineProperty(document,'fonts',{configurable:true,value:{add:(face:any)=>registered.add(face),delete:(face:any)=>registered.delete(face)}});
 const font=defineFont({family:'Brand',cssVariable:'--mh-font-brand',faces:[{asset,weight:400},{asset,weight:900},{asset,weight:400,style:'italic'}]});
 const resources=createCompositionResources(()=>'/font');await resources.prepare([], [font]);
 const family=resources.fontFamily(font);expect(resources.fontVariables([font])).toEqual({'--mh-font-brand':family});
 expect([...registered].filter(face=>face.family===family).map(face=>[face.weight,face.style])).toEqual([['400','normal'],['900','normal'],['400','italic']]);
 await resources.prepare([], [font]);expect(registered.size).toBe(4);
 const other=createCompositionResources(()=>'/font');await other.prepare([], [font]);expect(other.fontFamily(font)).not.toBe(family);other.dispose();expect(registered.size).toBe(4);
 expect(()=>resources.fontFamily(defineFont({...font,faces:[{asset,weight:500}]}))).toThrow(/not prepared/);
 resources.retain([],[]);expect(registered.size).toBe(0);resources.dispose();expect(registered.size).toBe(0);
});
