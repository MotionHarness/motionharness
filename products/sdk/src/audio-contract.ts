import type {CompositionSchema} from './authoring-types.js';
/** @internal Host-owned component identity. */
export const AUDIO_COMPONENT_ID='mh.audio';
/** Native sounds require an explicit original; there is no implicit asset. */
export function audioContract(){
  return {audio:{asset:'asset',volume:'volumeDb',pan:'pan',muted:'muted',startFrom:'startFrom',fadeIn:'fadeIn',fadeOut:'fadeOut',pitchMode:'pitchMode',stream:'stream',playbackRate:'playbackRate',loop:'loop',hold:'hold',holdAt:'holdAt'},parameters:{
    asset:{kind:'asset',label:'声音素材',accept:['audio','video']},
    volumeDb:{kind:'number',label:'音量 (dB)',default:0 as number,animatable:true},
    pan:{kind:'number',label:'声像',default:0 as number,min:-1,max:1,animatable:true},
    muted:{kind:'boolean',label:'静音',default:false as boolean},
    startFrom:{kind:'number',label:'素材起始时间',default:0 as number,min:0,animatable:true},
    fadeIn:{kind:'number',label:'淡入 (秒)',default:0 as number,min:0},
    fadeOut:{kind:'number',label:'淡出 (秒)',default:0 as number,min:0},
    playbackRate:{kind:'number',label:'播放速率',default:1 as number,animatable:true},
    loop:{kind:'boolean',label:'循环播放素材',description:'素材会自动循环播放，你可以任意延长声音片段',default:false as boolean,animatable:true},
    hold:{kind:'boolean',label:'定格',default:false as boolean,animatable:true},
    holdAt:{kind:'number',label:'定格时间',default:0 as number,min:0,animatable:true},
    stream:{kind:'number',label:'音轨',default:0 as number,min:0,step:1},
    pitchMode:{kind:'select',label:'变速音高',default:'resample' as 'resample'|'preserve',options:[{label:'随速度改变',value:'resample'},{label:'保持音高',value:'preserve'}]},
  }} as const satisfies CompositionSchema['components'][string];
}
