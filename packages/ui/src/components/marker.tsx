import type {CSSProperties,HTMLAttributes,ReactNode,Ref} from 'react';

export const MARKER_COLORS=[{value:'#169cff',label:'蓝色'},{value:'#00c8c8',label:'青色'},{value:'#35cf4a',label:'绿色'},{value:'#f5ce00',label:'黄色'},{value:'#ff8a00',label:'橙色'},{value:'#ff3c38',label:'红色'},{value:'#ff45b5',label:'粉色'},{value:'#a65bff',label:'紫色'},{value:'#a6afbc',label:'灰色'}] as const;

/** "#7" reads as "07" on screen; larger numbers keep all their digits. */
export const markerNumberLabel=(number?:number)=>number===undefined?'··':String(number).padStart(2,'0');
// Saved type colours stay as they are in the project; on screen each palette
// colour is drawn in a quieter tone that sits with the interface's orange.
const tones:Record<string,string>={
 '#169cff':'#6a9ef0','#00c8c8':'#58b5b0','#35cf4a':'#86b46f','#f5ce00':'#d8b552','#ff8a00':'#d98b56',
 '#ff3c38':'#d9695d','#ff45b5':'#cc739f','#a65bff':'#9d86dd','#a6afbc':'#a0a3aa',
};
const toned=new Set(Object.values(tones));
const hex=(value:string)=>/^#([0-9a-f]{6})$/i.exec(value)?.[1];
/** The on-screen tone of a marker's type colour. */
export function markerTone(color:string){
 const key=color.toLowerCase();
 if(toned.has(key)||key.startsWith("color-mix("))return key;
 return tones[key]??(hex(key)?`color-mix(in oklab, ${key} 74%, #8d9097)`:key);
}
/** Black or white text, whichever reads on the marker's tone. */
export function markerInk(color:string){
 const key=color.toLowerCase(),value=hex(tones[key]??key);if(!value)return '#ffffff';
 const n=parseInt(value,16),r=n>>16,g=n>>8&255,b=n&255;
 return (r*299+g*587+b*114)/1000>142?'#141517':'#ffffff';
}
export type MarkerTokenState='idle'|'selected'|'writing';
/** The numbered chip shared by the picture, the timeline, 修改单 and the To Agent row.
 * With a note it becomes a smoked-glass tag carrying the chip and the note. */
export function MarkerToken({number,color,state='idle',agent=false,done=false,children,className,title}:{
 number?:number;color:string;state?:MarkerTokenState;agent?:boolean;done?:boolean;children?:ReactNode;className?:string;title?:string;
}){
 return <span data-slot="marker-token" className={['studio-marker-token',className].filter(Boolean).join(' ')} title={title} data-mh-ui-backdrop={children?'tag':undefined} data-state={state==='idle'?undefined:state} data-agent={agent||undefined} data-done={done||undefined} data-bare={children?undefined:''}
  style={{'--tone':color,'--on-tone':markerInk(color)} as CSSProperties}>
  <span className="studio-marker-chip" data-slot="marker-chip" data-mh-ui-marker-edge="">
   {agent&&<i className="studio-marker-token-ai" data-slot="marker-token-agent">AI</i>}
   <b className="studio-marker-token-number" data-slot="marker-token-number">{markerNumberLabel(number)}</b>
   {done&&<svg className="studio-marker-token-check" data-slot="marker-check" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 5.2 4 7.6 8.6 2.6"/></svg>}
  </span>
  {children}
 </span>;
}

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
 return <span className="studio-mark" data-slot="marker-card" data-size={size} data-wide={wide||undefined} data-agent={agent||undefined} data-done={done||undefined} data-save-state={saving} style={style}>
  <span className="studio-mark-body" data-slot="marker-card-body" data-mh-ui-marker-edge="" data-mh-ui-backdrop={size==='canvas'?'tag':undefined}>
   <b>{label??markerNumberLabel(number)}{done&&<svg className="studio-marker-token-check studio-mark-check" data-slot="marker-check" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.4 5.2 4.3 7 7.8 3.2"/></svg>}</b>
   {saving&&<i className="studio-mark-save" data-slot="marker-save-status" aria-hidden="true">{saving==='error'?'!':null}</i>}
   {note&&<span className="studio-mark-note" data-slot="marker-comment">{note}</span>}
  </span>
  <i className="studio-mark-tip" data-slot="marker-tip" aria-hidden="true"/>
 </span>;
}

/** Neutral corners at rest, orange corners and a rail when active. */
export function MarkerNoteCard({active, ...props}: HTMLAttributes<HTMLElement> & {active?: boolean}) {
 return <article {...props} data-slot="marker-note-card" data-active={active || undefined}/>;
}

/** Region geometry is supplied by the host in CSS pixels. */
export function MarkerRegion(props: HTMLAttributes<HTMLDivElement> & {leaving?: boolean}) {
 const {leaving, ...attributes} = props;
 return <div {...attributes} data-slot="marker-region" data-leaving={leaving || undefined} aria-hidden="true"/>;
}

export function MarkerRange({showEnd}: {showEnd?: boolean}) {
 return <>
  <span className="studio-marker-range" data-slot="marker-range" aria-hidden="true"/>
  {showEnd && <i className="studio-marker-range-end" data-slot="marker-range-end" aria-hidden="true"/>}
 </>;
}

/** Shared glass body, number, and leader for a note opened at a marker. */
export function MarkerNoteSurface(props: HTMLAttributes<HTMLDivElement> & {ref?: Ref<HTMLDivElement>}) {
 return <div {...props} data-slot="marker-note-surface" data-mh-ui-glass="dense"/>;
}

export function MarkerNoteNumber({number, ...props}: HTMLAttributes<HTMLElement> & {number?: number}) {
 return <b {...props} data-slot="marker-note-number" data-mh-ui-marker-edge="">{markerNumberLabel(number)}</b>;
}

export function MarkerNoteLeader(props: HTMLAttributes<HTMLElement>) {
 return <i {...props} data-slot="marker-note-leader" aria-hidden="true"/>;
}
