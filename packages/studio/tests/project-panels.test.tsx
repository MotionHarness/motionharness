import { describe, expect, it, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProjectHistoryPanel } from "../src/components/history/ProjectHistoryPanel.js";
import { GlobalSettingsPanel } from "../src/components/history/GlobalSettingsPanel.js";
import { ProjectExportStatus } from "../src/components/workspace/ProjectExportStatus.js";
import { StudioI18nProvider } from "../src/lib/i18n.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { ProjectLaunchDialog, type PickLocalPath } from "../src/components/history/ProjectLaunchDialog.js";
import { ProjectSavePanel } from "../src/components/history/ProjectSavePanel.js";
import { chooseExportFile, exportFileName } from "../src/studio/export-file.js";
import { saveProjectFile } from "../src/studio/project-download.js";
import { createStandardAudioLayout } from "../src/standard/audio-layout.js";

describe("checkpoint-panel", () => {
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
});

describe("global-settings", () => {
it('keeps preview playback controls out of the project settings',()=>{
 const props={settings:{width:800,height:450,duration:3,fps:30},contextKey:'a:1',locked:false,
   commit:vi.fn(async()=>{}),rename:vi.fn(async()=>{}),title:'Demo'};
 render(<GlobalSettingsPanel {...props}/>);
 expect(screen.queryByRole('checkbox',{name:'循环播放'})).toBeNull();
 expect((screen.getByRole('textbox',{name:'工程名称'}) as HTMLInputElement).value).toBe('Demo');
 expect(screen.getByRole('textbox',{name:'宽度（px）'})).toBeTruthy();
 expect(screen.queryByLabelText('Global parameters')).toBeNull();expect(props.commit).not.toHaveBeenCalled();
});
});

describe("project-export-status", () => {
it('shows a striped indeterminate bar only while the project is being packed',()=>{
 const view=render(<StudioI18nProvider locale="zh-CN"><ProjectExportStatus active={false}/></StudioI18nProvider>);
 expect(screen.queryByRole('status')).toBeNull();
 view.rerender(<StudioI18nProvider locale="zh-CN"><ProjectExportStatus active/></StudioI18nProvider>);
 expect(screen.getByRole('status').textContent).toContain('正在导出工程…');
 const bar=screen.getByRole('progressbar');
 expect(bar.getAttribute('data-slot')).toBe('progress-rail');expect(bar.getAttribute('data-variant')).toBe('striped');
 expect(bar.hasAttribute('aria-valuenow')).toBe(false);
});
});

describe("project-launch-dialog", () => {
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
});

describe("project-save-panel", () => {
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
});

describe("export-file", () => {
afterEach(() => { delete (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker; });
it('offers a QuickTime MOV file for ProRes without changing its extension to MP4', async () => {
  const select = vi.fn(async () => ({ name: 'overlay.mov' }));
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: select });
  expect(exportFileName('alpha/overlay', 'mov')).toBe('alpha_overlay.mov');
  const destination = await chooseExportFile('mov', 'alpha/overlay');
  expect(destination?.name).toBe('overlay.mov');
  expect(select).toHaveBeenCalledWith({ suggestedName: 'alpha_overlay.mov', types: [{ description: 'MOV', accept: { 'video/quicktime': ['.mov'] } }] });
});
it('suggests a usable image-sequence archive filename',()=>{
 expect(exportFileName('walk/cycle','png-sequence')).toBe('walk_cycle.zip');
 expect(exportFileName('walk','apng')).toBe('walk.apng');
});
});

describe("project-archive-save", () => {
it('does not write an archive if a note becomes unsaved while the destination picker is open',async()=>{
 const createWritable=vi.fn(),download=vi.fn(async()=>new Blob(['project']));
 let saved=true;
 vi.stubGlobal('showSaveFilePicker',vi.fn(async()=>{
  saved=false;return {name:'example.vmg',createWritable};
 }));
 await expect(saveProjectFile({name:'example',prepare:async()=>{if(!saved)throw Error('Note still needs retry');},download})).rejects.toThrow('Note still needs retry');
 expect(download).not.toHaveBeenCalled();expect(createWritable).not.toHaveBeenCalled();
});
it('does not request an archive or open its destination before this page confirms layout saving',async()=>{
 let reject!:(error:Error)=>void;
 const write=new Promise<void>((_,no)=>{reject=no;}),store=createStandardAudioLayout(()=>write);
 store.sync([{src:'one.wav'}],[{index:0,label:'one',start:0,end:1}],undefined,true);
 const picker=vi.fn(),download=vi.fn(async()=>new Blob(['project']));vi.stubGlobal('showSaveFilePicker',picker);
 const saving=saveProjectFile({name:'example',prepare:store.flush,download});
 await Promise.resolve();expect(picker).not.toHaveBeenCalled();expect(download).not.toHaveBeenCalled();
 reject(new Error('layout storage failed'));await expect(saving).rejects.toThrow('显示行保存失败');
 expect(picker).not.toHaveBeenCalled();expect(download).not.toHaveBeenCalled();store.dispose();
});
});
