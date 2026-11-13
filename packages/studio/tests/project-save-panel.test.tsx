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
