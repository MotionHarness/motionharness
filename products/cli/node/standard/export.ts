import { mountExportHost } from '../export-runner.js';
import { createStandardViewport, type StandardState } from '@motionharness/core/standard-viewport';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import type { StandardConfig } from '@motionharness/project-format';
import {resolveStandardAudioTracks} from '@motionharness/core/standard-audio';
export async function mountStandardHost(options:{config:StandardConfig;buildId:string;audio:StandardAudioTrack[]}) {
  const base=document.querySelector<HTMLMetaElement>('meta[name="mh-base"]')!.content;
  const cancellation=new AbortController();
  let audio:ReturnType<typeof import('@motionharness/core/standard-audio').createStandardAudio>|undefined;
  let viewport:ReturnType<typeof createStandardViewport>|undefined;
  return mountExportHost<StandardState['document'],StandardConfig>({
    validate(snapshot){
      const visual=(config:StandardConfig)=>JSON.stringify({...config,audio:undefined});
      if(snapshot.buildId!==options.buildId||visual(snapshot.schema)!==visual(options.config))throw new Error('Export source and configuration differ');
      const sources=(config:StandardConfig)=>((config as StandardConfig&{audio?:StandardAudioTrack[]}).audio??[]).map(track=>[track.src,track.stream??0]);
      if(JSON.stringify(sources(snapshot.schema))!==JSON.stringify(sources(options.config)))throw new Error('Export audio sources changed');
    },
    async surface(snapshot,signal){
      const root=document.getElementById('root')!;
      const zoom=(window.visualViewport?.scale??1)*(window.devicePixelRatio||1);
      // Native capture uses device/page density; logical iframe dimensions remain fixed.
      const target={width:snapshot.request.width/zoom,height:snapshot.request.height/zoom,pixelRatio:Math.max(snapshot.request.width/options.config.width,snapshot.request.height/options.config.height)};
      document.body.style.background=snapshot.request.alpha==='straight'?'transparent':'#000';
      viewport=createStandardViewport(root,base,{...snapshot,projectType:'standard',sourceCurrent:true},target);
      return async(time:number)=>{signal.throwIfAborted();const start=performance.now();await viewport!.prepareFrame(time);signal.throwIfAborted();return {prepareMs:performance.now()-start};};
    },
    async audio(snapshot){if(!options.audio.length)return;if(!audio){const {createStandardAudio}=await import('@motionharness/core/standard-audio');audio=createStandardAudio(resolveStandardAudioTracks(snapshot.document.audio as StandardAudioTrack[],options.audio),cancellation.signal);await audio.prepare();}return audio;},
    async dispose(){cancellation.abort();await viewport?.dispose();},
  });
}
