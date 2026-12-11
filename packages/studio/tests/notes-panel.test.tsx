// @vitest-environment jsdom
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {useState} from 'react';
import {afterEach,beforeAll,expect,it,vi} from 'vitest';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import {NotesPanel} from '../src/components/notes/NotesPanel.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {StudioFeaturesProvider,studioFeatures} from '../src/studio/studio-features.js';

beforeAll(()=>{
 if(!globalThis.ResizeObserver){
  globalThis.ResizeObserver=class ResizeObserver{observe(){}unobserve(){}disconnect(){}};
 }
});
afterEach(()=>cleanup());

function marker(overrides:Partial<Extract<ListedTimeMarker,{timeSpace:'project'}>>&{id:string}):ListedTimeMarker{
 const start=overrides.start??1;
 return {
  id:overrides.id,
  number:overrides.number,
  label:overrides.label??'AI 标记',
  notes:overrides.notes,
  timeSpace:'project',
  start,
  color:overrides.color??'#169cff',
  origin:overrides.origin??'user',
  onResolve:overrides.onResolve??'delete',
  completion:overrides.completion,
  occurrences:overrides.occurrences??[{start,end:start}],
  stale:false,
 };
}

function renderPanel(markers:readonly ListedTimeMarker[],options:{comments?:boolean;expanded?:string;revision?:number}={}){
 const features=options.comments
  ?studioFeatures({comments:{author:()=>({name:'Reviewer'}),canEdit:()=>true,canDelete:()=>true}})
  :studioFeatures();
 function Host({items,expanded:externalExpanded,revision}:{items:readonly ListedTimeMarker[];expanded?:string;revision:number}){
  const [expanded,setExpanded]=useState<string|undefined>(externalExpanded);
  const currentExpanded=externalExpanded!==undefined?externalExpanded:expanded;
  return <StudioThemeProvider><StudioFeaturesProvider value={features}>
   <NotesPanel
    markers={items}
    types={{'#169cff':'默认'}}
    selected={[]}
    expanded={currentExpanded}
    setExpanded={setExpanded}
    locked={false}
    revision={revision}
    command={vi.fn(async()=>({}))}
    select={vi.fn()}
    creationColor="#169cff"
    setCreationColor={vi.fn()}
   />
  </StudioFeaturesProvider></StudioThemeProvider>;
 }
 const rendered=render(<Host items={markers} expanded={options.expanded} revision={options.revision??1}/>);
 return {...rendered,update:(next:readonly ListedTimeMarker[],nextOptions:{expanded?:string;revision?:number}={})=>rendered.rerender(<Host items={next} expanded={nextOptions.expanded} revision={nextOptions.revision??1}/>)};
}

it('hides the Agent filter tab when no Agent markers exist',()=>{
 const ui=renderPanel([
  marker({id:'u1',number:1,notes:'调亮标题'}),
  marker({id:'u2',number:2,notes:'放慢转场',completion:{requestVersion:1}}),
 ]);
 expect(ui.queryByRole('tab',{name:/Agent/})).toBeNull();
 expect(ui.getByRole('tab',{name:/待处理/}).textContent).toBe('待处理1');
 expect(ui.getByRole('tab',{name:/已完成/}).textContent).toBe('已完成1');
 expect(ui.getByRole('tab',{name:/全部/}).textContent).toBe('全部2');
});

it('separates Agent markers from pending and done tabs and shows the Agent tab only when present',()=>{
 const items=[
  marker({id:'u1',number:1,notes:'调亮标题'}),
  marker({id:'u2',number:2,notes:'放慢转场',completion:{requestVersion:1}}),
  marker({id:'a1',number:3,origin:'agent',label:'高潮进入'}),
  marker({id:'a2',number:4,origin:'agent',label:'旁白第一句',completion:{requestVersion:1}}),
 ];
 const ui=renderPanel(items);
 expect(ui.getByRole('tab',{name:/待处理/}).textContent).toBe('待处理1');
 expect(ui.getByRole('tab',{name:/已完成/}).textContent).toBe('已完成1');
 expect(ui.getByRole('tab',{name:/Agent/}).textContent).toBe('Agent2');
 expect(ui.getByRole('tab',{name:/全部/}).textContent).toBe('全部4');

 expect(ui.getByText('调亮标题')).toBeTruthy();
 expect(ui.queryByText('高潮进入')).toBeNull();
 expect(ui.queryByText('旁白第一句')).toBeNull();

 fireEvent.click(ui.getByRole('tab',{name:/已完成/}));
 expect(ui.getByText('放慢转场')).toBeTruthy();
 expect(ui.queryByText('旁白第一句')).toBeNull();

 fireEvent.click(ui.getByRole('tab',{name:/Agent/}));
 expect(ui.getByText('高潮进入')).toBeTruthy();
 expect(ui.getByText('旁白第一句')).toBeTruthy();
 expect(ui.queryByText('调亮标题')).toBeNull();

 fireEvent.click(ui.getByRole('tab',{name:/全部/}));
 expect(ui.getByText('调亮标题')).toBeTruthy();
 expect(ui.getByText('放慢转场')).toBeTruthy();
 expect(ui.getByText('高潮进入')).toBeTruthy();
 expect(ui.getByText('旁白第一句')).toBeTruthy();
});

it('falls back from Agent tab to pending when the last Agent marker disappears',()=>{
 const userPending=marker({id:'u1',number:1,notes:'修改片头'});
 const agentNote=marker({id:'a1',number:2,origin:'agent',label:'节拍点'});
 const ui=renderPanel([userPending,agentNote]);
 fireEvent.click(ui.getByRole('tab',{name:/Agent/}));
 expect(ui.getByText('节拍点')).toBeTruthy();

 ui.update([userPending]);
 expect(ui.queryByRole('tab',{name:/Agent/})).toBeNull();
 expect(ui.getByRole('tab',{name:/待处理/}).getAttribute('aria-selected')).toBe('true');
 expect(ui.getByText('修改片头')).toBeTruthy();
});

it('falls back to marker label before empty note placeholder for all markers',()=>{
 const ui=renderPanel([
  marker({id:'u1',number:1,label:'标题兜底'}),
  marker({id:'u2',number:2,label:''}),
  marker({id:'a1',number:3,origin:'agent',label:'副歌切点'}),
 ]);
 expect(ui.getByText('标题兜底')).toBeTruthy();
 expect(ui.getByText('没有备注')).toBeTruthy();

 fireEvent.click(ui.getByRole('tab',{name:/Agent/}));
 expect(ui.getByText('副歌切点')).toBeTruthy();
});

it('keeps comments mode unchanged without an Agent tab',()=>{
 const ui=renderPanel([
  marker({id:'c1',number:1,origin:'agent',notes:'云端评论'}),
 ],{comments:true});
 expect(ui.queryByRole('tab',{name:/Agent/})).toBeNull();
 expect(ui.getByRole('tab',{name:/待处理/}).textContent).toBe('待处理1');
 expect(ui.getByRole('tab',{name:/已关闭/}).textContent).toBe('已关闭0');
 expect(ui.getByRole('tab',{name:/全部/}).textContent).toBe('全部1');
 expect(ui.getByText('云端评论')).toBeTruthy();
});

it('keeps an expanded Agent marker draft mounted when another window converts it to a user marker',async()=>{
 const agent1=marker({id:'a1',number:1,origin:'agent',label:'高潮进入',notes:'原始备注'});
 const agent2=marker({id:'a2',number:2,origin:'agent',label:'节拍点'});
 const ui=renderPanel([agent1,agent2],{revision:1});
 fireEvent.click(ui.getByRole('tab',{name:/Agent/}));
 fireEvent.click(ui.getByRole('button',{name:/编辑 AI 标记：原始备注/}));
 const textarea=ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement;
 fireEvent.change(textarea,{target:{value:'本地未保存草稿'}});
 expect(textarea.value).toBe('本地未保存草稿');

 ui.update([{...agent1,origin:'user',notes:'另一窗口保存的内容'},agent2],{revision:2});
 await waitFor(()=>expect(ui.getByRole('alert').textContent).toContain('草稿已保留'));
 expect((ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).value).toBe('本地未保存草稿');
});

it('switches to a matching filter tab when an external expand targets a marker outside the Agent tab',async()=>{
 const agent1=marker({id:'a1',number:1,origin:'agent',label:'节拍点'});
 const created=marker({id:'u1',number:2,origin:'user',notes:'新参数标记'});
 const ui=renderPanel([agent1]);
 fireEvent.click(ui.getByRole('tab',{name:/Agent/}));
 expect(ui.getByRole('tab',{name:/Agent/}).getAttribute('aria-selected')).toBe('true');

 ui.update([agent1,created],{expanded:created.id,revision:2});
 await waitFor(()=>expect(ui.getByRole('tab',{name:/待处理/}).getAttribute('aria-selected')).toBe('true'));
 expect((ui.getByLabelText('AI 标记评论') as HTMLTextAreaElement).value).toBe('新参数标记');
});
