import type {AudioLayout,AudioLayoutClip} from '@motionharness/project-format';
import {arrangeAudioClips,type AudioRowHint} from './audio-timeline-layout.js';

/** One sound as the store identifies it. Pro uses its owner and instance ID;
 * Standard uses a content hash, plus a source hash for recognising edits. */
export interface AudioLayoutEntry {key:string;source?:string}
/** A displayed occurrence of an entry. Occurrences of one entry share its row. */
export interface AudioLayoutClipInput {index:number;label:string;start:number;end:number;key:string;source?:string;group?:string}
export type ArrangedAudioClip<T extends AudioLayoutClipInput>=T&{lane:number};
export interface AudioLayoutSnapshot<T extends AudioLayoutClipInput> {
 clips:ArrangedAudioClip<T>[];lanes:number;groups:ReadonlyMap<string,number>;busy:boolean;error:string;
}
interface Row {row:number;source?:string;ranges?:string}

const retainedLimit=2000;

/** Studio-owned display rows for both project types. Authors and Agents never
 * write them: rows live in host editor metadata, keyed per clip, so an outside
 * edit to one sound leaves every other row in place.
 *
 * Each sync matches remembered rows to the current sounds in order:
 * 1. the same key (unchanged content, or the same Pro instance);
 * 2. with `pairBySource`, a key that disappeared in this change and used the
 *    same original, taken in list order (a Standard reference was edited);
 * 3. anything else is new and placed by {@link arrangeAudioClips}.
 * Rows of removed sounds are kept for this page, so undo restores them. */
export function createAudioLayoutStore<T extends AudioLayoutClipInput>(options:{persist?:(layout:AudioLayout)=>Promise<unknown>;pairBySource?:boolean}={}){
 const {persist,pairBySource=false}=options;
 let identity:string|undefined,entries:readonly AudioLayoutEntry[]=[],clips:readonly T[]=[];
 let live=new Map<string,Row>();const retained=new Map<string,Row>();
 let touched=false,gesture=false,adopted='',pending:{identity:string;rows:Map<string,number>}|undefined;
 let snapshot:AudioLayoutSnapshot<T>={clips:[],lanes:0,groups:new Map(),busy:false,error:''};
 const listeners=new Set<()=>void>();
 let dirty:AudioLayout|undefined,writing:Promise<void>|undefined,disposed=false,lastQueued='',failed=false;
 const publish=(next:AudioLayoutSnapshot<T>)=>{snapshot=next;for(const listener of listeners)listener();};
 const metadata=():AudioLayout|undefined=>entries.length?{version:2,clips:entries.flatMap(entry=>{
  const row=live.get(entry.key);if(!row)return [];
  const clip:AudioLayoutClip={key:entry.key,row:row.row};if(pairBySource&&entry.source!==undefined)clip.source=entry.source;return [clip];
 })}:undefined;
 const write=()=>{
  if(!persist||writing||!dirty||disposed||failed)return;
  const captured=dirty;dirty=undefined;
  writing=Promise.resolve().then(()=>persist(captured)).then(()=>{
   if(!disposed&&snapshot.error)publish({...snapshot,error:''});
  },()=>{
   if(disposed||!entries.length)return;
   // A newer queued preference still gets its own attempt. Stop only
   // when the failed value is the latest, rather than retrying it forever.
   failed=!dirty;
   dirty??=captured;publish({...snapshot,error:'显示行保存失败，请重试导出工程。'});
  }).finally(()=>{writing=undefined;write();});
 };
 const queue=()=>{
  // Empty audio has no display preference to save. An obsolete in-flight
  // write may finish; the next reader matches rows per clip and ignores it.
  if(!entries.length){dirty=undefined;failed=false;lastQueued='';if(snapshot.error)publish({...snapshot,error:''});return;}
  const next=metadata();if(!next||pending)return;
  const text=JSON.stringify(next);if(text===lastQueued)return;
  lastQueued=text;dirty=next;failed=false;write();
 };
 const ready=()=>{
  if(disposed)throw new Error('工程页面已关闭。');
  if(gesture||pending)throw new Error('请先完成音频拖动或保存，再导出工程。');
 };
 const retire=(key:string,row:Row)=>{retained.delete(key);retained.set(key,{row:row.row,source:row.source});if(retained.size>retainedLimit)retained.delete(retained.keys().next().value!);};
 /** Match `base` rows to the current entries and arrange the visible clips. */
 const apply=(base:ReadonlyMap<string,Row>=live)=>{
  const present=new Set(entries.map(entry=>entry.key)),hints=new Map<string,Row&{changed:boolean}>();
  for(const entry of entries){const row=base.get(entry.key)??retained.get(entry.key);if(row)hints.set(entry.key,{...row,changed:false});}
  if(pairBySource){
   const vacated=new Map<string,Row[]>();
   for(const [key,row] of base)if(!present.has(key)&&row.source!==undefined){const same=vacated.get(row.source);if(same)same.push(row);else vacated.set(row.source,[row]);}
   for(const entry of entries){
    if(hints.has(entry.key)||entry.source===undefined)continue;
    const row=vacated.get(entry.source)?.shift();if(row)hints.set(entry.key,{row:row.row,source:entry.source,changed:true});
   }
  }
  const ranges=new Map<string,string>();
  for(const clip of clips)ranges.set(clip.key,`${ranges.get(clip.key)??''}${clip.start}:${clip.end};`);
  const hint=(clip:T):AudioRowHint|undefined=>{const row=hints.get(clip.key);return row&&{row:row.row,changed:row.changed||row.ranges!==undefined&&row.ranges!==ranges.get(clip.key)};};
  const arranged=arrangeAudioClips(clips,hint),lanes=new Map<string,number>();
  for(const clip of arranged.clips)if(!lanes.has(clip.key))lanes.set(clip.key,clip.lane);
  const next=new Map<string,Row>();
  for(const entry of entries){
   const lane=lanes.get(entry.key),previous=hints.get(entry.key);
   // A sound without a resolved range yet keeps its remembered row.
   if(lane!==undefined)next.set(entry.key,{row:lane,source:entry.source,ranges:ranges.get(entry.key)});
   else if(previous)next.set(entry.key,{row:previous.row,source:entry.source,ranges:previous.ranges});
  }
  for(const map of [live,base])for(const [key,row] of map)if(!present.has(key))retire(key,row);
  live=next;
  const view={clips:arranged.clips,lanes:arranged.lanes,groups:arranged.groups};
  if(JSON.stringify(view.clips)!==JSON.stringify(snapshot.clips)||view.lanes!==snapshot.lanes||snapshot.busy!==Boolean(pending))
   publish({...view,busy:Boolean(pending),error:snapshot.error});
 };
 const rowsFrom=(layout:AudioLayout)=>new Map(layout.clips.map(clip=>[clip.key,{row:clip.row,source:clip.source}] as const));
 return {
  read:()=>snapshot,
  metadata,
  hasActiveGesture:()=>gesture,
  beginGesture(){touched=true;gesture=true;},
  endGesture(){gesture=false;},
  subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
  /** `identity` names the whole audio state (Standard stages rows against it).
   * `saved` is the host's layout; it is adopted until this page arranges rows. */
  sync(nextIdentity:string,nextEntries:readonly AudioLayoutEntry[],nextClips:readonly T[],saved:AudioLayout|undefined,complete:boolean){
   let base:ReadonlyMap<string,Row>=live;
   if(nextIdentity!==identity){
    const staged=pending?.identity===nextIdentity?pending.rows:undefined;
    pending=undefined;identity=nextIdentity;
    if(staged){touched=true;const merged=new Map(live);for(const [key,row] of staged)merged.set(key,{...merged.get(key),row});base=merged;}
   }
   const savedText=saved?JSON.stringify(saved):'';
   if(!touched&&saved&&savedText!==adopted){adopted=savedText;base=rowsFrom(saved);}
   entries=nextEntries;clips=nextClips;
   apply(base);
   // A matching host value is already saved. Do not enqueue it again on
   // initial sync. An older local writer/dirty value must finish first:
   // it could otherwise overwrite this saved value after we skip it.
   if(!touched&&!writing&&!dirty&&saved&&JSON.stringify(metadata())===savedText)lastQueued=savedText;
   if(complete||!entries.length)queue();
   // Emptying audio can leave clips=[] unchanged while durations load.
   // Still wake a GUI flush that no longer needs the pending sidecar IO.
   if(!entries.length)publish({...snapshot,error:''});
  },
  /** Rows chosen for audio that is still being saved under `nextIdentity`. */
  stage(nextIdentity:string,rows:ReadonlyMap<string,number>){
   touched=true;
   if(nextIdentity===identity){for(const [key,row] of rows)live.set(key,{...live.get(key),row});pending=undefined;apply();queue();return;}
   pending={identity:nextIdentity,rows:new Map(rows)};
   publish({...snapshot,busy:true});
  },
  settle(success:boolean){
   if(!success&&pending){pending=undefined;apply();}
  },
  /** Explicit rows from a finished gesture. Pass `now=false` when a time edit
   * from the same gesture is still saving; the next sync applies them. */
  setRows(rows:ReadonlyMap<string,number>,now=true){
   touched=true;
   for(const [key,row] of rows){const previous=live.get(key);live.set(key,{...previous,row,source:previous?.source??entries.find(entry=>entry.key===key)?.source});}
   if(now){apply();queue();}
  },
  /** Forget remembered rows and lay every sound out afresh. */
  compact(){touched=true;live=new Map();retained.clear();apply();queue();},
  /** GUI export waits for this page's existing writer, including changes
   * coalesced while it was saving. Audio edits never wait for this flush. */
  async flush(){
   ready();if(!persist||!entries.length)return;
   queue();
   // A new explicit export may retry the same preference after a failed IO.
   // Normal polling does not repeatedly retry an unchanged failed value.
   if(failed){failed=false;dirty=metadata();write();}
   while(writing||dirty){
    ready();write();
    const current=writing;
    if(current)await new Promise<void>(resolve=>{
     const changed=()=>{if(!entries.length)finish();};
     const finish=()=>{listeners.delete(changed);resolve();};
     listeners.add(changed);void current.then(finish,finish);
    });
    ready();if(!entries.length)return;
    if(failed)throw new Error(snapshot.error);
   }
  },
  dispose(){disposed=true;listeners.clear();dirty=undefined;},
 };
}
export type AudioLayoutStore<T extends AudioLayoutClipInput>=ReturnType<typeof createAudioLayoutStore<T>>;
