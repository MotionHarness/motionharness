// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {ProjectHistoryPanel} from '../src/components/history/ProjectHistoryPanel.js';
afterEach(cleanup);
const actions={locked:false,create:vi.fn(async()=>{}),restore:vi.fn(async()=>{})};
it('interleaves edits and checkpoints by time, preserving undo state and separate identities',async()=>{
 const base={source:'ui' as const,label:'修改参数',parameters:['字号'],undone:false,current:false};
 const edits=[{...base,id:'shared',timestamp:1000,current:true},{...base,id:'later',timestamp:3000,label:'修改关键帧',undone:true}];
 const checkpoints=[{id:'shared',label:'Milestone',created:new Date(2000).toISOString()}];
 const before=JSON.stringify({edits,checkpoints});
 render(<ProjectHistoryPanel {...actions} edits={edits} entries={checkpoints} cursor="shared"/>);
 const rows=within(screen.getByRole('region',{name:'创作历史'})).getAllByRole('listitem');
 expect(rows.map(row=>row.dataset.historyKind)).toEqual(['edit','checkpoint','edit']);
 expect(rows[0].textContent).toContain('已撤销');expect(rows[1].textContent).toContain('Milestone');expect(rows[1].textContent).toContain('当前 Checkpoint');expect(rows[2].getAttribute('aria-current')).toBe('step');expect(rows[2].textContent).toContain('字号');
 expect(await screen.findAllByRole('button',{name:'Restore checkpoint shared'})).toHaveLength(1);
 expect(JSON.stringify({edits,checkpoints})).toBe(before);
});
it('renders one empty state and tolerates an unavailable checkpoint date',()=>{
 const view=render(<ProjectHistoryPanel {...actions} entries={[]} cursor={null}/>);
 expect(screen.getByText('还没有创作记录。编辑作品或创建 Checkpoint 后会显示在这里。')).toBeTruthy();
 view.rerender(<ProjectHistoryPanel {...actions} entries={[{id:'a',label:'Undated',created:'unknown'}]} cursor={null}/>);
 expect(screen.getByText('unknown')).toBeTruthy();expect(screen.getAllByRole('listitem')).toHaveLength(1);
});
it('seeks applied and crossed-out edits while keeping the current entry inert',async()=>{
 const seek=vi.fn(async(_id:string)=>{});
 const edits=[
  {id:'first',timestamp:1000,source:'ui' as const,label:'修改参数',parameters:[],undone:false,current:false},
  {id:'current',timestamp:2000,source:'ui' as const,label:'修改参数',parameters:[],undone:false,current:true},
  {id:'future',timestamp:3000,source:'ui' as const,label:'修改参数',parameters:[],undone:true,current:false},
 ];
 render(<ProjectHistoryPanel {...actions} entries={[]} cursor={null} edits={edits} seek={seek}/>);
 fireEvent.click(screen.getByRole('button',{name:'Undo to edit first'}));
 await waitFor(()=>expect(seek).toHaveBeenCalledWith('first'));
 fireEvent.click(screen.getByRole('button',{name:'Redo to edit future'}));
 await waitFor(()=>expect(seek).toHaveBeenCalledWith('future'));
 expect(screen.queryByRole('button',{name:'Undo to edit current'})).toBeNull();
});
