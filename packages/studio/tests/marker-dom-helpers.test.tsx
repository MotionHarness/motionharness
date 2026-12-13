import { describe, expect, it, vi, afterEach } from "vitest";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { UiProvider } from "@motionharness/ui/provider";
import { StudioI18nProvider } from "../src/lib/i18n.js";
import { CopyMarkerPrompt } from "../src/components/timeline/CopyMarkerPrompt.js";
import { markerEditorAnchor } from "../src/components/timeline/TimeMarkerEditor.js";
import { prepareMarkerAttachment } from "../src/studio/marker-attachments.js";
import { useRef } from "react";
import { StudioScopeProvider } from "../src/studio/scope.js";
import { useStudioShortcuts } from "../src/studio/useStudioShortcuts.js";

describe("copy-marker-prompt", () => {
it.each([
 {locale:'zh-CN' as const,label:'复制读取提示词',prompt:'请读取工程中的 AI 标记，按评论逐项修改。',copied:'已复制'},
 {locale:'en' as const,label:'Copy marker prompt',prompt:'Read the AI markers in this project and address each comment.',copied:'Copied'},
])('copies the marker instruction in $locale without Hook configuration',async({locale,label,prompt,copied})=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});
 const ui=render(<UiProvider><StudioI18nProvider locale={locale}><CopyMarkerPrompt/></StudioI18nProvider></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:label}));
 await waitFor(()=>expect(writeText).toHaveBeenCalledWith(prompt));
 expect(await ui.findByRole('button',{name:copied})).toBeTruthy();
 expect(ui.getByRole('status').textContent).toBe(copied);
});
it('offers manual copying when clipboard access fails',async()=>{
 vi.stubGlobal('navigator',{clipboard:{writeText:vi.fn(async()=>{throw new Error('Denied');})}});
 const ui=render(<UiProvider><CopyMarkerPrompt/></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'复制读取提示词'}));
 await waitFor(()=>expect(ui.getByRole('status').textContent).toBe('复制失败，请选择上方文字复制'));
 expect(ui.getByText('请读取工程中的 AI 标记，按评论逐项修改。')).toBeTruthy();
});
});

describe("marker-editor-anchor", () => {
afterEach(()=>document.body.replaceChildren());
it('follows a visible toolbar button and retains its last position after overflow hides or removes it',()=>{
 const button=document.createElement('button');document.body.append(button);
 const saved=new DOMRect(100,500,32,32);
 let rect=saved;button.getBoundingClientRect=()=>rect;
 const anchor=markerEditorAnchor(saved,button).current;
 expect(anchor.getBoundingClientRect()).toBe(saved);
 const moved=new DOMRect(180,400,32,32);rect=moved;
 expect(anchor.getBoundingClientRect()).toBe(moved);
 rect=new DOMRect();
 expect(button.isConnected).toBe(true);
 expect(anchor.getBoundingClientRect()).toBe(moved);
 button.remove();
 expect(anchor.getBoundingClientRect()).toBe(moved);
});
it('uses the click position when the overflow button is already hidden before positioning starts',()=>{
 const button=document.createElement('button');document.body.append(button);
 button.getBoundingClientRect=()=>new DOMRect();
 const saved=new DOMRect(140,460,200,36);
 expect(markerEditorAnchor(saved,button).current.getBoundingClientRect()).toBe(saved);
});
});

describe("marker-file-preparation", () => {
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
});

describe("marker-shortcut", () => {
it('adds once on M and leaves typing, system shortcuts, repeats, overlays and locks alone',()=>{
 const add=vi.fn();function App({locked=false}:{locked?:boolean}){useStudioShortcuts({locked,addMarker:add,toggle:()=>{},step:()=>{}});return <div><button>Canvas</button><input aria-label="Text"/><textarea aria-label="Notes"/><div contentEditable suppressContentEditableWarning role="textbox">Editable</div></div>;}
 const ui=render(<App/>),button=ui.getByRole('button');fireEvent.keyDown(button,{key:'m',code:'KeyM'});expect(add).toHaveBeenCalledTimes(1);
 for(const event of [{key:'m',repeat:true},{key:'m',ctrlKey:true},{key:'m',metaKey:true},{key:'m',altKey:true},{key:'m',isComposing:true},{key:'M',shiftKey:true}])fireEvent.keyDown(button,event);
 for(const target of [ui.getByLabelText('Text'),ui.getByLabelText('Notes'),ui.getByRole('textbox',{name:''})])fireEvent.keyDown(target,{key:'m'});
 expect(add).toHaveBeenCalledTimes(1);const modal=document.createElement('div');modal.setAttribute('role','dialog');modal.dataset.state='open';document.body.append(modal);fireEvent.keyDown(button,{key:'m'});expect(add).toHaveBeenCalledTimes(1);modal.remove();
 ui.rerender(<App locked/>);fireEvent.keyDown(button,{key:'m'});expect(add).toHaveBeenCalledTimes(1);
});
it('scopes clipboard shortcuts to the timeline and leaves fields and other panels alone',()=>{
 const copy=vi.fn(),cut=vi.fn(),paste=vi.fn();function App(){useStudioShortcuts({locked:false,copy,cut,paste,toggle:()=>{},step:()=>{}});return <><div className="studio-timeline-panel"><button>Timeline</button><input/></div><button>Canvas</button></>;}
 const ui=render(<App/>);fireEvent.keyDown(ui.getByText('Timeline'),{key:'c',metaKey:true});fireEvent.keyDown(ui.getByText('Timeline'),{key:'x',ctrlKey:true});fireEvent.keyDown(ui.getByText('Timeline'),{key:'v',metaKey:true});
 expect(copy).toHaveBeenCalledTimes(1);expect(cut).toHaveBeenCalledTimes(1);expect(paste).toHaveBeenCalledTimes(1);
 fireEvent.keyDown(ui.getByRole('textbox'),{key:'v',metaKey:true});fireEvent.keyDown(ui.getByText('Canvas'),{key:'c',metaKey:true});expect(copy).toHaveBeenCalledTimes(1);expect(paste).toHaveBeenCalledTimes(1);
});
it('routes marker and clipboard shortcuts only to the owning embedded Studio',()=>{
 const first={addMarker:vi.fn(),copy:vi.fn(),cut:vi.fn(),paste:vi.fn()},second={addMarker:vi.fn(),copy:vi.fn(),cut:vi.fn(),paste:vi.fn()};
 function Keys({name,handlers}:{name:string;handlers:typeof first}){useStudioShortcuts({locked:false,...handlers,toggle:()=>{},step:()=>{}});return <div className="studio-timeline-panel"><button>{name}</button></div>;}
 function Embedded({name,handlers}:{name:string;handlers:typeof first}){const root=useRef<HTMLDivElement>(null);return <StudioScopeProvider root={root}><div ref={root}><Keys name={name} handlers={handlers}/></div></StudioScopeProvider>;}
 const ui=render(<><Embedded name="First" handlers={first}/><Embedded name="Second" handlers={second}/><button>Outside</button></>);
 for(const key of ['m','c','x','v'])fireEvent.keyDown(ui.getByText('First'),{key,metaKey:key!=='m'});
 for(const handler of Object.values(first))expect(handler).toHaveBeenCalledTimes(1);
 for(const handler of Object.values(second))expect(handler).not.toHaveBeenCalled();
 fireEvent.keyDown(ui.getByText('Second'),{key:'m'});expect(second.addMarker).toHaveBeenCalledTimes(1);
 fireEvent.keyDown(ui.getByText('Outside'),{key:'m'});expect(first.addMarker).toHaveBeenCalledTimes(1);expect(second.addMarker).toHaveBeenCalledTimes(1);
});
});
