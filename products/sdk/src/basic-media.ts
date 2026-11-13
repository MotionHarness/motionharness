import {basicTransformParameters,basicSizeParameters,basicTransformValue} from './basic-properties.js';
import { EffectStack } from './effect-stack.js';
import { createElement } from 'react';
import { defineComponent, field } from './authoring.js';
import { Layer, Image, Video } from './authoring-runtime.js';
import type { AssetReference } from './authoring-types.js';
import { isAssetReference } from './authoring-values.js';

export function defineMediaComponent({id,asset}:{id:string;asset:AssetReference<'image'|'video'>}) {
  if (!isAssetReference(asset) || !['image','video'].includes(asset.kind)) throw new Error('A media component requires an image or video original');
  const kind=asset.kind as 'image'|'video';
  return defineComponent({
    id,
    ...(kind==='video'?{video:{asset:'asset',startFrom:'startFrom',playbackRate:'playbackRate',loop:'loop',hold:'hold',holdAt:'holdAt'}}:{}),
    parameters: {
      effects: field.effects({label:'效果',labelTranslations:{en:'Effects'},initial:[]}),
      asset: field.asset({label:kind==='image'?'图片':'视频',labelTranslations:{en:kind==='image'?'Image':'Video'},accept:kind,default:asset}),
      ...basicTransformParameters({defaults:{anchorX:0,anchorY:0}}),...basicSizeParameters(320,180),
      fit: field.select({label:'适配方式',labelTranslations:{en:'Fit'},default:'contain',options:[{label:'完整显示',labelTranslations:{en:'Contain'},value:'contain'},{label:'填充裁切',labelTranslations:{en:'Cover'},value:'cover'},{label:'拉伸',labelTranslations:{en:'Stretch'},value:'fill'}] as const}),
      cropX: field.number({label:'水平裁切偏移',labelTranslations:{en:'Horizontal crop offset'},default:0,min:-50,max:50,animatable:true}),
      cropY: field.number({label:'垂直裁切偏移',labelTranslations:{en:'Vertical crop offset'},default:0,min:-50,max:50,animatable:true}),
      contentScale: field.number({label:'内容缩放',labelTranslations:{en:'Content scale'},default:1,animatable:true}),
      radius: field.number({label:'圆角',labelTranslations:{en:'Corner radius'},default:0,min:0,animatable:true}),
      startFrom: field.number({label:'素材起始时间',labelTranslations:{en:'Media start time'},default:0,min:0}),
      playbackRate: field.number({label:'播放速率',labelTranslations:{en:'Playback rate'},default:1}),
      loop: field.boolean({label:'循环素材',labelTranslations:{en:'Loop media'},default:false}),
      hold: field.boolean({label:'定格',labelTranslations:{en:'Hold frame'},default:false}),
      holdAt: field.number({visibleWhen:{hold:[true]},label:'定格时间',labelTranslations:{en:'Hold time'},default:0,min:0}),
    },
    component(values) {
      const {effects,asset,fit,cropX,cropY,contentScale,radius,startFrom,playbackRate,loop,hold,holdAt}=values;
      const media={asset,startFrom,playbackRate,loop,holdAt:hold?holdAt:undefined,style:{width:'100%',height:'100%',display:'block',objectFit:fit,objectPosition:`${50+cropX}% ${50+cropY}%`,transform:`scale(${contentScale})`}};
      return createElement(Layer,{value:basicTransformValue(values),bindings:"parameters",style:{position:'absolute',left:0,top:0},children:createElement(EffectStack,{effects,width:'100%',height:'100%',children:createElement('div',{style:{width:'100%',height:'100%',overflow:'hidden',borderRadius:radius}},kind==='image'?createElement(Image,{...media,alt:''}):createElement(Video,media))})});
    },
  });
}
