// @vitest-environment jsdom
import {useEffect,useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {UiProvider} from '../src/provider.js';
import {Notice,NoticeDescription,NoticeStack} from '../src/components/notice.js';

afterEach(cleanup);

it('collects nested feedback outside the scene, follows theme and owner lifetime without remounting content',()=>{
 const mounted=vi.fn();
 function Scene(){useEffect(mounted,[]);return <div data-mh-scene data-testid="scene"><input aria-label="Draft" defaultValue="unsaved"/><Notice portal tone="warning">Cannot drag</Notice><Notice>Inline feedback</Notice></div>;}
 const ui=(theme:'light'|'dark',error=true)=><UiProvider theme={theme}><NoticeStack><Scene/>{error&&<Notice portal tone="error" title="Failed"><details><summary>Details</summary><pre>source.tsx:42\noriginal cause</pre></details></Notice>}</NoticeStack></UiProvider>;
 const view=render(ui('light')),scene=screen.getByTestId('scene'),input=screen.getByRole('textbox',{name:'Draft'}),viewport=view.container.querySelector('[data-slot="notice-viewport"]')!;
 expect(scene.contains(screen.getByText('Cannot drag'))).toBe(false);expect(scene.contains(screen.getByText('Inline feedback'))).toBe(true);
 expect(viewport.querySelectorAll('[data-slot="notice"]')).toHaveLength(2);
 fireEvent.change(input,{target:{value:'keep my draft'}});
 view.rerender(ui('dark',false));
 expect(viewport.getAttribute('data-mh-ui-theme')).toBe('dark');expect(screen.getByTestId('scene')).toBe(scene);expect(screen.getByRole('textbox')).toBe(input);expect((input as HTMLInputElement).value).toBe('keep my draft');expect(mounted).toHaveBeenCalledOnce();
 expect(viewport.querySelectorAll('[data-slot="notice"]')).toHaveLength(1);expect(screen.queryByRole('alert')).toBeNull();
 view.unmount();expect(document.querySelector('[data-slot="notice-viewport"]')).toBeNull();
});

it('preserves notice handlers and native scrolling while isolating portal actions from source gestures',()=>{
 const gesture=vi.fn(),action=vi.fn(),ownClick=vi.fn(),ownWheel=vi.fn();
 render(<UiProvider><NoticeStack><div onPointerDown={gesture} onClick={gesture} onDoubleClick={gesture} onContextMenu={gesture} onKeyDown={gesture} onWheel={gesture}>
  <Notice portal tone="error" onClick={ownClick} onWheel={ownWheel}><button onClick={action}>Retry</button></Notice>
 </div></NoticeStack></UiProvider>);
 const retry=screen.getByRole('button',{name:'Retry'});
 fireEvent.pointerDown(retry);fireEvent.pointerUp(retry);fireEvent.click(retry);fireEvent.doubleClick(retry);fireEvent.contextMenu(retry);fireEvent.keyDown(retry,{key:'Enter'});
 const wheel=new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:80});retry.dispatchEvent(wheel);
 expect(action).toHaveBeenCalledOnce();expect(ownClick).toHaveBeenCalledOnce();expect(ownWheel).toHaveBeenCalledOnce();expect(wheel.defaultPrevented).toBe(false);expect(gesture).not.toHaveBeenCalled();
});

it('renders standalone feedback and dismisses through the owner without submitting an enclosing form',()=>{
 const submit=vi.fn();
 function App(){const [open,setOpen]=useState(true);return <form onSubmit={submit}>{open&&<Notice portal onDismiss={()=>setOpen(false)} dismissLabel="Close"><NoticeDescription>Prompt stays selectable</NoticeDescription></Notice>}</form>;}
 render(<App/>);fireEvent.click(screen.getByRole('button',{name:'Close'}));expect(screen.queryByText('Prompt stays selectable')).toBeNull();expect(submit).not.toHaveBeenCalled();
});
