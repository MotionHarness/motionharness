import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ProjectTypeInfo, type StudioProjectType } from "./ProjectTypeInfo.js";
import { CommunityDialog } from "./CommunityDialog.js";
import { AgentHookStatus, useAgentSync } from "./AgentHookManager.js";
import type { ReactNode } from "react";
import { BookOpen, ChevronDown, CircleHelp, Download, FileInput, FilePlus2, FolderCog, FolderOpen, History, Info, Keyboard, Languages, LayoutGrid, ListRestart, Moon, PanelRightClose, PanelRightOpen, RotateCw, Settings2, Sun } from "lucide-react";
import { StudioChrome, useStudioTheme, type StudioTheme } from "../../lib/theme.js";
import { Button } from "@motionharness/ui/button";
import { ButtonGroup } from "@motionharness/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@motionharness/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@motionharness/ui/tooltip";
import { StudioMark } from "./StudioLogo.js";
import { StudioShortcutsDialog } from "./StudioShortcutsDialog.js";
import { SunDot } from "../common/Constructs.js";
import { useStudioI18n } from "../../lib/i18n.js";
import { PerformanceMenuSlot, type PerformanceControls } from "./performance-menu.js";
import { useMenuSelection } from "../common/useMenuSelection.js";
import { useStudioFeatures } from "../../studio/studio-product.js";
import { ProjectMenu, type ProjectMenuItem, type ProjectMenuSection } from "./project-menu.js";
import { StudioAccountTarget } from "./account-slot.js";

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
  onTemplateCommunity,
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
  onTemplateCommunity?():void;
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
  const communityButton=useRef<HTMLButtonElement>(null);
  const agentSync=useAgentSync();
  const features=useStudioFeatures();
  const openHookManager=agentSync?.request?agentSync.openManager:undefined;
  const hookNeedsReconnect=agentSync?.sync?.enabled&&agentSync.sync.agents.some(agent=>agent.enabled!==false&&agent.issue?.code==='missingExecutable');
  const [communityOpen,setCommunityOpen]=useState(false);
  const [accountTarget,setAccountTarget]=useState<HTMLDivElement|null>(null);
  const [shortcutsOpen,setShortcutsOpen]=useState(false);
  const [menuItems,setMenuItems]=useState<Record<string, ProjectMenuItem>>({});
  const setMenuItem=useCallback((id:string,item?:ProjectMenuItem)=>{
    setMenuItems(current=>{
      const next={...current};
      if(item)next[id]=item;
      else delete next[id];
      return next;
    });
  },[]);
  const [performanceControls,setPerformanceControls]=useState<PerformanceControls|null>(null);
  const performanceMenu=performanceControls?.menu;
  const {locale,setLocale,text}=useStudioI18n();
  const [writing]=useState(()=>{const first=!markWritten;markWritten=true;return first;});
  // Callback identity changes with parent renders; events must still use the
  // latest committed handlers without invalidating static chrome subtrees.
  const callbacks=useRef({onDock,onExportProject,onLaunchProject,onToggleDock,onReopenProject,onRename,onQuickStart,onTemplateCommunity});
  const {afterClose,onCloseAutoFocus}=useMenuSelection();
  useLayoutEffect(()=>{callbacks.current={onDock,onExportProject,onLaunchProject,onToggleDock,onReopenProject,onRename,onQuickStart,onTemplateCommunity};});
  const hasReopen=Boolean(onReopenProject),hasLaunch=Boolean(onLaunchProject),hasExport=Boolean(onExportProject),hasDockToggle=Boolean(onToggleDock);
  const hasQuickStart=Boolean(onQuickStart);
  const {theme,setTheme}=useStudioTheme();
  const en=locale==="en";
  const brand=useMemo(()=>{
    const entries:Record<ProjectMenuSection,ReactNode[]>={navigation:[],project:[],settings:[]};
    for(const [id,{label,icon:Icon,section,disabled,dialog,select}] of Object.entries(menuItems)){
      entries[section??"settings"].push(<DropdownMenuItem key={id} data-telemetry-id={id} disabled={disabled}
        aria-haspopup={dialog?"dialog":undefined} onSelect={()=>dialog?afterClose(()=>select(projectMenuButton.current)):select(projectMenuButton.current)}>
        <Icon/>{label}
      </DropdownMenuItem>);
    }
    return <div className="studio-brand">
    <h1 className="sr-only">MotionHarness Studio</h1>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button data-telemetry-id="topbar.project-menu" className="studio-brand-menu" ref={projectMenuButton} variant="ghost" size="sm" aria-label={text("工程菜单")} title={text("工程菜单")}>
          <StudioMark className="studio-brand-symbol" width={44} height={27} writing={writing}/>
          <ChevronDown className="studio-brand-chevron" size={12} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="studio-brand-menu-content" align="start" sideOffset={8} onCloseAutoFocus={onCloseAutoFocus}>
        <div className="studio-brand-menu-head" role="presentation">
          <StudioMark width={34} height={21}/>
          <span><b>MotionHarness</b>{hostVersion&&<small>v{hostVersion}</small>}</span>
        </div>
        {hasLaunch&&<>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-telemetry-id="project.group.new" data-project-menu-group="new" disabled={projectBusy}><FilePlus2/>{text("新建工程")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem data-telemetry-id="project.create" disabled={projectBusy} onSelect={()=>afterClose(()=>callbacks.current.onLaunchProject?.("create",projectMenuButton.current,"standard"))}>
                {en?"Standard project":"Standard 工程"}
              </DropdownMenuItem>
              <DropdownMenuItem data-telemetry-id="project.create-pro" disabled={projectBusy} onSelect={()=>afterClose(()=>callbacks.current.onLaunchProject?.("create",projectMenuButton.current,"pro"))}>
                {en?"Pro project":"Pro 工程"}
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem data-telemetry-id="project.open-directory" disabled={projectBusy} onSelect={()=>afterClose(()=>callbacks.current.onLaunchProject?.("open",projectMenuButton.current))}>
            <FolderOpen/>{text("打开工程文件夹…")}
          </DropdownMenuItem>
          <div className="studio-project-import-row" role="presentation">
            <DropdownMenuItem data-telemetry-id="project.import" disabled={projectBusy} onSelect={()=>afterClose(()=>callbacks.current.onLaunchProject?.("import",projectMenuButton.current))}>
              <FileInput/>{text("导入 .vmg…")}
            </DropdownMenuItem>
            <ProjectImportInfo/>
          </div>
        </>}
        {entries.navigation}
        <DropdownMenuItem data-telemetry-id="project.history" onSelect={() => callbacks.current.onDock("history")}><History />{text("版本与历史")}</DropdownMenuItem>
        <DropdownMenuSeparator/>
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
        <DropdownMenuSeparator/>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-telemetry-id="project.group.project" data-project-menu-group="project"><FolderCog/>{text("当前工程")}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem data-telemetry-id="project.settings" onSelect={()=>callbacks.current.onDock("global")}>
              <Info/>{text(projectType==="standard"?"工程信息":"工程设置")}
            </DropdownMenuItem>
            {hasExport&&<DropdownMenuItem data-telemetry-id="project.export-editable" disabled={projectBusy} onSelect={()=>afterClose(()=>callbacks.current.onExportProject?.(),true)}>
              <Download/>{text("导出工程（.vmg）")}
            </DropdownMenuItem>}
            {hasReopen&&<DropdownMenuItem data-telemetry-id="project.reopen-menu" disabled={reopenBusy} onSelect={()=>callbacks.current.onReopenProject?.()}>
              <RotateCw/>{text("重新打开当前工程")}
            </DropdownMenuItem>}
            {entries.project}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-telemetry-id="project.group.settings" data-project-menu-group="settings"><Settings2/>{text("Studio 设置")}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem data-telemetry-id="topbar.shortcuts" aria-haspopup="dialog" onSelect={()=>afterClose(()=>setShortcutsOpen(true))}>
              <Keyboard/>{text("键盘快捷键")}
            </DropdownMenuItem>
            {entries.settings}
            {openHookManager&&<DropdownMenuItem data-telemetry-id="menu.marker-sync" aria-haspopup="dialog" onSelect={()=>afterClose(()=>openHookManager(projectMenuButton.current))}>
              <ListRestart aria-hidden="true"/>{text(hookNeedsReconnect?"重新接入标记同步":"标记自动同步")+"…"}
            </DropdownMenuItem>}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {(hasQuickStart||performanceMenu)&&<DropdownMenuSub>
          <DropdownMenuSubTrigger data-telemetry-id="project.group.help" data-project-menu-group="help"><CircleHelp/>{text("帮助")}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="studio-project-menu-help">
            {hasQuickStart&&<DropdownMenuItem data-telemetry-id="topbar.quick-start" disabled={quickStartDisabled} onSelect={()=>afterClose(()=>callbacks.current.onQuickStart?.(projectMenuButton.current))}>
              <BookOpen/>{text("快速上手")}
            </DropdownMenuItem>}
            {performanceMenu}
          </DropdownMenuSubContent>
        </DropdownMenuSub>}
      </DropdownMenuContent>
    </DropdownMenu>
    {hostActions}
  </div>;
  },[locale,text,en,projectBusy,reopenBusy,hasLaunch,hasExport,hasReopen,hasQuickStart,quickStartDisabled,hostVersion,hostActions,projectType,writing,theme,setTheme,onThemeChange,performanceMenu,openHookManager,hookNeedsReconnect,afterClose,onCloseAutoFocus,menuItems]);
  return (
    <PerformanceMenuSlot.Provider value={setPerformanceControls}>
    <ProjectMenu.Provider value={setMenuItem}>
    <StudioAccountTarget.Provider value={accountTarget}>
    <StudioChrome className="studio-topbar" data-telemetry-region="topbar" role="banner">
      {brand}
      <div className="studio-project-identity">
        <ProjectTitle title={title} rename={onRename?value=>callbacks.current.onRename?.(value):undefined}/>
        <ProjectTypeInfo projectType={projectType}/>
        <div className="studio-save-indicator">
          {saveStatus}
        </div>
      </div>
      {features.community&&<CommunityDialog open={communityOpen} close={()=>setCommunityOpen(false)} returnFocus={communityButton}/>}
      <StudioShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} returnFocusTo={projectMenuButton.current} diagnostics={Boolean(performanceMenu)}/>
      <div className="studio-top-actions">
        {exportStatus}
        {performanceControls?.trigger}
        <AgentHookStatus menuButton={projectMenuButton}/>
        {(features.community || onTemplateCommunity) && <div className="studio-hub-actions">
          {features.community && <Button ref={communityButton} data-telemetry-id="topbar.community" className="studio-community-pill"
            variant="outline" aria-label={text("加入内测群")} title={text("加入内测群")} aria-haspopup="dialog" onClick={()=>setCommunityOpen(true)}>
            <SunDot/><span>{text("加入内测群")}</span>
          </Button>}
          {onTemplateCommunity && <ButtonGroup className="studio-template-group" size="default"
            aria-label={en?"Template community and account":"模板社区与账号"}>
            <div className="studio-account-slot" ref={setAccountTarget}/>
            <Button data-telemetry-id="project.templates" className="studio-template-community" variant="ghost"
              disabled={projectBusy} aria-label={en?"Template community":"模板社区"} title={en?"Template community":"模板社区"}
              onClick={()=>callbacks.current.onTemplateCommunity?.()}>
              <LayoutGrid/><span>{en?"Template community":"模板社区"}</span>
            </Button>
          </ButtonGroup>}
        </div>}
        {actions}
        {hasDockToggle && <Button data-telemetry-id="topbar.dock" className="studio-topbar-control" variant="ghost" size="icon"
          aria-label={text(dockOpen ? "收起侧栏" : "展开侧栏")} title={text(dockOpen ? "收起侧栏" : "展开侧栏")}
          aria-expanded={dockOpen} aria-controls={dockId} onClick={()=>callbacks.current.onToggleDock?.()}>
          {dockOpen ? <PanelRightClose /> : <PanelRightOpen />}
        </Button>}
      </div>
    </StudioChrome>
    </StudioAccountTarget.Provider>
    </ProjectMenu.Provider>
    </PerformanceMenuSlot.Provider>
  );
}

function ProjectImportInfo(){
  const {text}=useStudioI18n();
  const [open,setOpen]=useState(false);
  return <TooltipProvider><Tooltip open={open} onOpenChange={setOpen}>
    <TooltipTrigger asChild>
      <DropdownMenuItem data-telemetry-id="project.import-info" className="studio-project-import-info" aria-label={text("打开与导入的区别")}
        onSelect={event=>{event.preventDefault();setOpen(true);}}>
        <Info aria-hidden="true"/>
      </DropdownMenuItem>
    </TooltipTrigger>
    <TooltipContent className="studio-project-import-tip" side="right" sideOffset={8} collisionPadding={12} showArrow={false}>
      {text("打开会继续编辑原工程文件夹，导入会将 .vmg 解包成一份新工程。")}
    </TooltipContent>
  </Tooltip></TooltipProvider>;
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
