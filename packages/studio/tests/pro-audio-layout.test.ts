import {expect,it,vi} from 'vitest';
import type {AudioLayout} from '@motionharness/project-format';
import {createProAudioLayout,proAudioKey,type ProAudioClip} from '../src/studio/pro-audio-layout.js';

// Music, voice and effects as an agent places them in one group.
const owner='root';
const placed:[string,number,number,string?][]=[
 ['musicA',0,10,'music-a'],['voice1',1,4,'voice'],['hit',2,2.5,'hit'],
 ['musicB',10,20,'music-b'],['voice2',11,14,'voice'],['whoosh',12,12.5,'whoosh'],
 ['musicC',20,30,'music-c'],['voice3',21,24,'voice'],
];
const clipsOf=(list:readonly [string,number,number,string?][],group=owner):ProAudioClip[]=>list.map(([id,start,end,source],index)=>({index,id,occurrence:0,label:id,start,end,key:proAudioKey(group,id),source,group}));
const keys=(clips:readonly ProAudioClip[])=>[...new Map(clips.map(clip=>[clip.key,{key:clip.key}])).values()];
const lanes=(store:ReturnType<typeof createProAudioLayout>)=>Object.fromEntries(store.read().clips.map(clip=>[clip.id,clip.lane]));
const sync=(store:ReturnType<typeof createProAudioLayout>,clips:ProAudioClip[])=>store.sync(keys(clips),clips,undefined,true);

it('keeps every remaining clip on its row when one sound is deleted, and restores it on undo',()=>{
 const store=createProAudioLayout();sync(store,clipsOf(placed));const before=lanes(store);
 expect(before.musicA).toBe(0);
 sync(store,clipsOf(placed.filter(([id])=>id!=='musicA')));
 const {musicA:_removed,...expected}=before;
 expect(lanes(store)).toEqual(expected);
 // Undo brings the same instance back to its row.
 sync(store,clipsOf(placed));
 expect(lanes(store)).toEqual(before);
});

it('moves only the edited clip when its new range collides, to the nearest free row',()=>{
 const store=createProAudioLayout();sync(store,clipsOf(placed));const before=lanes(store);
 const moved=placed.map(item=>item[0]==='hit'?['hit',3,3.5,'hit'] as typeof item:item);
 // The voice on the hit's former neighbour row keeps its row; the hit moves.
 store.setRows(new Map([[proAudioKey(owner,'hit'),before.voice1]]));sync(store,clipsOf(moved));
 const after=lanes(store);
 expect(after.voice1).toBe(before.voice1);expect(after.hit).not.toBe(before.voice1);
 expect(Math.abs(after.hit-before.voice1)).toBe(1);
 for(const id of ['musicA','musicB','voice2','whoosh','musicC','voice3'])expect(after[id]).toBe(before[id]);
});

it('numbers rows per group and starts afresh when a sound moves to another group',()=>{
 const store=createProAudioLayout(),other=clipsOf([['sfx',0,1,'sfx']],'scene');
 sync(store,[...clipsOf(placed),...other.map((clip,index)=>({...clip,index:placed.length+index}))]);
 expect(store.read().groups.get('scene')).toBe(1);expect(lanes(store).sfx).toBe(0);
 const moved=clipsOf(placed).map(clip=>clip.id==='voice3'?{...clip,key:proAudioKey('scene','voice3'),group:'scene'}:clip);
 sync(store,[...moved,...other.map((clip,index)=>({...clip,index:placed.length+index}))]);
 expect(lanes(store).voice3).toBe(0);expect(store.read().groups.get('scene')).toBe(1);
});

it('places a copy below its source and keeps occurrences of one sound together',()=>{
 const store=createProAudioLayout();sync(store,clipsOf(placed));const before=lanes(store);
 sync(store,clipsOf([...placed,['hitCopy',2,2.5,'hit']]));
 expect(lanes(store).hitCopy).toBeGreaterThan(before.hit);
 for(const id of Object.keys(before))expect(lanes(store)[id]).toBe(before[id]);
});

it('saves rows by instance, reads them back after reopening and ignores sounds that are gone',async()=>{
 const persist=vi.fn(async(_layout:AudioLayout)=>{}),store=createProAudioLayout(persist);sync(store,clipsOf(placed));
 store.setRows(new Map([[proAudioKey(owner,'whoosh'),5]]));
 await store.flush();const layout=persist.mock.calls.at(-1)![0];
 expect(layout.clips.find(clip=>clip.key===proAudioKey(owner,'whoosh'))?.row).toBe(5);
 expect(layout.clips.every(clip=>clip.source===undefined)).toBe(true);
 const reopened=createProAudioLayout(),without=clipsOf(placed.filter(([id])=>id!=='musicB'));
 reopened.sync(keys(without),without,layout,true);
 expect(lanes(reopened)).toEqual(Object.fromEntries(Object.entries(lanes(store)).filter(([id])=>id!=='musicB')));
});

it('keeps a remembered row for a sound whose range has not loaded yet',()=>{
 const store=createProAudioLayout();sync(store,clipsOf(placed));const before=lanes(store);
 const all=clipsOf(placed),loading=all.filter(clip=>clip.id!=='voice2');
 store.sync(keys(all),loading,undefined,false);
 store.sync(keys(all),all,undefined,true);
 expect(lanes(store)).toEqual(before);
});
