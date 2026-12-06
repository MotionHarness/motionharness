// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {ComponentListEditor} from '../src/components/parameters/ComponentListEditor.js';
afterEach(cleanup);
const items=[{id:'stable-a',label:'Card A'},{id:'stable-b',label:'Card B'}];
it('submits stable identity, prevents repeat writes while pending and displays failures',async()=>{
 let reject!:(error:Error)=>void;
 const commit=vi.fn(()=>new Promise<void>((_,no)=>{reject=no;}));
 render(<ComponentListEditor label="Cards" items={items} locked={false} commit={commit}/>);
 fireEvent.click(screen.getByRole('button',{name:'将Card A在排列中后移'}));
 fireEvent.click(screen.getByRole('button',{name:'将Card A在排列中后移'}));
 expect(commit).toHaveBeenCalledExactlyOnceWith({operation:'move',instanceId:'stable-a',index:1});
 reject(new Error('Version changed'));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('版本已变化'));
 expect(screen.getByRole('button',{name:'将Card A在排列中后移'}).hasAttribute('disabled')).toBe(false);
});
it('respects collection bounds and locked state',()=>{
 const props={label:'Cards',items,locked:false,minItems:2,maxItems:2,commit:vi.fn(async()=>{})};
 const view=render(<ComponentListEditor {...props}/>);
 for(const name of ['添加一项','复制Card A','删除Card A','将Card A在排列中前移','将Card B在排列中后移'])expect(screen.getByRole('button',{name}).hasAttribute('disabled')).toBe(true);
 expect(screen.getByRole('button',{name:'将Card A在排列中后移'}).hasAttribute('disabled')).toBe(false);
 view.rerender(<ComponentListEditor {...props} locked/>);
 expect(screen.getByRole('button',{name:'将Card A在排列中后移'}).hasAttribute('disabled')).toBe(true);
});
it('uses the latest command after a time-only parent rerender and updates ordering and labels',async()=>{
 const first=vi.fn(async()=>{}),second=vi.fn(async()=>{});
 const view=render(<ComponentListEditor label="Cards" items={items} locked={false} commit={first}/>);
 view.rerender(<ComponentListEditor label="Cards" items={items.map(item=>({...item}))} locked={false} commit={second}/>);
 fireEvent.click(screen.getByRole('button',{name:'复制Card A'}));
 await waitFor(()=>expect(second).toHaveBeenCalledExactlyOnceWith({operation:'duplicate',instanceId:'stable-a'}));
 expect(first).not.toHaveBeenCalled();
 await waitFor(()=>expect(screen.getByRole('button',{name:'复制Card A'}).hasAttribute('disabled')).toBe(false));
 view.rerender(<ComponentListEditor label="Cards" items={[{id:'stable-b',label:'New label'},items[0]]} locked={false} commit={second}/>);
 expect(screen.getByText('New label')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'复制New label'}));
 await waitFor(()=>expect(second).toHaveBeenLastCalledWith({operation:'duplicate',instanceId:'stable-b'}));
});
