// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {UiProvider} from '@motionharness/ui/provider';
import {InfoHelp} from '../src/components/common/InfoHelp.js';
import {AudioMonitor} from '../src/components/timeline/AudioMonitor.js';
import {useState} from 'react';
afterEach(()=>{cleanup();vi.useRealTimers();});
it('opens snapping on hover without taking focus and supports keyboard open/close',async()=>{
 const user=userEvent.setup(),change=vi.fn();const ui=render(<UiProvider><input aria-label="Other"/><InfoHelp label="Timeline help" description="Edit time"><label><input type="checkbox" onChange={change}/>Snap to frames</label></InfoHelp></UiProvider>);
 const other=ui.getByLabelText('Other');other.focus();const trigger=ui.getByRole('button',{name:'Timeline help'});
 fireEvent.mouseEnter(trigger);await ui.findByRole('checkbox');expect(document.activeElement).toBe(other);
 fireEvent.mouseLeave(ui.getByRole('dialog'));await waitFor(()=>expect(ui.queryByRole('checkbox')).toBeNull());expect(document.activeElement).toBe(other);
 fireEvent.mouseEnter(trigger);const checkbox=await ui.findByRole('checkbox');
 fireEvent.mouseEnter(ui.getByRole('dialog'));await user.click(checkbox);expect(change).toHaveBeenCalledTimes(1);
 await user.keyboard('{Escape}');await waitFor(()=>expect(ui.queryByRole('checkbox')).toBeNull());expect(document.activeElement).toBe(trigger);trigger.focus();await user.keyboard('{Enter}');await waitFor(()=>expect(document.activeElement).toBe(ui.getByRole('checkbox')));
 await user.keyboard('{Escape}');await waitFor(()=>expect(ui.queryByRole('checkbox')).toBeNull());expect(document.activeElement).toBe(trigger);
});
it('renders stereo peak levels as segments, retains dBFS semantics and stops polling on unmount',()=>{
 vi.useFakeTimers();const meter=vi.fn(()=>[.5,0]),setMonitorVolume=vi.fn();const ui=render(<UiProvider><AudioMonitor player={{meter,setMonitorVolume} as any} muted={false} onMutedChange={()=>{}}/></UiProvider>);
 act(()=>vi.advanceTimersByTime(80));expect(Number(ui.getByRole('meter',{name:'L'}).getAttribute('aria-valuenow'))).toBeCloseTo(-6.0206);expect(ui.getByRole('meter',{name:'R'}).getAttribute('aria-valuetext')).toBe('−∞ dBFS');expect(ui.container.querySelectorAll('[data-lit]')).toHaveLength(17);
 ui.unmount();const calls=meter.mock.calls.length;act(()=>vi.advanceTimersByTime(160));expect(meter).toHaveBeenCalledTimes(calls);
});
it('restores the player monitor volume when responsive layout moves the readout',()=>{
 let db=-9;const player={get monitorVolume(){return db;},meter:()=>[0,0],setMonitorVolume:(value:number)=>{db=value;}} as any;
 const first=render(<UiProvider><AudioMonitor player={player} muted={false} onMutedChange={()=>{}}/></UiProvider>);
 expect((first.getByRole('spinbutton',{name:'监听音量 (dB)'}) as HTMLInputElement).value).toBe('-9');
 first.unmount();db=-6;
 const second=render(<UiProvider><AudioMonitor player={player} muted={false} onMutedChange={()=>{}}/></UiProvider>);
 expect((second.getByRole('spinbutton',{name:'监听音量 (dB)'}) as HTMLInputElement).value).toBe('-6');
});
it('stops metering and retains volume across monitoring toggles',()=>{
 vi.useFakeTimers();const meter=vi.fn(()=>[.5,.25]),setMonitorVolume=vi.fn(),activate=vi.fn(async()=>{});
 function Monitor(){const [muted,setMuted]=useState(false);return <AudioMonitor player={{monitorVolume:-9,meter,setMonitorVolume,activate} as any} muted={muted} onMutedChange={setMuted}/>;}
 const ui=render(<UiProvider><Monitor/></UiProvider>),button=ui.getByRole('button',{name:'关闭监听'});
 act(()=>vi.advanceTimersByTime(80));expect(meter).toHaveBeenCalledOnce();
 fireEvent.click(button);expect(button.getAttribute('aria-pressed')).toBe('true');expect(button.title).toBe('开启监听');expect(activate).not.toHaveBeenCalled();
 expect(ui.getByRole('meter',{name:'L'}).getAttribute('aria-valuetext')).toBe('−∞ dBFS');
 act(()=>vi.advanceTimersByTime(800));expect(meter).toHaveBeenCalledOnce();
 expect((ui.getByRole('spinbutton',{name:'监听音量 (dB)'}) as HTMLInputElement).value).toBe('-9');expect(setMonitorVolume).not.toHaveBeenCalled();
 fireEvent.click(button);expect(activate).toHaveBeenCalledOnce();act(()=>vi.advanceTimersByTime(80));expect(meter).toHaveBeenCalledTimes(2);expect(button.getAttribute('aria-pressed')).toBe('false');
});
it('requests activation before enabling monitoring and leaves actual start failures to the transport',async()=>{
 const order:string[]=[],activate=vi.fn(()=>{order.push('resume');return Promise.reject(new Error('Device pending'));});
 const ui=render(<UiProvider><AudioMonitor player={{activate,monitorVolume:0,meter:()=>[0,0]} as any} muted onMutedChange={()=>{order.push('unmute');}}/></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'关闭监听'}));expect(order).toEqual(['resume','unmute']);
 await act(async()=>{});
});
it('uses the shared help tooltip on the volume field without taking editing focus',async()=>{
 const user=userEvent.setup(),ui=render(<UiProvider><AudioMonitor player={{monitorVolume:0,meter:()=>[0,0]} as any} muted={false} onMutedChange={()=>{}}/></UiProvider>);
 const field=ui.getByRole('spinbutton',{name:'监听音量 (dB)'});
 await user.hover(field);const tooltip=await ui.findByRole('tooltip');
 expect(tooltip.textContent).toContain('如果预览非常卡顿，可以试着点击监听栏的喇叭按钮关闭声音。');
 const help=ui.container.querySelector('[data-help-content]')??document.querySelector('[data-help-content]');
 expect(help?.classList.contains('studio-info-tooltip')).toBe(true);expect(help?.querySelector('[data-slot="tooltip-arrow"]')).toBeNull();
 await user.click(field);expect(document.activeElement).toBe(field);
 await user.keyboard('{Escape}');await waitFor(()=>expect(ui.queryByRole('tooltip')).toBeNull());
});
