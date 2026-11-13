import { useMemo } from 'react';
import type { Point } from './path.js';
export interface PathSample extends Point { angle: number }
export interface PathSampler { readonly length: number; sample(progress:number):PathSample }
/** Uses the same SVG geometry engine as preview/export. No node is attached to
 * the DOM and no layout/frame clock is read. Suitable for Runtime output callbacks. */
export function createPathSampler(d:string):PathSampler {
 if(typeof d!=='string')throw new Error('Expected SVG path data');
 if(typeof document==='undefined')throw new Error('SVG path sampling requires the browser Runtime');
 const path=document.createElementNS('http://www.w3.org/2000/svg','path');
 if(typeof path.getTotalLength!=='function'||typeof path.getPointAtLength!=='function')throw new Error('SVG path sampling requires native browser geometry APIs');
 path.setAttribute('d',d);
 let length:number;try{length=path.getTotalLength();}catch{throw new Error('Invalid SVG path geometry');}
 if(!Number.isFinite(length)||length<0)throw new Error('Invalid SVG path length');
 const at=(distance:number):Point=>{
  if(!d.trim())return {x:0,y:0};
  let value:DOMPoint;try{value=path.getPointAtLength(distance);}catch{throw new Error('Invalid SVG path geometry');}
  if(![value.x,value.y].every(Number.isFinite))throw new Error('Invalid SVG path point');
  return {x:value.x,y:value.y};
 };
 at(0);
 return Object.freeze({length,sample(progress:number):PathSample{
  if(!Number.isFinite(progress))throw new Error('Path progress must be finite');
  const distance=Math.max(0,Math.min(1,progress))*length,p=at(distance);
  if(!length)return {...p,angle:0};
  const delta=Math.min(length,Math.max(length*1e-4,1e-6)),before=at(Math.max(0,distance-delta)),after=at(Math.min(length,distance+delta));
  const left=Math.hypot(p.x-before.x,p.y-before.y),right=Math.hypot(after.x-p.x,after.y-p.y);
  let dx=after.x-before.x,dy=after.y-before.y;
  // Do not derive a direction across a disconnected subpath jump.
  if(left>right*4&&left>delta*4){dx=after.x-p.x;dy=after.y-p.y;}
  else if(right>left*4&&right>delta*4){dx=p.x-before.x;dy=p.y-before.y;}
  if(dx===0&&dy===0){dx=after.x-p.x;dy=after.y-p.y;if(dx===0&&dy===0){dx=p.x-before.x;dy=p.y-before.y;}}
  return {...p,angle:Math.atan2(dy,dx)*180/Math.PI};
 }});
}
/** Reuse an immutable sampler while path data is unchanged. */
export function usePath(d:string):PathSampler {return useMemo(()=>createPathSampler(d),[d]);}
export function followPath(path:PathSampler,progress:number,options:{orientToPath?:boolean;rotation?:number;rotationOffset?:number;offset?:Point}={}):Point&{rotation:number}{
 const {orientToPath=false,rotation=0,rotationOffset=0,offset={x:0,y:0}}=options;
 if(!Number.isFinite(progress)||![rotation,rotationOffset,offset.x,offset.y].every(Number.isFinite)||!path||typeof path.sample!=='function')throw new Error('Invalid path-follow inputs');
 const point=path.sample(progress),result={x:point.x+offset.x,y:point.y+offset.y,rotation:(orientToPath?point.angle:rotation)+rotationOffset};
 if(![result.x,result.y,result.rotation].every(Number.isFinite))throw new Error('Invalid path-follow result');
 return result;
}
