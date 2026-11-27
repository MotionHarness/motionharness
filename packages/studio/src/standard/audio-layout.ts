import type {AudioLayout,StandardAudioLayout} from '@motionharness/project-format';
import type {AudioArrangement,AudioTimelineClip} from '../studio/audio-timeline-layout.js';
import {createAudioLayoutStore,type AudioLayoutEntry} from '../studio/audio-layout-store.js';
import {standardAudioEntries,standardAudioKey} from './audio-keys.js';

export {standardAudioEntries,standardAudioKey};

type Clip=Omit<AudioTimelineClip,'lane'>;
type KeyedClip=Clip&{key:string;source?:string};
export type StandardAudioClip=KeyedClip&{lane:number};
/** A gesture preview: every clip with its row. */
export type StandardAudioPlacement=AudioArrangement<StandardAudioClip>;

/** The shared display-row store, addressed by declaration index. */
export function createStandardAudioLayout(persist?:(layout:AudioLayout)=>Promise<unknown>){
  const store=createAudioLayoutStore<KeyedClip>({persist,pairBySource:true});
  let entries:AudioLayoutEntry[]=[];
  const rows=(keys:readonly AudioLayoutEntry[],layout:{clips:readonly {index:number;lane:number}[]})=>
    new Map(layout.clips.flatMap(clip=>keys[clip.index]?[[keys[clip.index].key,clip.lane] as const]:[]));
  return {
    ...store,
    /** `legacy` is a version-1 row vector the host matched to this exact audio. */
    sync(audio:readonly unknown[],clips:readonly Clip[],saved:AudioLayout|undefined,complete:boolean,legacy?:StandardAudioLayout){
      entries=standardAudioEntries(audio);
      const current=saved??(legacy&&{version:2 as const,clips:entries.flatMap((entry,index)=>{const row=legacy.rows[index];return row===null||row===undefined?[]:[{key:entry.key,row,source:entry.source}];})});
      store.sync(standardAudioKey(audio),entries,clips.flatMap(clip=>entries[clip.index]?[{...clip,key:entries[clip.index].key,source:entries[clip.index].source}]:[]),current,complete);
    },
    /** Rows for `audio` while its save is in flight. */
    stage(audio:readonly unknown[],layout:{clips:readonly {index:number;lane:number}[]}){store.stage(standardAudioKey(audio),rows(standardAudioEntries(audio),layout));},
    setRows(layout:{clips:readonly {index:number;lane:number}[]}){store.setRows(rows(entries,layout));},
  };
}
export type StandardAudioLayoutStore=ReturnType<typeof createStandardAudioLayout>;
