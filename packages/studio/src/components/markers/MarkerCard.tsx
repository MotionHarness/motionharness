import type {CSSProperties} from 'react';
import {markerNumberLabel} from './MarkerToken.js';

/** The one mark of an AI marker: a small frosted card, its type colour around the
 * edge, the request's number inside and a tip pointing at the place or moment.
 * Card and tip are one piece of glass. Hovering the marker opens the card itself
 * to show the note. On the picture it opens to both sides of its leader, as the
 * note a click opens does, kept inside `room` (the distance to the picture's left
 * and right edges); on the timeline it opens toward later time. The picture uses
 * the large size; the timeline the small one. An Agent's marker carries a broken
 * colour line; a finished one a small tick. */
export function MarkerCard({number,color,size='canvas',agent=false,done=false,note,room,label,saving,wide=false}:{
 number?:number;color:string;size?:'canvas'|'lane';agent?:boolean;done?:boolean;note?:string;room?:{left:number;right:number};label?:string;saving?:'saving'|'error';wide?:boolean;
}){
 const style={'--mark':color,...(room?{'--room-l':`${room.left}px`,'--room-r':`${room.right}px`}:{})} as CSSProperties;
 return <span className="studio-mark" data-size={size} data-wide={wide||undefined} data-agent={agent||undefined} data-done={done||undefined} data-save-state={saving} style={style}>
  <span className="studio-mark-body" data-mh-ui-backdrop={size==='canvas'?'tag':undefined}>
   <b>{label??markerNumberLabel(number)}{done&&<svg className="studio-marker-token-check studio-mark-check" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.4 5.2 4.3 7 7.8 3.2"/></svg>}</b>
   {saving&&<i className="studio-mark-save" aria-hidden="true">{saving==='error'?'!':null}</i>}
   {note&&<span className="studio-mark-note">{note}</span>}
  </span>
  <i className="studio-mark-tip" aria-hidden="true"/>
 </span>;
}
