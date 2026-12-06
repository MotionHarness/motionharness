import { createElement } from 'react';
import type { SVGProps } from 'react';
import type { TransformValue } from './authoring-types.js';
import { isTransformValue } from './authoring-values.js';
export interface Point { x: number; y: number }
export interface Bounds extends Point { width: number; height: number }
const point = (value:Point) => {if(!value||![value.x,value.y].every(Number.isFinite))throw new Error('Path points must be finite');};
/** Resolve normalized box anchors in the same coordinate system as the path.
 * Matches Layer's translate -> rotate -> scale CSS transform about its origin. */
export function pointAtFraction(bounds:Bounds, anchor:Point={x:.5,y:.5}, options:{transform?:TransformValue;origin?:Point}={}):Point {
 point(bounds);point(anchor);
 if(![bounds.width,bounds.height].every(Number.isFinite)||bounds.width<0||bounds.height<0)throw new Error('Invalid anchor bounds');
 const transform=options.transform??{x:0,y:0,scaleX:1,scaleY:1,rotation:0},origin=options.origin??{x:.5,y:.5};point(origin);
 if(!isTransformValue(transform))throw new Error('Invalid anchor transform');
 const x=(anchor.x-origin.x)*bounds.width*transform.scaleX,y=(anchor.y-origin.y)*bounds.height*transform.scaleY,angle=transform.rotation*Math.PI/180;
 const result={x:bounds.x+origin.x*bounds.width+transform.x+x*Math.cos(angle)-y*Math.sin(angle),y:bounds.y+origin.y*bounds.height+transform.y+x*Math.sin(angle)+y*Math.cos(angle)};
 point(result);return result;
}
export function bindPathEndpoints(points:readonly Point[], bindings:{start?:Point;end?:Point}={}):Point[]{
 if(!Array.isArray(points))throw new Error('Expected path points');
 const resolved=points.map(value=>{point(value);return {...value};});
 if((bindings.start||bindings.end)&&resolved.length<2)throw new Error('Endpoint binding requires at least two points');
 if(bindings.start){point(bindings.start);resolved[0]={...bindings.start};}
 if(bindings.end){point(bindings.end);resolved[resolved.length-1]={...bindings.end};}
 return resolved;
}
export function pathData(points:readonly Point[], options:{kind?:'polyline'|'cubic';closed?:boolean;start?:Point;end?:Point}={}):string {
 const resolved=bindPathEndpoints(points,options),kind=options.kind??'polyline';
 if(!['polyline','cubic'].includes(kind))throw new Error('Unknown path kind');
 if(!resolved.length)return '';
 if(kind==='cubic'&&(resolved.length<4||(resolved.length-1)%3!==0))throw new Error('Cubic paths require a start followed by groups of three points');
 let d=`M ${resolved[0].x} ${resolved[0].y}`;
 if(kind==='polyline')for(const p of resolved.slice(1))d+=` L ${p.x} ${p.y}`;
 else for(let index=1;index<resolved.length;index+=3)d+=` C ${resolved.slice(index,index+3).map(p=>`${p.x} ${p.y}`).join(' ')}`;
 return d+(options.closed?' Z':'');
}
export interface PathTrim { start?:number;end?:number;offset?:number }
/** Normalized stroke interval, repeated every path length when offset wraps. */
export function trimPath({start=0,end=1,offset=0}:PathTrim={}){
 if(![start,end,offset].every(Number.isFinite))throw new Error('Path trim values must be finite');
 const from=Math.max(0,Math.min(1,start)),to=Math.max(from,Math.max(0,Math.min(1,end))),length=to-from;
 const shift=((from+offset)%1+1)%1;
 return {pathLength:1,strokeDasharray:`${length} ${1-length}`,strokeDashoffset:-shift,strokeOpacity:length===0?0:1};
}
/** Draw a normalized interval of an SVG path. Owns pathLength, strokeDasharray
 * and strokeDashoffset; do not supply those attributes or override them in style.
 * Defaults fill to none. For a static dashed outline, use a normal SVG path.
 * To move a marker with the drawing tip, sample the same d and trim end with
 * usePath(d) and followPath(path, progress) inside the React component.
 * @example <TrimPath d="M0,0 L100,0" stroke="black" trim={{end:0.5}} />
 * @example <path d="M0,0 L100,0" fill="none" stroke="black" strokeDasharray="6 4" />
 */
export function TrimPath({trim,style,...props}:Omit<SVGProps<SVGPathElement>,'pathLength'|'strokeDasharray'|'strokeDashoffset'> & {trim?:PathTrim}){
 const value=trimPath(trim);
 return createElement('path',{...props,fill:props.fill??'none',pathLength:1,style:{...style,strokeDasharray:value.strokeDasharray,strokeDashoffset:value.strokeDashoffset,...(value.strokeOpacity===0?{strokeOpacity:0}:{})}});
}
