// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LocalFontPicker, type LocalFont } from "../src/components/assets/LocalFontPicker.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
afterEach(cleanup);
const font = (blob: () => Promise<Blob>): LocalFont => ({ fullName: "Example Regular", postscriptName: "Example-Regular", family: "Example", style: "Regular", blob });
it("requests fonts only on click and imports the selected original rather than a family string", async () => {
  const query = vi.fn(async () => [font(async () => new Blob(["OTTO-original-font"]))]);
  const choose = vi.fn(async (_file: File) => {});
  render(<LocalFontPicker disabled={false} contextKey="1" query={query} onChoose={choose} />, { wrapper: StudioThemeProvider });
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "本机字体" }));
  fireEvent.click(await screen.findByRole("button", { name: "Example Regular · Regular" }));
  await waitFor(() => expect(choose).toHaveBeenCalledOnce());
  const file = choose.mock.calls[0][0];
  expect(file.name).toBe("Example-Regular.otf");
  const bytes = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(file); });
  expect(bytes).toBe("OTTO-original-font");
});
it("does not apply an in-flight font read after the document changes", async () => {
  let resolve!: (blob: Blob) => void;
  const query = async () => [font(() => new Promise<Blob>(done => { resolve = done; }))];
  const choose = vi.fn(async () => {});
  const view = render(<LocalFontPicker disabled={false} contextKey="1" query={query} onChoose={choose} />, { wrapper: StudioThemeProvider });
  fireEvent.click(screen.getByRole("button", { name: "本机字体" }));
  fireEvent.click(await screen.findByRole("button", { name: "Example Regular · Regular" }));
  view.rerender(<LocalFontPicker disabled={false} contextKey="2" query={query} onChoose={choose} />);
  await act(async () => resolve(new Blob(["font"])));
  expect(choose).not.toHaveBeenCalled();
});
it("reports denied enumeration without writing project data", async () => {
  const choose = vi.fn(async () => {});
  render(<LocalFontPicker disabled={false} contextKey="1" query={async () => { throw new Error("请使用字体文件导入"); }} onChoose={choose} />, { wrapper: StudioThemeProvider });
  fireEvent.click(screen.getByRole("button", { name: "本机字体" }));
  expect((await screen.findByRole("alert")).textContent).toContain("字体文件导入");
  expect(choose).not.toHaveBeenCalled();
});
it('cancels a pending font blob read on close and makes the picker available again',async()=>{
 let finish!:(blob:Blob)=>void;const choose=vi.fn(async()=>{}),query=vi.fn(async()=>[font(()=>new Promise<Blob>(resolve=>{finish=resolve;}))]);
 render(<LocalFontPicker disabled={false} contextKey="1" query={query} onChoose={choose}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'本机字体'}));fireEvent.click(await screen.findByRole('button',{name:'Example Regular · Regular'}));
 fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(screen.getByRole('button',{name:'本机字体'}).hasAttribute('disabled')).toBe(false);
 await act(async()=>finish(new Blob(['late font'])));expect(choose).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'本机字体'}));await waitFor(()=>expect(query).toHaveBeenCalledTimes(2));
});
it('keeps an already submitted import visible until its result is known',async()=>{
 let finish!:()=>void;const query=async()=>[font(async()=>new Blob(['font']))],choose=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
 render(<LocalFontPicker disabled={false} contextKey="1" query={query} onChoose={choose}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'本机字体'}));fireEvent.click(await screen.findByRole('button',{name:'Example Regular · Regular'}));await waitFor(()=>expect(choose).toHaveBeenCalledOnce());
 fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});expect(screen.getByRole('dialog')).toBeTruthy();await act(async()=>finish());await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
