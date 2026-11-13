// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {StudioThemeProvider,StudioChrome,studioThemeKey,useStudioTheme} from '../src/lib/theme.js';

afterEach(()=>{cleanup();localStorage.clear();});
function Switch(){
 const {theme,setTheme}=useStudioTheme();
 return <StudioChrome><button onClick={()=>setTheme(theme==='dark'?'light':'dark')}>Switch</button></StudioChrome>;
}
it('updates chrome and the existing portal together; a controlled host owns the change',()=>{
 const change=vi.fn();
 const view=render(<StudioThemeProvider theme="light" onThemeChange={change}><Switch/></StudioThemeProvider>);
 const chrome=screen.getByRole('button').parentElement!;
 const portal=document.querySelector('[data-studio-portal]')!;
 fireEvent.click(screen.getByRole('button'));
 expect(change).toHaveBeenCalledWith('dark');
 expect(chrome.getAttribute('data-studio-theme')).toBe('light');
 view.rerender(<StudioThemeProvider theme="dark" onThemeChange={change}><Switch/></StudioThemeProvider>);
 expect(document.querySelector('[data-studio-portal]')).toBe(portal);
 for(const surface of [chrome,portal]){
  expect(surface.getAttribute('data-studio-theme')).toBe('dark');
  expect(surface.getAttribute('data-mh-ui-theme')).toBe('dark');
 }
 expect(localStorage.getItem(studioThemeKey)).toBeNull();
 view.unmount();expect(portal.isConnected).toBe(false);
});
it('restores and saves an uncontrolled preference only when persistence is enabled',()=>{
 localStorage.setItem(studioThemeKey,'light');
 const view=render(<StudioThemeProvider><Switch/></StudioThemeProvider>);
 expect(screen.getByRole('button').parentElement?.getAttribute('data-studio-theme')).toBe('light');
 fireEvent.click(screen.getByRole('button'));expect(localStorage.getItem(studioThemeKey)).toBe('dark');
 view.unmount();
 render(<StudioThemeProvider persist={false}><Switch/></StudioThemeProvider>);
 fireEvent.click(screen.getByRole('button'));
 expect(screen.getByRole('button').parentElement?.getAttribute('data-studio-theme')).toBe('light');
 expect(localStorage.getItem(studioThemeKey)).toBe('dark');
});
