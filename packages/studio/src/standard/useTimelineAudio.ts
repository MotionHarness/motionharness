import {useEffect,useMemo,useState} from 'react';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import {createStandardAudioCache,type StandardAudioCache} from './audio-data.js';

export function useStandardTimelineAudio(audioTracks:(()=>Promise<readonly StandardAudioTrack[]>)|undefined,generation:string,audioKey?:string){
 const [cache,setCache]=useState<StandardAudioCache>();
 const [audio,setAudio]=useState<{tracks:readonly StandardAudioTrack[];durations:ReadonlyMap<number,number>;failed:number;generation?:string}>({tracks:[],durations:new Map(),failed:0});
 useEffect(()=>{const next=createStandardAudioCache();setCache(next);return()=>next.dispose();},[audioTracks]);
 useEffect(()=>{
  if(!cache||!audioTracks)return;
  let live=true,frame=0;const durations=new Map<number,number>(),failed=new Set<number>();
  const publish=(tracks:readonly StandardAudioTrack[])=>{if(live&&!frame)frame=requestAnimationFrame(()=>{frame=0;if(live)setAudio(previous=>{
   const merged=previous.generation===generation?new Map(previous.durations):new Map<number,number>();
   for(const [index,duration] of durations)merged.set(index,duration);
   for(const index of failed)merged.delete(index);
   return {tracks,durations:merged,failed:failed.size,generation};
  });});};
  void audioTracks().then(tracks=>{
   if(!live)return;
   setAudio(previous=>{
    const retained=new Map<number,number>();
    if(previous.generation===generation)for(const [index,duration] of previous.durations){
     const before=previous.tracks[index],after=tracks[index];
     if(before&&after&&before.src===after.src&&(before.stream??0)===(after.stream??0))retained.set(index,duration);
    }
    return {tracks,durations:retained,failed:0,generation};
   });
   for(const [index,track] of tracks.entries())void cache.duration(track).then(duration=>{durations.set(index,duration);},()=>{failed.add(index);}).then(()=>publish(tracks));
  }).catch(()=>{if(live)setAudio({tracks:[],durations:new Map(),failed:1,generation});});
  return()=>{live=false;cancelAnimationFrame(frame);};
 },[audioTracks,cache,generation,audioKey]);
 return useMemo(()=>({...audio,cache}),[audio,cache]);
}
export type StandardTimelineAudio=ReturnType<typeof useStandardTimelineAudio>;
