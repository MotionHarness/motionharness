// @vitest-environment jsdom
import {cleanup,render,waitFor,screen} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const capture=vi.hoisted(()=>vi.fn());
const scopes=vi.hoisted(()=>[] as {dispose:ReturnType<typeof vi.fn>}[]);
vi.mock('@motionharness/core/composition-dom-texture',()=>({rasterizeDomTexture:capture}));
vi.mock('@motionharness/core/composition-frames',()=>({createCompositionFrameScope:()=>{
 const scope={wait:vi.fn(async()=>{}),bindRoot:vi.fn(),dispose:vi.fn(async()=>{}),signal:new AbortController().signal};scopes.push(scope);return scope;
}}));
import {Layer,basicTransformParameters,basicTransformValue,defineComponent,defineComposition,discoverComposition,field,Instance} from '@motionharness/sdk';
import {createCompositionDocument,validateCompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {LayerThumbnail} from '../src/components/layers/LayerThumbnail.js';
import {LayerSnapshots,layerSnapshotDocument} from '../src/components/layers/LayerSnapshots.js';
import { directRuntime } from './fixtures/work-runtime.js';
const Card=defineComponent({id:'snapshot-card',parameters:{text:field.text({label:'Text',default:'Saved material'}),...basicTransformParameters({animations:{opacity:{keyframes:[{time:0,value:0},{time:1,value:1}]}}})},component:values=><Layer bindings="parameters" value={basicTransformValue(values)}><span>{values.text}</span></Layer>});
const Root=defineComponent({id:'snapshot-root',parameters:{card:field.component({label:'Card',component:Card,timing:{start:3,duration:1}})},component:({card})=><div><Instance value={card}/></div>});
const composition=defineComposition({id:'snapshots',component:Root,width:300,height:200,duration:5,fps:30}),schema=discoverComposition(composition);
const resources={fontCss:vi.fn(async()=> '')} as unknown as CompositionResources;
function fixture(){const document=createCompositionDocument(schema),id=(document.instances[document.rootInstanceId].values.card as {$instance:string}).$instance;document.instances[id].visible=false;return {document,id};}
beforeEach(()=>{
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:vi.fn()} as never);
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue({width:100,height:40,x:0,y:0,top:0,left:0,right:100,bottom:40,toJSON:()=>({})});
 capture.mockImplementation(async()=>{const source=window.document.createElement('canvas');source.width=100;source.height=40;return {source,pixelWidth:100,pixelHeight:40};});
});
afterEach(async()=>{cleanup();await Promise.resolve();vi.restoreAllMocks();capture.mockReset();scopes.length=0;});
it('captures a future hidden layer independently and reuses the snapshot through playback and gallery remounts',async()=>{
 const {document,id}=fixture(),before=structuredClone(document);
 const ui=(time:number,show=true)=><main><div data-mh-scene><div data-mh-owner={id}>Live frame {time}</div></div><LayerSnapshots version="a:0" runtime={directRuntime(composition)} schema={schema} document={structuredClone(document)} resources={resources}>{show&&<LayerThumbnail instanceId={id}/>}</LayerSnapshots></main>;
 const view=render(ui(0));
 await waitFor(()=>expect(capture).toHaveBeenCalledTimes(1));
 const [target,,context]=capture.mock.calls[0];expect(target.textContent).toBe('Saved material');expect(target.closest('[data-mh-layer-snapshots]')).toBeTruthy();expect(target.style.opacity).toBe('1');expect(context.time).toBe(0);
 await waitFor(()=>expect(view.container.querySelector('.studio-layer-thumbnail canvas')?.getAttribute('style')).toContain('block'));
 const texture=await capture.mock.results[0].value;expect(texture.source.width).toBe(0);expect(texture.source.height).toBe(0);
 for(const time of [1,3,4.9,0])view.rerender(ui(time));
 view.rerender(ui(3,false));view.rerender(ui(4,true));
 await waitFor(()=>expect(view.container.querySelector('.studio-layer-thumbnail canvas')?.getAttribute('style')).toContain('block'));
 expect(capture).toHaveBeenCalledTimes(1);expect(document).toEqual(before);
 view.unmount();await Promise.resolve();expect(context.signal.aborted).toBe(true);expect(scopes[0].dispose).toHaveBeenCalledOnce();expect(window.document.querySelector('[data-mh-layer-snapshots]')).toBeNull();
});
it('refreshes after saved content or source changes and keeps source data untouched',async()=>{
 const {document,id}=fixture(),before=structuredClone(document);
 const ui=(version:string,doc=document)=><LayerSnapshots version={version} runtime={directRuntime(composition)} schema={schema} document={doc} resources={resources}><LayerThumbnail instanceId={id}/></LayerSnapshots>;
 const view=render(ui('a:0'));await waitFor(()=>expect(capture).toHaveBeenCalledTimes(1));
 const next=structuredClone(document);next.revision++;next.instances[id].values.text='Updated material';
 view.rerender(ui('a:1',next));await waitFor(()=>expect(capture).toHaveBeenCalledTimes(2));expect(capture.mock.calls[1][0].textContent).toBe('Updated material');expect(capture.mock.calls[0][2].signal.aborted).toBe(true);
 view.rerender(ui('b:1',next));await waitFor(()=>expect(capture).toHaveBeenCalledTimes(3));expect(document).toEqual(before);
});
it('keeps the original timing and animation while producing a valid static snapshot document',()=>{
 const {document,id}=fixture(),before=structuredClone(document),snapshot=layerSnapshotDocument(document,schema);
 validateCompositionDocument(snapshot,schema);expect(snapshot.instances[id].timing).toEqual({start:0});expect(snapshot.instances[id].tracks).toEqual({});expect(snapshot.instances[id].visible).toBe(true);expect(snapshot.instances[id].values).toEqual(before.instances[id].values);expect(document).toEqual(before);
});
it('shows the unavailable state for a layer without a visual boundary',async()=>{
 const {document}=fixture();render(<LayerSnapshots version="a:0" runtime={directRuntime(composition)} schema={schema} document={document} resources={resources}><LayerThumbnail instanceId="missing"/></LayerSnapshots>);
 await waitFor(()=>expect(window.document.querySelector('[data-mh-layer-snapshots] [data-mh-scene]')).toBeTruthy());
 expect(screen.getByText('暂无预览')).toBeTruthy();expect(capture).not.toHaveBeenCalled();
});
