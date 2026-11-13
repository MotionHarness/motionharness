// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectSettingsPanel } from '../src/components/history/ProjectSettingsPanel.js';
afterEach(cleanup);
const settings = {width:800,height:450,fps:30,duration:3};
it('holds partial input locally, rejects invalid dimensions and commits all settings once',async()=>{
 const commit=vi.fn(async()=>{});render(<ProjectSettingsPanel settings={settings} contextKey="a:1" locked={false} commit={commit}/>);
 fireEvent.change(screen.getByLabelText('宽度（px）'),{target:{value:''}});
 expect(commit).not.toHaveBeenCalled();fireEvent.click(screen.getByText('应用设置'));
 expect(screen.getByRole('alert')).toBeTruthy();expect(commit).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText('宽度（px）'),{target:{value:'640'}});
 fireEvent.change(screen.getByLabelText('高度（px）'),{target:{value:'360'}});
 fireEvent.change(screen.getByLabelText('FPS'),{target:{value:'60'}});
 fireEvent.click(screen.getByText('应用设置'));
 await waitFor(()=>expect(commit).toHaveBeenCalledOnce());
 expect(commit).toHaveBeenCalledWith({width:640,height:360,fps:60,duration:3});
});
it('cancels local edits and drops obsolete drafts on an external revision',()=>{
 const commit=vi.fn(async()=>{}),props={settings,contextKey:'a:1',locked:false,commit};
 const view=render(<ProjectSettingsPanel {...props}/>);
 fireEvent.change(screen.getByLabelText('FPS'),{target:{value:'60'}});fireEvent.keyDown(screen.getByLabelText('FPS'),{key:'Escape'});
 expect((screen.getByLabelText('FPS') as HTMLInputElement).value).toBe('30');
 fireEvent.change(screen.getByLabelText('宽度（px）'),{target:{value:'1024'}});
 view.rerender(<ProjectSettingsPanel {...props} settings={{...settings,width:1920}} contextKey="a:2"/>);
 expect((screen.getByLabelText('宽度（px）') as HTMLInputElement).value).toBe('1920');expect(commit).not.toHaveBeenCalled();
});
it('preserves rejected input for correction without reporting success',async()=>{
 const commit=vi.fn(async()=>{throw new Error('Document changed; inspect the latest values before editing');});render(<ProjectSettingsPanel settings={settings} contextKey="a:1" locked={false} commit={commit}/>);
 fireEvent.change(screen.getByLabelText('FPS'),{target:{value:'60'}});fireEvent.click(screen.getByText('应用设置'));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('作品数据已变化；请检查最新值后再编辑'));
 expect((screen.getByLabelText('FPS') as HTMLInputElement).value).toBe('60');
});
it('resets saved settings atomically to source defaults and blocks concurrent apply',async()=>{
 let resolve!:()=>void;
 const commit=vi.fn(()=>new Promise<void>(done=>{resolve=done;}));
 const defaults={width:1920,height:1080,fps:60,duration:5};
 render(<ProjectSettingsPanel settings={settings} defaultSettings={defaults} contextKey="a:1" locked={false} commit={commit}/>);
 fireEvent.change(screen.getByLabelText('宽度（px）'),{target:{value:'bad'}});
 fireEvent.click(screen.getByText('重置尺寸、时长与 FPS'));
 fireEvent.click(screen.getByText('重置尺寸、时长与 FPS'));
 expect(commit).toHaveBeenCalledOnce();expect(commit).toHaveBeenCalledWith(defaults);
 expect((screen.getByLabelText('宽度（px）') as HTMLInputElement).closest('fieldset')?.disabled).toBe(true);
 resolve();await waitFor(()=>expect((screen.getByLabelText('宽度（px）') as HTMLInputElement).closest('fieldset')?.disabled).toBe(false));
});
it('retains the current draft if reset fails and prevents reset while locked',async()=>{
 const commit=vi.fn(async()=>{throw new Error('Revision conflict');});
 const props={settings,defaultSettings:{...settings,width:1920},contextKey:'a:1',locked:true,commit};
 const view=render(<ProjectSettingsPanel {...props}/>);
 fireEvent.click(screen.getByText('重置尺寸、时长与 FPS'));expect(commit).not.toHaveBeenCalled();
 view.rerender(<ProjectSettingsPanel {...props} locked={false}/>);
 fireEvent.change(screen.getByLabelText('宽度（px）'),{target:{value:'640'}});
 fireEvent.click(screen.getByText('重置尺寸、时长与 FPS'));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('Revision conflict'));
 expect((screen.getByLabelText('宽度（px）') as HTMLInputElement).value).toBe('640');
});
