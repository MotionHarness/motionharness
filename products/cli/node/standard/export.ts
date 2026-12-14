import { mountExportHost } from '../export-runner.js';
import type { StandardState } from '@motionharness/core/standard-viewport';
import { mountStandardExportSurface } from '@motionharness/core/standard-export-surface';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import { canonicalJson, type StandardConfig } from '@motionharness/project-format';
import {resolveStandardAudioTracks} from '@motionharness/core/standard-audio';
export async function mountStandardHost(options:{config:StandardConfig;buildId:string;audio:StandardAudioTrack[]}) {
  const base=document.querySelector<HTMLMetaElement>('meta[name="mh-base"]')!.content;
  const cancellation=new AbortController();
  let audio:ReturnType<typeof import('@motionharness/core/standard-audio').createStandardAudio>|undefined;
  let viewport:ReturnType<typeof mountStandardExportSurface>|undefined;
  return mountExportHost<StandardState['document'],StandardConfig>({
    validate(snapshot){
      const visual=(config:StandardConfig)=>canonicalJson({...config,audio:undefined});
      if(snapshot.buildId!==options.buildId||visual(snapshot.schema)!==visual(options.config))throw new Error('Export source and configuration differ');
      const sources=(config:StandardConfig)=>((config as StandardConfig&{audio?:StandardAudioTrack[]}).audio??[]).map(track=>[track.src,track.stream??0]);
      if(JSON.stringify(sources(snapshot.schema))!==JSON.stringify(sources(options.config)))throw new Error('Export audio sources changed');
    },
    async surface(snapshot,signal){
      const root=document.getElementById('root')!;
      viewport=mountStandardExportSurface(root,base,{...snapshot,projectType:'standard',sourceCurrent:true},snapshot.request);
      return async(time:number)=>{signal.throwIfAborted();const start=performance.now();await viewport!.prepareFrame(time);signal.throwIfAborted();return {prepareMs:performance.now()-start};};
    },
    async audio(snapshot){if(!options.audio.length)return;if(!audio){const {createStandardAudio}=await import('@motionharness/core/standard-audio');audio=createStandardAudio(resolveStandardAudioTracks(snapshot.document.audio as StandardAudioTrack[],options.audio),cancellation.signal);await audio.prepare();}return audio;},
    async dispose(){cancellation.abort();await viewport?.dispose();},
  });
}
