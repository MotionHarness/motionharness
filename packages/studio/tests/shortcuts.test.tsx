// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {useStudioShortcuts} from '../src/studio/useStudioShortcuts.js';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('zooms only timeline focus and gives text entry priority over browser zoom shortcuts',()=>{
 const commands={locked:false,toggle:vi.fn(),step:vi.fn(),zoom:vi.fn()};
 function App(){useStudioShortcuts(commands);return <><div className="studio-timeline-panel"><div role="slider" aria-label="Ruler" className="studio-timeline-ruler" data-timeline-position="" tabIndex={0}/><div role="slider" aria-label="Parameter" tabIndex={0}/><input aria-label="Time"/></div><button>Outside</button></>;}
 render(<App/>);fireEvent.keyDown(screen.getByRole('slider',{name:'Ruler'}),{key:'=',ctrlKey:true});expect(commands.zoom).toHaveBeenLastCalledWith('in');
 fireEvent.keyDown(screen.getByRole('slider',{name:'Ruler'}),{key:'-',metaKey:true});expect(commands.zoom).toHaveBeenLastCalledWith('out');
 fireEvent.keyDown(screen.getByRole('slider',{name:'Ruler'}),{key:'\\'});expect(commands.zoom).toHaveBeenLastCalledWith('fit');
 fireEvent.keyDown(screen.getByRole('slider',{name:'Parameter'}),{key:'+'});
 fireEvent.keyDown(screen.getByLabelText('Time'),{key:'=',ctrlKey:true});fireEvent.keyDown(screen.getByRole('button'),{key:'=',ctrlKey:true});expect(commands.zoom).toHaveBeenCalledTimes(3);
});
it('routes workspace shortcuts but leaves input, IME, button activation and dialogs alone',()=>{
 const commands={locked:false,undo:vi.fn(),redo:vi.fn(),toggle:vi.fn(),step:vi.fn()};
 function App(){useStudioShortcuts(commands);return <><input aria-label="Name"/><button>Action</button><div className="studio-timeline-panel" tabIndex={0}>Timeline</div></>;}
 render(<App/>);fireEvent.keyDown(window,{code:'Space',key:' '});expect(commands.toggle).toHaveBeenCalledOnce();fireEvent.keyDown(window,{key:'z',metaKey:true});expect(commands.undo).toHaveBeenCalledOnce();
 fireEvent.keyDown(screen.getByLabelText('Name'),{key:'z',metaKey:true});fireEvent.keyDown(window,{key:'z',metaKey:true,isComposing:true});expect(commands.undo).toHaveBeenCalledOnce();
 fireEvent.keyDown(screen.getByRole('button'),{key:' ',code:'Space'});expect(commands.toggle).toHaveBeenCalledOnce();
 fireEvent.keyDown(screen.getByText('Timeline'),{key:'ArrowRight'});expect(commands.step).toHaveBeenCalledWith(1);
 const modal=window.document.createElement('div');modal.setAttribute('role','dialog');modal.dataset.state='open';window.document.body.append(modal);fireEvent.keyDown(window,{code:'Space',key:' '});expect(commands.toggle).toHaveBeenCalledOnce();modal.remove();
});

it('does not zoom twice when the real timeline ruler and global routing share a key event',async()=>{
 const {CompositionTimeline}=await import('../src/studio/CompositionTimeline.js');
 const {defineComponent,defineComposition,discoverComposition}=await import('@motionharness/sdk');
 const {createCompositionDocument}=await import('@motionharness/core/composition');
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 const schema=discoverComposition(defineComposition({id:'keys',component:defineComponent({id:'root',parameters:{},component:()=>null}),width:100,height:100,fps:30,duration:3})),document=createCompositionDocument(schema);
 const zoom=vi.fn(),operation=vi.fn(),toggle=vi.fn();
 function App(){useStudioShortcuts({locked:false,toggle,step(){},zoom});return <div className="studio-timeline-panel"><CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} operation={operation}/></div>;}
 render(<App/>,{wrapper:StudioThemeProvider});fireEvent.keyDown(screen.getByRole('slider',{name:'Timeline position'}),{key:'+'});
 expect(zoom).toHaveBeenCalledExactlyOnceWith('in');expect(operation).not.toHaveBeenCalled();
 const ruler=screen.getByRole('slider',{name:'Timeline position'});
 fireEvent.keyDown(ruler,{key:'ArrowRight',altKey:true});fireEvent.keyDown(ruler,{key:'ArrowLeft',metaKey:true});expect(operation).not.toHaveBeenCalled();
 fireEvent.keyDown(ruler,{key:' ',code:'Space'});expect(toggle).toHaveBeenCalledOnce();
 const modal=window.document.createElement('div');modal.setAttribute('role','dialog');modal.dataset.state='open';window.document.body.append(modal);
 fireEvent.keyDown(ruler,{key:'+',code:'Equal'});fireEvent.keyDown(ruler,{key:'ArrowRight'});fireEvent.keyDown(ruler,{key:' ',code:'Space'});
 expect(zoom).toHaveBeenCalledOnce();expect(operation).not.toHaveBeenCalled();expect(toggle).toHaveBeenCalledOnce();modal.remove();
});
