import {audioClipHeight} from '@motionharness/ui/audio-clip';
/** Shared display geometry. The two project types retain their own time rules. */
export const audioLaneHeight=46;
/** Both views centre clips in a full content row; separators occupy extra space. */
export const audioClipInset=(audioLaneHeight-audioClipHeight)/2;
export const audioRowHeight=audioLaneHeight+1;
export const audioSectionHeight=32;
export const audioGroupHeight=28;

/** Local row indexes; callers retain a full-height spacer for unmounted rows. */
export function visibleAudioLanes(count:number,offset:number,top:number,bottom:number,rowHeight=audioLaneHeight):number[]{
 const first=Math.max(0,Math.floor((top-offset)/rowHeight)),last=Math.min(count,Math.ceil((bottom-offset)/rowHeight));
 return Array.from({length:Math.max(0,last-first)},(_,index)=>first+index);
}

export type AudioTimelineClip={index:number;label:string;start:number;end:number;lane:number};

/** Interval partitioning: a row is reused as soon as its preceding clip has ended. */
export function packAudioClips(input:readonly Omit<AudioTimelineClip,'lane'>[]){
 const heap:{end:number;lane:number}[]=[],clips:AudioTimelineClip[]=[];
 const less=(a:typeof heap[number],b:typeof heap[number])=>a.end<b.end||a.end===b.end&&a.lane<b.lane;
 const push=(item:typeof heap[number])=>{heap.push(item);let i=heap.length-1;while(i){const p=(i-1)>>1;if(!less(heap[i],heap[p]))break;[heap[i],heap[p]]=[heap[p],heap[i]];i=p;}};
 const pop=()=>{const first=heap[0],last=heap.pop()!;if(heap.length){heap[0]=last;let i=0;for(;;){let next=i;for(const child of [i*2+1,i*2+2])if(child<heap.length&&less(heap[child],heap[next]))next=child;if(next===i)break;[heap[i],heap[next]]=[heap[next],heap[i]];i=next;}}return first;};
 let lanes=0;
 for(const clip of [...input].filter(clip=>clip.end>clip.start).sort((a,b)=>a.start-b.start||b.end-a.end||a.index-b.index)){
  const lane=heap.length&&heap[0].end<=clip.start?pop().lane:lanes++;
  clips.push({...clip,lane});push({end:clip.end,lane});
 }
 return {clips,lanes};
}

/** A clip's row and time range in the previously displayed layout. */
export type AudioLaneHint={lane:number;start:number;end:number};

/** Repacking from scratch after an edit lets a single deletion cascade through
 * every later row. Keep each displayed clip on its previous row instead. Clips
 * whose range is unchanged claim their rows first, so a moved clip that now
 * collides is the one relocated. New and relocated clips take the first free row. */
export function keepAudioLanes(input:readonly Omit<AudioTimelineClip,'lane'>[],hints:readonly (AudioLaneHint|undefined)[]){
 if(!input.some(clip=>hints[clip.index]))return packAudioClips(input);
 const occupied=new Map<number,AudioTimelineClip[]>(),clips:AudioTimelineClip[]=[];
 const position=(items:readonly AudioTimelineClip[],start:number)=>{
  let left=0,right=items.length;while(left<right){const middle=(left+right)>>>1;if(items[middle].start<start)left=middle+1;else right=middle;}return left;
 };
 const fits=(lane:number,clip:Omit<AudioTimelineClip,'lane'>)=>{
  const items=occupied.get(lane);if(!items)return true;const index=position(items,clip.start);
  return (!index||items[index-1].end<=clip.start)&&(index===items.length||clip.end<=items[index].start);
 };
 const rank=(clip:Omit<AudioTimelineClip,'lane'>)=>{const hint=hints[clip.index];return !hint?2:hint.start===clip.start&&hint.end===clip.end?0:1;};
 for(const clip of input.filter(clip=>clip.end>clip.start).sort((a,b)=>rank(a)-rank(b)||a.start-b.start||a.index-b.index)){
  let lane=hints[clip.index]?.lane;if(lane===undefined||!fits(lane,clip)){lane=0;while(!fits(lane,clip))lane++;}
  const placed={...clip,lane},items=occupied.get(lane)??[];items.splice(position(items,clip.start),0,placed);occupied.set(lane,items);clips.push(placed);
 }
 return {clips,lanes:Math.max(0,...clips.map(clip=>clip.lane+1))};
}
