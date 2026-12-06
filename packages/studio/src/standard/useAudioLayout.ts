import {useLayoutEffect,useSyncExternalStore} from 'react';
import type {StandardState} from '@motionharness/core/standard-viewport';
import {readAudioLayout,readStandardAudioLayout} from '@motionharness/project-format';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import type {StandardTimelineAudio} from './useTimelineAudio.js';
import type {StandardAudioLayoutStore} from './audio-layout.js';
import {standardAudioRange} from './audio-timeline.js';

export function useStandardAudioLayout(store:StandardAudioLayoutStore,state:StandardState,audio:StandardTimelineAudio){
  const snapshot=useSyncExternalStore(store.subscribe,store.read,store.read);
  useLayoutEffect(()=>{
    const tracks=state.document.audio as readonly StandardAudioTrack[];
    const ready=audio.generation===state.generation;
    const clips=ready?tracks.flatMap((track,index)=>{
      const duration=audio.durations.get(index);if(duration===undefined)return [];
      return [{index,label:track.src.split('/').at(-1)??track.src,...standardAudioRange(track,duration,state.document.settings.duration)}];
    }):[];
    store.sync(tracks,clips,readAudioLayout(state.audioLayout),ready&&audio.durations.size+audio.failed>=tracks.length,readStandardAudioLayout(state.standardAudioLayout,tracks.length));
  },[store,state.document.audio,state.document.settings.duration,state.audioLayout,state.standardAudioLayout,state.generation,audio]);
  return snapshot;
}
