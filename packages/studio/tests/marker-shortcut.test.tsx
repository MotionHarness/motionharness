// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render} from '@testing-library/react';
import {useRef} from 'react';
import {StudioScopeProvider} from '../src/studio/scope.js';
import {useStudioShortcuts} from '../src/studio/useStudioShortcuts.js';
afterEach(cleanup);
it('adds once on M and leaves typing, system shortcuts, repeats, overlays and locks alone',()=>{
 const add=vi.fn();function App({locked=false}:{locked?:boolean}){useStudioShortcuts({locked,addMarker:add,toggle:()=>{},step:()=>{}});return <div><button>Canvas</button><input aria-label="Text"/><textarea aria-label="Notes"/><div contentEditable suppressContentEditableWarning role="textbox">Editable</div></div>;}
 const ui=render(<App/>),button=ui.getByRole('button');fireEvent.keyDown(button,{key:'m',code:'KeyM'});expect(add).toHaveBeenCalledTimes(1);
 for(const event of [{key:'m',repeat:true},{key:'m',ctrlKey:true},{key:'m',metaKey:true},{key:'m',altKey:true},{key:'m',isComposing:true},{key:'M',shiftKey:true}])fireEvent.keyDown(button,event);
 for(const target of [ui.getByLabelText('Text'),ui.getByLabelText('Notes'),ui.getByRole('textbox',{name:''})])fireEvent.keyDown(target,{key:'m'});
 expect(add).toHaveBeenCalledTimes(1);const modal=document.createElement('div');modal.setAttribute('role','dialog');modal.dataset.state='open';document.body.append(modal);fireEvent.keyDown(button,{key:'m'});expect(add).toHaveBeenCalledTimes(1);modal.remove();
 ui.rerender(<App locked/>);fireEvent.keyDown(button,{key:'m'});expect(add).toHaveBeenCalledTimes(1);
});
it('scopes clipboard shortcuts to the timeline and leaves fields and other panels alone',()=>{
 const copy=vi.fn(),cut=vi.fn(),paste=vi.fn();function App(){useStudioShortcuts({locked:false,copy,cut,paste,toggle:()=>{},step:()=>{}});return <><div className="studio-timeline-panel"><button>Timeline</button><input/></div><button>Canvas</button></>;}
 const ui=render(<App/>);fireEvent.keyDown(ui.getByText('Timeline'),{key:'c',metaKey:true});fireEvent.keyDown(ui.getByText('Timeline'),{key:'x',ctrlKey:true});fireEvent.keyDown(ui.getByText('Timeline'),{key:'v',metaKey:true});
 expect(copy).toHaveBeenCalledTimes(1);expect(cut).toHaveBeenCalledTimes(1);expect(paste).toHaveBeenCalledTimes(1);
 fireEvent.keyDown(ui.getByRole('textbox'),{key:'v',metaKey:true});fireEvent.keyDown(ui.getByText('Canvas'),{key:'c',metaKey:true});expect(copy).toHaveBeenCalledTimes(1);expect(paste).toHaveBeenCalledTimes(1);
});

it('routes marker and clipboard shortcuts only to the owning embedded Studio',()=>{
 const first={addMarker:vi.fn(),copy:vi.fn(),cut:vi.fn(),paste:vi.fn()},second={addMarker:vi.fn(),copy:vi.fn(),cut:vi.fn(),paste:vi.fn()};
 function Keys({name,handlers}:{name:string;handlers:typeof first}){useStudioShortcuts({locked:false,...handlers,toggle:()=>{},step:()=>{}});return <div className="studio-timeline-panel"><button>{name}</button></div>;}
 function Embedded({name,handlers}:{name:string;handlers:typeof first}){const root=useRef<HTMLDivElement>(null);return <StudioScopeProvider root={root}><div ref={root}><Keys name={name} handlers={handlers}/></div></StudioScopeProvider>;}
 const ui=render(<><Embedded name="First" handlers={first}/><Embedded name="Second" handlers={second}/><button>Outside</button></>);
 for(const key of ['m','c','x','v'])fireEvent.keyDown(ui.getByText('First'),{key,metaKey:key!=='m'});
 for(const handler of Object.values(first))expect(handler).toHaveBeenCalledTimes(1);
 for(const handler of Object.values(second))expect(handler).not.toHaveBeenCalled();
 fireEvent.keyDown(ui.getByText('Second'),{key:'m'});expect(second.addMarker).toHaveBeenCalledTimes(1);
 fireEvent.keyDown(ui.getByText('Outside'),{key:'m'});expect(first.addMarker).toHaveBeenCalledTimes(1);expect(second.addMarker).toHaveBeenCalledTimes(1);
});
