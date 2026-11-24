// @vitest-environment jsdom
import { cleanup,fireEvent,render,screen,waitFor } from "@testing-library/react";
import { afterEach,expect,it,vi } from "vitest";
import { ProjectSavePanel } from "../src/components/history/ProjectSavePanel.js";
afterEach(cleanup);
it("reports save failure without claiming a saved copy and allows retry",async()=>{
 const save=vi.fn(async()=>{throw new Error("Disk full");});
 render(<ProjectSavePanel locked={false} save={save}/>);
 fireEvent.click(screen.getByRole("button",{name:"导出工程（.vmg）"}));
 await waitFor(()=>expect(screen.getByRole("alert").textContent).toContain("Disk full"));
 expect(screen.queryByRole("textbox")).toBeNull();expect(screen.getByRole("button",{name:"导出工程（.vmg）"}).hasAttribute("disabled")).toBe(false);expect(screen.queryByRole("status")).toBeNull();expect(save).toHaveBeenCalledOnce();
});
it("opens the host's publication workflow independently of exporting a project copy",async()=>{
 const save=vi.fn(async()=>null);
 const publish=vi.fn(async()=>{throw new Error("Draft could not be created");});
 render(<ProjectSavePanel locked={false} save={save} publish={publish}/>);
 fireEvent.click(screen.getByRole("button",{name:"投稿模板…"}));
 await waitFor(()=>expect(screen.getByRole("alert").textContent).toContain("Draft could not be created"));
 expect(publish).toHaveBeenCalledOnce();
 expect(save).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button",{name:"导出工程（.vmg）"}));
 await waitFor(()=>expect(save).toHaveBeenCalledOnce());
});
