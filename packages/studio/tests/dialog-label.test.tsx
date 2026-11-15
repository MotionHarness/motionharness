// @vitest-environment jsdom
import {useState} from 'react';
import {act,cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {setLocale} from '@motionharness/core/i18n';
import {Dialog,DialogContent,DialogTitle,DialogDescription,DialogFooter} from '@motionharness/ui/dialog';
import {StudioThemeProvider} from '../src/lib/theme.js';
afterEach(()=>{cleanup();setLocale('zh-CN');});
it('localizes default close controls and preserves explicitly supplied labels',()=>{
 setLocale('en');render(<Dialog open><DialogContent><DialogTitle>Example</DialogTitle><DialogDescription>Test</DialogDescription><DialogFooter showCloseButton closeLabel="Done editing"/></DialogContent></Dialog>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole('button',{name:'Close'})).toBeTruthy();expect(screen.getByRole('button',{name:'Done editing'})).toBeTruthy();
 act(()=>setLocale('zh-CN'));expect(screen.getByRole('button',{name:'关闭'})).toBeTruthy();expect(screen.getByRole('button',{name:'Done editing'})).toBeTruthy();
});

it('restores focus after a controlled dialog without a Radix trigger closes',async()=>{
 function Example(){const [open,setOpen]=useState(false);return <><button onClick={()=>setOpen(true)}>Open export</button><Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogTitle>Export</DialogTitle><DialogDescription>Configure</DialogDescription></DialogContent></Dialog></>;}
 render(<Example/>,{wrapper:StudioThemeProvider});const opener=screen.getByRole('button',{name:'Open export'});opener.focus();fireEvent.click(opener);await waitFor(()=>expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));fireEvent.click(screen.getByRole('button',{name:'关闭'}));await waitFor(()=>expect(document.activeElement).toBe(opener));
});
it('restores an explicit stable opener when the menu item that launched a dialog disappears',async()=>{
 const opener=document.createElement('button');opener.textContent='Project menu';document.body.append(opener);
 const view=render(<Dialog open><DialogContent returnFocusTo={opener}><DialogTitle>Open</DialogTitle><DialogDescription>Project</DialogDescription></DialogContent></Dialog>,{wrapper:StudioThemeProvider});
 view.unmount();await waitFor(()=>expect(document.activeElement).toBe(opener));opener.remove();
});
