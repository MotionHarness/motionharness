import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {UiProvider} from '@motionharness/ui/provider';
import {KeyframeContextMenu,type KeyframeMenuTarget} from '../src/components/timeline/KeyframeContextMenu.js';
import {keyframeClipboard} from '../src/studio/keyframe-clipboard.js';

const schema=discoverComposition(defineComposition({id:'menu',width:100,height:100,duration:5,fps:30,component:defineComponent({id:'scene',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:1,value:2,easing:'ease-in'},{time:2,value:4}]}})},component:()=>null})}));
afterEach(() => { keyframeClipboard.clear(); });
function setup(locked=false){
 const document=createCompositionDocument(schema),key={instanceId:document.rootInstanceId,parameter:'x',keyframeId:document.instances[document.rootInstanceId].tracks.x.keyframes[0].id};
 const target={x:20,y:20,keys:[key,key]},commit=vi.fn(),closed=vi.fn();
 function Harness(){const [current,setCurrent]=useState<KeyframeMenuTarget|undefined>(target);return <UiProvider><KeyframeContextMenu target={current} close={()=>{closed();setCurrent(undefined);}} document={document} schema={schema} time={3} locked={locked} commit={commit}/></UiProvider>;}
 render(<Harness/>);return {document,key,commit,closed};
}

it('copies once without editing and shares the snapshot with workspace paste',async()=>{
 const {document,commit,closed}=setup();expect(await screen.findByText('已选 1 个关键帧')).toBeTruthy();
 expect(screen.getByRole('menuitem',{name:'粘贴'}).getAttribute('data-disabled')).not.toBeNull();
 fireEvent.click(screen.getByRole('menuitem',{name:'复制关键帧'}));await waitFor(()=>expect(closed).toHaveBeenCalled());
 expect(commit).not.toHaveBeenCalled();expect(screen.queryByRole('menu')).toBeNull();
 expect(keyframeClipboard.pasteOperations(document,schema,3)[0]).toMatchObject({operation:'paste',time:3,keyframes:[{parameter:'x',offset:0,value:2,easing:'ease-in'}]});
});

it('cuts after copying and submits one removal for repeated selection references',async()=>{
 const {key,commit,closed}=setup();fireEvent.click(await screen.findByRole('menuitem',{name:'剪切'}));
 await waitFor(()=>expect(closed).toHaveBeenCalled());expect(keyframeClipboard.read()!.keyframes).toHaveLength(1);
 expect(commit).toHaveBeenCalledExactlyOnceWith([{type:'keyframes/selection',operation:'remove',keys:[key],time:3}]);
});

it('enables paste when the workspace copies into the shared clipboard',async()=>{
 const {document,key,commit,closed}=setup();const paste=await screen.findByRole('menuitem',{name:'粘贴'});
 expect(paste.getAttribute('data-disabled')).not.toBeNull();act(()=>keyframeClipboard.copy(document,schema,[key]));
 expect(paste.getAttribute('data-disabled')).toBeNull();fireEvent.click(paste);await waitFor(()=>expect(closed).toHaveBeenCalled());
 expect(commit).toHaveBeenCalledExactlyOnceWith(keyframeClipboard.pasteOperations(document,schema,3));
});

it('maps hold to outgoing step-end easing and respects the locked state',async()=>{
 const {key,commit,closed}=setup();fireEvent.click(await screen.findByRole('menuitem',{name:'冻结帧'}));await waitFor(()=>expect(closed).toHaveBeenCalled());
 expect(commit).toHaveBeenCalledExactlyOnceWith([{type:'keyframes/selection',operation:'easing',keys:[key],easing:'step-end'}]);
 cleanup();const locked=setup(true);for(const name of ['复制关键帧','剪切','粘贴','线性','冻结帧','删除选中关键帧']){const item=await screen.findByRole('menuitem',{name});expect(item.getAttribute('data-disabled')).not.toBeNull();fireEvent.click(item);}
 expect(locked.commit).not.toHaveBeenCalled();expect(locked.closed).not.toHaveBeenCalled();
});

it('offers only the three basic easings in the submenu and closes both menus after applying one',async()=>{
 const user=userEvent.setup(),{key,commit,closed}=setup();const trigger=await screen.findByRole('menuitem',{name:'缓动'});
 trigger.focus();await user.keyboard('{ArrowRight}');const ease=await screen.findByRole('menuitem',{name:'缓出'});
 expect(within(ease.closest('[role="menu"]')!).getAllByRole('menuitem').map(item=>item.textContent)).toEqual(['缓入','缓出','缓入缓出']);
 await user.click(ease);
 await waitFor(()=>expect(closed).toHaveBeenCalled());expect(screen.queryByRole('menu')).toBeNull();
 expect(commit).toHaveBeenCalledExactlyOnceWith([{type:'keyframes/selection',operation:'easing',keys:[key],easing:'ease-out'}]);
});

it('offers easing-only paste in the key menu and preserves the target point',async()=>{
 const {document,key,commit,closed}=setup();
 const paste=await screen.findByRole('menuitem',{name:'仅粘贴缓动'});
 expect(paste.getAttribute('data-disabled')).not.toBeNull();
 act(()=>keyframeClipboard.copy(document,schema,[key]));
 fireEvent.click(paste);
 await waitFor(()=>expect(closed).toHaveBeenCalled());
 expect(commit).toHaveBeenCalledExactlyOnceWith([{type:'keyframes/selection',operation:'easing',keys:[key],easing:'ease-in'}]);
});
