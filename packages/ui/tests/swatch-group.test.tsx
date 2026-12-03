// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {UiProvider} from '../src/provider.js';
import {SwatchGroup} from '../src/components/swatch-group.js';

afterEach(cleanup);
const options=[{value:'#ff0000',label:'Red'},{value:'#00ff00',label:'Green'},{value:'#0000ff',label:'Blue'}];

it('chooses one colour as a radio group, moves with arrow keys and keeps telemetry ids',()=>{
 const change=vi.fn();
 render(<UiProvider><SwatchGroup label="Colour" value="#00FF00" options={options} onValueChange={change} telemetryId="pick.color"/></UiProvider>);
 const group=screen.getByRole('radiogroup',{name:'Colour'}),radios=screen.getAllByRole('radio');
 expect(group).toBeTruthy();
 expect(radios.map(radio=>radio.getAttribute('aria-checked'))).toEqual(['false','true','false']);
 expect(radios.map(radio=>radio.tabIndex)).toEqual([-1,0,-1]);
 expect(radios[0].getAttribute('data-telemetry-id')).toBe('pick.color');
 fireEvent.keyDown(radios[1],{key:'ArrowRight'});expect(change).toHaveBeenLastCalledWith('#0000ff');
 fireEvent.keyDown(radios[0],{key:'ArrowLeft'});expect(change).toHaveBeenLastCalledWith('#0000ff');
 fireEvent.click(radios[0]);expect(change).toHaveBeenLastCalledWith('#ff0000');
});

it('selects the custom slot for a colour outside the options, and can keep focus where it was',()=>{
 const change=vi.fn();
 render(<UiProvider><input aria-label="Note"/><SwatchGroup label="Colour" value="#123456" options={options} onValueChange={change} keepFocus
  custom={{label:'Custom colour',telemetryId:'pick.custom'}} name="Custom"/></UiProvider>);
 const custom=screen.getByLabelText('Custom colour');
 expect(custom.closest('[data-slot="swatch-custom"]')?.hasAttribute('data-selected')).toBe(true);
 expect(custom.getAttribute('data-telemetry-id')).toBe('pick.custom');
 expect(screen.getAllByRole('radio').every(radio=>radio.getAttribute('aria-checked')==='false')).toBe(true);
 expect(screen.getAllByRole('radio')[0].tabIndex).toBe(0);
 fireEvent.change(custom,{target:{value:'#abcdef'}});expect(change).toHaveBeenLastCalledWith('#abcdef');
 const field=screen.getByRole('textbox',{name:'Note'});field.focus();
 expect(fireEvent.mouseDown(screen.getAllByRole('radio')[2])).toBe(false);
 expect(screen.getByText('Custom')).toBeTruthy();
});

it('folds into one key that opens the same choice, and disables every slot together',()=>{
 const change=vi.fn();
 const view=render(<UiProvider><SwatchGroup data-collapsed="" label="Colour" value="#ff0000" options={options} onValueChange={change} collapse={{label:'Colours',telemetryId:'pick.menu'}}/></UiProvider>);
 const trigger=screen.getByRole('button',{name:'Colours'});
 expect(trigger.getAttribute('data-telemetry-id')).toBe('pick.menu');
 fireEvent.click(trigger);
 const popover=document.querySelector('[data-swatch-popover]')!;
 expect(popover.getAttribute('data-slot')).toBe('popover-content');
 fireEvent.click(popover.querySelectorAll('[role="radio"]')[2]);
 expect(change).toHaveBeenLastCalledWith('#0000ff');
 expect(document.querySelector('[data-swatch-popover]')).toBeNull();
 view.rerender(<UiProvider><SwatchGroup label="Colour" value="#ff0000" options={options} onValueChange={change} disabled custom={{label:'Custom colour'}} collapse={{label:'Colours'}}/></UiProvider>);
 expect(screen.getAllByRole('radio').every(radio=>(radio as HTMLButtonElement).disabled)).toBe(true);
 expect((screen.getByLabelText('Custom colour') as HTMLInputElement).disabled).toBe(true);
 expect((screen.getByRole('button',{name:'Colours'}) as HTMLButtonElement).disabled).toBe(true);
});
