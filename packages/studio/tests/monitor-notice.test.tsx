// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {MonitorNotice,MonitorNotices} from '../src/components/canvas/MonitorNotice.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {ReadonlyNotice} from '../src/components/parameters/ReadonlyNotice.js';
import {PlaybackNotice} from '../src/components/workspace/PlaybackNotice.js';
import {WorkspaceErrorNotice} from '../src/components/workspace/WorkspaceErrorNotice.js';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('keeps nested notices in the themed unscaled stack and playback advice inline',()=>{
 const retry=vi.fn(),message='Source failed: Title.tsx:23 expected expression\n    at build (source.js:12)';
 const ui=(theme:'light'|'dark')=><StudioThemeProvider theme={theme} persist={false}><MonitorNotices><div data-mh-scene data-testid="scene" style={{transform:'scale(2)'}}><MonitorNotice>预览已暂停</MonitorNotice></div><PlaybackNotice sequential/><WorkspaceErrorNotice message={message} action={<button onClick={retry}>重试</button>}/></MonitorNotices></StudioThemeProvider>;
 const view=render(ui('light')),scene=screen.getByTestId('scene'),host=view.container.querySelector('[data-slot="notice-viewport"]')!;
 expect(host.querySelectorAll('[data-slot="notice"]')).toHaveLength(2);expect(host.contains(screen.getByRole('note',{name:'预览性能提示'}))).toBe(false);expect(scene.contains(screen.getByText('预览已暂停'))).toBe(false);
 expect(host.getAttribute('data-mh-ui-theme')).toBe('light');view.rerender(ui('dark'));expect(host.getAttribute('data-mh-ui-theme')).toBe('dark');expect(screen.getByTestId('scene')).toBe(scene);
 const error=screen.getByRole('alert');expect(error.querySelector('pre')?.textContent).toBe(message);fireEvent.click(within(error).getByRole('button',{name:'重试'}));expect(retry).toHaveBeenCalledOnce();
});

it('retains translated suggestions, copy success/failure and owner dismissal in the shared stack',async()=>{
 const writeText=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
 vi.stubGlobal('navigator',{clipboard:{writeText}});
 function App(){const [open,setOpen]=useState(true);return <StudioThemeProvider persist={false}><MonitorNotices>{open&&<ReadonlyNotice monitor reason="此图层未开放画布拖动，已开放的参数可在属性面板编辑。" prompt="让这个元素的位置可以拖动调整。" onDismiss={()=>setOpen(false)}/>}</MonitorNotices></StudioThemeProvider>;}
 render(<App/>);const copy=screen.getByRole('button',{name:'复制建议'});
 fireEvent.click(copy);await waitFor(()=>expect(screen.getByText('已复制')).toBeTruthy());expect(writeText).toHaveBeenLastCalledWith('让这个元素的位置可以拖动调整。');
 fireEvent.click(copy);await waitFor(()=>expect(screen.getByText('复制失败，请选择上方文字复制')).toBeTruthy());
 fireEvent.click(screen.getByRole('button',{name:'关闭编辑提示'}));expect(screen.queryByText('此图层未开放画布拖动，已开放的参数可在属性面板编辑。')).toBeNull();
});
