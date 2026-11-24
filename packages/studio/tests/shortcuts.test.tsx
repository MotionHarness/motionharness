// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {StudioI18nProvider} from '../src/lib/i18n.js';
import {WorkspaceTopbar} from '../src/components/workspace/WorkspaceTopbar.js';
import {changeStudioShortcut} from '../src/studio/shortcut-bindings.js';
import {useStudioShortcuts} from '../src/studio/useStudioShortcuts.js';
afterEach(()=>{cleanup();localStorage.clear();vi.unstubAllGlobals();});
it('zooms only timeline focus and gives text entry priority over browser zoom shortcuts',()=>{
 const commands={locked:false,toggle:vi.fn(),step:vi.fn(),zoom:vi.fn()};
 function App(){useStudioShortcuts(commands);return <><div className="studio-timeline-panel"><div role="slider" aria-label="Ruler" className="studio-timeline-ruler" data-timeline-position="" tabIndex={0}/><div role="slider" aria-label="Parameter" tabIndex={0}/><input aria-label="Time"/></div><button>Outside</button></>;}
 render(<App/>);fireEvent.keyDown(screen.getByRole('slider',{name:'Ruler'}),{key:'=',ctrlKey:true});expect(commands.zoom).toHaveBeenLastCalledWith('in');
 fireEvent.keyDown(screen.getByRole('slider',{name:'Ruler'}),{key:'-',metaKey:true});expect(commands.zoom).toHaveBeenLastCalledWith('out');
 fireEvent.keyDown(screen.getByRole('slider',{name:'Ruler'}),{key:'\\'});expect(commands.zoom).toHaveBeenLastCalledWith('fit');
 fireEvent.keyDown(screen.getByRole('slider',{name:'Parameter'}),{key:'+'});
 fireEvent.keyDown(screen.getByLabelText('Time'),{key:'=',ctrlKey:true});fireEvent.keyDown(screen.getByRole('button'),{key:'=',ctrlKey:true});expect(commands.zoom).toHaveBeenCalledTimes(3);
});

it('saves a new playback key from the project menu, keeps typing local, and restores the default',async()=>{
 const user=userEvent.setup(),toggle=vi.fn();
 function App(){
  useStudioShortcuts({locked:false,toggle,step(){}});
  return <StudioI18nProvider locale="en"><StudioThemeProvider>
   <WorkspaceTopbar title="Demo" saveStatus="Saved" actions={null} onDock={()=>{}}/>
   <button>Canvas</button><input aria-label="Note"/>
  </StudioThemeProvider></StudioI18nProvider>;
 }
 const open=async()=>{
  await user.click(screen.getByRole('button',{name:'Project menu'}));
  screen.getByRole('menuitem',{name:'Studio settings'}).focus();
  await user.keyboard('{ArrowRight}');
  await user.click(await screen.findByRole('menuitem',{name:'Keyboard shortcuts'}));
  return within(await screen.findByRole('dialog',{name:'Keyboard shortcuts'}));
 };
 const edit='Edit shortcut: Play / pause';
 render(<App/>);
 let dialog=await open();
 await user.click(dialog.getByRole('button',{name:edit}));
 expect(document.activeElement).toBe(dialog.getByRole('textbox',{name:'New shortcut: Play / pause'}));
 await user.keyboard('{Control>}r{/Control}');
 expect(dialog.getByRole('status').textContent).toContain('shortcut is unavailable');
 expect(dialog.getByRole('button',{name:'Save'})).toHaveProperty('disabled',true);
 await user.keyboard('f');
 expect(dialog.getByRole('status').textContent).toContain('Toggle fullscreen preview');
 expect(dialog.getByRole('button',{name:'Save'})).toHaveProperty('disabled',true);
 await user.keyboard('{Escape}');
 expect(dialog.queryByRole('textbox',{name:'New shortcut: Play / pause'})).toBeNull();
 expect(document.activeElement).toBe(dialog.getByRole('button',{name:edit}));
 await user.click(dialog.getByRole('button',{name:edit}));
 await user.keyboard('{Control>}k{/Control}');
 expect(toggle).not.toHaveBeenCalled();
 await user.click(dialog.getByRole('button',{name:'Save'}));
 expect(dialog.getByText('Ctrl+K')).toBeTruthy();
 await user.keyboard('{Escape}');
 await user.click(screen.getByRole('textbox',{name:'Note'}));
 await user.keyboard('{Control>}k{/Control}');
 expect(toggle).not.toHaveBeenCalled();
 fireEvent.keyDown(window,{key:' ',code:'Space'});
 expect(toggle).not.toHaveBeenCalled();
 fireEvent.keyDown(screen.getByRole('button',{name:'Canvas'}),{key:'k',ctrlKey:true});
 expect(toggle).toHaveBeenCalledOnce();
 cleanup();
 render(<App/>);
 dialog=await open();expect(dialog.getByText('Ctrl+K')).toBeTruthy();
 await user.click(dialog.getByRole('button',{name:'Restore all defaults'}));
 expect(dialog.queryByText('Ctrl+K')).toBeNull();
 await user.keyboard('{Escape}');
 fireEvent.keyDown(window,{key:' ',code:'Space'});
 expect(toggle).toHaveBeenCalledTimes(2);
});

it('keeps a reassigned key when restoring a default would conflict',()=>{
 expect(changeStudioShortcut('fullscreen','G')).toBeUndefined();
 expect(changeStudioShortcut('pointMarker','F')).toBeUndefined();
 expect(changeStudioShortcut('fullscreen')).toBe('pointMarker');
 const addMarker=vi.fn();
 function App(){
  useStudioShortcuts({locked:false,toggle(){},step(){},addMarker});
  return <button>Canvas</button>;
 }
 render(<App/>);
 fireEvent.keyDown(screen.getByRole('button'),{key:'f'});
 fireEvent.keyDown(screen.getByRole('button'),{key:'m'});
 expect(addMarker).toHaveBeenCalledOnce();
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

it.each([false,true])('routes each key once on the real timeline ruler (custom keys: %s)',async custom=>{
 const {CompositionTimeline}=await import('../src/studio/CompositionTimeline.js');
 const {defineComponent,defineComposition,discoverComposition}=await import('@motionharness/sdk');
 const {createCompositionDocument}=await import('@motionharness/core/composition');
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 if(custom){changeStudioShortcut('zoomIn','Shift+I');changeStudioShortcut('stepForward','L');}
 const schema=discoverComposition(defineComposition({id:'keys',component:defineComponent({id:'root',parameters:{},component:()=>null}),width:100,height:100,fps:30,duration:3})),document=createCompositionDocument(schema);
 const zoom=vi.fn(),operation=vi.fn(),toggle=vi.fn();
 function App(){useStudioShortcuts({locked:false,toggle,step(){},zoom});return <div className="studio-timeline-panel"><CompositionTimeline document={document} schema={schema} time={0} seek={()=>{}} move={async()=>{}} operation={operation}/></div>;}
 render(<App/>,{wrapper:StudioThemeProvider});
 const ruler=screen.getByRole('slider',{name:'Timeline position'});
 if(custom){fireEvent.keyDown(ruler,{key:'+'});fireEvent.keyDown(ruler,{key:'ArrowRight'});expect(zoom).not.toHaveBeenCalled();}
 fireEvent.keyDown(ruler,custom?{key:'I',shiftKey:true}:{key:'+'});
 expect(zoom).toHaveBeenCalledExactlyOnceWith('in');expect(operation).not.toHaveBeenCalled();
 fireEvent.keyDown(ruler,{key:'ArrowRight',altKey:true});fireEvent.keyDown(ruler,{key:'ArrowLeft',metaKey:true});expect(operation).not.toHaveBeenCalled();
 fireEvent.keyDown(ruler,{key:' ',code:'Space'});expect(toggle).toHaveBeenCalledOnce();
 const modal=window.document.createElement('div');modal.setAttribute('role','dialog');modal.dataset.state='open';window.document.body.append(modal);
 fireEvent.keyDown(ruler,custom?{key:'I',shiftKey:true}:{key:'+'});fireEvent.keyDown(ruler,{key:custom?'l':'ArrowRight'});fireEvent.keyDown(ruler,{key:' ',code:'Space'});
 expect(zoom).toHaveBeenCalledOnce();expect(operation).not.toHaveBeenCalled();expect(toggle).toHaveBeenCalledOnce();modal.remove();
 fireEvent.keyDown(ruler,{key:custom?'l':'ArrowRight'});
 expect(operation).toHaveBeenCalledExactlyOnceWith({type:'step',direction:1});
});
