// @vitest-environment jsdom
import {act,cleanup,renderHook} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionVisibility} from '@motionharness/core/composition';
import {createCompositionAudio} from '@motionharness/core/composition-audio';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {useAudioMonitor} from '../src/studio/useAudioMonitor.js';
import { directRuntime } from './fixtures/work-runtime.js';

afterEach(cleanup);
it('rebuilds preview audio when an ancestor group is hidden and shown',()=>{
 const Sound=defineAudioComponent({id:'voice',asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'}});
 const Group=defineComponent({id:'group',parameters:{sound:field.component({label:'Voice',component:Sound})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{group:field.component({label:'Group',component:Group})},component:()=>null});
 const composition=defineComposition({id:'group-monitor',component:Root,width:100,height:100,duration:1,fps:30}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const group=(document.instances[document.rootInstanceId].values.group as InstanceReference).$instance;
 const resources={audio:vi.fn()} as unknown as CompositionResources;
 const {result,rerender}=renderHook(({document})=>useAudioMonitor(document,schema,resources,directRuntime(composition)),{initialProps:{document}});
 const player=result.current.audioPlayer;
 expect(result.current.hasAudio).toBe(true);expect(result.current.audio).toBeDefined();
 const hidden=editCompositionVisibility(document,schema,{instanceId:group,visible:false,expectedRevision:document.revision});
 rerender({document:hidden});
 expect(result.current.hasAudio).toBe(false);expect(result.current.audio).toBeUndefined();expect(result.current.audioPlayer).toBe(player);
 const shown=editCompositionVisibility(hidden,schema,{instanceId:group,visible:true,expectedRevision:hidden.revision});
 rerender({document:shown});
 expect(result.current.hasAudio).toBe(true);expect(result.current.audio).toBeDefined();expect(result.current.monitorMuted).toBe(false);
});
it('retains a visible monitor, level and solo selection while disabling only preview audio',async()=>{
 const Sound=defineAudioComponent({id:'sound',asset:{$asset:'a'.repeat(64),kind:'audio',name:'sound.wav'}});
 const composition=defineComposition({id:'monitor',component:Sound,width:100,height:100,duration:1,fps:30});
 const schema=discoverComposition(composition),document=createCompositionDocument(schema),before=structuredClone(document);
 const samples=new Float32Array(48000).fill(.5),buffer={sampleRate:48000,numberOfChannels:1,duration:1,getChannelData:()=>samples} as unknown as AudioBuffer;
 const resources={audio:vi.fn(async()=>buffer)} as unknown as CompositionResources;
 const {result}=renderHook(()=>useAudioMonitor(document,schema,resources,directRuntime(composition)));
 const player=result.current.audioPlayer;
 act(()=>{player.setMonitorVolume(-9);result.current.toggleSolo(document.rootInstanceId);result.current.changeMonitorMuted(true);});
 expect(result.current.monitorMuted).toBe(true);expect(result.current.hasAudio).toBe(true);expect(result.current.audio).toBeUndefined();
 expect(resources.audio).not.toHaveBeenCalled();expect(player.monitorVolume).toBe(-9);expect(result.current.soloIds.has(document.rootInstanceId)).toBe(true);
 // Offline/export audio is created from the document, independently of monitoring.
 const output=await createCompositionAudio(document,schema,resources).render(0,.01);
 expect(output.channels[0].some(value=>value!==0)).toBe(true);expect(document).toEqual(before);
 act(()=>result.current.changeMonitorMuted(false));
 expect(result.current.audio).toBeDefined();expect(result.current.audioPlayer).toBe(player);expect(player.monitorVolume).toBe(-9);
 expect(result.current.soloIds.has(document.rootInstanceId)).toBe(true);expect(document).toEqual(before);
});
