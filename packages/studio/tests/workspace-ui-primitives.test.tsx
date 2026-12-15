import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { useState } from "react";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { setLocale } from "@motionharness/core/i18n";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@motionharness/ui/dialog";
import { StudioThemeProvider } from "../src/lib/theme.js";
import { MonitorNotice, MonitorNotices } from "../src/components/canvas/MonitorNotice.js";
import { ReadonlyNotice } from "../src/components/parameters/ReadonlyNotice.js";
import { PlaybackNotice } from "../src/components/workspace/PlaybackNotice.js";
import { WorkspaceErrorNotice } from "../src/components/workspace/WorkspaceErrorNotice.js";
import { PanelDivider } from "../src/components/workspace/PanelDivider.js";
import { useStudioI18n } from "../src/lib/i18n.js";
import { blurLeftPage } from "../src/studio/window-blur.js";

describe("dialog-label", () => {
it('localizes default close controls and preserves explicitly supplied labels',()=>{
 setLocale('en');render(<Dialog open><DialogContent><DialogTitle>Example</DialogTitle><DialogDescription>Test</DialogDescription><DialogFooter showCloseButton closeLabel="Done editing"/></DialogContent></Dialog>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('button',{name:'Close'})).toBeTruthy();expect(screen.getByRole('button',{name:'Done editing'})).toBeTruthy();
 act(()=>setLocale('zh-CN'));expect(screen.getByRole('button',{name:'关闭'})).toBeTruthy();expect(screen.getByRole('button',{name:'Done editing'})).toBeTruthy();
});
it('restores focus after a controlled dialog without a Radix trigger closes',async()=>{
 function Example(){const [open,setOpen]=useState(false);return <><button onClick={()=>setOpen(true)}>Open export</button><Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogTitle>Export</DialogTitle><DialogDescription>Configure</DialogDescription></DialogContent></Dialog></>;}
 render(<Example/>,{wrapper:StudioThemeProvider});const opener=screen.getByRole('button',{name:'Open export'});opener.focus();fireEvent.click(opener);await waitFor(()=>expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));fireEvent.click(screen.getByRole('button',{name:'关闭'}));await waitFor(()=>expect(document.activeElement).toBe(opener));
});
it('restores an explicit stable opener when the menu item that launched a dialog disappears',async()=>{
 const opener=document.createElement('button');opener.textContent='Project menu';document.body.append(opener);
 const view=render(<Dialog open><DialogContent returnFocusTo={opener}><DialogTitle>Open</DialogTitle><DialogDescription>Project</DialogDescription></DialogContent></Dialog>,{wrapper:StudioThemeProvider});
 view.unmount();await waitFor(()=>expect(document.activeElement).toBe(opener));opener.remove();
});
});

describe("monitor-notice", () => {
it('keeps nested notices in the themed unscaled stack and playback advice inline',()=>{
 const retry=vi.fn(),message='Source failed: Title.tsx:23 expected expression\n    at build (source.js:12)';
 const ui=(theme:'light'|'dark')=><StudioThemeProvider theme={theme} persist={false}><MonitorNotices><div data-mh-scene data-testid="scene" style={{transform:'scale(2)'}}><MonitorNotice>预览已暂停</MonitorNotice></div><PlaybackNotice sequential/><WorkspaceErrorNotice message={message} action={<button onClick={retry}>重试</button>}/></MonitorNotices></StudioThemeProvider>;
 const view=render(ui('light')),scene=screen.getByTestId('scene'),host=view.container.querySelector('[data-slot="notice-viewport"]')!;
 expect(host.querySelectorAll('[data-slot="notice"]')).toHaveLength(2);expect(host.contains(screen.getByRole('note',{name:'预览性能提示'}))).toBe(false);expect(scene.contains(screen.getByText('预览已暂停'))).toBe(false);
 expect(host.getAttribute('data-mh-ui-theme')).toBe('light');view.rerender(ui('dark'));expect(host.getAttribute('data-mh-ui-theme')).toBe('dark');expect(screen.getByTestId('scene')).toBe(scene);
 const error=screen.getByRole('alert');expect(error.querySelector('pre')?.textContent).toBe(message);fireEvent.click(within(error).getByRole('button',{name:'重试'}));expect(retry).toHaveBeenCalledOnce();
});
it('retains translated suggestions, copy success/failure and owner dismissal in the shared stack',async()=>{
 const writeText=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
 vi.stubGlobal('navigator',{clipboard:{writeText}});
 function App(){const [open,setOpen]=useState(true);return <StudioThemeProvider persist={false}><MonitorNotices>{open&&<ReadonlyNotice monitor reason="此图层未开放画布拖动，已开放的参数可在属性面板编辑。" prompt="让这个元素的位置可以拖动调整。" onDismiss={()=>setOpen(false)}/>}</MonitorNotices></StudioThemeProvider>;}
 render(<App/>);const copy=screen.getByRole('button',{name:'复制建议'});
 fireEvent.click(copy);await waitFor(()=>expect(screen.getByText('已复制')).toBeTruthy());expect(writeText).toHaveBeenLastCalledWith('让这个元素的位置可以拖动调整。');
 fireEvent.click(copy);await waitFor(()=>expect(screen.getByText('复制失败，请选择上方文字复制')).toBeTruthy());
 fireEvent.click(screen.getByRole('button',{name:'关闭编辑提示'}));expect(screen.queryByText('此图层未开放画布拖动，已开放的参数可在属性面板编辑。')).toBeNull();
});
});

describe("panel-divider", () => {
beforeEach(() => { for(const key of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])Object.defineProperty(HTMLElement.prototype,key,{configurable:true,value:vi.fn(()=>false)}); });
afterEach(() => { for(const key of ['setPointerCapture','releasePointerCapture','hasPointerCapture'])delete (HTMLElement.prototype as any)[key]; });
function fixture() {
  const commit = vi.fn();
  function Panel() {
    const [value, setValue] = useState(300);
    return <PanelDivider axis="x" value={value} min={260} max={400} resetValue={300}
      collapseBelow={200} onChange={setValue} onCommit={commit} label="分隔条"/>;
  }
  render(<Panel/>);
  const element = screen.getByRole('separator');
  const press = (x: number) => fireEvent.pointerDown(element, {button: 0, pointerId: 1, clientX: x});
  const move = (x: number) => fireEvent.pointerMove(element, {pointerId: 1, clientX: x});
  const release = (x: number) => fireEvent.pointerUp(element, {pointerId: 1, clientX: x});
  return {commit, element, press, move, release};
}
it('previews while dragging and commits the final pointer position at release', () => {
  const {commit, element, press, move, release} = fixture();
  press(300);
  move(280);
  expect(element.getAttribute('aria-valuenow')).toBe('320');
  expect(commit).not.toHaveBeenCalled();
  release(150);
  expect(element.getAttribute('aria-valuenow')).toBe('400');
  expect(commit).toHaveBeenCalledExactlyOnceWith(400);
});
it('clears the collapse preview and restores the initial size on cancellation', () => {
  const {commit, element, press, move, release} = fixture();
  for (const cancel of [() => fireEvent.keyDown(element, {key: 'Escape'}),
    () => fireEvent.pointerCancel(element), () => fireEvent.blur(window)]) {
    press(300);
    move(450);
    expect(element.hasAttribute('data-collapsing')).toBe(true);
    cancel();
    release(450);
    expect(element.hasAttribute('data-collapsing')).toBe(false);
    expect(element.hasAttribute('data-resizing')).toBe(false);
    expect(element.getAttribute('aria-valuenow')).toBe('300');
  }
  expect(commit).not.toHaveBeenCalled();
});
it('continues resizing outside the divider after capture is lost while the pointer is still pressed', () => {
  const {commit, element, press, move} = fixture();
  press(300);
  move(280);
  fireEvent.lostPointerCapture(element, {pointerId: 1, buttons: 1});
  expect(element.getAttribute('aria-valuenow')).toBe('320');
  fireEvent.pointerMove(document.body, {pointerId: 1, buttons: 1, clientX: 245});
  expect(element.getAttribute('aria-valuenow')).toBe('355');
  fireEvent.pointerUp(document.body, {pointerId: 1, clientX: 230});
  expect(commit).toHaveBeenCalledExactlyOnceWith(370);
  expect(element.hasAttribute('data-resizing')).toBe(false);
});
it('keeps a quick drag even when the browser reports a double click, and resets on two clicks', () => {
  const {commit, element, press, release} = fixture();
  fireEvent.keyDown(element, {key: 'ArrowLeft'});
  expect(element.getAttribute('aria-valuenow')).toBe('312');
  press(300); release(300);
  press(300); release(280);
  fireEvent.doubleClick(element);
  expect(element.getAttribute('aria-valuenow')).toBe('332');
  press(280); release(280);
  fireEvent.doubleClick(element);
  expect(element.getAttribute('aria-valuenow')).toBe('332');
  press(280); release(280);
  fireEvent.doubleClick(element);
  expect(element.getAttribute('aria-valuenow')).toBe('300');
  expect(commit.mock.calls).toEqual([[312], [332], [300]]);
});
});

describe("studio-i18n", () => {
it('updates chrome labels without rewriting authored text',()=>{
 setLocale('zh-CN');function Sample(){const {text}=useStudioI18n();return <><button>{text('新建工程')}</button><span>新品发布</span></>;}
 render(<Sample/>);expect(screen.getByRole('button',{name:'新建工程'})).toBeTruthy();act(()=>setLocale('en'));expect(screen.getByRole('button',{name:'New project'})).toBeTruthy();expect(screen.getByText('新品发布')).toBeTruthy();
});
it('uses compact English rail labels while retaining full accessible names and Chinese labels',async()=>{
 const {WorkspaceToolrail}=await import('../src/components/workspace/WorkspaceToolrail.js');
 const {StudioThemeProvider}=await import('../src/lib/theme.js');
 setLocale('en');
 render(<StudioThemeProvider><WorkspaceToolrail expanded={false} onExpandedChange={()=>{}} activeTool="select" onSelect={()=>{}} panels={{assets:null,components:null,effects:null,layers:null}} locked={false}/></StudioThemeProvider>);
 const components=screen.getByRole('button',{name:'Components'}),effects=screen.getByRole('button',{name:'Effect library'});
 expect(components.textContent).toBe('Parts');expect(components.title).toBe('Components');
 expect(effects.textContent).toBe('Effects');expect(effects.title).toBe('Effect library');
 act(()=>setLocale('zh-CN'));
 expect(screen.getByRole('button',{name:'组件'}).textContent).toBe('组件');
 expect(screen.getByRole('button',{name:'效果库'}).textContent).toBe('效果库');
});
it('translates the new scale group and link actions when the locale changes',async()=>{
 const {TransformFields}=await import('../src/components/parameters/TransformFields.js');
 const {ParameterField}=await import('../src/components/parameters/ParameterField.js');
 const fields=(['scaleX','scaleY'] as const).map(axis=><ParameterField key={axis} parameter={{kind:'number',basicProperty:axis,label:axis,default:1}} value={1} contextKey={axis} testId={axis} onCommit={async()=>{}}/>);
 setLocale('zh-CN');render(<TransformFields scaleLinked onScaleLinkChange={()=>{}}>{fields}</TransformFields>);
 expect(screen.getByRole('group',{name:'缩放'})).toBeTruthy();
 act(()=>setLocale('en'));
 expect(screen.getByRole('group',{name:'Scale'})).toBeTruthy();
 expect(screen.getByRole('button',{name:'Unlink scale axes'})).toBeTruthy();
});
});

describe("window-blur", () => {
const blur=()=>{const event=new FocusEvent('blur');Object.defineProperty(event,'currentTarget',{value:window});return event;};
afterEach(()=>{document.body.replaceChildren();});
it('treats focus moving into a frame on the page as staying in Studio',()=>{
 const frame=document.createElement('iframe');frame.tabIndex=0;document.body.append(frame);frame.focus();
 expect(document.activeElement).toBe(frame);
 expect(blurLeftPage(blur())).toBe(false);
});
it('treats other window blurs as leaving the page',()=>{
 const button=document.createElement('button');document.body.append(button);button.focus();
 expect(blurLeftPage(blur())).toBe(true);
 button.blur();
 expect(blurLeftPage(blur())).toBe(true);
});
});
