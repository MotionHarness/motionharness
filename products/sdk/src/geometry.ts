import type { CSSProperties } from 'react';
import type { TransformValue } from './authoring-types.js';
/** x/y locate the untransformed top-left box, matching CSS left/top.
 * Anchor coordinates always use local pixels; unit applies to position and size. */
export interface GeometryValue extends TransformValue {width:number;height:number;anchorX:number;anchorY:number;unit:'px'|'composition-percent';aspectLocked:boolean}
export interface GeometryReference {width:number;height:number}
export const GEOMETRY_AXES=['x','y','width','height','anchorX','anchorY','scaleX','scaleY','rotation'] as const;
export function isGeometryValue(value:unknown):value is GeometryValue{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;const v=value as GeometryValue;
 return Object.keys(v).length===11&&GEOMETRY_AXES.every(key=>Number.isFinite(v[key]))&&v.width>0&&v.height>0&&['px','composition-percent'].includes(v.unit)&&typeof v.aspectLocked==='boolean';
}
export function geometryValue(value:Partial<GeometryValue>={}):GeometryValue{
 const result:GeometryValue={x:0,y:0,width:100,height:100,anchorX:0,anchorY:0,scaleX:1,scaleY:1,rotation:0,unit:'px',aspectLocked:false,...value};
 if(!isGeometryValue(result))throw new Error('Invalid geometry value');return result;
}
function referenceSize(reference:GeometryReference){if(!reference||![reference.width,reference.height].every(value=>Number.isFinite(value)&&value>0))throw new Error('Geometry reference size must be positive');}
export function convertGeometryUnit(value:GeometryValue,unit:GeometryValue['unit'],reference:GeometryReference):GeometryValue{
 if(!isGeometryValue(value)||!['px','composition-percent'].includes(unit))throw new Error('Invalid geometry or unit');referenceSize(reference);
 if(value.unit===unit)return {...value};const factor=unit==='px'?1/100:100;
 return geometryValue({...value,unit,x:value.x*factor*(unit==='px'?reference.width:1/reference.width),y:value.y*factor*(unit==='px'?reference.height:1/reference.height),width:value.width*factor*(unit==='px'?reference.width:1/reference.width),height:value.height*factor*(unit==='px'?reference.height:1/reference.height)});
}
function vector(value:GeometryValue,x:number,y:number){const angle=(value.rotation%360)*Math.PI/180;return{x:x*value.scaleX*Math.cos(angle)-y*value.scaleY*Math.sin(angle),y:x*value.scaleX*Math.sin(angle)+y*value.scaleY*Math.cos(angle)};}
export function geometryStyle(value:GeometryValue,reference:GeometryReference):CSSProperties{
 const p=convertGeometryUnit(value,'px',reference);
 const left=p.x,top=p.y;if(![left,top].every(Number.isFinite))throw new Error('Geometry bounds exceed numerical range');
 return {position:'absolute',boxSizing:'border-box',left,top,width:p.width,height:p.height,transformOrigin:`${p.anchorX}px ${p.anchorY}px`,transform:`rotate(${p.rotation%360}deg) scale(${p.scaleX}, ${p.scaleY})`};
}
export function changeGeometryAnchor(value:GeometryValue,anchor:{x:number;y:number},reference:GeometryReference,preserveAppearance=true):GeometryValue{
 if(!anchor||![anchor.x,anchor.y].every(Number.isFinite)||typeof preserveAppearance!=='boolean')throw new Error('Invalid anchor');
 const p=convertGeometryUnit(value,'px',reference),delta=preserveAppearance?vector(p,anchor.x-p.anchorX,anchor.y-p.anchorY):{x:0,y:0};
 return convertGeometryUnit(geometryValue({...p,x:p.x+delta.x-(preserveAppearance?anchor.x-p.anchorX:0),y:p.y+delta.y-(preserveAppearance?anchor.y-p.anchorY:0),anchorX:anchor.x,anchorY:anchor.y}),value.unit,reference);
}
/** Width/height are in the value's current unit. fixedFraction identifies the
 * normalized box point that must stay put; otherwise keep the pixel pivot fixed. */
export function resizeGeometry(value:GeometryValue,options:{width?:number;height?:number;lockAspect?:boolean;fixedFraction?:{x:number;y:number}},reference:GeometryReference):GeometryValue{
 const p=convertGeometryUnit(value,'px',reference),locked=options.lockAspect??value.aspectLocked,fixed=options.fixedFraction;
 if(typeof locked!=='boolean'||fixed!==undefined&&(!fixed||![fixed.x,fixed.y].every(Number.isFinite))||options.width===undefined&&options.height===undefined)throw new Error('Resize requires a dimension and valid anchor/lock');
 const requested=geometryValue({...value,...(options.width===undefined?{}:{width:options.width}),...(options.height===undefined?{}:{height:options.height})});let {width,height}=convertGeometryUnit(requested,'px',reference);
 if(locked){const ratio=p.width/p.height;if(options.width!==undefined&&options.height!==undefined&&Math.abs(width/height-ratio)>Math.max(1,ratio)*1e-9)throw new Error('Resize dimensions violate the locked aspect ratio');if(options.width!==undefined)height=width/ratio;else width=height*ratio;}
 const delta=fixed?vector(p,fixed.x*(p.width-width),fixed.y*(p.height-height)):{x:0,y:0};
 return convertGeometryUnit(geometryValue({...p,x:p.x+delta.x,y:p.y+delta.y,width,height}),value.unit,reference);
}

export function geometryPointAtFraction(value:GeometryValue,point:{x:number;y:number},reference:GeometryReference):{x:number;y:number}{
 if(!point||![point.x,point.y].every(Number.isFinite))throw new Error('Invalid geometry point');
 const p=convertGeometryUnit(value,'px',reference),delta=vector(p,point.x*p.width-p.anchorX,point.y*p.height-p.anchorY),result={x:p.x+p.anchorX+delta.x,y:p.y+p.anchorY+delta.y};
 if(![result.x,result.y].every(Number.isFinite))throw new Error('Geometry point exceeds numerical range');return result;
}
