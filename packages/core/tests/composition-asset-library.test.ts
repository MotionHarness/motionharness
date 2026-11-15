import {expect,it} from 'vitest';import {defineComponent,defineComposition,discoverComposition,field,type AssetReference,type EffectInstance} from '@motionharness/sdk';
import {createCompositionDocument} from '../src/composition/document.js';import {compositionAssetReferences} from '../src/composition/assets.js';import {editCompositionAssetLibrary,compositionAssetUsages,retainedLibraryReferences,validateLibraryRemoval} from '../src/composition/asset-library.js';
const a:AssetReference<'image'>={$asset:'a'.repeat(64),kind:'image',name:'a.png'},b:AssetReference<'image'>={$asset:'b'.repeat(64),kind:'image',name:'b.png'},c:AssetReference<'image'>={$asset:'c'.repeat(64),kind:'image',name:'c.png'};
const schema=discoverComposition(defineComposition({id:'library',width:100,height:100,fps:30,duration:2,component:defineComponent({id:'root',parameters:{image:field.asset({label:'Image',accept:'image',default:a}),fx:field.effects({label:'FX',initial:[{type:'texture-overlay',params:{asset:a}}]})},component:()=>null})}));
it('keeps pinned originals/declaration defaults retained without adding unused library items to rendering',()=>{
 const document=createCompositionDocument(schema),pinned=editCompositionAssetLibrary(document,schema,{operation:'put',reference:c,label:'Unused',tags:['brand'],expectedRevision:0});
 expect(compositionAssetReferences(pinned,schema).map(ref=>ref.$asset)).not.toContain(c.$asset);expect(retainedLibraryReferences(pinned,schema).map(ref=>ref.$asset)).toContain(c.$asset);
 const replaced=editCompositionAssetLibrary(pinned,schema,{operation:'replace',assetId:a.$asset,replacement:b,expectedRevision:1}),id=document.rootInstanceId;
 expect(replaced.instances[id].values.image).toEqual(b);expect((replaced.instances[id].values.fx as EffectInstance<'texture-overlay'>[])[0].params.asset).toEqual(b);expect(compositionAssetUsages(replaced,schema).filter(use=>use.reference.$asset===a.$asset).every(use=>use.kind==='default')).toBe(true);expect(retainedLibraryReferences(replaced,schema).map(ref=>ref.$asset)).toContain(a.$asset);
 const removed=editCompositionAssetLibrary(replaced,schema,{operation:'remove',assetId:c.$asset,expectedRevision:2});expect(removed.assetLibrary).toBeUndefined();expect(()=>validateLibraryRemoval(replaced,removed,[c])).toThrow(/source imports/);expect(document.revision).toBe(0);
});
it('validates names/tags, protects referenced originals and rejects kind changes atomically',()=>{
 const document=createCompositionDocument(schema),pinned=editCompositionAssetLibrary(document,schema,{operation:'put',reference:a,expectedRevision:0}),before=structuredClone(pinned);
 for(const request of [{operation:'rename',label:''},{operation:'tags',tags:['a','a']},{operation:'remove'},{operation:'replace',replacement:{...b,kind:'font'}}])expect(()=>editCompositionAssetLibrary(pinned,schema,{assetId:a.$asset,expectedRevision:1,...request} as any)).toThrow();expect(pinned).toEqual(before);
});
it('retains assets used only by named creation presets before any instance uses them',()=>{
 const Item=defineComponent({id:'preset-item',parameters:{image:field.asset({label:'Image',accept:'image',default:a})},component:()=>null});
 const presetSchema=discoverComposition(defineComposition({id:'preset-assets',width:100,height:100,fps:30,duration:2,component:defineComponent({id:'preset-root',parameters:{items:field.componentList({label:'Items',component:Item,presets:{alternate:{label:'Alternate',values:{image:b}}}})},component:()=>null})}));
 const document=createCompositionDocument(presetSchema);
 expect(retainedLibraryReferences(document,presetSchema).map(ref=>ref.$asset)).toContain(b.$asset);
 expect(compositionAssetUsages(document,presetSchema).find(usage=>usage.reference.$asset===b.$asset)).toMatchObject({kind:'default',parameter:'items.image'});
});
