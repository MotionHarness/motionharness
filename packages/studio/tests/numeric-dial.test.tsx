// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NumericEditor } from '../src/components/parameters/NumericEditor.js';
import { ParameterField } from '../src/components/parameters/ParameterField.js';
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function pointer(target: HTMLElement, type: string, x: number, y = 100, shiftKey = false) {
  Object.assign(target, { setPointerCapture: vi.fn(), hasPointerCapture: () => type !== 'lostpointercapture', releasePointerCapture: vi.fn() });
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, shiftKey });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  fireEvent(target, event);
}

it('previews unbounded rotation through the shared input and commits once on release', async () => {
  const commit = vi.fn(async () => {}), preview = vi.fn();
  render(<NumericEditor label="旋转" value={725} contextKey="a" dial="rotation" unit="°" onPreview={preview} onCommit={commit}/>);
  const dial = screen.getByRole('spinbutton', { name: '旋转旋钮' });
  pointer(dial, 'pointerdown', 100);
  pointer(dial, 'pointermove', 120);
  expect(preview).toHaveBeenLastCalledWith(735);
  expect((screen.getByRole('spinbutton', { name: '旋转' }) as HTMLInputElement).value).toBe('735');
  expect(commit).not.toHaveBeenCalled();
  pointer(dial, 'pointerup', 120);
  fireEvent.blur(dial);
  await waitFor(() => expect(commit).toHaveBeenCalledExactlyOnceWith(735));
});

it('cancels pointer edits on Escape, lost capture, reset and context changes', () => {
  const commit = vi.fn(async () => {}), preview = vi.fn();
  const props = {label:'缩放',value:100,contextKey:'a',resetToken:0,dial:'scale' as const,onCommit:commit,onPreview:preview};
  const view = render(<NumericEditor {...props}/>);
  const dial = screen.getByRole('spinbutton', {name:'缩放旋钮'});
  for (const cancel of ['Escape', 'lostpointercapture', 'pointercancel']) {
    pointer(dial, 'pointerdown', 100); pointer(dial, 'pointermove', 120);
    if (cancel === 'Escape') fireEvent.keyDown(dial, {key:cancel}); else pointer(dial, cancel, 120);
    pointer(dial, 'pointerup', 120);
    expect(preview).toHaveBeenLastCalledWith(undefined);
    expect((screen.getByRole('spinbutton', {name:'缩放'}) as HTMLInputElement).value).toBe('100');
  }
  pointer(dial, 'pointerdown', 100); pointer(dial, 'pointermove', 120);
  view.rerender(<NumericEditor {...props} resetToken={1}/>);
  pointer(dial, 'pointermove', 150); pointer(dial, 'pointerup', 150);
  pointer(dial, 'pointerdown', 100); pointer(dial, 'pointermove', 120);
  view.rerender(<NumericEditor {...props} value={200} contextKey="b" resetToken={1}/>);
  pointer(dial, 'pointermove', 150); pointer(dial, 'pointerup', 150);
  expect(commit).not.toHaveBeenCalled();
  expect((screen.getByRole('spinbutton', {name:'缩放'}) as HTMLInputElement).value).toBe('200');
});

it('supports fine keyboard adjustment, cancellation, and field-defined limits', async () => {
  const commit = vi.fn(async () => {});
  render(<NumericEditor label="缩放" value={100} contextKey="a" min={1} max={200} dial="scale" onCommit={commit}/>);
  const dial=screen.getByRole('spinbutton',{name:'缩放旋钮'});
  fireEvent.keyDown(dial,{key:'ArrowRight',shiftKey:true});
  fireEvent.keyDown(dial,{key:'ArrowRight',shiftKey:true});
  fireEvent.keyUp(dial,{key:'ArrowRight'});
  await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(100.2));
  fireEvent.keyDown(dial,{key:'End'});
  fireEvent.keyDown(dial,{key:'Escape'});
  fireEvent.keyUp(dial,{key:'End'});
  expect(commit).toHaveBeenCalledTimes(1);
  pointer(dial,'pointerdown',100);pointer(dial,'pointermove',500);pointer(dial,'pointerup',500);
  await waitFor(()=>expect(commit).toHaveBeenLastCalledWith(200));
});

it('keeps partial edits shared when moving between number and dial; a plain click never saves', () => {
  const commit = vi.fn(async()=>{});
  render(<NumericEditor label="旋转" value={10} contextKey="a" dial="rotation" onCommit={commit}/>);
  const dial=screen.getByRole('spinbutton',{name:'旋转旋钮'}),input=screen.getByRole('spinbutton',{name:'旋转'});
  act(()=>input.focus());fireEvent.change(input,{target:{value:'20'}});
  act(()=>dial.focus());
  expect(commit).not.toHaveBeenCalled();
  fireEvent.keyDown(dial,{key:'Escape'});
  pointer(dial,'pointerdown',100);pointer(dial,'pointerup',100);
  expect(commit).not.toHaveBeenCalled();
});

it('cancels when editing locks and keeps failed commits visible for correction', async () => {
  const commit=vi.fn(async()=>{throw new Error('Host refused');});
  const props={label:'旋转',value:10,contextKey:'a',dial:'rotation' as const,onCommit:commit};
  const view=render(<NumericEditor {...props}/>),dial=screen.getByRole('spinbutton',{name:'旋转旋钮'});
  pointer(dial,'pointerdown',100);pointer(dial,'pointermove',120);
  view.rerender(<NumericEditor {...props} disabled/>);
  pointer(dial,'pointerup',120);expect(commit).not.toHaveBeenCalled();
  view.rerender(<NumericEditor {...props}/>);
  fireEvent.keyDown(dial,{key:'ArrowUp'});fireEvent.keyUp(dial,{key:'ArrowUp'});
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Host refused'));
  expect((screen.getByRole('spinbutton',{name:'旋转'}) as HTMLInputElement).value).toBe('11');
  fireEvent.click(screen.getByRole('button',{name:'取消修改'}));
  expect((screen.getByRole('spinbutton',{name:'旋转'}) as HTMLInputElement).value).toBe('10');
});

it('retains a typed value when clicking the dial and starts fresh after returning to numeric input', async () => {
  const commit=vi.fn(async()=>{});
  render(<NumericEditor label="旋转" value={10} contextKey="a" dial="rotation" onCommit={commit}/>);
  const input=screen.getByRole('spinbutton',{name:'旋转'}),dial=screen.getByRole('spinbutton',{name:'旋转旋钮'});
  act(()=>input.focus());fireEvent.change(input,{target:{value:'20'}});
  pointer(dial,'pointerdown',100);pointer(dial,'pointerup',100);
  await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(20));
  fireEvent.keyDown(dial,{key:'ArrowUp'});
  act(()=>input.focus());fireEvent.change(input,{target:{value:'30'}});
  act(()=>dial.focus());fireEvent.keyDown(dial,{key:'ArrowUp'});fireEvent.keyUp(dial,{key:'ArrowUp'});
  await waitFor(()=>expect(commit).toHaveBeenLastCalledWith(31));
});

it('adds dials only to scale, rotation and skew, preserving percentage conversion', async () => {
  const commit=vi.fn(async()=>{});
  const field=(basicProperty:'scaleX'|'rotation'|'opacity'|'skew')=><ParameterField parameter={{kind:'number',basicProperty,label:basicProperty,default:1}} value={1} contextKey="a" testId={basicProperty} onCommit={commit}/>;
  render(<>{field('scaleX')}{field('rotation')}{field('opacity')}{field('skew')}</>);
  expect(screen.getAllByRole('spinbutton',{name:/旋钮/})).toHaveLength(3);
  const dial=screen.getByRole('spinbutton',{name:'scaleX旋钮'});
  fireEvent.keyDown(dial,{key:'ArrowRight'});fireEvent.keyUp(dial,{key:'ArrowRight'});
  await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(1.01, {scaleLinked:true}));
});

it('links scale by default and lets the same pair be edited independently after unlocking', async()=>{
 const {ParameterGroup}=await import('../src/components/parameters/ParameterGroup.js');
 const commit=vi.fn(async()=>{});
 render(<ParameterGroup label="layer" instanceId="id" onReset={async()=>{}}>{(['scaleX','scaleY'] as const).map(axis=><ParameterField key={axis} parameter={{kind:'number',basicProperty:axis,label:axis,default:1}} value={1} contextKey={axis} testId={axis} onCommit={commit}/>)}</ParameterGroup>);
 const lock=screen.getByRole('button',{name:'解锁缩放比例'});
 expect(lock.getAttribute('aria-pressed')).toBe('true');
 const dial=screen.getByRole('spinbutton',{name:'scaleX旋钮'});
 fireEvent.keyDown(dial,{key:'ArrowUp'});fireEvent.keyUp(dial,{key:'ArrowUp'});
 await waitFor(()=>expect(commit).toHaveBeenLastCalledWith(1.01,{scaleLinked:true}));
 fireEvent.click(lock);
 expect(screen.getByRole('button',{name:'锁定缩放比例'}).getAttribute('aria-pressed')).toBe('false');
 fireEvent.keyDown(dial,{key:'ArrowUp'});fireEvent.keyUp(dial,{key:'ArrowUp'});
 await waitFor(()=>expect(commit).toHaveBeenLastCalledWith(1.01,{scaleLinked:false}));
});

it('passes the current scale link state when either reset button is clicked',async()=>{
 const {ParameterGroup}=await import('../src/components/parameters/ParameterGroup.js');
 const reset=vi.fn(async()=>{});
 render(<ParameterGroup label="layer" instanceId="id" onReset={async()=>{}}>{(['scaleX','scaleY'] as const).map(axis=><ParameterField key={axis} parameter={{kind:'number',basicProperty:axis,label:axis,default:1}} value={2} contextKey={axis} testId={axis} onCommit={async()=>{}} onReset={reset}/>)}</ParameterGroup>);
 for(const axis of ['scaleX','scaleY']){
  fireEvent.click(screen.getByRole('button',{name:`重置${axis}`}));
  await waitFor(()=>expect(reset).toHaveBeenLastCalledWith({scaleLinked:true}));
 }
 fireEvent.click(screen.getByRole('button',{name:'解锁缩放比例'}));
 fireEvent.click(screen.getByRole('button',{name:'重置scaleX'}));
 await waitFor(()=>expect(reset).toHaveBeenLastCalledWith({scaleLinked:false}));
});
