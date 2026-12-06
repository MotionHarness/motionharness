export type MarkerGlassBox={left:number;top:number;right:number;bottom:number;radius?:number};

export const OPEN_MARKER_GLASS='inset(0px 0px 0px 0px round 12px)';

/** Reveal exactly the old plate before growing the glass; text is never scaled.
 * The nearer vertical edge stays aligned, whether the note stands above or below. */
export const markerGlassClip=(body:MarkerGlassBox,plate:MarkerGlassBox,dy:number,below=false,dx=0)=>
 `inset(${below?0:Math.max(0,plate.top-dy-body.top)}px ${Math.max(0,body.right+dx-plate.right)}px ${below?Math.max(0,body.bottom+dy-plate.bottom):0}px ${Math.max(0,plate.left-dx-body.left)}px round ${plate.radius??6}px)`;

/** Shared by ordinary quick edits and Pro, after the note has been positioned. */
export function expandMarkerGlass(node:HTMLElement,from:MarkerGlassBox,below=false){
 const to=node.getBoundingClientRect(),dy=below?from.top-to.top:from.bottom-to.bottom;
 // A hovered plate can sit a few pixels beyond the editor's window padding.
 const dx=from.left<to.left?from.left-to.left:Math.max(0,from.right-to.right);
 node.dataset.settling='';
 const animation=node.animate([
  {transform:`translate(${dx}px,${dy}px)`,clipPath:markerGlassClip(to,from,dy,below,dx)},
  {transform:'none',clipPath:OPEN_MARKER_GLASS},
 ],{duration:340,easing:'cubic-bezier(.2,.8,.2,1)',fill:'backwards'});
 const settled=()=>{delete node.dataset.settling;};
 animation.onfinish=settled;animation.oncancel=settled;
 return {animation,dx,dy};
}
