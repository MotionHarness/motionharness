// @vitest-environment jsdom
import { act,cleanup,fireEvent,render,screen,waitFor } from "@testing-library/react";
import { afterEach,expect,it,vi } from "vitest";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { ProjectLaunchDialog,type PickLocalPath } from "../src/components/history/ProjectLaunchDialog.js";
afterEach(cleanup);
it("sends import paths once, waits for preparation, and navigates only after success",async()=>{
 let finish!:(value:{url:string;directory:string})=>void;const launch=vi.fn(()=>new Promise<{url:string;directory:string}>(resolve=>{finish=resolve;})),navigate=vi.fn(),close=vi.fn();
 const pickPath=vi.fn<PickLocalPath>(async kind=>({path:kind==="vmg"?"/tmp/输入.vmg":"/tmp/新工程 "}));
 render(<ProjectLaunchDialog mode="import" pickPath={pickPath} launch={launch} navigate={navigate} close={close}/>,{wrapper:StudioThemeProvider});
 const button=screen.getByRole("button",{name:"导入工程文件"});
 await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"选择 .vmg 文件…"}));});
 expect(button.hasAttribute("disabled")).toBe(true);
 await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"选择保存位置…"}));});
 expect(pickPath.mock.calls.map(([kind])=>kind)).toEqual(["vmg","destination"]);
 fireEvent.click(button);fireEvent.click(button);expect(launch).toHaveBeenCalledExactlyOnceWith({operation:"import",directory:"/tmp/新工程 ",packagePath:"/tmp/输入.vmg"});expect(navigate).not.toHaveBeenCalled();
 expect(screen.getByRole("button",{name:"取消"}).hasAttribute("disabled")).toBe(true);
 await act(async()=>finish({url:"http://127.0.0.1:1234",directory:"/tmp/new"}));expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:1234");expect(close).not.toHaveBeenCalled();
});
it("keeps the selected folder on picker cancellation and when opening fails",async()=>{
 const navigate=vi.fn(),pickPath=vi.fn<PickLocalPath>().mockResolvedValueOnce({path:"/tmp/missing"}).mockResolvedValueOnce({path:null});
 render(<ProjectLaunchDialog mode="open" pickPath={pickPath} launch={async()=>{throw new Error("Directory missing");}} navigate={navigate} close={()=>{}}/>,{wrapper:StudioThemeProvider});
 const choose=screen.getByRole("button",{name:"选择工程文件夹…"});
 await act(async()=>{fireEvent.click(choose);});
 await act(async()=>{fireEvent.click(choose);});
 expect(pickPath).toHaveBeenLastCalledWith("directory",false);
 expect(screen.queryByRole("alert")).toBeNull();
 fireEvent.click(screen.getByRole("button",{name:"打开工程目录"}));
 await waitFor(()=>expect(screen.getByRole("alert").textContent).toContain("Directory missing"));
 expect(navigate).not.toHaveBeenCalled();expect(screen.getByText("/tmp/missing")).toBeTruthy();
});
