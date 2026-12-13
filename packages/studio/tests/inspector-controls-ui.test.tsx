import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, act, renderHook } from "@testing-library/react";
import { AudioTrackPicker } from "../src/components/assets/AudioTrackPicker.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { EffectCatalog } from "../src/components/effects/EffectCatalog.js";
import { MediaCreationMenu } from "../src/components/components/MediaCreationMenu.js";
import { setLocale } from "@motionharness/core/i18n";
import { ReadonlyNotice } from "../src/components/parameters/ReadonlyNotice.js";
import { defineComponent, defineComposition, discoverComposition, field, type InstanceReference } from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import { SequenceEditor } from "../src/components/parameters/SequenceEditor.js";
import { useAsyncAction } from "../src/studio/useAsyncAction.js";
import userEvent from "@testing-library/user-event";

describe("audio-track-picker", () => {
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
});

describe("effect-catalog", () => {
it("uses a threshold, captures the start version and suppresses a post-drag click",()=>{
 const add=vi.fn(),drop=vi.fn(),props={label:"效果",locked:false,version:{expectedRevision:1,expectedBuildId:"build"},add,dropEffect:drop};
 const view=render(<><EffectCatalog {...props}/><div data-effect-drop-instance="target">Target</div></>);
 const button=screen.getByRole("button",{name:"模糊"}),target=screen.getByText("Target");
 Object.assign(button,{setPointerCapture:vi.fn(),hasPointerCapture:()=>true,releasePointerCapture:vi.fn()});
 Object.defineProperty(document,"elementFromPoint",{configurable:true,value:()=>target});
 const pointer=(type:string,x:number)=>{const event=new MouseEvent(type,{bubbles:true,button:0,clientX:x,clientY:10});Object.defineProperty(event,"pointerId",{value:1});fireEvent(button,event);};
 pointer("pointerdown",10);pointer("pointermove",12);expect(screen.queryByRole("status")).toBeNull();
 view.rerender(<><EffectCatalog {...props} version={{expectedRevision:2,expectedBuildId:"build"}}/><div data-effect-drop-instance="target">Target</div></>);
 pointer("pointermove",40);pointer("pointerup",80);fireEvent.click(button);
 expect(drop).toHaveBeenCalledOnce();expect(JSON.parse(drop.mock.calls[0][1])).toEqual({type:"blur",expectedRevision:1,expectedBuildId:"build"});expect(add).not.toHaveBeenCalled();
 pointer("pointerdown",10);pointer("pointermove",40);fireEvent.keyDown(document,{key:"Escape"});pointer("pointerup",80);fireEvent.click(button);expect(drop).toHaveBeenCalledOnce();expect(add).not.toHaveBeenCalled();
 Reflect.deleteProperty(document,"elementFromPoint");
});
it('uses double click for pointer activation and single native keyboard activation',()=>{
 const add=vi.fn();render(<EffectCatalog label="效果" locked={false} version={{expectedRevision:1,expectedBuildId:'a'}} add={add}/>);
 const button=screen.getByRole('button',{name:'模糊'});
 fireEvent.click(button,{detail:1});expect(add).not.toHaveBeenCalled();
 fireEvent.doubleClick(button);expect(add).toHaveBeenCalledExactlyOnceWith('blur');
 fireEvent.click(button,{detail:0});expect(add).toHaveBeenCalledTimes(2);
});
});

describe("media-creation-menu", () => {
it('offers only matching originals and forwards the selected reference without rewriting it',async()=>{
 const image={$asset:'a'.repeat(64),kind:'image' as const,name:'photo.svg'},video={$asset:'b'.repeat(64),kind:'video' as const,name:'clip.mp4'};
 const read=vi.fn(async()=>[image,video].map(reference=>({reference,label:reference.name,tags:[],mime:'',bytes:1,references:[],editableReferences:0,sourceReferences:0,pinned:false}))),create=vi.fn(async()=>{});
 render(<MediaCreationMenu label="Photos" kind="image" disabled={false} read={read} create={create}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'选择素材创建Photos'}));await waitFor(()=>expect(screen.getByRole('button',{name:'photo.svg'})).toBeTruthy());
 expect(screen.queryByRole('button',{name:'clip.mp4'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'photo.svg'}));await waitFor(()=>expect(create).toHaveBeenCalledExactlyOnceWith(image));
});
it('reopens while a read is pending and ignores its late result',async()=>{
 type Items=Awaited<ReturnType<Parameters<typeof MediaCreationMenu>[0]['read']>>;
 const finish:Array<(items:Items)=>void>=[];
 const read=vi.fn(()=>new Promise<Items>(resolve=>finish.push(resolve)));
 render(<MediaCreationMenu label="Photos" kind="image" disabled={false} read={read} create={async()=>{}}/>,{wrapper:StudioThemeProvider});
 const trigger=screen.getByRole('button',{name:'选择素材创建Photos'});
 fireEvent.click(trigger);fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(trigger.hasAttribute('disabled')).toBe(false);
 fireEvent.click(trigger);await waitFor(()=>expect(read).toHaveBeenCalledTimes(2));
 const item=(name:string):Items=>[{reference:{$asset:'a'.repeat(64),kind:'image',name},label:name,tags:[],mime:'image/png',bytes:1,references:[],editableReferences:0,sourceReferences:0,pinned:true}];
 await act(async()=>finish[1](item('Current')));expect(screen.getByRole('button',{name:'Current'})).toBeTruthy();
 await act(async()=>finish[0](item('Stale')));expect(screen.queryByRole('button',{name:'Stale'})).toBeNull();expect(screen.getByRole('button',{name:'Current'})).toBeTruthy();
});
});

describe("readonly-notice", () => {
it('copies the displayed localized platform prompt and preserves authored parameter names',async()=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});setLocale('en');
 render(<ReadonlyNotice reason="品牌标题由代码计算，不能直接修改。" prompt="让品牌标题可以手动调整。"/>);
 expect(screen.getByText('品牌标题 is computed by code and cannot be edited directly.')).toBeTruthy();
 expect(screen.getByText('Suggested prompt: Make 品牌标题 manually editable.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Copy suggestion'}));await waitFor(()=>expect(writeText).toHaveBeenCalledWith('Make 品牌标题 manually editable.'));
 act(()=>setLocale('zh-CN'));expect(screen.getByText('建议 prompt：让品牌标题可以手动调整。')).toBeTruthy();
});
});

describe("sequence-editor", () => {
it("requires explicit parameter choices, counts missing tracks and sends a versioned incremental request",async()=>{
 const Row=defineComponent({id:"row",parameters:{reveal:field.number({label:"入场",default:1,animatable:true})},component:()=>null});
 const Root=defineComponent({id:"root",parameters:{progress:field.number({label:"整体",default:0}),rows:field.componentList({label:"项目",component:Row,initialItems:[{},{}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:"seq",component:Root,width:100,height:100,fps:30,duration:2})),document=createCompositionDocument(schema),id=document.rootInstanceId;
 const refs=document.instances[id].values.rows as InstanceReference[];
 document.instances[refs[0].$instance].tracks.reveal={keyframes:[{id:"keep",time:0,value:0,easing:"linear"}]};
 const commit=vi.fn(async()=>{}),user=userEvent.setup();
 render(<SequenceEditor document={document} schema={schema} instanceId={id} parameter="rows" locked={false} commit={commit}/>,{wrapper:StudioThemeProvider});
 await user.click(screen.getByText("补齐序列动画"));
 expect(screen.getByRole("button",{name:"仅生成缺失动画"}).hasAttribute("disabled")).toBe(true);
 screen.getByRole("combobox",{name:"整体进度参数"}).focus();await user.keyboard("[ArrowDown][Enter]");
 screen.getByRole("combobox",{name:"逐项进度参数"}).focus();await user.keyboard("[ArrowDown][Enter]");
 await waitFor(()=>expect(screen.getByText("1 / 2 项待生成")).toBeTruthy());
 await user.click(screen.getByRole("button",{name:"仅生成缺失动画"}));
 expect(commit).toHaveBeenCalledWith({instanceId:id,parameter:"rows",progress:"progress",itemProgress:"reveal",start:0,end:2,sampleRate:30,timing:{duration:2,stagger:0.1,spacing:"fixed",easing:"linear"},expectedRevision:0});
 expect(document.instances[refs[0].$instance].tracks.reveal.keyframes[0].id).toBe("keep");
});
});

describe("async-action", () => {
it('propagates editor failures, handles button failures and clears errors on retry',async()=>{
 const {result}=renderHook(useAsyncAction);
 const fail=async()=>{throw new Error('Commit rejected');};
 await act(async()=>{await expect(result.current.execute(fail)).rejects.toThrow('Commit rejected');});
 expect(result.current.busy).toBe(false);
 expect(result.current.error).toContain('Commit rejected');
 await act(async()=>{await expect(result.current.run(fail)).resolves.toBeUndefined();});
 let finish!:()=>void;
 const pending=new Promise<void>(resolve=>{finish=resolve;});
 let action!:Promise<void>;
 act(()=>{action=result.current.execute(()=>pending);});
 expect(result.current.busy).toBe(true);
 expect(result.current.error).toBe('');
 await act(async()=>{finish();await action;});
 expect(result.current.busy).toBe(false);
});
});
