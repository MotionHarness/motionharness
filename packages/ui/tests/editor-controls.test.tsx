// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {Dial} from '../src/components/dial.js';
import {Meter} from '../src/components/meter.js';
import {Notice} from '../src/components/notice.js';
import {Panel} from '../src/components/panel.js';
import {PanelSection} from '../src/components/panel-section.js';
import {ColorPicker} from '../src/components/swatch.js';

afterEach(cleanup);
it('adjusts a standalone dial and commits once, with Escape restoring the host value',()=>{
 const commit=vi.fn(),cancel=vi.fn();
 function Harness(){const [value,setValue]=useState(10);return <Dial label="角度" value={value} min={0} max={20} adjust={(value,delta,fine)=>Math.max(0,Math.min(20,value+delta*(fine ? .1 : 1)))} onBegin={()=>{}} onChange={setValue} onCommit={commit} onCancel={()=>{setValue(10);cancel();}}/>;}
 render(<Harness/>);const dial=screen.getByRole('spinbutton',{name:'角度'});
 fireEvent.keyDown(dial,{key:'ArrowUp',shiftKey:true});fireEvent.keyUp(dial,{key:'ArrowUp'});
 expect(dial.getAttribute('aria-valuenow')).toBe('10.1');expect(commit).toHaveBeenCalledOnce();
 fireEvent.keyDown(dial,{key:'End'});fireEvent.keyDown(dial,{key:'Escape'});fireEvent.keyUp(dial,{key:'End'});
 expect(dial.getAttribute('aria-valuenow')).toBe('10');expect(commit).toHaveBeenCalledOnce();expect(cancel).toHaveBeenCalled();
});
it('reports finite meter bounds and clamps invalid or excessive samples',()=>{
 const view=render(<Meter label="L" value={-30}/>),meter=screen.getByRole('meter',{name:'L'});
 expect(meter.querySelectorAll('[data-lit]')).toHaveLength(9);
 view.rerender(<Meter label="L" value={100}/>);expect(meter.getAttribute('aria-valuenow')).toBe('0');expect(meter.querySelectorAll('[data-lit]')).toHaveLength(18);
 view.rerender(<Meter label="L" value={-Infinity} valueText="−∞ dBFS"/>);expect(meter.getAttribute('aria-valuenow')).toBe('-60');expect(meter.querySelectorAll('[data-lit]')).toHaveLength(0);
});
it('retains mounted form drafts while a controlled panel collapses',()=>{
 function Harness(){const [open,setOpen]=useState(true);return <PanelSection title="参数" open={open} onOpenChange={setOpen}><input aria-label="草稿" defaultValue="初始"/></PanelSection>;}
 render(<Harness/>);const input=screen.getByRole('textbox',{name:'草稿'}),heading=screen.getByText('参数'),details=heading.closest('details')!;
 fireEvent.change(input,{target:{value:'正在输入'}});fireEvent.click(heading);expect(details.open).toBe(false);expect(input.isConnected).toBe(true);
 fireEvent.click(heading);expect(details.open).toBe(true);expect(screen.getByRole('textbox',{name:'草稿'})).toBe(input);expect((input as HTMLInputElement).value).toBe('正在输入');
});
it('keeps controlled panel state when the host declines a toggle',()=>{
 const change=vi.fn();render(<PanelSection title="受控参数" open onOpenChange={change}>内容</PanelSection>);
 const heading=screen.getByText('受控参数');fireEvent.click(heading);expect(change).toHaveBeenCalledWith(false);expect(heading.closest('details')!.open).toBe(true);
});
it('exposes error details and an explicitly labeled dismiss action without a Studio provider',()=>{
 const dismiss=vi.fn();render(<Notice tone="error" title="保存失败" dismissLabel="关闭提示" onDismiss={dismiss}><p>重试后继续编辑</p></Notice>);
 expect(screen.getByRole('alert').textContent).toContain('保存失败');fireEvent.click(screen.getByRole('button',{name:'关闭提示'}));expect(dismiss).toHaveBeenCalledOnce();
});

it('applies a content panel to the existing semantic element',()=>{
 render(<Panel asChild><section aria-label="资料">昵称</section></Panel>);
 const panel=screen.getByRole('region',{name:'资料'});
 expect(panel.tagName).toBe('SECTION');
 expect(panel.hasAttribute('data-mh-ui-panel')).toBe(true);
});

it('keeps the palette picker backed by a labeled native color input',()=>{
 const change=vi.fn();
 const {rerender}=render(<ColorPicker aria-label="自定义色" defaultValue="#ed6415" selected onChange={event=>change(event.target.value)}/>);
 const input=screen.getByLabelText('自定义色');
 expect(input.getAttribute('type')).toBe('color');
 expect(input.closest('[data-slot="color-picker"]')?.hasAttribute('data-selected')).toBe(true);
 fireEvent.change(input,{target:{value:'#3377ff'}});
 expect(change).toHaveBeenCalledWith('#3377ff');
 rerender(<ColorPicker aria-label="自定义色" defaultValue="#ed6415" disabled/>);
 expect((input as HTMLInputElement).disabled).toBe(true);
});
