import { defineComponent } from './authoring.js';
import { audioContract } from './audio-contract.js';
import type { AssetReference } from './authoring-types.js';

export function defineAudioComponent({id,asset}:{id:string;asset:AssetReference<'audio'|'video'>}) {
  const contract = audioContract();
  return defineComponent({
    id,
    audio: contract.audio,
    parameters: {...contract.parameters, asset: {...contract.parameters.asset, default: asset}},
    component:()=>null,
  });
}
