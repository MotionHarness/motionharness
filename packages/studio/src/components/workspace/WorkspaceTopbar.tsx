import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ProjectTypeInfo, type StudioProjectType } from "./ProjectTypeInfo.js";
import { CommunityDialog } from "./CommunityDialog.js";
import { AgentHookStatus, useAgentSync } from "./AgentHookManager.js";
import type { ReactNode } from "react";
import { ChevronDown, Download, FilePlus2, FolderOpen, FileInput, History, Info, Keyboard, Languages, LayoutGrid, Sun, Moon, RotateCw, PanelRightClose, PanelRightOpen, ListRestart, CircleHelp } from "lucide-react";
import { StudioChrome, useStudioTheme, type StudioTheme } from "../../lib/theme.js";
import { Button } from "@motionharness/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@motionharness/ui/dropdown-menu";
import { StudioMark } from "./StudioLogo.js";
import { StudioShortcutsDialog } from "./StudioShortcutsDialog.js";
import { Annot } from "../common/Annot.js";
import { SunDot } from "../common/Constructs.js";
import { useStudioI18n } from "../../lib/i18n.js";
import { PerformanceMenuSlot, type PerformanceControls } from "./performance-menu.js";

// The template community is reachable by direct link only until its public launch.
const TEMPLATE_COMMUNITY_ENTRY = false;

// The mark writes itself once per page load, not on every remount.
let markWritten = false;

export function WorkspaceTopbar({
  title,
  projectType = "pro",
  hostVersion,
  hostActions,
  saveStatus,
  exportStatus,
  actions,
  onDock,
  onThemeChange,
  onQuickStart,
  quickStartDisabled,
  dockOpen,
  dockId,
  onToggleDock,
  onExportProject,
  projectBusy,
  onLaunchProject,
  onReopenProject,
  reopenBusy,
  onRename,
}: {
  title: string;
  projectType?: StudioProjectType;
  hostVersion?: string;
  hostActions?: ReactNode;
  saveStatus: ReactNode;
  exportStatus?: ReactNode;
  actions: ReactNode;
  onThemeChange?(theme:StudioTheme): void;
  onQuickStart?(opener:HTMLButtonElement|null): void;
  quickStartDisabled?: boolean;
  onDock(tab: "history" | "global"): void;
  dockOpen?: boolean;
  dockId?: string;
  onToggleDock?(): void;
  onExportProject?():void;
  projectBusy?:boolean;
  onLaunchProject?(mode:"open"|"create"|"import", opener:HTMLButtonElement|null, type?:StudioProjectType):void;
  onReopenProject?():void;
  reopenBusy?:boolean;
  onRename?(title:string):Promise<void>|void;
}) {
  const projectMenuButton=useRef<HTMLButtonElement>(null);
  const agentSync=useAgentSync();
  const openHookManager=agentSync?.request?agentSync.openManager:undefined;
  const hookNeedsReconnect=agentSync?.sync?.enabled&&agentSync.sync.agents.some(agent=>agent.enabled!==false&&agent.issue?.code==='missingExecutable');
  const [communityOpen,setCommunityOpen]=useState(false);
  const [shortcutsOpen,setShortcutsOpen]=useState(false);
  const [performanceControls,setPerformanceControls]=useState<PerformanceControls|null>(null);
  const performanceMenu=performanceControls?.menu;
  const {locale,setLocale,text}=useStudioI18n();
  const [writing]=useState(()=>{const first=!markWritten;markWritten=true;return first;});
  // Callback identity changes with parent renders; events must still use the
  // latest committed handlers without invalidating static chrome subtrees.
  const callbacks=useRef({onDock,onExportProject,onLaunchProject,onToggleDock,onReopenProject,onRename,onQuickStart});
  const afterMenuClose=useRef<{run():void;restoreFocus?:boolean}|null>(null);
  useLayoutEffect(()=>{callbacks.current={onDock,onExportProject,onLaunchProject,onToggleDock,onReopenProject,onRename,onQuickStart};});
  const hasReopen=Boolean(onReopenProject),hasLaunch=Boolean(onLaunchProject),hasExport=Boolean(onExportProject),hasDockToggle=Boolean(onToggleDock);
  const hasQuickStart=Boolean(onQuickStart);
  const {theme,setTheme}=useStudioTheme();
  const en=locale==="en";
  const brand=useMemo(()=><div className="studio-brand">
    <h1 className="sr-only">MotionHarness Studio</h1>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button data-telemetry-id="topbar.project-menu" className="studio-brand-menu" ref={projectMenuButton} variant="ghost" size="sm" aria-label={text("工程菜单")} title={text("工程菜单")}>
          <StudioMark className="studio-brand-symbol" width={44} height={27} writing={writing}/>
          <ChevronDown className="studio-brand-chevron" size={12} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="studio-brand-menu-content" align="start" sideOffset={8} onCloseAutoFocus={event=>{
        const action=afterMenuClose.current;
        afterMenuClose.current=null;
        if(!action)return;
        // Dialogs own focus; an export can let the menu restore it first.
        if(!action.restoreFocus)event.preventDefault();
        action.run();
      }}>
        <div className="studio-brand-menu-head" role="presentation">
          <StudioMark width={34} height={21}/>
          <span><b>MotionHarness</b>{hostVersion&&<small>v{hostVersion}</small>}</span>
        </div>
        <DropdownMenuLabel>{text("工程")}</DropdownMenuLabel>
        {hasLaunch&&<>
          <DropdownMenuItem data-telemetry-id="project.create" disabled={projectBusy} onSelect={()=>callbacks.current.onLaunchProject?.("create",projectMenuButton.current,"standard")}><FilePlus2/>{en?"New Standard project":"新建 Standard 工程"}</DropdownMenuItem>
          <DropdownMenuItem data-telemetry-id="project.create-pro" disabled={projectBusy} onSelect={()=>callbacks.current.onLaunchProject?.("create",projectMenuButton.current,"pro")}><FilePlus2/>{en?"New Pro project":"新建 Pro 工程"}</DropdownMenuItem>
          <DropdownMenuItem data-telemetry-id="project.open-directory" disabled={projectBusy} onSelect={()=>callbacks.current.onLaunchProject?.("open",projectMenuButton.current)}><FolderOpen/>{text("打开工程")}</DropdownMenuItem>
          <DropdownMenuItem data-telemetry-id="project.import" disabled={projectBusy} onSelect={()=>callbacks.current.onLaunchProject?.("import",projectMenuButton.current)}><FileInput/>{text("导入工程文件")}</DropdownMenuItem>
        </>}
        {hasExport&&<DropdownMenuItem data-telemetry-id="project.export-editable" disabled={projectBusy} onSelect={()=>{afterMenuClose.current={run:()=>callbacks.current.onExportProject?.(),restoreFocus:true};}}><Download/>{text("导出工程")}</DropdownMenuItem>}
        {hasReopen&&<DropdownMenuItem data-telemetry-id="project.reopen-menu" disabled={reopenBusy} onSelect={()=>callbacks.current.onReopenProject?.()}><RotateCw/>{text('重新打开当前工程')}</DropdownMenuItem>}
        {TEMPLATE_COMMUNITY_ENTRY&&<DropdownMenuItem asChild data-telemetry-id="project.templates"><a href={'https://motionharness.top/templates/?lang='+locale} target="_blank" rel="noopener noreferrer"><LayoutGrid/>{en?'Template community':'模板社区'}</a></DropdownMenuItem>}
        <DropdownMenuSeparator/>
        <DropdownMenuItem data-telemetry-id="project.history" onSelect={() => callbacks.current.onDock("history")}><History />{text("版本与历史")}</DropdownMenuItem>
        <DropdownMenuItem data-telemetry-id="project.settings" onSelect={() => callbacks.current.onDock("global")}><Info />{text(projectType==="standard"?"工程信息":"工程设置")}</DropdownMenuItem>
        <DropdownMenuSeparator/>
        {hasQuickStart&&<DropdownMenuItem data-telemetry-id="topbar.quick-start" disabled={quickStartDisabled} onSelect={()=>{afterMenuClose.current={run:()=>callbacks.current.onQuickStart?.(projectMenuButton.current)};}}>
          <CircleHelp/>{text("快速上手")}
        </DropdownMenuItem>}
        <DropdownMenuItem data-telemetry-id="topbar.shortcuts" aria-haspopup="dialog" onSelect={()=>{afterMenuClose.current={run:()=>setShortcutsOpen(true)};}}>
          <Keyboard />{text("键盘快捷键")}
        </DropdownMenuItem>
        {performanceMenu}
        <DropdownMenuItem data-telemetry-id="topbar.theme" onSelect={()=>void (onThemeChange??setTheme)(theme==="dark"?"light":"dark")}>
          {theme==="dark"?<Sun/>:<Moon/>}{text(theme==="dark"?"切换亮色":"切换暗色")}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-telemetry-id="topbar.language" aria-label={text("界面语言")}><Languages/>{text("界面语言")}<span className="studio-menu-value">{en?"English":"中文"}</span></DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup value={locale} onValueChange={value=>setLocale(value as 'zh-CN'|'en')}>
              <DropdownMenuRadioItem data-telemetry-id="language.zh-cn" value="zh-CN">中文</DropdownMenuRadioItem>
              <DropdownMenuRadioItem data-telemetry-id="language.en" value="en">English</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {openHookManager&&<DropdownMenuItem data-telemetry-id="menu.marker-sync" aria-haspopup="dialog" onSelect={()=>{afterMenuClose.current={run:()=>openHookManager(projectMenuButton.current)};}}>
          <ListRestart aria-hidden="true"/>{text(hookNeedsReconnect?"重新接入标记同步":"标记自动同步")+"…"}
        </DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
    {hostActions}
  </div>,[locale,projectBusy,reopenBusy,hasLaunch,hasExport,hasReopen,hasQuickStart,quickStartDisabled,hostVersion,hostActions,projectType,writing,theme,setTheme,onThemeChange,performanceMenu,openHookManager,hookNeedsReconnect]);
  return (
    <PerformanceMenuSlot.Provider value={setPerformanceControls}>
    <StudioChrome className="studio-topbar" data-telemetry-region="topbar" role="banner">
      {brand}
      <div className="studio-project-identity">
        <Annot className="studio-project-annot" en="PROJECT" zh="工程"/>
        <ProjectTitle title={title} rename={onRename?value=>callbacks.current.onRename?.(value):undefined}/>
        <ProjectTypeInfo projectType={projectType}/>
        <div className="studio-save-indicator">
          {saveStatus}
        </div>
      </div>
      <CommunityDialog open={communityOpen} close={()=>setCommunityOpen(false)}/>
      <StudioShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} returnFocusTo={projectMenuButton.current} diagnostics={Boolean(performanceMenu)}/>
      <div className="studio-top-actions">
        {exportStatus}
        {performanceControls?.trigger}
        <AgentHookStatus menuButton={projectMenuButton}/>
        <Button data-telemetry-id="topbar.community" className="studio-community-pill" variant="outline" size="sm" title={text("加入内测群")} onClick={()=>setCommunityOpen(true)}><SunDot/><span>{text("加入内测群")}</span></Button>
        {actions}
        {hasDockToggle && <Button data-telemetry-id="topbar.dock" className="studio-topbar-control" variant="ghost" size="icon"
          aria-label={text(dockOpen ? "收起侧栏" : "展开侧栏")} title={text(dockOpen ? "收起侧栏" : "展开侧栏")}
          aria-expanded={dockOpen} aria-controls={dockId} onClick={()=>callbacks.current.onToggleDock?.()}>
          {dockOpen ? <PanelRightClose /> : <PanelRightOpen />}
        </Button>}
      </div>
    </StudioChrome>
    </PerformanceMenuSlot.Provider>
  );
}

/** Click the name to rename in place; Enter commits, Escape restores. */
function ProjectTitle({title,rename}:{title:string;rename?(title:string):Promise<void>|void}){
  const {text}=useStudioI18n();
  const [draft,setDraft]=useState<string>();
  const [busy,setBusy]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  useLayoutEffect(()=>{if(draft!==undefined)input.current?.select();},[draft!==undefined]);
  if(!rename)return <div className="studio-project-title" title={title}>{title}</div>;
  const commit=async()=>{
    const next=draft?.trim();
    if(!next||next===title||busy){setDraft(undefined);return;}
    setBusy(true);
    try{await rename(next);setDraft(undefined);}catch{input.current?.focus();}finally{setBusy(false);}
  };
  if(draft===undefined)return <button type="button" className="studio-project-title" data-telemetry-id="topbar.rename" title={text("重命名工程")} onClick={()=>setDraft(title)}>{title}</button>;
  return <input ref={input} data-telemetry-id="topbar.rename.field" className="studio-project-title studio-project-title-input" aria-label={text("工程名称")} value={draft} disabled={busy} maxLength={120}
    onChange={event=>setDraft(event.target.value)} onBlur={()=>void commit()}
    onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void commit();}if(event.key==='Escape'){event.preventDefault();setDraft(undefined);}}}/>;
}
