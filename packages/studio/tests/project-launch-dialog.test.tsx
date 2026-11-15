// @vitest-environment jsdom
import { act,cleanup,fireEvent,render,screen,waitFor } from "@testing-library/react";
import { afterEach,expect,it,vi } from "vitest";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { ProjectLaunchDialog } from "../src/components/history/ProjectLaunchDialog.js";
afterEach(cleanup);
it("sends import paths once, waits for preparation, and navigates only after success",async()=>{
 let finish!:(value:{url:string;directory:string})=>void;const launch=vi.fn(()=>new Promise<{url:string;directory:string}>(resolve=>{finish=resolve;})),navigate=vi.fn(),close=vi.fn();
 render(<ProjectLaunchDialog mode="import" launch={launch} navigate={navigate} close={close}/>,{wrapper:StudioThemeProvider});
 fireEvent.change(screen.getByLabelText("工程目录路径"),{target:{value:"/tmp/new"}});fireEvent.change(screen.getByLabelText("待导入的工程文件路径"),{target:{value:"/tmp/input.vmg"}});
 const button=screen.getByRole("button",{name:"导入工程文件"});fireEvent.click(button);fireEvent.click(button);expect(launch).toHaveBeenCalledExactlyOnceWith({operation:"import",directory:"/tmp/new",packagePath:"/tmp/input.vmg"});expect(navigate).not.toHaveBeenCalled();
 expect(screen.getByRole("button",{name:"取消"}).hasAttribute("disabled")).toBe(true);
 await act(async()=>finish({url:"http://127.0.0.1:1234",directory:"/tmp/new"}));expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:1234");expect(close).not.toHaveBeenCalled();
});
it("keeps the current page and input when preparation fails",async()=>{
 const navigate=vi.fn();render(<ProjectLaunchDialog mode="open" launch={async()=>{throw new Error("Directory missing");}} navigate={navigate} close={()=>{}}/>,{wrapper:StudioThemeProvider});
 fireEvent.change(screen.getByLabelText("工程目录路径"),{target:{value:"/tmp/missing"}});fireEvent.click(screen.getByRole("button",{name:"打开工程目录"}));await waitFor(()=>expect(screen.getByRole("alert").textContent).toContain("Directory missing"));expect(navigate).not.toHaveBeenCalled();expect((screen.getByLabelText("工程目录路径") as HTMLInputElement).value).toBe("/tmp/missing");
});
