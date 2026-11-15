// @vitest-environment jsdom
import {useRef,useState,type ReactNode} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {NumericEditor} from '../src/components/parameters/NumericEditor.js';
import {TextEditor} from '../src/components/parameters/TextEditor.js';
import {ColorEditor} from '../src/components/parameters/ColorEditor.js';
import {StudioScopeProvider} from '../src/studio/scope.js';
import {useStudioShortcuts,type StudioShortcuts} from '../src/studio/useStudioShortcuts.js';

afterEach(()=>{cleanup();vi.restoreAllMocks();});
function Scoped({children}:{children:ReactNode}){
 const root=useRef<HTMLDivElement>(null);
 return <div ref={root} data-mh-studio=""><StudioScopeProvider root={root}>{children}</StudioScopeProvider></div>;
}
function commands(){return {locked:false,undo:vi.fn(),redo:vi.fn(),toggle:vi.fn(),step:vi.fn(),remove:vi.fn(),addMarker:vi.fn()};}
function Keys({actions,children}:{actions:StudioShortcuts;children:ReactNode}){useStudioShortcuts(actions);return <>{children}</>;}

it('keeps project undo, redo, playback and marker shortcuts after confirming a numeric input',async()=>{
 const actions=commands(),commit=vi.fn();
 function Editor(){const [value,setValue]=useState(10);return <NumericEditor label="Number" value={value} contextKey={`number:${value}`} onCommit={async next=>{commit(next);setValue(next);}}/>;}
 render(<Scoped><Keys actions={actions}><Editor/></Keys></Scoped>);
 const input=screen.getByRole('spinbutton',{name:'Number'});
 act(()=>input.focus());fireEvent.change(input,{target:{value:'20'}});fireEvent.keyDown(input,{key:'Enter'});
 await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(20));
 expect(document.activeElement).toBe(document.body);
 expect(fireEvent.keyDown(document.body,{key:'z',ctrlKey:true})).toBe(false);
 fireEvent.keyDown(document.body,{key:'z',metaKey:true,shiftKey:true});fireEvent.keyDown(document.body,{key:'y',ctrlKey:true});
 fireEvent.keyDown(document.body,{key:' ',code:'Space'});fireEvent.keyDown(document.body,{key:'m'});
 expect(actions.undo).toHaveBeenCalledOnce();expect(actions.redo).toHaveBeenCalledTimes(2);
 expect(actions.toggle).toHaveBeenCalledOnce();expect(actions.addMarker).toHaveBeenCalledOnce();expect(commit).toHaveBeenCalledTimes(1);
});

it.each(['number','text','color'] as const)('uses project history in a clean %s field and native text history in its draft',async kind=>{
 const actions=commands(),commit=vi.fn(async()=>{});
 const shared={label:'Value',contextKey:'value',onCommit:commit};
 render(<Scoped><Keys actions={actions}>{kind==='number'?<NumericEditor {...shared} value={10}/>:kind==='text'?<TextEditor {...shared} value="original"/>:<ColorEditor {...shared} value="#112233"/>}</Keys></Scoped>);
 const input=screen.getByLabelText('Value');act(()=>input.focus());
 expect(fireEvent.keyDown(input,{key:'z',ctrlKey:true})).toBe(false);expect(actions.undo).toHaveBeenCalledOnce();
 fireEvent.change(input,{target:{value:kind==='number'?'-':kind==='color'?'#445566':'draft'}});
 expect(fireEvent.keyDown(input,{key:'z',metaKey:true})).toBe(true);
 expect(fireEvent.keyDown(input,{key:'y',ctrlKey:true})).toBe(true);
 expect(actions.undo).toHaveBeenCalledOnce();expect(actions.redo).not.toHaveBeenCalled();expect(commit).not.toHaveBeenCalled();
});

it('routes history after a range commit, while leaving range adjustment and other shortcuts local',async()=>{
 const actions=commands(),commit=vi.fn();
 function Editor(){const [value,setValue]=useState(.2);return <NumericEditor label="Opacity" value={value} min={0} max={1} showRange contextKey={`opacity:${value}`} onCommit={async next=>{commit(next);setValue(next);}}/>;}
 render(<Scoped><Keys actions={actions}><div className="studio-timeline-panel"><Editor/></div></Keys></Scoped>);
 const slider=screen.getByRole('slider');act(()=>slider.focus());fireEvent.change(slider,{target:{value:'.5'}});
 expect(fireEvent.keyDown(slider,{key:'z',ctrlKey:true})).toBe(false);expect(actions.undo).not.toHaveBeenCalled();
 fireEvent.keyUp(slider,{key:'ArrowRight'});await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(.5));
 fireEvent.keyDown(slider,{key:'z',metaKey:true});fireEvent.keyDown(slider,{key:'y',ctrlKey:true});
 fireEvent.keyDown(slider,{key:' ',code:'Space'});fireEvent.keyDown(slider,{key:'m'});fireEvent.keyDown(slider,{key:'Delete'});fireEvent.keyDown(slider,{key:'ArrowLeft'});
 expect(actions.undo).toHaveBeenCalledOnce();expect(actions.redo).toHaveBeenCalledOnce();expect(actions.toggle).not.toHaveBeenCalled();expect(actions.addMarker).not.toHaveBeenCalled();expect(actions.remove).not.toHaveBeenCalled();expect(actions.step).not.toHaveBeenCalled();
});

it('does not undo a value while its save is pending, then restores history routing',async()=>{
 const actions=commands();let finish!:()=>void;
 function Editor(){const [value,setValue]=useState(10);return <NumericEditor label="Number" value={value} contextKey={`number:${value}`} onCommit={next=>new Promise<void>(resolve=>{finish=()=>{setValue(next);resolve();};})}/>;}
 render(<Scoped><Keys actions={actions}><Editor/></Keys></Scoped>);
 const input=screen.getByRole('spinbutton');act(()=>input.focus());fireEvent.change(input,{target:{value:'20'}});fireEvent.keyDown(input,{key:'Enter'});
 expect(document.activeElement).toBe(document.body);expect(input.hasAttribute('disabled')).toBe(true);
 expect(fireEvent.keyDown(document.body,{key:'z',ctrlKey:true})).toBe(false);expect(actions.undo).not.toHaveBeenCalled();
 fireEvent.keyDown(document.body,{key:' ',code:'Space'});fireEvent.keyDown(document.body,{key:'m'});expect(actions.toggle).not.toHaveBeenCalled();expect(actions.addMarker).not.toHaveBeenCalled();
 await act(async()=>{finish();});await waitFor(()=>expect(input.hasAttribute('disabled')).toBe(false));
 fireEvent.keyDown(document.body,{key:'z',ctrlKey:true});expect(actions.undo).toHaveBeenCalledOnce();
});

it('keeps undo ownership after scrubbing a numeric value without focusing its input',async()=>{
 const actions=commands(),commit=vi.fn(async()=>{});
 render(<Scoped><Keys actions={actions}><button>Timeline</button><NumericEditor label="Number" value={10} contextKey="number" onCommit={commit}/></Keys></Scoped>);
 act(()=>screen.getByRole('button',{name:'Timeline'}).focus());
 const input=screen.getByRole('spinbutton');Object.assign(input,{setPointerCapture:vi.fn(),hasPointerCapture:()=>false,releasePointerCapture:vi.fn()});
 for(const [type,x] of [['pointerdown',100],['pointermove',120],['pointerup',120]] as const){const event=new MouseEvent(type,{bubbles:true,button:0,clientX:x});Object.defineProperty(event,'pointerId',{value:1});fireEvent(input,event);}
 await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(20));expect(document.activeElement).toBe(document.body);
 fireEvent.keyDown(document.body,{key:'z',ctrlKey:true});expect(actions.undo).toHaveBeenCalledOnce();
});

it('uses project history on selects and non-text sliders without hijacking generic text fields',()=>{
 const actions=commands();
 render(<Scoped><Keys actions={actions}><select aria-label="Select"><option>A</option></select><button role="combobox" aria-label="Choice">Choice</button><div role="slider" tabIndex={0}>Slider</div><input aria-label="Search"/><textarea aria-label="Comment"/></Keys></Scoped>);
 for(const target of [screen.getByLabelText('Select'),screen.getByRole('combobox',{name:'Choice'}),screen.getByRole('slider')]){fireEvent.keyDown(target,{key:'z',ctrlKey:true});fireEvent.keyDown(target,{key:'z',metaKey:true,shiftKey:true});}
 expect(actions.undo).toHaveBeenCalledTimes(3);expect(actions.redo).toHaveBeenCalledTimes(3);
 for(const target of [screen.getByLabelText('Search'),screen.getByLabelText('Comment')]){expect(fireEvent.keyDown(target,{key:'z',metaKey:true})).toBe(true);}
 expect(actions.undo).toHaveBeenCalledTimes(3);
});

it('suppresses browser input undo after the project undo stack is exhausted',()=>{
 const actions={locked:false,toggle:vi.fn(),step:vi.fn()};
 render(<Scoped><Keys actions={actions}><NumericEditor label="Number" value={10} contextKey="number" onCommit={async()=>{}}/></Keys></Scoped>);
 const input=screen.getByRole('spinbutton');act(()=>input.focus());
 expect(fireEvent.keyDown(input,{key:'z',metaKey:true})).toBe(false);expect(fireEvent.keyDown(input,{key:'y',ctrlKey:true})).toBe(false);
});

it('preserves IME, locks, modal dialogs and controls that already consumed the event',()=>{
 const actions=commands();
 const view=render(<Scoped><Keys actions={actions}><NumericEditor label="Number" value={10} contextKey="number" onCommit={async()=>{}}/><div role="dialog" data-state="open"><button>Modal</button></div></Keys></Scoped>);
 const input=screen.getByRole('spinbutton');fireEvent.keyDown(input,{key:'z',ctrlKey:true});fireEvent.keyDown(screen.getByRole('button'),{key:'z',ctrlKey:true});expect(actions.undo).not.toHaveBeenCalled();
 view.rerender(<Scoped><Keys actions={actions}><NumericEditor label="Number" value={10} contextKey="number" onCommit={async()=>{}}/><button onKeyDown={event=>event.preventDefault()}>Consumed</button></Keys></Scoped>);
 fireEvent.keyDown(input,{key:'z',ctrlKey:true,isComposing:true});fireEvent.keyDown(input,{key:'z',ctrlKey:true,altKey:true});fireEvent.keyDown(screen.getByRole('button'),{key:'z',ctrlKey:true});
 view.rerender(<Scoped><Keys actions={{...actions,locked:true}}><NumericEditor label="Number" value={10} contextKey="number" onCommit={async()=>{}}/></Keys></Scoped>);
 fireEvent.keyDown(screen.getByRole('spinbutton'),{key:'z',ctrlKey:true});expect(actions.undo).not.toHaveBeenCalled();
});

it('routes neutral keyboard focus to one Studio and revokes it after outside interaction or unmount',()=>{
 const first=commands(),second=commands();
 const view=render(<><Scoped><Keys actions={first}><button>First</button></Keys></Scoped><Scoped><Keys actions={second}><button>Second</button></Keys></Scoped><button>Outside</button></>);
 fireEvent.keyDown(document.body,{key:'z',ctrlKey:true});expect(first.undo).not.toHaveBeenCalled();expect(second.undo).not.toHaveBeenCalled();
 const focusAndBlur=(label:string)=>act(()=>{const button=screen.getByRole('button',{name:label});button.focus();button.blur();});
 focusAndBlur('First');fireEvent.keyDown(document.body,{key:'z',ctrlKey:true});expect(first.undo).toHaveBeenCalledOnce();expect(second.undo).not.toHaveBeenCalled();
 focusAndBlur('Second');fireEvent.keyDown(document.body,{key:'z',ctrlKey:true});expect(first.undo).toHaveBeenCalledOnce();expect(second.undo).toHaveBeenCalledOnce();
 focusAndBlur('Outside');fireEvent.keyDown(document.body,{key:'z',ctrlKey:true});expect(second.undo).toHaveBeenCalledOnce();
 focusAndBlur('Second');fireEvent.pointerDown(document.body);fireEvent.keyDown(document.body,{key:'z',ctrlKey:true});expect(second.undo).toHaveBeenCalledOnce();
 focusAndBlur('First');view.unmount();fireEvent.keyDown(document.body,{key:'z',ctrlKey:true});expect(first.undo).toHaveBeenCalledOnce();
});
