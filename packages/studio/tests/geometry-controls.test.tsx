import type {ReactNode} from "react";
import {StudioThemeProvider} from "../src/lib/theme.js";
// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  geometryValue,
  geometryPointAtFraction,
  type GeometryValue,
} from "@motionharness/sdk/geometry";
import { GeometryControls } from "../src/components/parameters/GeometryControls.js";
const render=(ui:ReactNode)=>renderBase(<StudioThemeProvider>{ui}</StudioThemeProvider>);
afterEach(cleanup);
it("locked width input previews and commits the corresponding height without writing each keystroke", async () => {
  const value = geometryValue({ width: 200, height: 100, aspectLocked: true }),
    preview = vi.fn(),
    commit = vi.fn(async (_value: GeometryValue) => {});
  render(
    <GeometryControls
      label="图形"
      contextKey="a"
      value={value}
      reference={{ width: 1000, height: 500 }}
      onPreview={preview}
      onCommit={commit}
    />,
  );
  const input = screen.getByRole("spinbutton", { name: "图形 宽度" });
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "250" } });
  expect(preview).toHaveBeenLastCalledWith(
    expect.objectContaining({ width: 250, height: 125 }),
  );
  expect(commit).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(commit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ width: 250, height: 125 }),
    ),
  );
});
it("anchor presets preserve appearance under rotation and scale", async () => {
  const reference = { width: 1000, height: 500 },
    value = geometryValue({
      x: 40,
      y: 50,
      width: 200,
      height: 100,
      rotation: 30,
      scaleX: 1.4,
      scaleY: 0.8,
    });
  const commit = vi.fn(async (_value: GeometryValue) => {});
  render(
    <GeometryControls
      label="图形"
      contextKey="a"
      value={value}
      reference={reference}
      onCommit={commit}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "锚点：中心" }));
  await waitFor(() => expect(commit).toHaveBeenCalledOnce());
  const next = commit.mock.calls[0][0];
  expect(next.anchorX).toBe(100);
  expect(next.anchorY).toBe(50);
  const before = geometryPointAtFraction(value, { x: 0, y: 0 }, reference),
    after = geometryPointAtFraction(next, { x: 0, y: 0 }, reference);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);
});

it.each([0,-100])('allows %s percent scale in the numeric geometry editor',async(scale)=>{
 const commit=vi.fn(async(_value:GeometryValue)=>{});
 render(<GeometryControls label="图形" contextKey="scale" value={geometryValue()} reference={{width:400,height:200}} onCommit={commit}/>);
 const input=screen.getByRole('spinbutton',{name:'图形 水平缩放'});
 act(()=>input.focus());fireEvent.change(input,{target:{value:String(scale)}});fireEvent.keyDown(input,{key:'Enter'});
 await waitFor(()=>expect(commit).toHaveBeenCalledWith(expect.objectContaining({scaleX:scale/100})));
});
