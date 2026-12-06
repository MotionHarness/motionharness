// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  NumericEditor,
  stepNumericValue,
} from "../src/components/parameters/NumericEditor.js";
import { TextEditor } from "../src/components/parameters/TextEditor.js";
import { ParameterField } from "../src/components/parameters/ParameterField.js";
import { ParameterGroup } from "../src/components/parameters/ParameterGroup.js";
afterEach(cleanup);
it('discards an active range gesture when its editing context changes',()=>{
 const commit=vi.fn(async()=>{}),props={label:'透明度',value:.2,contextKey:'a',min:0,max:1,showRange:true,onCommit:commit};
 const view=render(<NumericEditor {...props}/>),slider=screen.getByRole('slider');
 fireEvent.pointerDown(slider);fireEvent.change(slider,{target:{value:'.5'}});
 view.rerender(<NumericEditor {...props} value={.8} contextKey="b"/>);
 fireEvent.change(slider,{target:{value:'.6'}});fireEvent.pointerUp(slider);expect(commit).not.toHaveBeenCalled();
 expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('0.8');
});
it('previews a bounded slider then commits once, without losing numeric precision',async()=>{
 const commit=vi.fn(async()=>{}),preview=vi.fn();
 render(<NumericEditor label="透明度" value={0.123456789} contextKey="a" min={0} max={1} showRange onPreview={preview} onCommit={commit}/>);
 const number=screen.getByRole('spinbutton') as HTMLInputElement,slider=screen.getByRole('slider');
 expect(number.value).toBe('0.1235');act(()=>number.focus());expect(number.value).toBe('0.123456789');fireEvent.keyDown(number,{key:'Escape'});
 fireEvent.change(slider,{target:{value:'0.5'}});expect(preview).toHaveBeenLastCalledWith(.5);expect(commit).not.toHaveBeenCalled();
 fireEvent.pointerUp(slider);await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(.5));
 fireEvent.blur(slider);expect(commit).toHaveBeenCalledTimes(1);
});
it("scrubs with fine adjustment, commits once on release and cancels lost capture", async () => {
  const commit = vi.fn(async () => {});
  render(
    <NumericEditor
      label="位置"
      value={10}
      contextKey="a"
      step={1}
      onCommit={commit}
    />,
  );
  const input = screen.getByRole("spinbutton");
  Object.assign(input, {
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => true,
    releasePointerCapture: vi.fn(),
  });
  const pointer = (type: string, x: number, shiftKey = false) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      button: 0,
      clientX: x,
      shiftKey,
    });
    Object.defineProperty(event, "pointerId", { value: 1 });
    fireEvent(input, event);
  };
  pointer("pointerdown", 100);
  pointer("pointermove", 102);
  expect(commit).not.toHaveBeenCalled();
  pointer("pointermove", 120, true);
  expect((input as HTMLInputElement).value).toBe("11");
  pointer("pointerup", 120, true);
  await waitFor(() => expect(commit).toHaveBeenCalledExactlyOnceWith(11));
  pointer("pointerdown", 100);
  pointer("pointermove", 130);
  Object.assign(input, { hasPointerCapture: () => false });
  pointer("lostpointercapture", 130);
  pointer("pointerup", 130);
  expect(commit).toHaveBeenCalledTimes(1);
  expect((input as HTMLInputElement).value).toBe("10");
});
it("group reset discards dirty child input without separately committing it", async () => {
  const commit = vi.fn(async () => {}),
    reset = vi.fn(async () => {});
  render(
    <ParameterGroup label="标题组件" instanceId="title" onReset={reset}>
      <ParameterField
        parameter={{ kind: "text", label: "标题", default: "原文" }}
        value="原文"
        contextKey="a"
        onCommit={commit}
        testId="title"
      />
    </ParameterGroup>,
  );
  const input = screen.getByRole("textbox", { name: "标题" });
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "不应保存" } });
  fireEvent.click(
    screen.getByRole("button", { name: "重置标题组件可编辑参数" }),
  );
  await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
  act(() => input.blur());
  expect(commit).not.toHaveBeenCalled();
  expect((input as HTMLInputElement).value).toBe("原文");
});
it("keeps partial numeric input local, cancels without a write and commits once on confirmation", async () => {
  const commit = vi.fn(async () => {}),
    preview = vi.fn();
  render(
    <NumericEditor
      label="数量"
      value={1}
      contextKey="a"
      onCommit={commit}
      onPreview={preview}
    />,
  );
  const input = screen.getByRole("spinbutton");
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "-" } });
  expect((input as HTMLInputElement).value).toBe("-");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(commit).not.toHaveBeenCalled();
  expect((input as HTMLInputElement).value).toBe("1");
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "2.5" } });
  expect(preview).toHaveBeenCalledWith(2.5);
  expect(commit).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(commit).toHaveBeenCalledExactlyOnceWith(2.5));
});
it("does not round untouched values and does not overwrite an externally changed field", () => {
  const commit = vi.fn(async () => {});
  const view = render(
    <NumericEditor
      label="精度"
      value={1.123456789012345}
      contextKey="a"
      onCommit={commit}
    />,
  );
  const input = screen.getByRole("spinbutton");
  act(() => input.focus());
  act(() => input.blur());
  expect(commit).not.toHaveBeenCalled();
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "7" } });
  view.rerender(
    <NumericEditor label="精度" value={9} contextKey="b" onCommit={commit} />,
  );
  act(() => input.blur());
  expect(commit).not.toHaveBeenCalled();
  expect((input as HTMLInputElement).value).toBe("9");
});
it("reports invalid bounds and host validation failures without pretending to save", async () => {
  const commit = vi.fn(async () => {
    throw new Error("结束时间必须晚于开始时间");
  });
  render(
    <NumericEditor
      label="结束"
      value={1}
      min={0}
      max={10}
      contextKey="a"
      onCommit={commit}
    />,
  );
  const input = screen.getByRole("spinbutton");
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "20" } });
  act(() => input.blur());
  expect(screen.getByRole("alert").textContent).toContain("不能大于 10");
  expect(commit).not.toHaveBeenCalled();
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "2" } });
  act(() => input.blur());
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      "结束时间必须晚于开始时间",
    ),
  );
  expect((input as HTMLInputElement).value).toBe("2");
  fireEvent.click(screen.getByRole("button", { name: "取消修改" }));
  expect((input as HTMLInputElement).value).toBe("1");
});
it("supports mixed values without turning an untouched blank into zero", () => {
  const commit = vi.fn(async () => {});
  render(
    <NumericEditor
      label="混合"
      value={2}
      mixed
      contextKey="a"
      onCommit={commit}
    />,
  );
  const input = screen.getByRole("spinbutton");
  act(() => input.focus());
  act(() => input.blur());
  expect(commit).not.toHaveBeenCalled();
  expect((input as HTMLInputElement).placeholder).toBe("多个值");
  expect(stepNumericValue(1000000000000050, 1, 1)).toBe(1000000000000051);
  expect(stepNumericValue(0.1, 2, 0.1)).toBe(0.3);
  expect(stepNumericValue(1e-200, 1, 1e-201)).toBeCloseTo(1.1e-200, 210);
});
it("text Enter commits but Escape and external context changes discard local drafts", async () => {
  const commit = vi.fn(async () => {});
  render(
    <TextEditor label="标题" value="旧标题" contextKey="a" onCommit={commit} />,
  );
  const input = screen.getByRole("textbox");
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "新标题" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(commit).not.toHaveBeenCalled();
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "确认标题" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(commit).toHaveBeenCalledExactlyOnceWith("确认标题"),
  );
});
it('short display precision does not round the editable or saved value',()=>{
 const commit=vi.fn(async()=>{});render(<NumericEditor label="控制点" value={.123456789} displayPrecision={4} contextKey="a" onCommit={commit}/>);const input=screen.getByRole('spinbutton') as HTMLInputElement;expect(input.value).toBe('0.1235');act(()=>input.focus());expect(input.value).toBe('0.123456789');act(()=>input.blur());expect(commit).not.toHaveBeenCalled();expect(input.value).toBe('0.1235');
});
it('edits precise anchor pixels outside the box without a size conversion',async()=>{
 const commit=vi.fn(async()=>{}),keyframe=vi.fn(async()=>{});
 render(<ParameterField testId="anchor" parameter={{kind:'number',label:'锚点 X',basicProperty:'anchorX',default:0,animatable:true}} value={-50.25} contextKey="anchor" onCommit={commit} onKeyframe={keyframe}/>);
 const input=screen.getByRole('spinbutton',{name:'锚点 X'});expect((input as HTMLInputElement).value).toBe('-50.25');
 act(()=>input.focus());fireEvent.change(input,{target:{value:'250.75'}});fireEvent.keyDown(input,{key:'Enter'});
 await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(250.75));
 fireEvent.click(screen.getByRole('button',{name:'启用锚点 X关键帧'}));await waitFor(()=>expect(keyframe).toHaveBeenCalledOnce());
});
