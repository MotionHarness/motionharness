import type {CSSProperties,ReactNode} from 'react';
import {Annot} from './Annot.js';

export function EmptyPoster({en,zh,title,children,hideSun}:{en:string;zh:string;title:ReactNode;children?:ReactNode;hideSun?:boolean}){
 return <div className="studio-poster">
  <div className="studio-poster-art" aria-hidden="true">
   <i className="studio-poster-slab"/><i className="studio-poster-strip"/>
   {!hideSun&&<i className="studio-poster-sun"/>}
   <i className="studio-poster-line" data-line="level"/><i className="studio-poster-line" data-line="lean"/>
   <Annot className="studio-poster-annot" en={en} zh={zh}/>
  </div>
  <b className="studio-poster-title">{title}</b>
  {children&&<div className="studio-poster-text">{children}</div>}
 </div>;
}

export function CanvasDrawing({width,height,fps,duration}:{width:number;height:number;fps:number;duration:number}){
 const seconds=Number(duration.toFixed(2));
 return <figure className="studio-drawing" aria-hidden="true" style={{'--ratio':width/height} as CSSProperties}>
  <span className="studio-drawing-dim" data-axis="x"><b>{width}</b></span>
  <span className="studio-drawing-dim" data-axis="y"><b>{height}</b></span>
  <div className="studio-drawing-frame" style={{'--aspect':`${width} / ${height}`} as CSSProperties}>
   <i className="studio-drawing-slab"/><i className="studio-drawing-sun"/>
   <Annot className="studio-drawing-annot" data-at="tl" en="CANVAS" zh="画布"/>
   <Annot className="studio-drawing-annot" data-at="br" en={`${fps} FPS · ${seconds} S`} zh={`${fps} 帧 · ${seconds} 秒`}/>
  </div>
 </figure>;
}

export function SunDot({className}:{className?:string}){
 return <i className={['studio-sun-dot',className].filter(Boolean).join(' ')} aria-hidden="true"/>;
}
