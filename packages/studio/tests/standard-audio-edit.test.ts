import {expect,it} from 'vitest';
import {editStandardAudioTime} from '../src/standard/audio-edit.js';
it('moves only the chosen reference start and preserves source offset and length',()=>{
 const track={src:'hit.wav',start:2,offset:1,duration:3,volume:-6,fadeIn:.25};
 expect(editStandardAudioTime(track,8,30,'move',2)).toEqual({start:4});
 expect(track).toEqual({src:'hit.wav',start:2,offset:1,duration:3,volume:-6,fadeIn:.25});
});
it('trims the left side in source seconds and extends only into available source',()=>{
 const track={src:'hit.wav',start:2,offset:1,duration:3};
 expect(editStandardAudioTime(track,8,30,'start',.5)).toEqual({start:2.5,offset:1.5,duration:2.5});
 expect(editStandardAudioTime(track,8,30,'start',-4)).toEqual({start:1,offset:0,duration:4});
 expect(editStandardAudioTime(track,8,30,'end',10)).toEqual({duration:7});
 expect(editStandardAudioTime({...track,loop:true},8,30,'end',10)).toEqual({duration:13});
});
it('keeps a tail beyond the project boundary when trimming or making a round trip',()=>{
 const track={src:'hit.wav',start:8,offset:0,duration:6};
 expect(editStandardAudioTime(track,12,10,'start',0)).toEqual({});
 expect(editStandardAudioTime(track,12,10,'end',0)).toEqual({});
 expect(editStandardAudioTime(track,12,10,'start',.5)).toEqual({start:8.5,offset:.5,duration:5.5});
 expect(editStandardAudioTime(track,12,10,'end',-.5)).toEqual({duration:5.5});
 expect(editStandardAudioTime({src:'hit.wav',start:8,offset:2},12,10,'start',.5)).toEqual({start:8.5,offset:2.5,duration:9.5});
});
it('preserves configured silent tails and looping lengths independently of the viewport',()=>{
 const track={src:'hit.wav',start:8,offset:1,duration:6};
 expect(editStandardAudioTime(track,3,10,'start',.5)).toEqual({start:8.5,offset:1.5,duration:5.5});
 expect(editStandardAudioTime({...track,loop:true},3,10,'end',-.5)).toEqual({duration:5.5});
 expect(editStandardAudioTime({...track,loop:true},3,10,'end',0)).toEqual({});
 expect(editStandardAudioTime(track,3,10,'end',-.5)).toEqual({duration:1.5});
 expect(editStandardAudioTime(track,3,10,'end',.5)).toEqual({});
});
