import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,type AssetReference,type MarkerAttachment} from '@motionharness/sdk';
import {createCompositionDocument} from '../src/composition/document.js';
import {editCompositionMarkers,listCompositionMarkers} from '../src/composition/markers.js';
import {compositionAssetUsages,retainedLibraryReferences} from '../src/composition/asset-library.js';
import {compositionAssetReferences} from '../src/composition/assets.js';
import {kernelCall} from '../src/composition/edit-kernel.js';

const schema=discoverComposition(defineComposition({id:'marker-images',component:defineComponent({id:'scene',parameters:{},component:()=>null}),width:200,height:100,fps:30,duration:3}));
const image=(value:string):AssetReference<'image'>=>({$asset:value.repeat(64),kind:'image',name:`${value}.png`});
const first=image('a'),second:MarkerAttachment={$asset:'b'.repeat(64),kind:'file',name:'notes.txt'};
function fixture(){const document=createCompositionDocument(schema);return editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',label:'Reference images',timeSpace:'project',start:1,anchor:{x:50,y:30},notes:'Color from image 1, layout from image 2',attachments:[first,second]}]});}

it('retains ordered annotation files without introducing render dependencies or object context',()=>{
 const document=fixture(),marker=listCompositionMarkers(document,schema)[0];
 expect(marker.attachments).toEqual([first,second]);expect(marker.target).toBeUndefined();expect(marker.context).toBeUndefined();expect(marker.targetInfo).toBeUndefined();
 expect(compositionAssetUsages(document,schema)).toEqual([first,second].map(reference=>({kind:'marker',markerId:'canvas',reference})));
 expect(retainedLibraryReferences(document,schema)).toEqual([first,second]);expect(compositionAssetReferences(document,schema)).toEqual([]);
 expect(listCompositionMarkers(JSON.parse(JSON.stringify(document)),schema)[0].attachments).toEqual([first,second]);
});

it('changing attachment order or clearing files reopens a request and rejects stale completion',()=>{
 let document=fixture();const version=document.timeMarkers!.canvas.requestVersion!;
 document=editCompositionMarkers(document,schema,{operation:'complete',expectedRevision:document.revision,completions:[{id:'canvas',requestVersion:version}]});
 expect(document.timeMarkers!.canvas.completion).toBeTruthy();
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',attachments:[second,first]}]});
 expect(document.timeMarkers!.canvas.completion).toBeUndefined();expect(document.timeMarkers!.canvas.requestVersion).toBeGreaterThan(version);
 expect(()=>editCompositionMarkers(document,schema,{operation:'complete',expectedRevision:document.revision,completions:[{id:'canvas',requestVersion:version}]})).toThrow(/instruction changed/i);
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',attachments:null}]});
 expect(document.timeMarkers!.canvas.attachments).toBeUndefined();expect(retainedLibraryReferences(document,schema)).toEqual([]);
});

it('validates only the shared count and stored reference shape',()=>{
 const document=fixture(),apply=(attachments:unknown)=>editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',attachments:attachments as any}]});
 expect(apply(Array.from({length:6},()=>first)).timeMarkers!.canvas.attachments).toHaveLength(6);
 expect(()=>apply(Array.from({length:7},()=>first))).toThrow(/at most 6/);
 expect(apply([{...first,kind:'video'}]).timeMarkers!.canvas.attachments?.[0].kind).toBe('video');
 expect(()=>apply([{...first,$asset:'../outside'}])).toThrow(/stored file references/);expect(()=>apply(['external.png'])).toThrow(/stored file references/);
 expect(()=>editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',attachmentFiles:[{image:1,path:'/old-project/image.png'}]} as any]})).toThrow(/derived by the host/);
});

it('retains a shared image after removing one annotation and clears all target summaries on opt-out',()=>{
 let document=fixture();
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'other',label:'Other',timeSpace:'project',start:2,attachments:[first]},{id:'canvas',target:{kind:'instance',instanceId:document.rootInstanceId}}]});
 expect(listCompositionMarkers(document,schema).find(marker=>marker.id==='canvas')?.targetInfo).toBeTruthy();
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',target:null}]});
 const marker=listCompositionMarkers(document,schema).find(marker=>marker.id==='canvas')!;
 expect(marker.target).toBeUndefined();expect(marker.context).toBeUndefined();expect(marker.targetInfo).toBeUndefined();
 document=editCompositionMarkers(document,schema,{operation:'remove',expectedRevision:document.revision,ids:['canvas']});
 expect(retainedLibraryReferences(document,schema)).toEqual([first]);
});

it('retains hidden screenshots independently of six user attachments and rendering resources',()=>{
 let document=fixture();
 const attachments=Array.from({length:6},()=>second);
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',screenshot:first,attachments}]});
 expect(listCompositionMarkers(JSON.parse(JSON.stringify(document)),schema)[0]).toMatchObject({screenshot:first,attachments});
 expect(retainedLibraryReferences(document,schema)).toEqual([first,second]);
 expect(compositionAssetReferences(document,schema)).toEqual([]);
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',attachments:null}]});
 expect(document.timeMarkers!.canvas.screenshot).toEqual(first);expect(retainedLibraryReferences(document,schema)).toEqual([first]);
 const version=document.timeMarkers!.canvas.requestVersion!;
 document=editCompositionMarkers(document,schema,{operation:'complete',expectedRevision:document.revision,completions:[{id:'canvas',requestVersion:version}]});
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',screenshot:null}]});
 expect(document.timeMarkers!.canvas.screenshot).toBeUndefined();expect(document.timeMarkers!.canvas.completion).toBeUndefined();
 expect(retainedLibraryReferences(document,schema)).toEqual([]);
 expect(()=>editCompositionMarkers(document,schema,{operation:'complete',expectedRevision:document.revision,completions:[{id:'canvas',requestVersion:version}]})).toThrow(/instruction changed/i);
});

it('keeps manually attached screenshots visible even when their names match the capture convention',()=>{
 const document=fixture(),screenshot={...first,name:'marked-frame-1s.jpg'};
 document.timeMarkers!.canvas.attachments=[screenshot,second];
 const marker=listCompositionMarkers(document,schema)[0];
 expect(marker.screenshot).toBeUndefined();expect(marker.attachments).toEqual([screenshot,second]);
 expect(document.timeMarkers!.canvas.attachments).toEqual([screenshot,second]);
 const updated=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',notes:'Updated comment'}]});
 expect(updated.timeMarkers!.canvas.screenshot).toBeUndefined();expect(updated.timeMarkers!.canvas.attachments).toEqual([screenshot,second]);
 expect(retainedLibraryReferences(updated,schema)).toEqual([screenshot,second]);
});

it('validates screenshots as image references and rejects persisted host paths',()=>{
 const document=fixture(),apply=(screenshot:unknown)=>editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',screenshot} as any]});
 expect(()=>apply(second)).toThrow(/stored image reference/);
 expect(()=>apply({...first,$asset:'../outside'})).toThrow(/stored image reference/);
 expect(()=>apply('frame.jpg')).toThrow(/stored image reference/);
 expect(()=>editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',screenshotFile:'/old-project/frame.jpg'} as any]})).toThrow(/derived by the host/);
});

it('retains screenshot originals through the Standard kernel without adding runtime dependencies',()=>{
 const config={version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:200,height:100,fps:30,duration:3};
 const document=kernelCall<{revision:number}>({operation:'create',schema:config});
 const next=kernelCall<{timeMarkers:Record<string,{screenshot:unknown;attachments:unknown[]}>}>({operation:'mutate',command:'markers',document,schema:config,request:{operation:'upsert',expectedRevision:document.revision,markers:[{id:'canvas',label:'Standard',timeSpace:'project',start:1,screenshot:first,attachments:[second]}]}});
 expect(next.timeMarkers.canvas).toMatchObject({screenshot:first,attachments:[second]});
 expect(kernelCall({operation:'retainedAssets',document:next,schema:config})).toEqual([first,second]);
 expect(kernelCall({operation:'assetUsages',document:next,schema:config})).toEqual([first,second].map(reference=>({kind:'marker',markerId:'canvas',reference})));
});
