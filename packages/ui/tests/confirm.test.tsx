// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {UiProvider} from '../src/provider.js';
import {ConfirmDialog,ConfirmStrip} from '../src/components/confirm.js';

afterEach(cleanup);

it('asks in place with the safe answer focused; Escape keeps, the solid button confirms',()=>{
 const keep=vi.fn(),discard=vi.fn(),outer=vi.fn();
 render(<UiProvider><div onKeyDown={outer}><ConfirmStrip message="还有 3 笔未保存" cancelLabel="继续编辑" confirmLabel="放弃" onCancel={keep} onConfirm={discard}/></div></UiProvider>);
 const strip=screen.getByRole('alertdialog'),cancel=screen.getByRole('button',{name:'继续编辑'}),confirm=screen.getByRole('button',{name:'放弃'});
 expect(document.activeElement).toBe(cancel);
 expect(strip.getAttribute('data-tone')).toBe('danger');
 expect(confirm.getAttribute('data-variant')).toBe('destructive');expect(confirm.getAttribute('data-emphasis')).toBe('solid');
 fireEvent.keyDown(cancel,{key:'Escape'});
 expect(keep).toHaveBeenCalledOnce();expect(outer).not.toHaveBeenCalled();
 fireEvent.click(confirm);expect(discard).toHaveBeenCalledOnce();
});

it('interrupts the window as an alert dialog in the corner frame and never closes while busy',()=>{
 const cancel=vi.fn(),confirm=vi.fn();
 const ui=(busy:boolean)=><UiProvider><ConfirmDialog open title="返回 Standard？" description="当前拆分不会保存。" tone="danger" busy={busy}
  cancelLabel="继续拆分" confirmLabel="返回" onCancel={cancel} onConfirm={confirm}/></UiProvider>;
 const view=render(ui(false));
 const dialog=screen.getByRole('alertdialog');
 expect(dialog.getAttribute('data-slot')).toBe('dialog-content');
 expect(dialog.getAttribute('data-mh-ui-corners')).toBe('neutral');
 expect(document.activeElement).toBe(screen.getByRole('button',{name:'继续拆分'}));
 fireEvent.click(screen.getByRole('button',{name:'返回'}));expect(confirm).toHaveBeenCalledOnce();
 fireEvent.keyDown(dialog,{key:'Escape'});expect(cancel).toHaveBeenCalledOnce();
 view.rerender(ui(true));
 fireEvent.keyDown(screen.getByRole('alertdialog'),{key:'Escape'});expect(cancel).toHaveBeenCalledOnce();
});

it('gives focus back to where the user was once the strip is answered',async()=>{
 const ui=(open:boolean)=><UiProvider><textarea aria-label="Note"/>{open&&<ConfirmStrip message="还有 1 处笔迹未保存" cancelLabel="继续编辑" confirmLabel="放弃" onCancel={()=>{}} onConfirm={()=>{}}/>}</UiProvider>;
 const view=render(ui(false));
 const note=screen.getByRole('textbox',{name:'Note'});note.focus();
 view.rerender(ui(true));
 expect(document.activeElement).toBe(screen.getByRole('button',{name:'继续编辑'}));
 view.rerender(ui(false));
 await new Promise(resolve=>requestAnimationFrame(()=>resolve(undefined)));
 expect(document.activeElement).toBe(note);
});
