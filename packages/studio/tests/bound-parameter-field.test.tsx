// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {defineComponent, defineComposition, discoverComposition, field} from '@motionharness/sdk';
import {BoundParameterField} from '../src/components/parameters/BoundParameterField.js';
import {NumericEditor} from '../src/components/parameters/NumericEditor.js';
import {createEditContext} from '../src/components/parameters/edit-context.js';

function parameter(kind:'number'|'text'='number', extra={}) {
 const component=defineComponent({id:'field',parameters:{value:kind==='number'?field.number({label:'Value',default:7,...extra}):field.text({label:'Value',default:'initial'})},component:()=>null});
 return discoverComposition(defineComposition({id:'field',component,width:10,height:10,fps:30,duration:3})).components.field.parameters.value;
}
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

it('observes an explicit editing identity without an inherited provider',async()=>{
 const identity=createEditContext('frame:0'),commit=vi.fn(async()=>{});
 render(<NumericEditor value={7} label="Value" contextKey={identity} onCommit={commit}/>);
 const input=screen.getByRole('spinbutton',{name:'Value'});
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'12'}});
 act(()=>identity.publish('frame:1'));
 expect((input as HTMLInputElement).value).toBe('7');
 fireEvent.blur(input);expect(commit).not.toHaveBeenCalled();
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'9'}});fireEvent.blur(input);
 await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(9));
});

it('keeps editing identity independent of the DOM test identifier',async()=>{
 const commit=vi.fn(async()=>{}),props={parameter:parameter(),value:7,contextKey:'frame:0',testId:'before',onCommit:commit};
 const view=render(<BoundParameterField {...props}/>),input=screen.getByRole('spinbutton',{name:'Value'});
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'9'}});
 view.rerender(<BoundParameterField {...props} testId="after"/>);
 expect((input as HTMLInputElement).value).toBe('9');
 fireEvent.blur(input);await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(9));
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'12'}});
 view.rerender(<BoundParameterField {...props} testId="after" contextKey="frame:1"/>);
 fireEvent.blur(input);expect(commit).toHaveBeenCalledOnce();
});

it('starts an idle field at the latest time and uses the latest command port',async()=>{
 const old=vi.fn(async()=>{}),current=vi.fn(async()=>{});
 const props={parameter:parameter(),value:7,contextKey:'time:0',testId:'field',onCommit:old};
 const view=render(<BoundParameterField {...props}/>);
 for(const time of [1,2,3])view.rerender(<BoundParameterField {...props} contextKey={`time:${time}`} onCommit={current}/>);
 const input=screen.getByRole('spinbutton',{name:'Value'});
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'9'}});fireEvent.blur(input);
 await waitFor(()=>expect(current).toHaveBeenCalledWith(9));expect(old).not.toHaveBeenCalled();
});

for(const kind of ['number','text'] as const)it(`cancels a ${kind} draft on a seek even when its displayed source is unchanged`,async()=>{
 const commit=vi.fn(async()=>{}),props={parameter:parameter(kind),value:kind==='number'?7:'initial',contextKey:'frame:0',testId:'field',onCommit:commit};
 const view=render(<BoundParameterField {...props}/>),input=screen.getByRole(kind==='number'?'spinbutton':'textbox',{name:'Value'});
 fireEvent.focus(input);fireEvent.change(input,{target:{value:kind==='number'?'12':'draft'}});
 view.rerender(<BoundParameterField {...props} contextKey="frame:1"/>);
 await waitFor(()=>expect((input as HTMLInputElement).value).toBe(String(props.value)));
 fireEvent.blur(input);expect(commit).not.toHaveBeenCalled();
});

it('updates animated values and source/disabled metadata without remounting the input',()=>{
 const props={parameter:parameter(),value:7,contextKey:'frame:0',testId:'field',onCommit:async()=>{}};
 const view=render(<BoundParameterField {...props}/>),input=screen.getByRole('spinbutton',{name:'Value'});
 view.rerender(<BoundParameterField {...props} value={9} contextKey="frame:1"/>);
 expect(screen.getByRole('spinbutton',{name:'Value'})).toBe(input);expect((input as HTMLInputElement).value).toBe('9');
 view.rerender(<BoundParameterField {...props} parameter={{...props.parameter,label:'Renamed'}} disabled contextKey="new-source"/>);
 expect(screen.getByRole('spinbutton',{name:'Renamed'})).toBe(input);expect((input as HTMLInputElement).disabled).toBe(true);
});

it('does not commit an old range gesture after a context update',async()=>{
 const commit=vi.fn(async()=>{}),props={parameter:parameter('number',{min:0,max:10}),value:7,contextKey:'frame:0',testId:'field',onCommit:commit};
 const view=render(<BoundParameterField {...props}/>),slider=screen.getByRole('slider');
 fireEvent.pointerDown(slider);fireEvent.change(slider,{target:{value:'8'}});
 view.rerender(<BoundParameterField {...props} contextKey="frame:1"/>);
 fireEvent.pointerUp(slider);expect(commit).not.toHaveBeenCalled();
 fireEvent.pointerDown(slider);fireEvent.change(slider,{target:{value:'9'}});fireEvent.pointerUp(slider);
 await waitFor(()=>expect(commit).toHaveBeenCalledWith(9));
});

it('keeps an asynchronous write isolated across a seek and then allows a new edit',async()=>{
 let finish!:()=>void;
 const first=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),second=vi.fn(async()=>{});
 const props={parameter:parameter(),value:7,contextKey:'frame:0',testId:'field',onCommit:first};
 const view=render(<BoundParameterField {...props}/>),input=screen.getByRole('spinbutton',{name:'Value'});
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'8'}});fireEvent.blur(input);
 expect(first).toHaveBeenCalledWith(8);
 view.rerender(<BoundParameterField {...props} contextKey="frame:1" onCommit={second}/>);
 await act(async()=>finish());
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'9'}});fireEvent.blur(input);
 await waitFor(()=>expect(second).toHaveBeenCalledWith(9));expect(first).toHaveBeenCalledOnce();
});

it('cancels a pointer drag on a time update without committing to the new time',async()=>{
 const commit=vi.fn(async()=>{}),props={parameter:parameter('number',{step:1}),value:7,contextKey:'frame:0',testId:'field',onCommit:commit};
 const view=render(<BoundParameterField {...props}/>),input=screen.getByRole('spinbutton',{name:'Value'});
 Object.assign(input,{setPointerCapture:()=>{},hasPointerCapture:()=>false,releasePointerCapture:()=>{}});
 const pointer=(type:string,x:number)=>{const event=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,buttons:type==='pointerup'?0:1,clientX:x,clientY:100});Object.defineProperties(event,{pointerId:{value:1},pointerType:{value:'touch'}});fireEvent(input,event);};
 pointer('pointerdown',100);pointer('pointermove',120);
 expect((input as HTMLInputElement).value).not.toBe('7');
 view.rerender(<BoundParameterField {...props} contextKey="frame:1"/>);
 pointer('pointerup',120);expect(commit).not.toHaveBeenCalled();
 expect((input as HTMLInputElement).value).toBe('7');
 pointer('pointerdown',100);pointer('pointermove',110);pointer('pointerup',110);
 await waitFor(()=>expect(commit).toHaveBeenCalledWith(12));
});

it('cancels a dial keyboard gesture and starts the next one at the current context',async()=>{
 const commit=vi.fn(async()=>{}),props={parameter:parameter('number',{basicProperty:'rotation'}),value:7,contextKey:'frame:0',testId:'field',onCommit:commit};
 const view=render(<BoundParameterField {...props}/>),dial=view.container.querySelector<HTMLButtonElement>('[data-dial-kind]')!;
 fireEvent.keyDown(dial,{key:'ArrowUp'});
 view.rerender(<BoundParameterField {...props} contextKey="frame:1"/>);
 fireEvent.keyUp(dial,{key:'ArrowUp'});expect(commit).not.toHaveBeenCalled();
 fireEvent.keyDown(dial,{key:'ArrowUp'});fireEvent.keyUp(dial,{key:'ArrowUp'});
 await waitFor(()=>expect(commit).toHaveBeenCalledWith(8));
});
