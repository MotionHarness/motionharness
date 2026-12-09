// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {prepareMarkerAttachment} from '../src/studio/marker-attachments.js';

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

it.each([['file.weird',[0,255,1]],['empty',[]]] as const)('accepts %s without decoding or inspecting its contents',async(name,contents)=>{
 const file=new File([Uint8Array.from(contents)],name);
 const draft=await prepareMarkerAttachment(file);
 expect(draft).toEqual({file,kind:'file'});
 expect(draft.file).toBe(file);
});

it('keeps an image attachment when its optional preview cannot decode',async()=>{
 const revoke=vi.fn();vi.stubGlobal('URL',class extends URL{static createObjectURL=()=> 'blob:broken-image';static revokeObjectURL=revoke;});
 vi.stubGlobal('Image',class{src='';decode=async()=>{throw Error('Unsupported image decoder');};});
 const bytes=new Uint8Array(24);bytes.set([137,80,78,71,13,10,26,10]);
 const file=new File([bytes],'broken.png',{type:'image/png'});
 const draft=await prepareMarkerAttachment(file);
 expect(draft).toEqual({file,kind:'image',previewUnavailable:true});
 expect(revoke).toHaveBeenCalledWith('blob:broken-image');
});

it('inspects only the prefix and hands off the original large file',async()=>{
 const file=new File([new Uint8Array(12*1024*1024)],'large.bin');
 const read=vi.spyOn(FileReader.prototype,'readAsArrayBuffer');
 const draft=await prepareMarkerAttachment(file);
 expect(draft.file).toBe(file);
 expect(read).toHaveBeenCalledOnce();
 expect(read.mock.calls[0][0].size).toBe(65536);
});
