// @vitest-environment jsdom
import { cleanup,fireEvent,render,screen,within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Button} from '@motionharness/ui/button';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { WorkspaceTopbar } from '../src/components/workspace/WorkspaceTopbar.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { StudioI18nProvider } from '../src/lib/i18n.js';
import { PerformancePanel } from '../src/components/performance/PerformancePanel.js';
import { AgentHookProvider } from '../src/components/workspace/AgentHookManager.js';
import { StudioAccountSlot } from '../src/components/workspace/account-slot.js';
beforeEach(()=>vi.stubGlobal('ResizeObserver',class {observe(){} unobserve(){} disconnect(){}}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
it.each([
 {projectType:'standard',locale:'zh-CN',platform:'MacIntel',shortcut:'⌘⌥⇧P'},
 {projectType:'pro',locale:'zh-CN',platform:'Win32',shortcut:'Ctrl+Alt+Shift+P'},
 {projectType:'pro',locale:'en',platform:'MacIntel',shortcut:'⌘⌥⇧P'},
 {projectType:'standard',locale:'en',platform:'Win32',shortcut:'Ctrl+Alt+Shift+P'},
] as const)('synchronizes the $projectType menu and shortcut with $locale on $platform',async({projectType,locale,platform,shortcut})=>{
 vi.spyOn(navigator,'platform','get').mockReturnValue(platform);
 const user=userEvent.setup(),name=locale==='en'?'Performance diagnostics':'性能诊断';
 const props={title:'Demo',projectType,saveStatus:'Saved',onDock:vi.fn()};
 const request=async<T,>()=>({enabled:true,agents:[{agent:'codex',configured:true,connection:'connected'}]} as T);
 const wrap=(diagnostics:boolean)=><StudioI18nProvider locale={locale}><StudioThemeProvider><AgentHookProvider request={request}><WorkspaceTopbar {...props}
   actions={diagnostics?<PerformancePanel context={{projectType,buildId:'menu',revision:1,width:320,height:180,fps:30,duration:2}} locked={false} startPlayback={()=>{}}/>:null}/></AgentHookProvider></StudioThemeProvider></StudioI18nProvider>;
 const view=render(wrap(true));
 expect(screen.queryByRole('button',{name})).toBeNull();
 const menu=()=>screen.getByRole('button',{name:locale==='en'?'Project menu':'工程菜单'});
 const help=async()=>{
  await user.click(menu());
  screen.getByRole('menuitem',{name:locale==='en'?'Help':'帮助'}).focus();
  await user.keyboard('{ArrowRight}');
 };
 await help();
 let item=screen.getByRole('menuitemcheckbox',{name});
 expect(item.getAttribute('aria-checked')).toBe('false');
 expect(item.querySelector(':scope > svg.lucide-activity')).not.toBeNull();
 expect(item.querySelector('[data-slot="dropdown-menu-shortcut"]')?.textContent).toBe(shortcut);
 await user.click(item);expect(screen.getByRole('button',{name})).toBeTruthy();
 const trigger=screen.getByRole('button',{name}),hook=document.querySelector('[data-telemetry-id="topbar.agent-hooks"]');
 expect(trigger.nextElementSibling).toBe(hook);
 trigger.focus();await user.tab();expect(document.activeElement).toBe(hook);
 await help();
 item=screen.getByRole('menuitemcheckbox',{name});expect(item.getAttribute('aria-checked')).toBe('true');
 const key={code:'KeyP',key:'P',ctrlKey:true,altKey:true,shiftKey:true};
 fireEvent.keyDown(item,key);
 expect(screen.getByRole('menuitemcheckbox',{name}).getAttribute('aria-checked')).toBe('false');
 expect(screen.queryByRole('button',{name})).toBeNull();
 fireEvent.keyDown(screen.getByRole('menuitemcheckbox',{name}),key);
 expect(screen.getByRole('menuitemcheckbox',{name}).getAttribute('aria-checked')).toBe('true');
 await user.click(screen.getByRole('menuitemcheckbox',{name}));expect(screen.queryByRole('button',{name})).toBeNull();
 view.rerender(wrap(false));await user.click(menu());
 expect(screen.queryByRole('menuitemcheckbox',{name})).toBeNull();
});
it('keeps handlers fresh when chrome is reused and refreshes status',()=>{
 const initial=vi.fn(),next=vi.fn();
 const props={title:'Demo',saveStatus:'Saved',actions:null,onDock:vi.fn(),onToggleDock:initial,dockOpen:true};
 const view=render(<WorkspaceTopbar {...props}/>,{wrapper:StudioThemeProvider});
 view.rerender(<WorkspaceTopbar {...props} onToggleDock={next} saveStatus="Saving"/>);
 fireEvent.click(screen.getByRole('button',{name:'收起侧栏'}));expect(next).toHaveBeenCalledOnce();expect(initial).not.toHaveBeenCalled();
 expect(screen.getByText('Saving')).toBeTruthy();
 const type=screen.getByRole('group',{name:'编辑模式'});
 expect(within(type).getByRole('button',{name:'PRO'}).getAttribute('aria-pressed')).toBe('true');
 expect(within(type).getByRole('button',{name:'标准'}).getAttribute('aria-pressed')).toBe('false');
});
it('groups the account and community actions beside beta signup, with theme and language in the menu',async()=>{
 const user=userEvent.setup(),undo=vi.fn(),locale=vi.fn(),openCommunity=vi.fn(),openAccount=vi.fn();
 const actions=<><Button onClick={undo}>撤销</Button><Button disabled>重做</Button><Button>导出</Button></>;
 render(<StudioI18nProvider locale="zh-CN" onLocaleChange={locale}><StudioThemeProvider><WorkspaceTopbar title="Demo" saveStatus="Saved" actions={actions} hostActions={<StudioAccountSlot><Button onClick={openAccount}>账号</Button></StudioAccountSlot>} onDock={vi.fn()} onToggleDock={vi.fn()} onTemplateCommunity={openCommunity}/></StudioThemeProvider></StudioI18nProvider>);
 const bar=screen.getByRole('banner');
 for(const name of ['撤销','重做','导出','展开侧栏','加入内测群','模板社区','账号'])expect(within(bar).getByRole('button',{name})).toBeTruthy();
 const group=within(bar).getByRole('group',{name:'模板社区与账号'});
 const [account,templates]=within(group).getAllByRole('button');
 expect(account.textContent).toBe('账号');
 expect(templates.getAttribute('aria-label')).toBe('模板社区');
 expect(group.previousElementSibling).toBe(within(bar).getByRole('button',{name:'加入内测群'}));
 await user.click(account);expect(openAccount).toHaveBeenCalledOnce();expect(openCommunity).not.toHaveBeenCalled();
 await user.click(templates);expect(openCommunity).toHaveBeenCalledOnce();
 expect(within(bar).queryByRole('combobox',{name:'界面语言'})).toBeNull();
 expect(within(bar).queryByRole('button',{name:'切换界面主题'})).toBeNull();
 expect(within(bar).queryByRole('button',{name:'更多操作'})).toBeNull();
 await user.click(within(bar).getByRole('button',{name:'撤销'}));expect(undo).toHaveBeenCalledOnce();
 await user.click(within(bar).getByRole('button',{name:'工程菜单'}));
 expect(screen.queryByRole('menuitem',{name:'加入内测群'})).toBeNull();
 expect(screen.queryByRole('menuitem',{name:'模板社区'})).toBeNull();
 expect(screen.queryByRole('menuitem',{name:'键盘快捷键'})).toBeNull();
 screen.getByRole('menuitem',{name:'Studio 设置'}).focus();
 await user.keyboard('{ArrowRight}');
 expect(await screen.findByRole('menuitem',{name:'键盘快捷键'})).toBeTruthy();
 await user.keyboard('{Escape}{Escape}');
 await user.click(within(bar).getByRole('button',{name:'工程菜单'}));
 await user.click(screen.getByRole('menuitem',{name:'切换亮色'}));
 expect(bar.getAttribute('data-studio-theme')).toBe('light');
 await user.click(within(bar).getByRole('button',{name:'工程菜单'}));
 expect(screen.getByRole('menuitem',{name:'切换暗色'})).toBeTruthy();
 // The language submenu, by keyboard: open it, move to English, choose it.
 screen.getByRole('menuitem',{name:/界面语言/}).focus();
 await user.keyboard('{ArrowRight}');
 expect(await screen.findByRole('menuitemradio',{name:'English'})).toBeTruthy();
 await user.keyboard('{ArrowDown}{Enter}');
 expect(locale).toHaveBeenCalledWith('en');
});
it('renames the project in place: Enter commits, Escape restores',async()=>{
 const user=userEvent.setup(),rename=vi.fn(async()=>{});
 render(<StudioThemeProvider><WorkspaceTopbar title="Demo" saveStatus="Saved" actions={null} onDock={vi.fn()} onRename={rename}/></StudioThemeProvider>);
 await user.click(screen.getByRole('button',{name:'Demo'}));
 const field=screen.getByRole('textbox',{name:'工程名称'});
 await user.clear(field);await user.type(field,'Night city{Escape}');
 expect(rename).not.toHaveBeenCalled();expect(screen.getByRole('button',{name:'Demo'})).toBeTruthy();
 await user.click(screen.getByRole('button',{name:'Demo'}));
 await user.clear(screen.getByRole('textbox',{name:'工程名称'}));await user.type(screen.getByRole('textbox',{name:'工程名称'}),'Night city{Enter}');
 expect(rename).toHaveBeenCalledWith('Night city');
});
it('explains the current type on click without launching or converting the project',async()=>{
 const launch=vi.fn();
 const props={title:'Demo',saveStatus:'Saved',actions:null,onThemeChange:vi.fn(),onDock:vi.fn(),onLaunchProject:launch};
 const view=render(<WorkspaceTopbar {...props}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole('button',{name:'PRO'}));
 const explanation=await screen.findByRole('tooltip');
 expect(explanation.textContent).toContain('编辑的对象和属性');
 expect(explanation.textContent).toContain('在当前 Pro 工程中继续扩展');
 expect(explanation.textContent).toContain('Standard 与 Pro 工程独立保存');
 expect(explanation.textContent).toContain('不会切换或自动转换工程');
 expect(launch).not.toHaveBeenCalled();
 view.rerender(<WorkspaceTopbar {...props} projectType="standard"/>);
 expect(explanation.textContent).toContain('按需另存为 Pro 工程');
 expect(explanation.textContent).not.toContain('在当前 Pro 工程中继续扩展');
 const type=screen.getByRole('group',{name:'编辑模式'});
 expect(within(type).getByRole('button',{name:'标准'}).getAttribute('aria-pressed')).toBe('true');
 expect(within(type).getByRole('button',{name:'PRO'}).getAttribute('aria-pressed')).toBe('false');
});
it('passes the selected type only for creation and preserves open and import arguments',async()=>{
 const user=userEvent.setup(),initial=vi.fn(),launch=vi.fn();
 const props={title:'Demo',saveStatus:'Saved',actions:null,onThemeChange:vi.fn(),onDock:vi.fn()};
 const view=render(<WorkspaceTopbar {...props} onLaunchProject={initial}/>,{wrapper:StudioThemeProvider});
 view.rerender(<WorkspaceTopbar {...props} onLaunchProject={launch}/>);
 const opener=screen.getByRole('button',{name:'工程菜单'});
 await user.click(opener);
 await user.click(screen.getByRole('menuitem',{name:'打开与导入的区别'}));
 expect((await screen.findByRole('tooltip')).textContent).toBe('打开会继续编辑原工程文件夹，导入会将 .vmg 解包成一份新工程。');
 expect(launch).not.toHaveBeenCalled();
 await user.click(screen.getByRole('menuitem',{name:'打开工程文件夹…'}));
 for(const label of ['Standard 工程','Pro 工程']){
  await user.click(opener);
  screen.getByRole('menuitem',{name:'新建工程'}).focus();
  await user.keyboard('{ArrowRight}');
  await user.click(screen.getByRole('menuitem',{name:label}));
 }
 await user.click(opener);
 await user.click(screen.getByRole('menuitem',{name:'导入 .vmg…'}));
 expect(initial).not.toHaveBeenCalled();
 expect(launch.mock.calls).toEqual([
  ['open',opener],['create',opener,'standard'],['create',opener,'pro'],['import',opener],
 ]);
});
