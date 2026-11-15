import type { CSSProperties } from 'react';
import { field } from './authoring.js';
import type { DefaultKeyframe, Parameter, TransformValue } from './authoring-types.js';

export const BASIC_AXES=['x','y','scaleX','scaleY','rotation','skew','anchorX','anchorY','opacity'] as const;
export type BasicAxis=typeof BASIC_AXES[number];
export type BasicNumericProperty=BasicAxis|'width'|'height';
export type BasicProperty=BasicNumericProperty|'aspectLocked';
/** Anchors are local CSS pixels from the layer's top-left corner. */
export interface BasicTransformValue extends TransformValue {skew?:number;anchorX:number;anchorY:number;opacity:number;width?:number;height?:number;aspectLocked?:boolean}
/** Additive presentation offset: parent-space pixels and degrees about the base
 * anchor. The offset is calculated by the author, never written into base keys. */
export type TransformOffset = Partial<Pick<TransformValue, 'x' | 'y' | 'rotation'>>;
export const BASIC_DEFAULTS:Readonly<BasicTransformValue>=Object.freeze({x:0,y:0,scaleX:1,scaleY:1,rotation:0,skew:0,anchorX:0,anchorY:0,opacity:1});
const labels:Record<BasicNumericProperty,[string,string]>={x:['水平位置','Position X'],y:['垂直位置','Position Y'],scaleX:['水平缩放','Scale X'],scaleY:['垂直缩放','Scale Y'],rotation:['旋转','Rotation'],skew:['倾斜','Skew'],anchorX:['锚点 X','Anchor X'],anchorY:['锚点 Y','Anchor Y'],opacity:['不透明度','Opacity'],width:['宽度','Width'],height:['高度','Height']};
export function basicTransformParameters(options:{defaults?:Partial<BasicTransformValue>;animations?:Partial<Record<BasicAxis,{keyframes:readonly DefaultKeyframe<number>[]}>>}={}):Record<BasicAxis,Parameter<number>>{
 return Object.fromEntries(BASIC_AXES.map(axis=>[axis,field.number({label:labels[axis][0],labelTranslations:{en:labels[axis][1]},basicProperty:axis,...(axis==='anchorX'||axis==='anchorY'?{description:'Local pixels from the layer top-left corner; may extend outside the layer.'}:{}),default:options.defaults?.[axis]??BASIC_DEFAULTS[axis]??0,animatable:true,...(axis==='opacity'?{min:0,max:1}:{}),...(options.animations?.[axis]?{defaultAnimation:options.animations[axis]}:{})})])) as Record<BasicAxis,Parameter<number>>;
}
/** Explicit size controls: auto-sized React text/layout should omit these fields. */
export function basicSizeParameters(width:number,height:number):Record<'width'|'height',Parameter<number>>&{aspectLocked:Parameter<boolean>}{
 return {aspectLocked:field.boolean({label:'保持宽高比',labelTranslations:{en:'Lock aspect ratio'},basicProperty:'aspectLocked',default:false}),width:field.number({label:labels.width[0],labelTranslations:{en:labels.width[1]},basicProperty:'width',default:width,min:.000001,animatable:true}),height:field.number({label:labels.height[0],labelTranslations:{en:labels.height[1]},basicProperty:'height',default:height,min:.000001,animatable:true})};
}
export function basicTransformValue(values:Record<string,unknown>,bindings:Partial<Record<BasicProperty,string>>={}):BasicTransformValue{
 const value={...BASIC_DEFAULTS};
 for(const axis of [...BASIC_AXES,'width','height'] as const){const input=values[bindings[axis]??axis];if(input!==undefined){if(typeof input!=='number'||!Number.isFinite(input))throw new Error(`Invalid basic property: ${axis}`);value[axis]=input;}}
 const locked=values[bindings.aspectLocked??'aspectLocked'];if(locked!==undefined){if(typeof locked!=='boolean')throw new Error('Aspect lock must be boolean');value.aspectLocked=locked;}
 return value;
}
export function basicTransformStyle(value:BasicTransformValue):CSSProperties{
 return {display:'inline-block',boxSizing:'border-box',width:value.width,height:value.height,opacity:value.opacity,transformOrigin:`${value.anchorX}px ${value.anchorY}px`,transform:`translate(${value.x}px, ${value.y}px) rotate(${value.rotation}deg) skewX(${value.skew??0}deg) scale(${value.scaleX}, ${value.scaleY})`};
}
/** Share the final pose with pins, connections and other dependent drawings. */
export function applyTransformOffset(value: BasicTransformValue, offset: TransformOffset = {}): BasicTransformValue {
 const result = {...value};
 for (const axis of ['x','y','rotation'] as const) {
  const amount = offset[axis] ?? 0;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || !Number.isFinite(value[axis] + amount)) throw new Error(`Invalid transform offset: ${axis}`);
  result[axis] += amount;
 }
 return result;
}
/** Linear part of rotate · skewX · scale, shared by the renderer and canvas tools. */
export function basicTransformMatrix(value: Pick<BasicTransformValue,'rotation'|'scaleX'|'scaleY'|'skew'>) {
 const angle=value.rotation*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle),skew=Math.tan((value.skew??0)*Math.PI/180);
 return {a:cos*value.scaleX,b:sin*value.scaleX,c:(cos*skew-sin)*value.scaleY,d:(sin*skew+cos)*value.scaleY};
}
/** Change the pivot of a layout-relative CSS transform without moving its pixels. */
export function changeBasicAnchor(value:BasicTransformValue,anchor:{x:number;y:number}):BasicTransformValue{
 const dx=anchor.x-value.anchorX,dy=anchor.y-value.anchorY,m=basicTransformMatrix(value);
 return {...value,anchorX:anchor.x,anchorY:anchor.y,x:value.x+m.a*dx+m.c*dy-dx,y:value.y+m.b*dx+m.d*dy-dy};
}
