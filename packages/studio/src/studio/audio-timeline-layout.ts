import {audioClipHeight} from '@motionharness/ui/audio-clip';
/** Shared display geometry. The two project types retain their own time rules. */
export const audioLaneHeight=46;
/** Both views centre clips in a full content row; separators occupy extra space. */
export const audioClipInset=(audioLaneHeight-audioClipHeight)/2;
export const audioRowHeight=audioLaneHeight+1;
export const audioSectionHeight=32;
/** An expanded Pro group keeps one overview strip above its per-sound rows. */
export const audioSummaryHeight=30;

/** Local row indexes; callers retain a full-height spacer for unmounted rows. */
export function visibleAudioLanes(count:number,offset:number,top:number,bottom:number,rowHeight=audioLaneHeight):number[]{
 const first=Math.max(0,Math.floor((top-offset)/rowHeight)),last=Math.min(count,Math.ceil((bottom-offset)/rowHeight));
 return Array.from({length:Math.max(0,last-first)},(_,index)=>first+index);
}

export type AudioTimelineClip={index:number;label:string;start:number;end:number;lane:number};

/** A remembered row. `changed` marks a clip whose range or content was edited
 * since that row was chosen; on a collision it moves instead of its neighbours. */
export interface AudioRowHint {row:number;changed:boolean}

/** What placement reads from a clip. Pro rows are numbered within each owning
 * group; `source` identifies the original, so a copy can settle beside it. */
export interface ArrangeableAudioClip {index:number;start:number;end:number;source?:string;group?:string}

export interface AudioArrangement<T extends ArrangeableAudioClip> {
 clips:(T&{lane:number})[];
 /** Rows used by the ungrouped (Standard) view, or the largest group. */
 lanes:number;
 groups:ReadonlyMap<string,number>;
}

/** The single placement rule for Standard and Pro timelines. Rows are display
 * only; they never change playback or saved work.
 *
 * 1. Clips keep their remembered row. Unedited clips claim rows first, so when
 *    an edited clip now overlaps a neighbour, the edited clip is the one moved,
 *    to the nearest free row (below first on a tie).
 * 2. A clip with no remembered row is new. Copies take the nearest free row
 *    below the overlapping clip they share an original with; other new clips
 *    take the first free row, longest first, so music and ambience settle on top.
 * Removing a clip leaves its row empty; nothing below moves up. */
export function arrangeAudioClips<T extends ArrangeableAudioClip>(input:readonly T[],hint:(clip:T)=>AudioRowHint|undefined):AudioArrangement<T>{
 const occupied=new Map<string,Map<number,(T&{lane:number})[]>>(),lanes=new Map<string,number>(),placed=new Map<T,T&{lane:number}>();
 const position=(items:readonly {start:number}[],start:number)=>{
  let left=0,right=items.length;while(left<right){const middle=(left+right)>>>1;if(items[middle].start<start)left=middle+1;else right=middle;}return left;
 };
 const rows=(clip:T)=>{const group=clip.group??'';let value=occupied.get(group);if(!value){value=new Map();occupied.set(group,value);}return value;};
 const fits=(clip:T,lane:number)=>{
  const items=rows(clip).get(lane);if(!items)return true;const index=position(items,clip.start);
  return (!index||items[index-1].end<=clip.start)&&(index===items.length||clip.end<=items[index].start);
 };
 const nearest=(clip:T,lane:number)=>{for(let distance=0;;distance++){if(fits(clip,lane+distance))return lane+distance;if(distance&&lane-distance>=0&&fits(clip,lane-distance))return lane-distance;}};
 const below=(clip:T,lane:number)=>{let next=lane+1;while(!fits(clip,next))next++;return next;};
 const first=(clip:T)=>{let next=0;while(!fits(clip,next))next++;return next;};
 const originals=new Map<string,(T&{lane:number})[]>(),originalKey=(clip:T)=>JSON.stringify([clip.group??'',clip.source]);
 const place=(clip:T,lane:number)=>{
  const result={...clip,lane},items=rows(clip).get(lane)??[];items.splice(position(items,clip.start),0,result);rows(clip).set(lane,items);
  placed.set(clip,result);const group=clip.group??'';lanes.set(group,Math.max(lanes.get(group)??0,lane+1));
  if(clip.source!==undefined){const key=originalKey(clip),same=originals.get(key);if(same)same.push(result);else originals.set(key,[result]);}
 };
 const kept:[T,AudioRowHint][]=[],moved:[T,AudioRowHint][]=[],added:T[]=[];
 for(const clip of input){
  if(!(clip.end>clip.start))continue;
  const row=hint(clip);if(!row)added.push(clip);else (row.changed?moved:kept).push([clip,row]);
 }
 const byStart=(a:[T,AudioRowHint],b:[T,AudioRowHint])=>a[0].start-b[0].start||a[0].index-b[0].index;
 for(const [clip,row] of [...kept.sort(byStart),...moved.sort(byStart)])place(clip,nearest(clip,row.row));
 for(const clip of added.sort((a,b)=>(b.end-b.start)-(a.end-a.start)||a.start-b.start||a.index-b.index)){
  const original=clip.source===undefined?undefined:originals.get(originalKey(clip))?.find(other=>other.start<clip.end&&clip.start<other.end);
  place(clip,original?below(clip,original.lane):first(clip));
 }
 const clips=input.flatMap(clip=>placed.get(clip)??[]);
 return {clips,lanes:Math.max(0,...lanes.values()),groups:lanes};
}

/** Recompute a gesture from the arrangement it started with: every other clip
 * keeps its row and the dragged clip takes the wanted row or the nearest free one. */
export function placeAudioClip<T extends ArrangeableAudioClip>(clips:readonly (T&{lane:number})[],index:number,range:{start:number;end:number},wanted:number):AudioArrangement<T&{lane:number}>{
 const input=clips.map(clip=>clip.index===index?{...clip,...range}:clip);
 return arrangeAudioClips(input,clip=>clip.index===index?{row:wanted,changed:true}:{row:clip.lane,changed:false});
}
