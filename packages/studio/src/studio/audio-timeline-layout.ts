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
