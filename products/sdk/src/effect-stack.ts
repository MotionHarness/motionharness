import { createElement, useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useAsset } from './authoring-runtime.js';
import { validateEffectStack, type EffectValue, type EffectInstance } from './effects.js';
import type { AssetReference } from './authoring-types.js';
const overlay:CSSProperties={position:'absolute',inset:0,pointerEvents:'none'};
const box:CSSProperties={position:'absolute',inset:0};
function ImageEffect({asset,style}:{asset:AssetReference;style:CSSProperties}){return createElement('div',{style:{...overlay,...style,backgroundImage:`url(${JSON.stringify(useAsset(asset))})`}});}
function ImageFrame({asset,style}:{asset:AssetReference;style:CSSProperties}){return createElement('div',{style:{...overlay,...style,borderImageSource:`url(${JSON.stringify(useAsset(asset))})`}});}
function EffectLayer({effect,children}:{effect:EffectInstance;children?:ReactNode}):ReactNode{
 const uid=useId().replace(/[^a-zA-Z0-9_-]/g,'');
 if(!effect.enabled||effect.intensity===0)return children;
 const p=effect.params as Record<string,EffectValue>,intensity=effect.type==='blend-mode'?1:effect.intensity,num=(name:string)=>p[name] as number,txt=(name:string)=>p[name] as string;
 const style:CSSProperties={...box};let extra:ReactNode;
 const faded=(color:string)=>`color-mix(in srgb, ${color} ${intensity*100}%, transparent)`;
 switch(effect.type){
  case 'blur':style.filter=`blur(${num('radius')*intensity}px)`;break;
  case 'backdrop-blur':style.backdropFilter=`blur(${num('radius')*intensity}px)`;break;
  case 'color-adjust':style.filter=`brightness(${1+num('brightness')/100*intensity}) contrast(${1+num('contrast')/100*intensity}) saturate(${1+num('saturation')/100*intensity}) hue-rotate(${num('hue')*intensity}deg) grayscale(${num('grayscale')*intensity}) sepia(${num('sepia')*intensity})`;break;
  case 'shadow':case 'inner-shadow':case 'glow':{
   const color=faded(txt('color')),x=num('x'),y=num('y'),blur=num('blur');
   if(p.alpha&&effect.type!=='inner-shadow')style.filter=`drop-shadow(${x}px ${y}px ${blur}px ${color})`;
   else if(effect.type==='inner-shadow')extra=createElement('div',{style:{...overlay,boxShadow:`inset ${x}px ${y}px ${blur}px ${num('spread')}px ${color}`}});
   else style.boxShadow=`${x}px ${y}px ${blur}px ${num('spread')}px ${color}`;
   break;
  }
  case 'blend-mode':style.mixBlendMode=txt('mode') as CSSProperties['mixBlendMode'];break;
  case 'effect-mask':{ const mask=`${txt('mask')}, linear-gradient(rgba(255,255,255,${1-intensity}),rgba(255,255,255,${1-intensity}))`;style.maskImage=mask;style.WebkitMaskImage=mask;style.maskComposite='add';style.maskSize=`${txt('size')}, 100% 100%`;style.WebkitMaskSize=style.maskSize;style.maskPosition=`${txt('position')}, center`;style.WebkitMaskPosition=style.maskPosition;break; }
  case 'gradient-overlay':extra=createElement('div',{style:{...overlay,background:txt('gradient'),opacity:intensity}});break;
  case 'vignette':extra=createElement('div',{style:{...overlay,boxShadow:`inset 0 0 ${num('size')}px ${num('spread')}px ${txt('color')}`,opacity:intensity}});break;
  case 'light':extra=createElement('div',{style:{...overlay,background:`radial-gradient(circle at ${num('x')}% ${num('y')}%, ${txt('color')} 0, transparent ${num('radius')}%)`,mixBlendMode:'screen',opacity:intensity}});break;
  case 'grain':{
   const id=`mh-grain-${uid}`;
   extra=createElement('svg',{width:'100%',height:'100%','aria-hidden':true,style:{...overlay,mixBlendMode:'soft-light',opacity:num('amount')*intensity}},createElement('defs',null,createElement('filter',{id},createElement('feTurbulence',{type:'fractalNoise',baseFrequency:num('frequency'),numOctaves:3,seed:num('seed')}))),createElement('rect',{width:'100%',height:'100%',filter:`url(#${id})`}));break;
  }
  case 'texture-overlay':if(p.asset)extra=createElement(ImageEffect,{asset:p.asset as AssetReference,style:{backgroundSize:txt('size'),mixBlendMode:txt('blendMode') as CSSProperties['mixBlendMode'],opacity:intensity}});break;
  case 'frame':{
   const frame:CSSProperties={...overlay,boxSizing:'border-box',borderStyle:'solid',borderWidth:num('width'),borderColor:txt('color'),borderImageSlice:num('slice'),borderImageRepeat:'stretch',opacity:intensity};
   extra=p.asset?createElement(ImageFrame,{asset:p.asset as AssetReference,style:frame}):createElement('div',{style:frame});break;
  }
  case 'svg-distortion':{
   const id=`mh-distortion-${uid}`;style.filter=`url(#${id})`;
   extra=createElement('svg',{width:0,height:0,'aria-hidden':true,style:{position:'absolute'}},createElement('defs',null,createElement('filter',{id,x:'-50%',y:'-50%',width:'200%',height:'200%'},createElement('feTurbulence',{type:'fractalNoise',baseFrequency:num('frequency'),numOctaves:Math.round(num('octaves')),seed:num('seed'),result:'noise'}),createElement('feDisplacementMap',{in:'SourceGraphic',in2:'noise',scale:num('scale')*intensity,xChannelSelector:'R',yChannelSelector:'G'}))));break;
  }
 }
 return createElement('div',{'data-mh-effect':effect.id,'data-mh-effect-type':effect.type,style},children,extra);
}
/** Ordered, box-scoped CSS/SVG effects. First entry processes content first. */
export function EffectStack({effects,width,height,children,style,...attributes}:{effects:readonly EffectInstance[];width:number|"100%";height:number|"100%";children?:ReactNode;style?:CSSProperties}&import("react").ComponentPropsWithRef<"div">):ReactNode{
 validateEffectStack(effects);
 if(![width,height].every(value=>value==="100%"||typeof value==="number"&&Number.isFinite(value)&&value>0))throw new Error('EffectStack requires positive dimensions');
 let content=children;for(const effect of effects)content=createElement(EffectLayer,{key:effect.id,effect},content);
 return createElement('div',{...attributes,style:{...style,position:'relative',width,height}},content);
}
