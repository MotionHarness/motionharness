import { createElement, useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
export type MaskMode='alpha'|'luminance'|'clip';
export function maskCoverage(coverage:number,options:{opacity?:number;inverted?:boolean}={}):number{
 const {opacity=1,inverted=false}=options;
 if(!Number.isFinite(coverage)||!Number.isFinite(opacity)||opacity<0||opacity>1||typeof inverted!=='boolean')throw new Error('Invalid mask coverage or opacity');
 const value=Math.max(0,Math.min(1,coverage))*opacity;return inverted?1-value:value;
}
/** Box-scoped mask with authored SVG content. Children may be ordinary React DOM.
 * Luminance is multiplied by source alpha before global opacity/inversion. */
export function Mask({width,height,mask,children,mode='alpha',opacity=1,inverted=false,style,...attributes}:{width:number;height:number;mask:ReactNode;children?:ReactNode;mode?:MaskMode;opacity?:number;inverted?:boolean;style?:CSSProperties}&Omit<import("react").ComponentPropsWithRef<"div">,"mask"|"children">):ReactNode{
 const uid=useId().replace(/[^a-zA-Z0-9_-]/g,'');
 if(![width,height].every(value=>Number.isFinite(value)&&value>0)||!['alpha','luminance','clip'].includes(mode))throw new Error('Invalid mask dimensions or mode');
 maskCoverage(0,{opacity,inverted});
 const maskId=`mh-mask-${uid}`,filterId=`mh-mask-filter-${uid}`,clipId=`mh-mask-clip-${uid}`;
 const full={x:0,y:0,width,height};
 const primitives:ReactNode[]=[];
 if(mode==='luminance'){
  primitives.push(createElement('feColorMatrix',{key:'luma',in:'SourceGraphic',type:'luminanceToAlpha',result:'luma'}));
  primitives.push(createElement('feComposite',{key:'alpha',in:'luma',in2:'SourceAlpha',operator:'in',result:'coverage'}));
 }
 primitives.push(createElement('feComponentTransfer',{key:'transfer',in:mode==='luminance'?'coverage':'SourceGraphic'},createElement('feFuncA',{type:'linear',slope:inverted?-opacity:opacity,intercept:inverted?1:0})));
 const filter=createElement('filter',{id:filterId,...full,filterUnits:'userSpaceOnUse',colorInterpolationFilters:'sRGB'},...primitives);
 const content=mode==='clip'?createElement('rect',{...full,fill:'#fff',clipPath:`url(#${clipId})`}):mask;
 const definition=createElement('mask',{id:maskId,...full,maskUnits:'userSpaceOnUse',maskContentUnits:'userSpaceOnUse',style:{maskType:'alpha'}},createElement('g',{filter:`url(#${filterId})`},createElement('rect',{...full,fill:'#000',fillOpacity:0}),content));
 const defs=createElement('svg',{width:0,height:0,'aria-hidden':true,style:{position:'absolute',pointerEvents:'none'}},createElement('defs',null,filter,mode==='clip'?createElement('clipPath',{id:clipId,clipPathUnits:'userSpaceOnUse'},mask):null,definition));
 return createElement('div',{...attributes,style:{...style,position:'relative',width,height}},defs,createElement('div',{'data-mh-mask':mode,'data-mh-mask-inverted':inverted,style:{position:'relative',width,height,maskImage:`url(#${maskId})`,WebkitMaskImage:`url(#${maskId})`,maskRepeat:'no-repeat',maskSize:`${width}px ${height}px`}},children));
}
