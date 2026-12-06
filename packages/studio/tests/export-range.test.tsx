// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dialog, DialogContent } from '@motionharness/ui/dialog';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { ExportSettingsDialog, type ExportOptions, type ExportSettingsDraft } from '../src/components/history/ExportSettingsDialog.js';
import { exportDurationFromInputs, exportSampleTime, readExportRange } from '../src/studio/export-range.js';
import type { ReactNode } from 'react';
import { setLocale } from '@motionharness/core/i18n';

function Wrapper({ children }: { children: ReactNode }) { return <StudioThemeProvider><Dialog open><DialogContent>{children}</DialogContent></Dialog></StudioThemeProvider>; }
const settings = { width: 640, height: 360, fps: 30, duration: 10 };
const plan = async (request: ExportOptions) => ({ request, frameCount: Math.ceil(request.duration * request.fps), encodedDuration: request.duration, targetBitrate: null, estimatedBytes: null });
const slider = (name: string) => screen.getByRole('slider', { name });
const value = (name: string) => Number(slider(name).getAttribute('aria-valuenow'));
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
function edit(name:string,value:string){const element=field(name);fireEvent.focus(element);fireEvent.change(element,{target:{value}});fireEvent.blur(element);}
function mount(props: Partial<Parameters<typeof ExportSettingsDialog>[0]> = {}) {
  return render(<ExportSettingsDialog format="mp4" settings={settings} time={1} close={() => {}} plan={plan} start={async () => {}} {...props} />, { wrapper: Wrapper });
}
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 100, y: 0, left: 100, top: 0, width: 500, height: 48, right: 600, bottom: 48, toJSON() {} }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setLocale('zh-CN'); });

it('links confirmed range inputs and pointer handles without moving the opposite endpoint',async()=>{
 const start=vi.fn(async()=>{});mount({start});edit('导出起点（秒）','2');edit('导出终点（秒）','7');
 const left=slider('导出起点');fireEvent.pointerDown(left,{button:0,clientX:191});
 expect(value('导出起点')).toBe(2);fireEvent.pointerMove(left,{clientX:241});fireEvent.pointerUp(left,{clientX:241});
 expect(field('导出起点（秒）').value).toBe('3');expect(value('导出终点')).toBe(7);expect(value('导出预览位置')).toBe(3);
 const right=slider('导出终点');fireEvent.pointerDown(right,{button:0,clientX:459});fireEvent.pointerMove(right,{clientX:409});fireEvent.pointerUp(right,{clientX:409});
 expect(value('导出起点')).toBe(3);expect(field('导出终点（秒）').value).toBe('6');expect(value('导出预览位置')).toBeCloseTo(6-1/30);
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({start:3,duration:3}),undefined));
});
it.each([
 { input:'导出起点（秒）',draft:'2',handle:'导出终点',from:600,to:500,start:2,end:8 },
 { input:'导出终点（秒）',draft:'8',handle:'导出起点',from:100,to:150,start:1,end:8 },
 { input:'导出起点（秒）',draft:'2',handle:'导出起点',from:100,to:150,start:3,end:10 },
 { input:'导出终点（秒）',draft:'8',handle:'导出终点',from:600,to:550,start:0,end:7 },
])('commits $input before capturing a drag on $handle',async test=>{
 const start=vi.fn(async()=>{});mount({start});
 const input=field(test.input);act(()=>input.focus());fireEvent.change(input,{target:{value:test.draft}});
 const handle=slider(test.handle);fireEvent.pointerDown(handle,{button:0,clientX:test.from});
 fireEvent.pointerMove(handle,{clientX:test.to});fireEvent.pointerUp(handle,{clientX:test.to});
 expect(value('导出起点')).toBe(test.start);expect(value('导出终点')).toBe(test.end);
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));
 await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({start:test.start,duration:test.end-test.start}),undefined));
});
it('scrubs the full composition independently without recalculating the export plan',async()=>{
 const check=vi.fn(plan);mount({plan:check});edit('导出起点（秒）','2');edit('导出终点（秒）','4');
 await waitFor(()=>expect(check).toHaveBeenCalled());const count=check.mock.calls.length,cursor=slider('导出预览位置');
 fireEvent.pointerDown(cursor,{button:0,clientX:550});fireEvent.pointerUp(cursor,{clientX:550});
 expect(value('导出预览位置')).toBe(9);expect(value('导出起点')).toBe(2);expect(value('导出终点')).toBe(4);expect(check.mock.calls).toHaveLength(count);
 fireEvent.keyDown(cursor,{key:'Home'});expect(value('导出预览位置')).toBe(0);
});
it('prevents crossing and out-of-bounds trimming while preserving manually entered sub-frame selections',()=>{
 mount();edit('导出起点（秒）','2.5');edit('导出终点（秒）','3.5');
 fireEvent.keyDown(slider('导出终点'),{key:'Home'});expect(value('导出终点')).toBeCloseTo(2.5+1/30);expect(value('导出起点')).toBe(2.5);
 fireEvent.keyDown(slider('导出起点'),{key:'Home'});expect(value('导出起点')).toBe(0);
 fireEvent.keyDown(slider('导出终点'),{key:'End'});expect(value('导出终点')).toBe(10);
 fireEvent.keyDown(slider('导出起点'),{key:'ArrowRight'});expect(value('导出起点')).toBeCloseTo(1/30);
 edit('导出起点（秒）','1');edit('导出终点（秒）','1.01');fireEvent.keyDown(slider('导出起点'),{key:'End'});
 expect(value('导出起点')).toBe(1);expect(value('导出终点')).toBe(1.01);
});
it('retains incomplete drafts and the last valid selection across remount, then commits a valid correction',async()=>{
 const draft:{current:ExportSettingsDraft|undefined}={current:undefined},start=vi.fn(async()=>{});const ui=mount({draft,start});
 edit('导出终点（秒）','6');fireEvent.change(field('导出起点（秒）'),{target:{value:''}});
 expect(screen.queryByRole('alert')).toBeNull();expect(value('导出终点')).toBe(6);ui.unmount();mount({draft,start});
 expect(field('导出起点（秒）').value).toBe('');expect(value('导出起点')).toBe(0);expect(value('导出终点')).toBe(6);
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));expect(screen.getByRole('alert')).toBeTruthy();expect(start).not.toHaveBeenCalled();
 edit('导出起点（秒）','2');expect(value('导出起点')).toBe(2);expect(value('导出终点')).toBe(6);
});
it('retains the independent cursor on remount and links PNG time in both directions',async()=>{
 const draft:{current:ExportSettingsDraft|undefined}={current:undefined};const ui=mount({draft});
 edit('导出起点（秒）','2');edit('导出终点（秒）','5');fireEvent.keyDown(slider('导出预览位置'),{key:'Home'});ui.unmount();mount({draft});
 expect(value('导出预览位置')).toBe(0);expect(value('导出起点')).toBe(2);expect(value('导出终点')).toBe(5);
 const scrollIntoView=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'scrollIntoView');
 Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{value:vi.fn(),configurable:true});
 try{
  fireEvent.keyDown(screen.getByRole('combobox',{name:'输出格式'}),{key:'ArrowDown'});
  fireEvent.keyDown(await screen.findByRole('option',{name:'PNG · 单帧'}),{key:'Enter'});
 }finally{
  if(scrollIntoView)Object.defineProperty(HTMLElement.prototype,'scrollIntoView',scrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype,'scrollIntoView');
 }
 expect(screen.queryByRole('slider',{name:'导出起点'})).toBeNull();
 fireEvent.keyDown(slider('导出预览位置'),{key:'End'});expect(field('画面时间（秒）').value).toBe('10');
 edit('画面时间（秒）','6.75');expect(value('导出预览位置')).toBe(6.75);
});

it('locks all gestures while preparing an export and cancels an active drag', async () => {
  let finish!: () => void;
  const start = vi.fn(() => new Promise<void>(resolve => { finish = resolve; })); mount({ start });
  const cursor = slider('导出预览位置');
  fireEvent.pointerDown(cursor, { button: 0, clientX: 250 });
  fireEvent.click(screen.getByRole('button', { name: '开始导出' }));
  await waitFor(() => expect(start).toHaveBeenCalled());
  fireEvent.pointerMove(cursor, { clientX: 550 }); fireEvent.keyDown(cursor, { key: 'End' });
  expect(value('导出预览位置')).toBe(3); expect(cursor.getAttribute('aria-disabled')).toBe('true');
  expect(slider('导出起点').hasAttribute('disabled')).toBe(true);
  finish(); await waitFor(() => expect(cursor.getAttribute('aria-disabled')).toBe('false'));
});

it('shows the last sampled frame for arbitrary starts, fractional durations and sub-frame selections', () => {
  expect(exportSampleTime({ start: 2.5, end: 6.4 }, 30)).toBeCloseTo(2.5 + 116 / 30);
  expect(exportSampleTime({ start: .123, end: .133 }, 30)).toBe(.123);
  expect(exportSampleTime({ start: .123, end: 1.234 }, 24)).toBeCloseTo(.123 + 26 / 24);
  expect(readExportRange('1', 'NaN', 10)).toBeUndefined();
  expect(readExportRange('10', '1', 10)).toBeUndefined();
  expect(exportSampleTime({ start: 1, end: 2 }, 1e-320)).toBe(1);
  expect(exportSampleTime({ start: 1, end: 2 }, 1e308)).toBe(1);
  const range = { start: .41501, end: 1.234567 };
  expect(exportSampleTime(range, 30, .415)).toBe(range.start);
  expect(exportSampleTime(range, 30, .5)).toBeCloseTo(range.start + 2 / 30);
  expect(exportSampleTime(range, 30, 2)).toBe(exportSampleTime(range, 30));
});

it('preserves the precision of decimal and scientific endpoint input without subtraction artifacts', () => {
  expect(exportDurationFromInputs('2','2.01')).toBe('0.01');
  expect(exportDurationFromInputs('1.23e-3','1.24e-3')).toBe('0.00001');
  expect(exportDurationFromInputs('1e-120','2e-120')).toBe('1e-120');
  expect(exportDurationFromInputs('3','2.5')).toBe('-0.5');
  expect(exportDurationFromInputs('','2')).toBe('');
  expect(exportDurationFromInputs('2','Infinity')).toBe('');
});

it('localizes the range controls and keeps keyboard gestures inside the export dialog', () => {
  mount(); act(() => setLocale('en'));
  expect(screen.getByRole('region', { name: 'Export range preview' })).toBeTruthy();
  const background = vi.fn(); window.addEventListener('keydown', background);
  try {
    fireEvent.keyDown(slider('Export start'), { key: 'ArrowRight' });
    expect(value('Export start')).toBeCloseTo(1 / 30);
    expect(background).not.toHaveBeenCalled();
  } finally { window.removeEventListener('keydown', background); }
});

it('jogs with horizontal numeric dragging and Shift precision, then springs home without resetting time', () => {
  mount();
  const wheel = screen.getByRole('spinbutton', { name: '预览微调转轮' });
  fireEvent.pointerDown(wheel, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(document, { clientX: 100, clientY: 200 });
  expect(value('导出预览位置')).toBe(1);
  fireEvent.pointerMove(document, { clientX: 104, clientY: 100 });
  expect(value('导出预览位置')).toBeCloseTo(1 + 2 / 30);
  fireEvent.pointerMove(document, { clientX: 124, clientY: 100, shiftKey: true });
  expect(value('导出预览位置')).toBeCloseTo(1.1);
  expect(wheel.style.getPropertyValue('--mh-ui-dial-angle')).not.toBe('0deg');
  fireEvent.pointerUp(document, { button: 0, clientX: 124 });
  expect(wheel.style.getPropertyValue('--mh-ui-dial-angle')).toBe('0deg');
  expect(wheel.closest('.studio-export-jog')?.hasAttribute('data-dragging')).toBe(false);
  expect(value('导出预览位置')).toBeCloseTo(1.1);
  expect(field('导出起点（秒）').value).toBe('0'); expect(field('导出终点（秒）').value).toBe('10');
  fireEvent.pointerDown(wheel, { button: 0, clientX: 200, clientY: 100 });
  fireEvent.pointerMove(document, { clientX: 196, clientY: 100 });
  fireEvent.pointerUp(document, { button: 0 });
  expect(value('导出预览位置')).toBeCloseTo(1.1 - 2 / 30);
});

it('cancels jog previews on Escape and window blur while retaining the export dialog', () => {
  mount(); const wheel = screen.getByRole('spinbutton', { name: '预览微调转轮' });
  for (const cancel of [() => fireEvent.keyDown(wheel, { key: 'Escape' }), () => fireEvent(window, new Event('blur'))]) {
    fireEvent.pointerDown(wheel, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(document, { clientX: 160, clientY: 100 }); expect(value('导出预览位置')).toBe(2);
    cancel(); expect(value('导出预览位置')).toBe(1);
    expect(wheel.style.getPropertyValue('--mh-ui-dial-angle')).toBe('0deg');
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.pointerMove(document, { clientX: 200, clientY: 100 }); expect(value('导出预览位置')).toBe(1);
  }
});

it('keeps the jog wheel linked to PNG time, with bounded frame-by-frame keyboard navigation', () => {
  mount({ format: 'png' }); const wheel = screen.getByRole('spinbutton', { name: '预览微调转轮' });act(()=>wheel.focus());
  fireEvent.keyDown(wheel, { key: 'Home' }); expect(field('画面时间（秒）').value).toBe('0');
  fireEvent.keyDown(wheel, { key: 'ArrowLeft' }); expect(field('画面时间（秒）').value).toBe('0');
  fireEvent.keyDown(wheel, { key: 'ArrowRight' }); expect(Number(field('画面时间（秒）').value)).toBe(.033);
  fireEvent.keyDown(wheel, { key: 'PageUp' }); expect(value('导出预览位置')).toBeCloseTo(11 / 30);
  fireEvent.keyDown(wheel, { key: 'End' }); expect(field('画面时间（秒）').value).toBe('10');
  fireEvent.keyDown(wheel, { key: 'ArrowRight' }); expect(field('画面时间（秒）').value).toBe('10');
  fireEvent.pointerDown(wheel, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(document, { clientX: 200, clientY: 100 }); fireEvent.pointerUp(document, { button: 0 });
  expect(field('画面时间（秒）').value).toBe('10'); expect(wheel.style.getPropertyValue('--mh-ui-dial-angle')).toBe('0deg');
});

it('locks and recenters an active wheel before export without changing the submitted PNG time', async () => {
  let finish!: () => void; const start = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  mount({ format: 'png', start }); const wheel = screen.getByRole('spinbutton', { name: '预览微调转轮' });
  fireEvent.pointerDown(wheel, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(document, { clientX: 160, clientY: 100 });
  fireEvent.click(screen.getByRole('button', { name: '开始导出' }));
  await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({ start: 2 }), undefined));
  expect(wheel.hasAttribute('disabled')).toBe(true); expect(wheel.style.getPropertyValue('--mh-ui-dial-angle')).toBe('0deg');
  fireEvent.pointerMove(document, { clientX: 300, clientY: 100 }); expect(field('画面时间（秒）').value).toBe('2');
  finish(); await waitFor(() => expect(wheel.hasAttribute('disabled')).toBe(false));
});

it('rounds only the unfocused display and submits the original precision after focus and blur',async()=>{
 const start=vi.fn(async()=>{});mount({start});edit('导出起点（秒）','0.123456');edit('导出终点（秒）','1.234567');
 expect(field('导出起点（秒）').value).toBe('0.123');expect(value('导出起点')).toBe(.123456);
 fireEvent.focus(field('导出起点（秒）'));expect(field('导出起点（秒）').value).toBe('0.123456');fireEvent.blur(field('导出起点（秒）'));
 fireEvent.click(screen.getByRole('button',{name:'开始导出'}));await waitFor(()=>expect(start).toHaveBeenCalledWith(expect.objectContaining({start:.123456,duration:1.111111}),undefined));
});
it('discards an edit on Escape and confirms Enter without submitting',()=>{
 const start=vi.fn(async()=>{});mount({start});const input=field('导出起点（秒）');
 act(()=>input.focus());fireEvent.change(input,{target:{value:'2'}});fireEvent.keyDown(input,{key:'Escape'});
 expect(input.value).toBe('0');expect(value('导出起点')).toBe(0);expect(screen.getByRole('dialog')).toBeTruthy();
 act(()=>input.focus());fireEvent.change(input,{target:{value:'2'}});fireEvent.keyDown(input,{key:'Enter'});
 expect(value('导出起点')).toBe(2);expect(start).not.toHaveBeenCalled();
});
