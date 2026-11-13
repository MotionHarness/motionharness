// @vitest-environment jsdom
import {webcrypto} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {prepareMarkerAttachment} from '../src/studio/marker-attachments.js';

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

it.each([['file.weird',[0,255,1]],['empty',[]]] as const)('accepts %s without decoding or inspecting its contents',async(name,contents)=>{
 vi.stubGlobal('crypto',webcrypto);
 const draft=await prepareMarkerAttachment(new File([Uint8Array.from(contents)],name));
 expect(draft.reference).toMatchObject({kind:'file',name});expect(draft.bytes).toBe(contents.length);
 expect(draft.upload?.reference).toEqual(draft.reference);expect(draft.url).toBeUndefined();
 expect(atob(draft.upload!.base64).length).toBe(contents.length);
});

it('keeps an image attachment when its optional preview cannot decode',async()=>{
 vi.stubGlobal('crypto',webcrypto);
 const revoke=vi.fn();vi.stubGlobal('URL',class extends URL{static createObjectURL=()=> 'blob:broken-image';static revokeObjectURL=revoke;});
 vi.stubGlobal('Image',class{src='';decode=async()=>{throw Error('Unsupported image decoder');};});
 const bytes=new Uint8Array(24);bytes.set([137,80,78,71,13,10,26,10]);
 const draft=await prepareMarkerAttachment(new File([bytes],'broken.png',{type:'image/png'}));
 expect(draft.reference.kind).toBe('image');expect(draft.upload).toBeTruthy();expect(draft.previewUnavailable).toBe(true);expect(revoke).toHaveBeenCalledWith('blob:broken-image');
});
