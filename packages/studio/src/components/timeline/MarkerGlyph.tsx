import {useId} from 'react';

/** One status renderer for canvas, interval ends, timeline and list flags. */
export function markerFlagOutline(compact=false){
 // Both sizes share the exact lower contour; only the upper cap is shortened.
 const stem=compact?'M4.5 9h5q2 0 2 1.25v.35':'M4.5 1.5h5a2 2 0 0 1 2 2v7.1';
 const tip='c0 .6-.2 1.1-.6 1.6l-2.5 3.1a1.8 1.8 0 0 1-2.8 0l-2.5-3.1a2.6 2.6 0 0 1-.6-1.6';
 return stem+tip+(compact?'V10.25q0-1.25 2-1.25Z':'V3.5a2 2 0 0 1 2-2Z');
}
export function MarkerFlag({color,edge,compact=false,completed=false,autoDelete=false,presentation='timeline'}:{color?:string;edge?:'start'|'end';compact?:boolean;completed?:boolean;autoDelete?:boolean;presentation?:'timeline'|'canvas'}){
 const face=useId(),canvas=presentation==='canvas';
 const outline=canvas?(compact?'M9 15h26q8 0 8 2v1q0 2-8 2h-8l-5 7-5-7H9q-8 0-8-2v-1q0-2 8-2Z':'M9 1h26q8 0 8 7v5q0 7-8 7h-8l-5 7-5-7H9q-8 0-8-7V8q0-7 8-7Z'):markerFlagOutline(compact);
 // Keep the cross inside each half of a range flag instead of clipping it at the center.
 const crossSize=edge?2.4:compact?3.6:4.4,crossX=edge?(edge==='start'?4:7.6):compact?5.2:4.8,crossY=compact?10.4:4.8;
 return <svg className={canvas?'studio-canvas-flag':edge?'studio-marker-half':'studio-marker-flag'} data-edge={edge} width={canvas?44:edge?7:14} height={canvas?28:18} viewBox={canvas?'0 0 44 28':edge==='start'?'0 0 7 18':edge==='end'?'7 0 7 18':'0 0 14 18'} style={{color}} aria-hidden="true">
  <defs><linearGradient id={face} x1="0" y1="0" x2="0" y2="1"><stop stopColor="color-mix(in srgb,var(--marker-face,currentColor) 86%,white)"/><stop offset=".4" stopColor="var(--marker-face,currentColor)"/><stop offset="1" stopColor="color-mix(in srgb,var(--marker-face,currentColor) 80%,black)"/></linearGradient></defs>
  <path className="studio-marker-face" d={outline} fill={`url(#${face})`} stroke="color-mix(in srgb,var(--marker-face,currentColor) 72%,black)" strokeWidth={canvas?.8:.75} strokeLinejoin="round"/>
  {autoDelete?<path className="studio-marker-auto-delete" d={canvas?(compact?'M20 15.5l4 4m0-4l-4 4':'M18 6l8 8m0-8l-8 8'):`M${crossX} ${crossY}l${crossSize} ${crossSize}m0 -${crossSize}l-${crossSize} ${crossSize}`} fill="none" stroke="white" strokeWidth={canvas?(compact?1.5:2):edge?1:1.4} strokeLinecap="round"/>:completed&&<path className="studio-marker-completed" d={canvas?(compact?'M19 17.5l2 1.5 4-3':'M17 9l4 4 7-7'):`M${crossX} ${crossY+crossSize*.5}l${crossSize*.35} ${crossSize*.35} ${crossSize*.65} -${crossSize*.65}`} fill="none" stroke="white" strokeWidth={canvas?(compact?1.5:2):edge?1:compact?1.2:1.4} strokeLinecap="round" strokeLinejoin="round"/>}
 </svg>;
}
