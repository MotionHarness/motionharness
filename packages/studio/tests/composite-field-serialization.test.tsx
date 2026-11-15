// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render as renderBase, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { geometryValue, type GeometryValue } from "@motionharness/sdk/geometry";
import { GeometryControls } from "../src/components/parameters/GeometryControls.js";
import { ParameterField } from "../src/components/parameters/ParameterField.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
const render = (ui: ReactNode) => renderBase(<StudioThemeProvider>{ui}</StudioThemeProvider>);
afterEach(cleanup);

it.each(["geometry", "transform"] as const)("%s serializes sibling axes without losing earlier writes", async (kind) => {
  let release!: () => void;
  const writes: GeometryValue[] = [];
  function Harness() {
    const [value, setValue] = useState(geometryValue({width: 200, height: 100}));
    const props = {
      label: "图形", value, contextKey: JSON.stringify(value),
      onCommit: async (next: unknown) => {
        writes.push(next as GeometryValue);
        await new Promise<void>((resolve) => { release = resolve; });
        setValue(next as GeometryValue);
      },
    };
    return kind === "geometry"
      ? <GeometryControls {...props} reference={{width: 1000, height: 500}} />
      : <ParameterField {...props} parameter={{kind: "transform", label: "图形", default: value}} testId="transform" />;
  }
  render(<Harness />);
  const input = (label: string) => screen.getByRole("spinbutton", {name: `图形 ${label}`}) as HTMLInputElement;
  const edit = (label: string, value: string) => {
    const node = input(label);
    act(() => node.focus());
    fireEvent.change(node, {target: {value}});
    fireEvent.keyDown(node, {key: "Enter"});
  };
  edit("旋转", "20");
  expect(writes).toHaveLength(1);
  expect(input("水平缩放").disabled).toBe(true);
  expect(input("垂直缩放").disabled).toBe(true);
  // Even a synthetic event bypassing the disabled native control cannot enqueue
  // a second stale whole-object replacement.
  edit("水平缩放", "110");
  edit("垂直缩放", "80");
  expect(writes).toHaveLength(1);
  await act(async () => release());
  await waitFor(() => expect(input("水平缩放").disabled).toBe(false));
  edit("水平缩放", "110");
  await act(async () => release());
  edit("垂直缩放", "80");
  await act(async () => release());
  expect(writes).toHaveLength(3);
  expect(writes[2]).toMatchObject({rotation: 20, scaleX: 1.1, scaleY: 0.8});
});

it("geometry unlocks after a rejected external-conflict commit without applying it", async () => {
  const commit = vi.fn(async () => {throw new Error("External revision conflict");});
  render(<GeometryControls label="图形" contextKey="a" value={geometryValue({width: 200, height: 100})} reference={{width: 1000, height: 500}} onCommit={commit} />);
  const rotation = screen.getByRole("spinbutton", {name: "图形 旋转"});
  act(() => rotation.focus());
  fireEvent.change(rotation, {target: {value: "20"}});
  fireEvent.keyDown(rotation, {key: "Enter"});
  await screen.findByText("External revision conflict");
  expect((screen.getByRole("spinbutton", {name: "图形 水平缩放"}) as HTMLInputElement).disabled).toBe(false);
  expect(commit).toHaveBeenCalledOnce();
});
