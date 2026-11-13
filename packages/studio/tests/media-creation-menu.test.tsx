// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {MediaCreationMenu} from '../src/components/components/MediaCreationMenu.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
afterEach(cleanup);
it('offers only matching originals and forwards the selected reference without rewriting it',async()=>{
 const image={$asset:'a'.repeat(64),kind:'image' as const,name:'photo.svg'},video={$asset:'b'.repeat(64),kind:'video' as const,name:'clip.mp4'};
 const read=vi.fn(async()=>[image,video].map(reference=>({reference,label:reference.name,tags:[],mime:'',bytes:1,references:[],editableReferences:0,sourceReferences:0,pinned:false}))),create=vi.fn(async()=>{});
 render(<MediaCreationMenu label="Photos" kind="image" disabled={false} read={read} create={create}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'选择素材创建Photos'}));await waitFor(()=>expect(screen.getByRole('button',{name:'photo.svg'})).toBeTruthy());
 expect(screen.queryByRole('button',{name:'clip.mp4'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'photo.svg'}));await waitFor(()=>expect(create).toHaveBeenCalledExactlyOnceWith(image));
});

it('reopens while a read is pending and ignores its late result',async()=>{
 type Items=Awaited<ReturnType<Parameters<typeof MediaCreationMenu>[0]['read']>>;
 const finish:Array<(items:Items)=>void>=[];
 const read=vi.fn(()=>new Promise<Items>(resolve=>finish.push(resolve)));
 render(<MediaCreationMenu label="Photos" kind="image" disabled={false} read={read} create={async()=>{}}/>,{wrapper:StudioThemeProvider});
 const trigger=screen.getByRole('button',{name:'选择素材创建Photos'});
 fireEvent.click(trigger);fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(trigger.hasAttribute('disabled')).toBe(false);
 fireEvent.click(trigger);await waitFor(()=>expect(read).toHaveBeenCalledTimes(2));
 const item=(name:string):Items=>[{reference:{$asset:'a'.repeat(64),kind:'image',name},label:name,tags:[],mime:'image/png',bytes:1,references:[],editableReferences:0,sourceReferences:0,pinned:true}];
 await act(async()=>finish[1](item('Current')));expect(screen.getByRole('button',{name:'Current'})).toBeTruthy();
 await act(async()=>finish[0](item('Stale')));expect(screen.queryByRole('button',{name:'Stale'})).toBeNull();expect(screen.getByRole('button',{name:'Current'})).toBeTruthy();
});
