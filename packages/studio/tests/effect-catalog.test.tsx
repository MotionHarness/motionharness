// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EffectCatalog } from "../src/components/effects/EffectCatalog.js";
afterEach(()=>{cleanup();vi.restoreAllMocks();});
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
