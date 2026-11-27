import type {AudioLayout} from '@motionharness/project-format';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionSchema} from '@motionharness/sdk';
import {createAudioLayoutStore,type AudioLayoutClipInput,type AudioLayoutEntry} from './audio-layout-store.js';

/** A displayed occurrence of a Pro sound. Rows are numbered per owning group. */
export type ProAudioClip=AudioLayoutClipInput&{id:string;occurrence:number;group:string};

/** Instance IDs are stable across edits, undo and packaging, so the owner and
 * instance identify a sound's row. Moving it to another group starts afresh. */
export const proAudioKey=(owner:string,id:string)=>`${owner}/${id}`;

/** The original a sound plays, so a copy can settle beside its source. */
export function proAudioSource(document:CompositionDocument,schema:CompositionSchema,id:string):string|undefined {
 const instance=document.instances[id],binding=instance&&schema.components[instance.componentId]?.audio;
 if(!binding)return;
 const asset=(instance.values[binding.asset] as {$asset?:unknown}|undefined)?.$asset;
 return typeof asset==='string'?JSON.stringify([asset,binding.stream?instance.values[binding.stream]??0:0]):undefined;
}

/** Workspace-owned, so folding or remounting the timeline keeps its rows. */
export function createProAudioLayout(persist?:(layout:AudioLayout)=>Promise<unknown>){
 const store=createAudioLayoutStore<ProAudioClip>({persist});
 return {
  ...store,
  sync(entries:readonly AudioLayoutEntry[],clips:readonly ProAudioClip[],saved:AudioLayout|undefined,complete:boolean){store.sync('pro',entries,clips,saved,complete);},
 };
}
export type ProAudioLayoutStore=ReturnType<typeof createProAudioLayout>;
