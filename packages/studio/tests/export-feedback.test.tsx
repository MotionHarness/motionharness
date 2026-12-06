// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {ExportStatus} from '../src/components/workspace/ExportStatus.js';
import type {StudioExport} from '../src/studio/ExportDialog.js';
vi.mock('../src/components/moments/OpeningBall.js',()=>({OpeningBall:()=><canvas/> }));
afterEach(()=>{cleanup();vi.useRealTimers();});
const job:StudioExport={id:'job',owner:'custom-task',initiator:{kind:'agent',name:'codex'},phase:'rendering',locked:true,rendered:false,saved:false,cancelRequested:false,progress:{completed:8,total:10}};
it('keeps origin, snapshot semantics and progress visible and opens details without cancelling',()=>{
 const open=vi.fn();const ui=render(<ExportStatus task={job} open={open}/>);
 expect(screen.getByRole('button').textContent).toContain('Agent 导出 · codex · 80%');
 expect(screen.getByRole('button').textContent).toContain('后续修改不计入本次导出');
 expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('80');
 fireEvent.click(screen.getByRole('button'));expect(open).toHaveBeenCalledOnce();
 ui.rerender(<ExportStatus task={{...job,initiator:{kind:'user'},phase:'finalizing'}} open={open}/>);
 expect(screen.getByRole('button').textContent).toContain('用户导出');expect(screen.getByRole('button').textContent).toContain('正在完成编码');
 expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
 ui.rerender(<ExportStatus task={{...job,initiator:{kind:'cli'},phase:'failed',locked:false,error:'encoder failed'}} open={open}/>);
 expect(screen.getByRole('button').textContent).toContain('命令行导出');expect(screen.queryByRole('progressbar')).toBeNull();
});
