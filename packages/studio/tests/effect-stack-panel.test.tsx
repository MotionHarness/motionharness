// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { defineComponent, defineComposition, discoverComposition, field } from "@motionharness/sdk";
import { createEffect, type EffectInstance } from "@motionharness/sdk/effects";
import { createCompositionDocument, evaluateInstanceValues } from "@motionharness/core/composition";
import { applyCompositionBatch, type CompositionOperation } from "@motionharness/core/composition-commands";
import { EffectStackPanel } from "../src/components/effects/EffectStackPanel.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
afterEach(()=>{cleanup();Reflect.deleteProperty(document,"elementFromPoint");});
it("pins drag order to the starting document and refuses a changed context",async()=>{
 const stack=[createEffect({type:"blur"},"a"),createEffect({type:"shadow"},"b")],edit=vi.fn(async()=>{});
 const props={label:"效果",assets:[],locked:false,stack,evaluated:stack,contextKey:"one",version:{expectedRevision:1,expectedBuildId:"build"},edit,preview:vi.fn()};
 const view=render(<EffectStackPanel {...props}/>,{wrapper:StudioThemeProvider});
 const handle=screen.getByRole("button",{name:"拖动模糊排序"});
 Object.assign(handle,{setPointerCapture:vi.fn(),hasPointerCapture:()=>true,releasePointerCapture:vi.fn()});
 Object.defineProperty(document,"elementFromPoint",{configurable:true,value:()=>screen.getByTestId("effect-card-b")});
 const pointer=(type:string,x:number)=>{const event=new MouseEvent(type,{bubbles:true,button:0,clientX:x,clientY:10});Object.defineProperty(event,"pointerId",{value:1});fireEvent(handle,event);};
 pointer("pointerdown",10);pointer("pointermove",30);pointer("pointerup",40);
 await waitFor(()=>expect(edit).toHaveBeenCalledWith({operation:"move",effectId:"a",index:1,expectedRevision:1,expectedBuildId:"build"}));
 await waitFor(()=>expect(screen.getByRole("button",{name:"拖动模糊排序"}).hasAttribute("disabled")).toBe(false));
 pointer("pointerdown",10);pointer("pointermove",30);
 view.rerender(<EffectStackPanel {...props} contextKey="two" version={{expectedRevision:2,expectedBuildId:"build"}}/>);
 pointer("pointerup",40);
 expect(screen.getByRole("alert").textContent).toContain("重新拖动");expect(edit).toHaveBeenCalledOnce();
});
it("distinguishes current-time built-in defaults from restoring source stack defaults",async()=>{
 const effect=createEffect({type:"blur",params:{radius:9}},"a");effect.tracks={radius:{keyframes:[{id:"k",time:0,value:9,easing:"linear"}]}};
 const reset=vi.fn(async()=>{}),edit=vi.fn(async()=>{}),preview=vi.fn();
 render(<EffectStackPanel label="效果" assets={[]} locked={false} stack={[effect]} evaluated={[effect]} contextKey="one" version={{expectedRevision:1,expectedBuildId:"build"}} edit={edit} reset={reset} preview={preview}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole("button",{name:"重置半径"}).title).toContain("保留其他关键帧");
 fireEvent.click(screen.getByRole("button",{name:"重置半径"}));
 await waitFor(()=>expect(edit).toHaveBeenCalledWith({operation:"set",effectId:"a",name:"radius",value:4}));
 await waitFor(()=>expect(screen.getByRole("button",{name:"恢复效果源码默认效果"}).hasAttribute("disabled")).toBe(false));
 fireEvent.click(screen.getByRole("button",{name:"恢复效果源码默认效果"}));
 await waitFor(()=>expect(reset).toHaveBeenCalledOnce());expect(edit).toHaveBeenCalledOnce();expect(preview).toHaveBeenCalledWith(undefined);
});
it("edits a real effect track at current time and duplicates with independent identities", async () => {
  const Root=defineComponent({id:"root",parameters:{fx:field.effects({label:"效果",initial:[{type:"blur"}]})},component:()=>null});
  const schema=discoverComposition(defineComposition({id:"fx",component:Root,width:100,height:100,fps:30,duration:3}));
  let saved=createCompositionDocument(schema);const id=saved.rootInstanceId;
  const effect=(saved.instances[id].values.fx as EffectInstance<'blur'>[])[0];
  effect.tracks={radius:{keyframes:[{id:"first",time:0,value:4,easing:"linear"}]}};
  const preview=vi.fn();
  function Harness(){const [document,setDocument]=useState(saved);return <EffectStackPanel label="效果" assets={[]} locked={false}
    version={{expectedRevision:document.revision,expectedBuildId:"test"}}
    stack={document.instances[id].values.fx as EffectInstance<'blur'>[]}
    evaluated={evaluateInstanceValues(document.instances[id],schema,1).fx as EffectInstance<'blur'>[]} contextKey={String(document.revision)} preview={preview}
    edit={async change=>{saved=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:[{type:"effects",instanceId:id,parameter:"fx",time:1,...change} as CompositionOperation]});setDocument(saved);}}/>;}
  render(<Harness/>,{wrapper:StudioThemeProvider});
  act(()=>screen.getByRole("spinbutton",{name:"半径"}).focus());
  fireEvent.change(screen.getByRole("spinbutton",{name:"半径"}),{target:{value:"8"}});
  expect(saved.revision).toBe(0);expect(preview).toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("spinbutton",{name:"半径"}),{key:"Enter"});
  await waitFor(()=>expect(saved.revision).toBe(1));
  const stack=saved.instances[id].values.fx as EffectInstance<'blur'>[];
  expect(stack[0].tracks!.radius!.keyframes.map(key=>[key.time,key.value])).toEqual([[0,4],[1,8]]);
  const keysBeforeReset=structuredClone(stack[0].tracks!.radius!.keyframes);
  fireEvent.click(screen.getByRole("button",{name:"重置半径"}));
  await waitFor(()=>expect(saved.revision).toBe(2));
  const resetStack=saved.instances[id].values.fx as EffectInstance<'blur'>[];
  expect(resetStack[0].tracks!.radius!.keyframes.map(key=>[key.time,key.value])).toEqual([[0,4],[1,4]]);
  expect(resetStack[0].tracks!.radius!.keyframes.map(key=>key.id)).toEqual(keysBeforeReset.map(key=>key.id));
  expect(resetStack[0].tracks!.radius!.keyframes[0]).toEqual(keysBeforeReset[0]);
  fireEvent.click(screen.getByRole("button",{name:"复制模糊"}));
  await waitFor(()=>expect(saved.revision).toBe(3));
  const copies=saved.instances[id].values.fx as EffectInstance<'blur'>[];
  expect(copies).toHaveLength(2);expect(copies[0].id).not.toBe(copies[1].id);
  expect(copies[0].tracks!.radius!.keyframes[0].id).not.toBe(copies[1].tracks!.radius!.keyframes[0].id);
});
it("keeps the inspector focused on existing effects while the separate library owns additions", async () => {
  const effect = createEffect({type:"blur"}, "existing");
  const edit = vi.fn(async () => {});
  const props = {label:"Effects",assets:[],locked:false,stack:[effect],evaluated:[effect],contextKey:"one",version:{expectedRevision:1,expectedBuildId:"build"},edit,preview:vi.fn()};
  const view = render(<EffectStackPanel {...props} hideCatalog/>, {wrapper:StudioThemeProvider});
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", {name:"模糊"})).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"复制模糊"}));
  await waitFor(() => expect(edit).toHaveBeenCalledWith({operation:"duplicate",effectId:"existing"}));
  view.rerender(<EffectStackPanel {...props} hideCatalog stack={[]} evaluated={[]}/>);
  expect(screen.getByText("尚未添加效果。请从效果库添加。")).toBeTruthy();
});

it('blend mode exposes enabled and mode without an intensity input',()=>{
 const blend=createEffect({type:'blend-mode'},'blend');
 render(<EffectStackPanel label="效果" assets={[]} locked={false} stack={[blend]} evaluated={[blend]} contextKey="blend" version={{expectedRevision:0,expectedBuildId:'test'}} edit={async()=>{}} preview={()=>{}} hideCatalog/>,{wrapper:StudioThemeProvider});
 expect(screen.queryByRole('spinbutton',{name:'强度'})).toBeNull();
 expect(screen.getByRole('checkbox',{name:'启用效果'})).toBeTruthy();
});
