import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import { mountScene, type SceneOptions } from '@motionharness/core/standard-scene';
import {resolveStandardAudioTracks} from '@motionharness/core/standard-audio';
export async function mountStandardHost(options: SceneOptions & {audio:StandardAudioTrack[]}) {
  const api = document.querySelector<HTMLMetaElement>('meta[name="mh-api"]')!.content;
  const id = document.querySelector<HTMLMetaElement>('meta[name="mh-candidate"]')!.content;
  const response = await fetch(`${api}/candidates/${id}`);
  if (!response.ok) throw new Error('Candidate expired');
  const state = await response.json();
  if (state.buildId !== options.buildId) throw new Error('Candidate source changed');
  const scene = await mountScene(
    state.document?.values !== undefined ? { ...options, values: state.document.values } : options,
    document.getElementById('root')!,
  );
  const cancellation=new AbortController();
  try {
    if(options.audio.length){const {createStandardAudio}=await import('@motionharness/core/standard-audio');await createStandardAudio(resolveStandardAudioTracks(state.document.audio,options.audio),cancellation.signal).prepare();}
    for (const time of state.times) await scene.prepareFrame(time);
    return { buildId: options.buildId, revision: state.document.revision, times: state.times };
  } finally { cancellation.abort(); await scene.dispose(); }
}
