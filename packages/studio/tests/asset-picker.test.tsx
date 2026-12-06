// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssetPicker } from "../src/components/assets/AssetPicker.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
beforeEach(() => vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const original = { $asset: "original", kind: "image" as const, name: "image.png" };
const common = {
  value: original, label: "图片", disabled: false, contextKey: "revision1",
  read: async <T,>() => ({ items: [] }) as T,
  preview: async () => ({ kind: "image", mime: "image/png", bytes: 1 }),
  onChoose: async () => {},
};
it('shows the default font without an original and lets an imported font return to that default',async()=>{
 const choose=vi.fn(async()=>{}),font={$asset:'f'.repeat(64),kind:'font' as const,name:'Imported.woff2'};
 const view=render(<AssetPicker {...common} value={null} accept="font" optional label="字体" onChoose={choose} onReplace={async()=>{}}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('button',{name:'选择字体素材'}).textContent).toBe('系统默认字体');
 view.rerender(<AssetPicker {...common} value={font} accept="font" optional label="字体" onChoose={choose} onReplace={async()=>{}}/>);
 fireEvent.click(screen.getByRole('button',{name:'选择字体素材'}));fireEvent.click(await screen.findByRole('button',{name:'系统默认字体'}));
 await waitFor(()=>expect(choose).toHaveBeenCalledWith(null));
});
it("retains the opening version callback across an asynchronous system file picker", async () => {
  const before = vi.fn(async () => { throw new Error("工程已变化，请重新选择"); });
  const after = vi.fn(async () => {});
  const view = render(<AssetPicker {...common} onReplace={before} />, { wrapper: StudioThemeProvider });
  fireEvent.click(screen.getByRole("button", { name: "导入并替换图片" }));
  view.rerender(<AssetPicker {...common} contextKey="revision2" onReplace={after} />);
  fireEvent.change(screen.getByLabelText("替换图片文件"), { target: { files: [new File(["x"], "test.png")] } });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("工程已变化"));
  expect(before).toHaveBeenCalledTimes(1);
  expect(after).not.toHaveBeenCalled();
});
it("uses the same replacement path for drops and refuses drops while locked", async () => {
  const replace = vi.fn(async () => {});
  const view = render(<AssetPicker {...common} onReplace={replace} />, { wrapper: StudioThemeProvider });
  const file = new File(["x"], "image.png");
  const dataTransfer = { types: ["Files"], files: [file] };
  fireEvent.drop(view.container.firstChild!, { dataTransfer });
  await waitFor(() => expect(replace).toHaveBeenCalledWith(file));
  view.rerender(<AssetPicker {...common} disabled onReplace={replace} />);
  fireEvent.drop(view.container.firstChild!, { dataTransfer });
  expect(replace).toHaveBeenCalledTimes(1);
});
it('offers both images and videos for a mixed-media field', async () => {
  const video = {$asset:'video',kind:'video' as const,name:'wallpaper.webm'};
  const choose = vi.fn(async () => {});
  render(<AssetPicker {...common} label="壁纸" accept={['image','video']} onReplace={async()=>{}} onChoose={choose}
    read={async <T,>()=>({items:[original,video,{$asset:'font',kind:'font',name:'font.ttf'}].map(reference=>({reference,label:reference.name,tags:[]}))}) as T}/>, {wrapper:StudioThemeProvider});
  expect(screen.getByLabelText('替换壁纸文件').getAttribute('accept')).toContain('video/webm');
  expect(screen.getByLabelText('替换壁纸文件').getAttribute('accept')).toContain('image/png');
  fireEvent.click(screen.getByRole('button',{name:'选择壁纸素材'}));
  const option=await screen.findByRole('button',{name:/wallpaper\.webm/});
  expect(screen.queryByRole('button',{name:'font.ttf'})).toBeNull();
  fireEvent.click(option);await waitFor(()=>expect(choose).toHaveBeenCalledWith(video));
});
