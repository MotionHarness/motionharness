// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
const scopes=vi.hoisted(()=>({wait:undefined as undefined|(()=>Promise<void>)}));
vi.mock("@motionharness/core/composition-frames",()=>({createCompositionFrameScope:()=>({wait:()=>scopes.wait!(),dispose:async()=>{}})}));
vi.mock("@motionharness/core/composition-runtime", () => ({
  CompositionView: ({time}:{time:number}) => <span data-test-frame={time}>{time}</span>,
}));
import { CompositionPreview } from "../src/studio/CompositionPreview.js";
afterEach(cleanup);
it('acknowledges an annotation edit without preparing or replacing the completed picture',async()=>{
 const wait=vi.fn().mockResolvedValue(undefined);scopes.wait=wait;
 const ready=vi.fn(),failed=vi.fn(),frame:any={composition:{},schema:{},document:{version:1,revision:1,instances:{},settings:{width:100,height:100}},time:0,frames:{wait,cleanup:()=>{}}};
 const ui=render(<CompositionPreview frame={frame} generation="a" buildId="b" draft={false} ready={ready} failed={failed}/>);
 await waitFor(()=>expect(ready).toHaveBeenCalledTimes(1));
 const shown=ui.container.querySelector('[data-mh-preview-buffer="visible"]');
 const document={...frame.document,version:2,revision:2,timeMarkers:{cut:{id:'cut',timeSpace:'project',start:0,label:'Cut'}}};
 ui.rerender(<CompositionPreview frame={{...frame,document}} generation="a" buildId="b" draft={false} ready={ready} failed={failed}/>);
 await waitFor(()=>expect(ready).toHaveBeenLastCalledWith(expect.objectContaining({revision:2,time:0})));
 expect(wait).toHaveBeenCalledTimes(1);expect(ui.container.querySelector('[data-mh-preview-buffer="visible"]')).toBe(shown);
 expect(failed).not.toHaveBeenCalled();
});
it("does not publish a success receipt after an async failure is drained by a same-version rerender", async () => {
  const wait = vi
      .fn()
      .mockRejectedValueOnce(new Error("GPU shader failed"))
      .mockResolvedValue(undefined),
    ready = vi.fn(),
    failed = vi.fn();
  scopes.wait=wait;
  const frame: any = {
    composition: {},
    schema: {},
    document: { revision: 1 },
    time: 0,
    frames: { wait, cleanup:()=>{} },
  };
  const view = render(
    <CompositionPreview
      frame={frame}
      generation="1"
      buildId="b"
      draft={false}
      ready={ready}
      failed={failed}
    />,
  );
  await waitFor(() => expect(failed).toHaveBeenCalledOnce());
  expect(ready).not.toHaveBeenCalled();
  await act(async () =>
    view.rerender(
      <CompositionPreview
        frame={{ ...frame }}
        generation="1"
        buildId="b"
        draft={false}
        ready={ready}
        failed={failed}
      />,
    ),
  );
  expect(wait).toHaveBeenCalledTimes(1);
  expect(ready).not.toHaveBeenCalled();
  await act(async () =>
    view.rerender(
      <CompositionPreview
        frame={{ ...frame, document: { revision: 2 } }}
        generation="1"
        buildId="b"
        draft={false}
        ready={ready}
        failed={failed}
      />,
    ),
  );
  expect(ready).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 2, time: 0 }),
  );
});
it("allows a new draft candidate at the same saved revision to repair a failed draft", async () => {
  const wait = vi
      .fn()
      .mockRejectedValueOnce(new Error("bad draft"))
      .mockResolvedValue(undefined),
    ready = vi.fn(),
    failed = vi.fn();
  scopes.wait=wait;
  const frame: any = {
    composition: {},
    schema: {},
    document: { revision: 2 },
    time: 0,
    frames: { wait, cleanup:()=>{} },
  };
  const view = render(
    <CompositionPreview
      frame={frame}
      generation="1"
      buildId="b"
      draft
      ready={ready}
      failed={failed}
    />,
  );
  await waitFor(() => expect(failed).toHaveBeenCalledOnce());
  await act(async () =>
    view.rerender(
      <CompositionPreview
        frame={{ ...frame, document: { revision: 2 } }}
        generation="1"
        buildId="b"
        draft
        ready={ready}
        failed={failed}
      />,
    ),
  );
  expect(ready).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 2, draft: true }),
  );
});
it('keeps the complete previous scene visible until the hidden candidate is ready',async()=>{
 let complete!:()=>void;
 const wait=vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(()=>new Promise<void>(resolve=>{complete=resolve;}));scopes.wait=wait;
 const ready=vi.fn(),failed=vi.fn(),frame:any={composition:{},schema:{},document:{revision:1,settings:{width:100,height:100}},time:0,frames:{wait,cleanup:()=>{}}};
 const view=render(<CompositionPreview doubleBuffered frame={frame} generation="a" buildId="b" draft={false} ready={ready} failed={failed}/>);
 await waitFor(()=>expect(ready).toHaveBeenCalledTimes(1));
 view.rerender(<CompositionPreview doubleBuffered frame={{...frame,time:1}} generation="a" buildId="b" draft={false} ready={ready} failed={failed}/>);
 await waitFor(()=>expect(wait).toHaveBeenCalledTimes(2));
 expect(view.container.querySelector('[data-mh-preview-buffer="visible"]')?.textContent).toBe('0');
 expect(view.container.querySelector('[data-mh-preview-buffer="hidden"]')?.textContent).toBe('1');
 expect(ready).toHaveBeenCalledTimes(1);
 await act(async()=>complete());
 expect(view.container.querySelector('[data-mh-preview-buffer="visible"]')?.textContent).toBe('1');
 expect(ready).toHaveBeenLastCalledWith(expect.objectContaining({time:1}));expect(failed).not.toHaveBeenCalled();
});
it('rejects a superseded preparation and preserves the visible scene after failure',async()=>{
 let oldComplete!:()=>void;
 const wait=vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(()=>new Promise<void>(resolve=>{oldComplete=resolve;})).mockRejectedValueOnce(new Error('failed frame'));scopes.wait=wait;
 const ready=vi.fn(),failed=vi.fn(),frame:any={composition:{},schema:{},document:{revision:1,settings:{width:100,height:100}},time:0,frames:{wait,cleanup:()=>{}}};
 const renderFrame=(time:number,revision=1)=><CompositionPreview doubleBuffered frame={{...frame,time,document:revision===1?frame.document:{...frame.document,revision}}} generation="a" buildId="b" draft={false} ready={ready} failed={failed}/>;
 const view=render(renderFrame(0));await waitFor(()=>expect(ready).toHaveBeenCalledTimes(1));
 view.rerender(renderFrame(1));await waitFor(()=>expect(wait).toHaveBeenCalledTimes(2));
 view.rerender(renderFrame(2,2));await waitFor(()=>expect(failed).toHaveBeenCalledOnce());
 await act(async()=>oldComplete());
 expect(view.container.querySelector('[data-mh-preview-buffer="visible"]')?.textContent).toBe('0');expect(ready).toHaveBeenCalledTimes(1);
});
it.each([false,true])('finishes active time-only work during scrubbing and keeps just the newest pending target (double buffering: %s)',async doubleBuffered=>{
 let first!:()=>void,last!:()=>void;
 const wait=vi.fn().mockResolvedValueOnce(undefined)
  .mockImplementationOnce(()=>new Promise<void>(resolve=>{first=resolve;}))
  .mockImplementationOnce(()=>new Promise<void>(resolve=>{last=resolve;}));scopes.wait=wait;
 const ready=vi.fn(),failed=vi.fn(),frame:any={composition:{},schema:{},document:{revision:1,settings:{width:100,height:100}},time:0,frames:{wait,cleanup:()=>{}}};
 const at=(time:number)=><CompositionPreview doubleBuffered={doubleBuffered} frame={{...frame,time}} generation="a" buildId="b" draft={false} ready={ready} failed={failed}/>;
 const view=render(at(0));await waitFor(()=>expect(ready).toHaveBeenCalledTimes(1));
 view.rerender(at(1));await waitFor(()=>expect(wait).toHaveBeenCalledTimes(2));
 for(let time=2;time<=20;time++)view.rerender(at(time));
 expect(wait).toHaveBeenCalledTimes(2);expect(view.container.querySelector(`[data-mh-preview-buffer="${doubleBuffered?'hidden':'visible'}"]`)?.textContent).toBe('1');
 await act(async()=>first());
 expect(view.container.querySelector(`[data-mh-preview-buffer="${doubleBuffered?'hidden':'visible'}"]`)?.textContent).toBe('20');expect(wait).toHaveBeenCalledTimes(3);
 expect(ready.mock.calls.map(([receipt])=>receipt.time)).toEqual([0,1]);
 await act(async()=>last());expect(view.container.querySelector('[data-mh-preview-buffer="visible"]')?.textContent).toBe('20');
 expect(ready.mock.calls.map(([receipt])=>receipt.time)).toEqual([0,1,20]);expect(failed).not.toHaveBeenCalled();
});
