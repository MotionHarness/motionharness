import type {AudioLayout,StandardAudioLayout} from '@motionharness/project-format';
import type {AudioArrangement,AudioTimelineClip} from '../studio/audio-timeline-layout.js';
import {createAudioLayoutStore,type AudioLayoutEntry} from '../studio/audio-layout-store.js';

export function standardAudioKey(audio:readonly unknown[]):string {
  return JSON.stringify(audio,(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value);
}
function hashAudio(text:string):string {
  let a=0xdeadbeef,b=0x41c6ce57;
  for(let index=0;index<text.length;index++){const code=text.charCodeAt(index);a=Math.imul(a^code,2654435761);b=Math.imul(b^code,1597334677);}
  a=Math.imul(a^(a>>>16),2246822507)^Math.imul(b^(b>>>13),3266489909);
  b=Math.imul(b^(b>>>16),2246822507)^Math.imul(a^(a>>>13),3266489909);
  return (4294967296*(2097151&b)+(a>>>0)).toString(16).padStart(14,'0');
}
export function standardAudioEntries(audio:readonly unknown[]):{key:string;source:string}[]{
  const seen=new Map<string,number>();
  return audio.map(track=>{
    const content=hashAudio(standardAudioKey([track])),count=seen.get(content)??0;seen.set(content,count+1);
    const {src,stream}=(track??{}) as {src?:unknown;stream?:unknown};
    return {key:`${content}#${count}`,source:hashAudio(JSON.stringify([src,stream??0]))};
  });
}

type Clip=Omit<AudioTimelineClip,'lane'>;
type KeyedClip=Clip&{key:string;source?:string};
export type StandardAudioClip=KeyedClip&{lane:number};
export type StandardAudioPlacement=AudioArrangement<StandardAudioClip>;

export function createStandardAudioLayout(persist?:(layout:AudioLayout)=>Promise<unknown>){
  const store=createAudioLayoutStore<KeyedClip>({persist,pairBySource:true});
  let entries:AudioLayoutEntry[]=[];
  const rows=(keys:readonly AudioLayoutEntry[],layout:{clips:readonly {index:number;lane:number}[]})=>
    new Map(layout.clips.flatMap(clip=>keys[clip.index]?[[keys[clip.index].key,clip.lane] as const]:[]));
  return {
    ...store,
    sync(audio:readonly unknown[],clips:readonly Clip[],saved:AudioLayout|undefined,complete:boolean,legacy?:StandardAudioLayout){
      entries=standardAudioEntries(audio);
      const current=saved??(legacy&&{version:2 as const,clips:entries.flatMap((entry,index)=>{const row=legacy.rows[index];return row===null||row===undefined?[]:[{key:entry.key,row,source:entry.source}];})});
      store.sync(standardAudioKey(audio),entries,clips.flatMap(clip=>entries[clip.index]?[{...clip,key:entries[clip.index].key,source:entries[clip.index].source}]:[]),current,complete);
    },
    stage(audio:readonly unknown[],layout:{clips:readonly {index:number;lane:number}[]}){store.stage(standardAudioKey(audio),rows(standardAudioEntries(audio),layout));},
    setRows(layout:{clips:readonly {index:number;lane:number}[]}){store.setRows(rows(entries,layout));},
  };
}
export type StandardAudioLayoutStore=ReturnType<typeof createStandardAudioLayout>;
