// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Button} from '../src/components/button.js';
import {ButtonGroup} from '../src/components/button-group.js';
import {ControlFrame} from '../src/components/control-frame.js';
import {Input} from '../src/components/input.js';
import {RangeInput} from '../src/components/slider.js';
import {Fader} from '../src/components/fader.js';

beforeEach(()=>vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('keeps native tab order and activation across disabled group members',async()=>{
 const action=vi.fn(),user=userEvent.setup();
 render(<ButtonGroup aria-label="操作"><Button onClick={action}>添加</Button><Button disabled>禁用</Button><Button>设置</Button></ButtonGroup>);
 await user.tab();expect(document.activeElement).toBe(screen.getByRole('button',{name:'添加'}));
 await user.keyboard('{Enter}');expect(action).toHaveBeenCalledOnce();
 await user.tab();expect(document.activeElement).toBe(screen.getByRole('button',{name:'设置'}));
});
it('keeps compound readouts editable and preserves native submission and tab order',async()=>{
 const user=userEvent.setup(),action=vi.fn();
 const ui=render(<form><ButtonGroup size="sm" aria-label="编辑"><Button type="button" size="icon-sm" onClick={action}>锁头</Button><Button disabled>不可用</Button></ButtonGroup><ControlFrame size="sm" aria-label="监听"><Input name="gain" aria-label="音量" defaultValue="-6"/><Input name="ignored" aria-label="禁用音量" disabled defaultValue="0"/></ControlFrame><Button type="button">完成</Button></form>);
 await user.tab();await user.keyboard('{Enter}');expect(action).toHaveBeenCalledOnce();
 await user.tab();expect(document.activeElement).toBe(screen.getByRole('textbox',{name:'音量'}));
 await user.clear(document.activeElement as HTMLElement);await user.type(screen.getByRole('textbox',{name:'音量'}),'-12');
 await user.tab();expect(document.activeElement).toBe(screen.getByRole('button',{name:'完成'}));
 const data=new FormData(ui.container.querySelector('form')!);expect(data.get('gain')).toBe('-12');expect(data.has('ignored')).toBe(false);
});

it('keeps controlled fader keyboard stepping and bounds',()=>{
 const commit=vi.fn();
 function Harness(){const [value,setValue]=useState([4]);return <Fader aria-label="缩放" min={0} max={5} step={1} value={value} onValueChange={setValue} onValueCommit={commit}/>;}
 render(<Harness/>);const slider=screen.getByRole('slider',{name:'缩放'});
 fireEvent.keyDown(slider,{key:'ArrowRight'});expect(slider.getAttribute('aria-valuenow')).toBe('5');
 expect(commit).toHaveBeenLastCalledWith([5]);
 fireEvent.keyDown(slider,{key:'ArrowRight'});expect(slider.getAttribute('aria-valuenow')).toBe('5');
 fireEvent.keyDown(slider,{key:'Home'});expect(slider.getAttribute('aria-valuenow')).toBe('0');
 expect(commit).toHaveBeenLastCalledWith([0]);
});

it('submits fader values and skips disabled faders in native tab order',async()=>{
 const user=userEvent.setup();
 const {container}=render(<form><Fader aria-label="缩放" name="zoom" defaultValue={[3]} min={0} max={6}/><Fader aria-label="禁用缩放" defaultValue={[2]} disabled/><Button>完成</Button></form>);
 await user.tab();expect(document.activeElement).toBe(screen.getByRole('slider',{name:'缩放'}));
 await user.keyboard('{ArrowRight}');
 await user.tab();expect(document.activeElement).toBe(screen.getByRole('button',{name:'完成'}));
 const data=new FormData(container.querySelector('form')!);
 expect(data.get('zoom')).toBe('4');expect(screen.getByRole('slider',{name:'禁用缩放'}).getAttribute('aria-valuenow')).toBe('2');
});

it('preserves native range form values and disabled submission behavior',()=>{
 const {container}=render(<form><RangeInput appearance="fader" aria-label="强度" name="amount" min={0} max={1} step={.01} defaultValue={.4}/><RangeInput aria-label="禁用强度" name="locked" defaultValue={.8} disabled/></form>);
 fireEvent.change(screen.getByRole('slider',{name:'强度'}),{target:{value:'.73'}});
 const data=new FormData(container.querySelector('form')!);
 expect(data.get('amount')).toBe('.73');expect(data.has('locked')).toBe(false);
});
