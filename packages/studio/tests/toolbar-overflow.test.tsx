// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {ToolbarOverflow} from '../src/components/common/ToolbarOverflow.js';

afterEach(cleanup);
it('retains overflow field edits and returns focus after a timeline action',async()=>{
 const action=vi.fn();
 render(<ToolbarOverflow label="更多时间线工具" telemetryId="timeline.more"><button onClick={action}>添加关键帧</button><input aria-label="监听音量" defaultValue="0"/></ToolbarOverflow>,{wrapper:StudioThemeProvider});
 expect(screen.queryByRole('button',{name:'添加关键帧'})).toBeNull();
 const more=screen.getByRole('button',{name:'更多时间线工具'});
 fireEvent.click(more);
 fireEvent.change(screen.getByRole('textbox',{name:'监听音量'}),{target:{value:'-9'}});
 fireEvent.click(screen.getByRole('button',{name:'添加关键帧'}));expect(action).toHaveBeenCalledOnce();
 expect(screen.queryByRole('dialog',{name:'更多时间线工具'})).toBeNull();
 await waitFor(()=>expect(document.activeElement).toBe(more));
 fireEvent.click(more);
 expect((screen.getByRole('textbox',{name:'监听音量'}) as HTMLInputElement).value).toBe('-9');
 fireEvent.keyDown(screen.getByRole('textbox',{name:'监听音量'}),{key:'Escape'});
 expect(screen.queryByRole('dialog',{name:'更多时间线工具'})).toBeNull();
 await waitFor(()=>expect(document.activeElement).toBe(more));
});

it('closes the focused overflow even when a later closed popover retains its contents',async()=>{
 render(<><ToolbarOverflow label="时间线工具" telemetryId="timeline.more"><button>添加关键帧</button></ToolbarOverflow><ToolbarOverflow label="顶部工具" telemetryId="topbar.more"><button>工程设置</button></ToolbarOverflow></>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'时间线工具'}));
 const action=screen.getByRole('button',{name:'添加关键帧'});
 action.focus();
 fireEvent.keyDown(action,{key:'Escape'});
 expect(screen.queryByRole('dialog',{name:'时间线工具'})).toBeNull();
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'时间线工具'})));
});
