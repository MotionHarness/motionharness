// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {GlassSurface,GlassToolbar} from '../src/components/glass.js';
import {ConnectorLine,CornerFrame} from '../src/components/decoration.js';
import {Button} from '../src/components/button.js';

afterEach(cleanup);

it('retains native action order and form contents in a glass toolbar',async()=>{
 const user=userEvent.setup(),action=vi.fn();
 const view=render(<GlassToolbar aria-label="预览"><Button onClick={action}>适配</Button><Button disabled>锁定</Button><input aria-label="草稿" defaultValue="正在编辑"/></GlassToolbar>);
 await user.tab();expect(document.activeElement).toBe(screen.getByRole('button',{name:'适配'}));
 await user.keyboard('{Enter}');expect(action).toHaveBeenCalledOnce();
 await user.tab();const input=screen.getByRole('textbox',{name:'草稿'});expect(document.activeElement).toBe(input);
 fireEvent.change(input,{target:{value:'保留输入'}});
 view.rerender(<GlassToolbar active variant="dense" aria-label="预览"><Button onClick={action}>适配</Button><Button disabled>锁定</Button><input aria-label="草稿" defaultValue="正在编辑"/></GlassToolbar>);
 expect(screen.getByRole('textbox',{name:'草稿'})).toBe(input);expect((input as HTMLInputElement).value).toBe('保留输入');
});

it('composes glass and corner treatments without replacing native buttons',()=>{
 const action=vi.fn();
 const view=render(<GlassSurface asChild variant="edge"><Button onClick={action}>点选</Button></GlassSurface>);
 const button=screen.getByRole('button',{name:'点选'});fireEvent.click(button);expect(action).toHaveBeenCalledOnce();
 expect(button.getAttribute('data-slot')).toBe('button');expect(button.getAttribute('data-mh-ui-glass')).toBe('edge');
 view.rerender(<CornerFrame asChild active><Button disabled onClick={action}>点选</Button></CornerFrame>);
 fireEvent.click(screen.getByRole('button',{name:'点选'}));expect(action).toHaveBeenCalledOnce();
});

it('gives repeated connectors independent gradient references and preserves their SVG paths',()=>{
 const {container}=render(<><ConnectorLine d="M0 0L50 50" viewBox="0 0 50 50"/><ConnectorLine d="M0 50L50 0" viewBox="0 0 50 50"/></>);
 const svgs=container.querySelectorAll('svg'),ids=[...container.querySelectorAll('linearGradient')].map(node=>node.id);
 expect(new Set(ids).size).toBe(2);
 for(let i=0;i<svgs.length;i++)expect(svgs[i].querySelector('g')?.getAttribute('stroke')).toBe(`url(#${ids[i]})`);
 expect([...container.querySelectorAll('[data-slot="connector-path"]')].map(node=>node.getAttribute('d'))).toEqual(['M0 0L50 50','M0 50L50 0']);
});
