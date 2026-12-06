// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {AudioTrackPicker} from '../src/components/assets/AudioTrackPicker.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
const scrollIntoView=Element.prototype.scrollIntoView;
beforeEach(()=>{vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});Element.prototype.scrollIntoView=vi.fn();});
afterEach(()=>{cleanup();Element.prototype.scrollIntoView=scrollIntoView;vi.restoreAllMocks();vi.unstubAllGlobals();});
const reference={$asset:'a'.repeat(64),kind:'audio' as const,name:'voice.wav'};
const track=(index:number,name:string)=>({index,name,id:index,codec:'aac',channels:2,sampleRate:48000,duration:4});
it('hides the selector for an ordinary single-track original',async()=>{
 const preview=vi.fn(async()=>({kind:'audio',mime:'audio/wav',bytes:100,streams:[track(0,'Voice')]}));
 render(<AudioTrackPicker reference={reference} stream={0} locked={false} preview={preview} change={async()=>{}}/>,{wrapper:StudioThemeProvider});
 await waitFor(()=>expect(preview).toHaveBeenCalled());
 expect(screen.queryByRole('combobox')).toBeNull();
});
it('selects a named track only when the original has alternatives',async()=>{
 const change=vi.fn(async()=>{}),preview=async()=>({kind:'audio',mime:'audio/mp4',bytes:100,streams:[track(0,'中文'),track(1,'English')]});
 render(<AudioTrackPicker reference={reference} stream={0} locked={false} preview={preview} change={change}/>,{wrapper:StudioThemeProvider});
 const picker=await screen.findByRole('combobox',{name:'音轨'});
 fireEvent.keyDown(picker,{key:'ArrowDown'});fireEvent.click(await screen.findByRole('option',{name:'English'}));
 await waitFor(()=>expect(change).toHaveBeenCalledWith(1));
});
