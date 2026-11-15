// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { defineComponent,defineComposition,discoverComposition,field,type InstanceReference } from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import { SequenceEditor } from "../src/components/parameters/SequenceEditor.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
afterEach(()=>{cleanup();Reflect.deleteProperty(HTMLElement.prototype,"scrollIntoView");});
it("requires explicit parameter choices, counts missing tracks and sends a versioned incremental request",async()=>{
 Object.defineProperty(HTMLElement.prototype,"scrollIntoView",{configurable:true,value:vi.fn()});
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
