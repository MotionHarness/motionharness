// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssetCenter } from "../src/components/assets/AssetCenter.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
afterEach(cleanup);
it("reports partial multi-file import truthfully and keeps a rejected file out of the successful count", async () => {
  const command = vi.fn(async (_route: string, body: Record<string, unknown>) => {
    if (body.name === "bad.gif") throw new Error("Invalid GIF");
  });
  const preview = async () => ({ kind: "image", mime: "image/png", bytes: 1 });
  render(<AssetCenter revision={1} buildId="build" locked={false}
    read={async <T,>() => ({items:[]}) as T} command={command} preview={preview}
    deviceCommand={async () => {}} devicePreview={preview} selectInstance={() => {}} />,
    { wrapper: StudioThemeProvider });
  fireEvent.change(screen.getByLabelText("导入素材文件"), { target: { files: [
    new File(["valid-original"], "good.svg"), new File(["GIF89a"], "bad.gif"), new File(["unprocessed"], "third.svg"),
  ] } });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("已导入 1 个；Invalid GIF"));
  expect(command).toHaveBeenCalledTimes(2);
  expect(command.mock.calls[0]).toEqual(["assets/import",{ name:"good.svg",file:expect.any(File) }]);
  expect(command.mock.calls[0][1].file).toMatchObject({name:"good.svg",size:14});
  expect(screen.queryByText("已导入 3 个素材")).toBeNull();
});

it.each([{}, null, {items:null}, {items:'invalid'}])('keeps the asset panel usable when the catalog response is invalid: %j', async invalid => {
 const preview = async () => ({kind:'image',mime:'image/png',bytes:1});
 render(<AssetCenter revision={1} buildId="build" locked={false}
  read={async<T,>(path:string) => (path==='assets/catalog'?invalid:{items:[]}) as T}
  command={async()=>{}} preview={preview} deviceCommand={async()=>{}} devicePreview={preview} selectInstance={()=>{}}/>,{wrapper:StudioThemeProvider});
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('素材列表响应无效，请重试或重新打开工程。'));
 expect(screen.getByLabelText('导入素材文件')).toBeTruthy();
 expect(screen.getByRole('tab',{name:'当前工程 0'})).toBeTruthy();
});

it('validates both asset lists before replacing the visible catalog',async()=>{
 const preview = async () => ({kind:'image',mime:'image/png',bytes:1});
 render(<AssetCenter revision={1} buildId="build" locked={false}
  read={async<T,>(path:string) => (path==='assets/device'?{}:{items:[]}) as T}
  command={async()=>{}} preview={preview} deviceCommand={async()=>{}} devicePreview={preview} selectInstance={()=>{}}/>,{wrapper:StudioThemeProvider});
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('素材列表响应无效，请重试或重新打开工程。'));
 expect(screen.getByRole('tab',{name:'设备素材库 0'})).toBeTruthy();
});
