// @vitest-environment jsdom
import { act,cleanup,fireEvent,render,screen,waitFor } from "@testing-library/react";
import { afterEach,expect,it,vi } from "vitest";
import { ProjectHistoryPanel } from "../src/components/history/ProjectHistoryPanel.js";
afterEach(cleanup);
it("prevents duplicate submissions and keeps a failed label for retry",async()=>{
 let reject!:(error:Error)=>void;const create=vi.fn(()=>new Promise<void>((_,fail)=>{reject=fail;}));
 render(<ProjectHistoryPanel entries={[]} cursor={null} locked={false} create={create} restore={async()=>{}}/>);
 fireEvent.change(await screen.findByLabelText("Checkpoint label"),{target:{value:"Milestone"}});
 const button=screen.getByRole("button",{name:"创建 Checkpoint"});fireEvent.click(button);fireEvent.click(button);expect(create).toHaveBeenCalledOnce();expect(button.hasAttribute("disabled")).toBe(true);
 await act(async()=>reject(new Error("Preview not ready")));
 expect(screen.getByRole("alert").textContent).toContain("Preview not ready");expect((screen.getByLabelText("Checkpoint label") as HTMLInputElement).value).toBe("Milestone");
});
it("allows restore while source is broken but blocks creating a checkpoint",async()=>{
 const restore=vi.fn(async()=>{}),create=vi.fn(async()=>{});
 render(<ProjectHistoryPanel entries={[{id:"a",label:"Stable",created:"2026-09-22T00:00:00Z"}]} cursor="a" locked={false} createBlocked="当前源码不可运行" create={create} restore={restore}/>);
 fireEvent.change(await screen.findByLabelText("Checkpoint label"),{target:{value:"Broken"}});expect(screen.getByRole("button",{name:"创建 Checkpoint"}).hasAttribute("disabled")).toBe(true);
 fireEvent.click(await screen.findByRole("button",{name:"Restore checkpoint a"}));await waitFor(()=>expect(restore).toHaveBeenCalledWith("a"));expect(create).not.toHaveBeenCalled();
});
