import {packAudioClips,type AudioTimelineClip} from '../studio/audio-timeline-layout.js';
import type {StandardAudioLayout} from '@motionharness/project-format';
type Clip=Omit<AudioTimelineClip,'lane'>;

export function standardAudioKey(audio:readonly unknown[]):string {
  return JSON.stringify(audio,(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value);
}
const overlap=(a:Clip,b:Clip)=>a.start<b.end&&b.start<a.end;

/** Keep placed clips first, then fit new/changed ranges into their preferred
 * row. No audio parameter or input array is mutated. */
export function layoutStandardAudio(clips:readonly Clip[],hints:readonly (number|null)[]){
  if(!hints.some(row=>row!==null))return packAudioClips(clips);
  const placed:AudioTimelineClip[]=[];
  const occupied=new Map<number,AudioTimelineClip[]>();
  const position=(items:readonly AudioTimelineClip[],start:number)=>{
    let left=0,right=items.length;while(left<right){const middle=(left+right)>>>1;if(items[middle].start<start)left=middle+1;else right=middle;}return left;
  };
  for(const clip of [...clips].filter(clip=>clip.end>clip.start).sort((a,b)=>Number(hints[b.index]!=null)-Number(hints[a.index]!=null)||a.index-b.index)){
    const fits=(row:number)=>{const items=occupied.get(row);if(!items)return true;const index=position(items,clip.start);return (!index||items[index-1].end<=clip.start)&&(index===items.length||clip.end<=items[index].start);};
    let lane=hints[clip.index];if(lane==null||!fits(lane)){lane=0;while(!fits(lane))lane++;}
    const next={...clip,lane},items=occupied.get(lane)??[];items.splice(position(items,clip.start),0,next);occupied.set(lane,items);placed.push(next);
  }
  return {clips:placed,lanes:Math.max(0,...placed.map(clip=>clip.lane+1))};
}

/** A gesture fixes all other clips, so a collision can move only its target. */
export function placeStandardAudio(clips:readonly AudioTimelineClip[],index:number,range:{start:number;end:number},wanted:number){
  const target=clips.find(clip=>clip.index===index);if(!target)return {clips:[...clips],lanes:0};
  const next={...target,...range},others=clips.filter(clip=>clip.index!==index);
  const fits=(row:number)=>!others.some(clip=>clip.lane===row&&overlap(next,clip));
  let lane=wanted;if(!fits(lane)){lane=0;while(!fits(lane))lane++;}
  const result=clips.map(clip=>clip.index===index?{...next,lane}:clip);
  return {clips:result,lanes:Math.max(0,...result.map(clip=>clip.lane+1))};
}

export function createStandardAudioLayout(persist?:(layout:StandardAudioLayout)=>Promise<unknown>){
  let key='',fingerprint='',rows:(number|null)[]=[],clips:readonly Clip[]=[];
  let touched=false,gesture=false,pending:{key:string;rows:(number|null)[]}|undefined;
  let snapshot={clips:[] as AudioTimelineClip[],lanes:0,busy:false,error:''};
  const listeners=new Set<()=>void>();
  let dirty:StandardAudioLayout|undefined,writing:Promise<void>|undefined,disposed=false,lastQueued='',failed=false;
  const publish=(next:typeof snapshot)=>{snapshot=next;for(const listener of listeners)listener();};
  const metadata=():StandardAudioLayout|undefined=>fingerprint?{version:1,audioFingerprint:fingerprint,rows:[...rows]}:undefined;
  const write=()=>{
    if(!persist||writing||!dirty||disposed||failed)return;
    const captured=dirty;dirty=undefined;
    writing=Promise.resolve().then(()=>persist(captured)).then(()=>{
      if(!disposed&&snapshot.error)publish({...snapshot,error:''});
    },()=>{
      if(disposed||!rows.length)return;
      // A newer queued preference still gets its own attempt. Stop only
      // when the failed value is the latest, rather than retrying it forever.
      failed=!dirty;
      dirty??=captured;publish({...snapshot,error:'显示行保存失败，请重试导出工程。'});
    }).finally(()=>{writing=undefined;write();});
  };
  const queue=()=>{
    // Empty audio has no display preference to save. An obsolete in-flight
    // write may finish, but its fingerprint cannot match the empty work.
    if(!rows.length){dirty=undefined;failed=false;lastQueued='';if(snapshot.error)publish({...snapshot,error:''});return;}
    const next=metadata();if(!next||pending)return;
    const identity=JSON.stringify(next);if(identity===lastQueued)return;
    lastQueued=identity;dirty=next;failed=false;write();
  };
  const ready=()=>{
    if(disposed)throw new Error('工程页面已关闭。');
    if(gesture||pending)throw new Error('请先完成音频拖动或保存，再导出工程。');
  };
  const apply=()=>{
    const next=layoutStandardAudio(clips,rows);
    for(const clip of next.clips)rows[clip.index]=clip.lane;
    if(JSON.stringify(next)!==JSON.stringify({clips:snapshot.clips,lanes:snapshot.lanes})||snapshot.busy!==Boolean(pending))
      publish({...next,busy:Boolean(pending),error:snapshot.error});
  };
  return {
    read:()=>snapshot,
    metadata,
    hasActiveGesture:()=>gesture,
    beginGesture(){touched=true;gesture=true;},
    endGesture(){gesture=false;},
    subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
    sync(audio:readonly unknown[],nextFingerprint:string|undefined,nextClips:readonly Clip[],saved:StandardAudioLayout|undefined,complete:boolean){
      const nextKey=standardAudioKey(audio),changed=nextKey!==key;
      if(changed){
        const staged=pending?.key===nextKey?pending.rows:undefined;
        rows=staged?[...staged]:saved&&saved.audioFingerprint===nextFingerprint?[...saved.rows]:Array(audio.length).fill(null);
        pending=undefined;touched=Boolean(staged);key=nextKey;
      }else if(!touched&&saved&&saved.audioFingerprint===nextFingerprint&&saved.rows.length===audio.length){rows=[...saved.rows];}
      fingerprint=nextFingerprint??'';clips=nextClips;
      apply();
      // A matching host value is already saved. Do not enqueue it again on
      // initial sync. An older local writer/dirty value must finish first:
      // it could otherwise overwrite this saved value after we skip it.
      if(!touched&&!writing&&!dirty&&saved?.audioFingerprint===fingerprint)lastQueued=JSON.stringify(saved);
      if(complete||!rows.length)queue();
      // Emptying audio can leave clips=[] unchanged while durations load.
      // Still wake a GUI flush that no longer needs the pending sidecar IO.
      if(changed&&!rows.length)publish({...snapshot,error:''});
    },
    stage(audio:readonly unknown[],layout:{clips:readonly AudioTimelineClip[]}){
      touched=true;const nextRows=[...rows];for(const clip of layout.clips)nextRows[clip.index]=clip.lane;
      const target=standardAudioKey(audio);
      if(target===key){rows=nextRows;pending=undefined;apply();queue();return;}
      pending={key:target,rows:nextRows};
      publish({...snapshot,busy:true});
    },
    settle(success:boolean){
      if(!success&&pending){pending=undefined;apply();}
    },
    setRows(layout:{clips:readonly AudioTimelineClip[]}){
      touched=true;for(const clip of layout.clips)rows[clip.index]=clip.lane;
      apply();queue();
    },
    compact(){touched=true;rows=Array(rows.length).fill(null);apply();queue();},
    /** GUI export waits for this page's existing writer, including changes
     * coalesced while it was saving. Audio edits never wait for this flush. */
    async flush(){
      ready();if(!persist||!rows.length)return;
      queue();
      // A new explicit export may retry the same preference after a failed IO.
      // Normal polling does not repeatedly retry an unchanged failed value.
      if(failed){failed=false;dirty=metadata();write();}
      while(writing||dirty){
        ready();write();
        const current=writing;
        if(current)await new Promise<void>(resolve=>{
          const changed=()=>{if(!rows.length)finish();};
          const finish=()=>{listeners.delete(changed);resolve();};
          listeners.add(changed);void current.then(finish,finish);
        });
        ready();if(!rows.length)return;
        if(failed)throw new Error(snapshot.error);
      }
    },
    dispose(){disposed=true;listeners.clear();dirty=undefined;},
  };
}
export type StandardAudioLayoutStore=ReturnType<typeof createStandardAudioLayout>;
