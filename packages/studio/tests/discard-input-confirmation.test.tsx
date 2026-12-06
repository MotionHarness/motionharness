// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {StudioI18nProvider} from '../src/lib/i18n.js';
import {createDiscardInputConfirmation,DiscardInputDialog} from '../src/studio/discard-input-confirmation.js';

afterEach(cleanup);

function mount(locale:'zh-CN'|'en'='zh-CN'){
 const confirmation=createDiscardInputConfirmation();
 render(<StudioI18nProvider locale={locale}><StudioThemeProvider persist={false}><DiscardInputDialog confirmation={confirmation}/></StudioThemeProvider></StudioI18nProvider>);
 return confirmation;
}
/** Mirrors the hosts' beforeReload: a blocked reopen asks once, then retries discarding. */
async function reopen(confirmation:ReturnType<typeof createDiscardInputConfirmation>,manual:boolean){
 const calls:string[]=[];
 const prepare=async(options?:{discardDraft?:boolean})=>{calls.push(options?.discardDraft?'discard':'check');if(!options?.discardDraft)throw new Error('blocked');};
 try{await prepare();}
 catch(error){
  if(!manual||!await confirmation.request())throw error;
  await prepare({discardDraft:true});
 }
 return calls;
}

it('asks in a danger confirmation with the safe answer focused; keeping the input blocks the reopen',async()=>{
 const confirmation=mount();
 expect(screen.queryByRole('alertdialog')).toBeNull();
 let outcome:Promise<string[]>;
 await act(async()=>{outcome=reopen(confirmation,true);});
 const dialog=await screen.findByRole('alertdialog',{name:'放弃未确认的输入？'});
 expect(dialog.textContent).toContain('当前输入尚未确认。重新打开会放弃这些输入，是否继续？');
 expect(dialog.getAttribute('data-tone')).toBe('danger');
 const keep=screen.getByRole('button',{name:'继续编辑'});
 await waitFor(()=>expect(document.activeElement).toBe(keep));
 fireEvent.click(keep);
 await expect(outcome!).rejects.toThrow('blocked');
 await waitFor(()=>expect(screen.queryByRole('alertdialog')).toBeNull());
});

it('discards and continues the reopen only when confirmed',async()=>{
 const confirmation=mount('en');
 let outcome:Promise<string[]>;
 await act(async()=>{outcome=reopen(confirmation,true);});
 fireEvent.click(await screen.findByRole('button',{name:'Discard and reopen'}));
 await expect(outcome!).resolves.toEqual(['check','discard']);
});

it('Escape keeps the input, automatic reopens never ask, and a newer question answers the older one no',async()=>{
 const confirmation=mount();
 await expect(reopen(confirmation,false)).rejects.toThrow('blocked');
 expect(screen.queryByRole('alertdialog')).toBeNull();
 let first:Promise<boolean>,second:Promise<boolean>;
 await act(async()=>{first=confirmation.request();});
 await act(async()=>{second=confirmation.request();});
 await expect(first!).resolves.toBe(false);
 fireEvent.keyDown(await screen.findByRole('alertdialog'),{key:'Escape'});
 await expect(second!).resolves.toBe(false);
 expect(confirmation.isPending()).toBe(false);
});
