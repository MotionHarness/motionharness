// @vitest-environment jsdom
import {act,cleanup,render,screen} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {setLocale} from '@motionharness/core/i18n';
import {useStudioI18n} from '../src/lib/i18n.js';
afterEach(()=>{cleanup();setLocale('zh-CN');});
it('updates chrome labels without rewriting authored text',()=>{
 setLocale('zh-CN');function Sample(){const {text}=useStudioI18n();return <><button>{text('新建工程')}</button><span>新品发布</span></>;}
 render(<Sample/>);expect(screen.getByRole('button',{name:'新建工程'})).toBeTruthy();act(()=>setLocale('en'));expect(screen.getByRole('button',{name:'New project'})).toBeTruthy();expect(screen.getByText('新品发布')).toBeTruthy();
});

it('uses compact English rail labels while retaining full accessible names and Chinese labels',async()=>{
 const {WorkspaceToolrail}=await import('../src/components/workspace/WorkspaceToolrail.js');
 const {StudioThemeProvider}=await import('../src/lib/theme.js');
 setLocale('en');
 render(<StudioThemeProvider><WorkspaceToolrail expanded={false} onExpandedChange={()=>{}} activeTool="select" onSelect={()=>{}} panels={{assets:null,components:null,effects:null,layers:null}} locked={false}/></StudioThemeProvider>);
 const components=screen.getByRole('button',{name:'Components'}),effects=screen.getByRole('button',{name:'Effect library'});
 expect(components.textContent).toBe('Parts');expect(components.title).toBe('Components');
 expect(effects.textContent).toBe('Effects');expect(effects.title).toBe('Effect library');
 act(()=>setLocale('zh-CN'));
 expect(screen.getByRole('button',{name:'组件'}).textContent).toBe('组件');
 expect(screen.getByRole('button',{name:'效果库'}).textContent).toBe('效果库');
});

it('translates the new scale group and link actions when the locale changes',async()=>{
 const {TransformFields}=await import('../src/components/parameters/TransformFields.js');
 const {ParameterField}=await import('../src/components/parameters/ParameterField.js');
 const fields=(['scaleX','scaleY'] as const).map(axis=><ParameterField key={axis} parameter={{kind:'number',basicProperty:axis,label:axis,default:1}} value={1} contextKey={axis} testId={axis} onCommit={async()=>{}}/>);
 setLocale('zh-CN');render(<TransformFields scaleLinked onScaleLinkChange={()=>{}}>{fields}</TransformFields>);
 expect(screen.getByRole('group',{name:'缩放'})).toBeTruthy();
 act(()=>setLocale('en'));
 expect(screen.getByRole('group',{name:'Scale'})).toBeTruthy();
 expect(screen.getByRole('button',{name:'Unlink scale axes'})).toBeTruthy();
});
