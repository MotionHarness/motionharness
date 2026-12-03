import {ProWorkflowBanner} from './pro-workflow-feature.js';
import {useProWorkflow} from './pro-workflow-context.js';
import {MonitorNotices} from '../canvas/MonitorNotice.js';
import {AssetCenterNavigation} from '../assets/AssetCenterNavigation.js';
import { PanelBottomClose, PanelBottomOpen } from "lucide-react";
import { useStudioI18n } from "../../lib/i18n.js";
import {
  Activity,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import type { StudioProjectType } from "./ProjectTypeInfo.js";
import { WorkspaceTopbar, type StudioTopbarActions } from "./WorkspaceTopbar.js";
import { StudioQuickStart, type QuickStartStep } from "./StudioQuickStart.js";
import { StudioQuickStartOverview } from "./StudioQuickStartOverview.js";
import { StudioQuickStartWelcome } from "./StudioQuickStartWelcome.js";
import { WorkspaceToolrail } from "./WorkspaceToolrail.js";
import { StudioChrome, useStudioTheme, type StudioTheme } from "../../lib/theme.js";
import { Button } from "@motionharness/ui/button";
import { Badge } from "@motionharness/ui/badge";
import { Dialog, DialogContent } from "@motionharness/ui/dialog";
import { CornerFrame } from "@motionharness/ui/decoration";
import { DialogHeading } from "@motionharness/ui/dialog-heading";
import { useStudioScope, inStudioScope } from "../../studio/scope.js";
import { PanelDivider } from "./PanelDivider.js";
import { PreviewFullscreen, StageControlsSlot, readMonitorInsets } from "./stage-slot.js";
import { matchingShortcut, studioShortcutKey, useStudioShortcutBindings } from "../../studio/shortcut-bindings.js";
import type { ViewInsets } from "../../studio/viewport.js";
import { timelineOverlayOpen } from "../../studio/useTimelineNavigation.js";
import { Annot } from "../common/Annot.js";
import { useStudioFeatures } from "../../studio/studio-features.js";
export type DockTab = "properties" | "controls" | "notes" | "global" | "camera" | "history";
export interface WorkspaceLayout {
  dockWidth: number;
  timelineHeight: number;
  standardTimelineHeight?: number;
  timelineCollapsed: boolean;
  dockCollapsed: boolean;
  railExpanded: boolean;
  /** The dock tab last opened; remembered with the sizes. */
  dockTab?: DockTab;
}
const dockWidth = (width: number) => width <= 1180 ? 300 : 320;
export const defaultWorkspaceLayout: WorkspaceLayout = {
  dockWidth: 320,
  timelineHeight: 280,
  timelineCollapsed: false,
  dockCollapsed: false,
  railExpanded: false,
};
// Each tab: id, Chinese label, English label, and the other-language tag kept in
// its accessible name (visually hidden) so existing automation names stay stable.
const tabs: Record<StudioProjectType, readonly (readonly [DockTab, string, string, string, string])[]> = {
  standard: [["notes", "修改单", "Notes", "NOTES", "修改单"], ["history", "版本", "History", "FILES", "工程与历史"]],
  pro: [["notes", "修改单", "Notes", "NOTES", "修改单"], ["global", "全局调整", "Global", "GLOBAL", "全局调整"], ["controls", "自定义控件", "Controls", "CONTROLS", "自定义控件"], ["properties", "属性", "Props", "PROP", "属性"], ["camera", "摄像机", "Camera", "CAM", "摄像机"], ["history", "版本", "History", "FILES", "工程与历史"]],
};
export function WorkspaceShell({
  title,
  projectType = "pro",
  hostVersion,
  hostActions,
  acknowledgeWelcome,
  managedTutorial = false,
  onStartQuickStart,
  topbarActions,
  quickStartReady = false,
  saveStatus,
  exportStatus,
  actions,
  onExportProject,
  projectBusy,
  onLaunchProject,
  onRename,
  canvas,
  canvasToolbar,
  canvasOverlay,
  canvasNotice,
  stageInfo,
  stageControls,
  stageNotice,
  stageBusy,
  agentInput,
  notes,
  notesBadge,
  dockRequest,
  dockEditing,
  inspector,
  settings,
  history,
  camera,
  transport,
  timeline,
  compactTimeline,
  timelineInspector,
  onCloseTimelineInspector,
  notices,
  overlays,
  toolPanels = {},
  onDeleteSelection,
  initialLayout,
  onLayoutChange,
  onThemeChange,
  onCanvasSize,
  quickControls,
  standardPanel: _standardPanel,
  standardTimeline,
  onToolChange,
  markerToolActive,
  proNavigation,
  locked,
  ...metadata
}: HTMLAttributes<HTMLElement> & {
  quickControls?: ReactNode;
  /** @deprecated Standard has no separate control panel; its notes live in the notes tab. */
  standardPanel?: ReactNode;
  standardTimeline?: ReactNode;
  proNavigation?: object;
  onToolChange?(tool:string):void;
  markerToolActive?:boolean;
  onCanvasSize?(size: { width: number; height: number; insets?: ViewInsets }): void;
  title: string;
  projectType?: StudioProjectType;
  hostVersion?: string;
  hostActions?: ReactNode;
  acknowledgeWelcome?(): Promise<void>;
  managedTutorial?: boolean;
  onStartQuickStart?(): void;
  topbarActions?: StudioTopbarActions;
  quickStartReady?: boolean;
  saveStatus: ReactNode;
  exportStatus?: ReactNode;
  actions: ReactNode;
  onExportProject?():void;
  projectBusy?:boolean;
  onLaunchProject?(mode:"open"|"create"|"import", opener:HTMLButtonElement|null, type?:StudioProjectType):void;
  onRename?(title:string):Promise<void>|void;
  canvasToolbar?: ReactNode;
  canvasOverlay?: ReactNode;
  canvasNotice?: ReactNode;
  /** Facts about the picture, under its left edge (size, frame rate, duration). */
  stageInfo?: ReactNode;
  /** View controls under the picture's right edge. */
  stageControls?: ReactNode;
  /** Feedback just above the view controls. */
  stageNotice?: ReactNode;
  /** Something is being made for the stage (a first frame, a new build). */
  stageBusy?: boolean;
  /** The To Agent row, floating over the bottom of the picture. */
  agentInput?: ReactNode;
  notes?: ReactNode;
  notesBadge?: ReactNode;
  /** Bring a dock tab forward (and open the dock) whenever the request changes. */
  dockRequest?: { tab: DockTab; nonce: number };
  /** Keep an active inline editor reachable when the dock becomes a narrow-screen sheet. */
  dockEditing?: boolean;
  canvas: (
    size: { width: number; height: number; insets?: ViewInsets },
    mode: StudioProjectType,
  ) => ReactNode;
  inspector: ReactNode;
  settings: ReactNode;
  history: ReactNode;
  camera?: ReactNode;
  transport: ReactNode | ((timelineOpen: boolean) => ReactNode);
  timeline: ReactNode | ((visible: boolean) => ReactNode);
  compactTimeline?: ReactNode;
  timelineInspector?: ReactNode;
  onCloseTimelineInspector?():void;
  notices?: ReactNode;
  overlays?: ReactNode;
  toolPanels?: Record<string, ReactNode>;
  onDeleteSelection?():void;
  initialLayout?: Partial<WorkspaceLayout>;
  onLayoutChange?(layout: WorkspaceLayout): void;
  onThemeChange?(theme:StudioTheme): void;
  locked: boolean;
}) {
  const scope = useStudioScope();
  const shortcuts = useStudioShortcutBindings();
  const proWorkflow=useProWorkflow(),splitting=Boolean(proWorkflow?.active);
  const {theme}=useStudioTheme();
  const dockId = useId();
  const standard = projectType === "standard";
  const features = useStudioFeatures();
  // Review: the picture, its comments and the collapsed comment timeline only.
  const review = features.layout === "review";
  const [layout, setLayout] = useState({
      ...defaultWorkspaceLayout,
      dockWidth: typeof window !== "undefined" ? dockWidth(window.innerWidth) : 320,
      timelineHeight:
        typeof window !== "undefined"
          ? Math.min(330, Math.max(196, window.innerHeight * 0.34))
          : 280,
      ...initialLayout,
    }),
    [tab, setTab] = useState<DockTab>(initialLayout?.dockTab ?? "notes"),
    [selectedTool, setSelectedTool] = useState("select"),
    [infoOpen, setInfoOpen] = useState(false),
    [controlsSlot, setControlsSlot] = useState<HTMLElement | null>(null);
  const [quickStart, setQuickStart] = useState<"welcome" | "overview" | QuickStartStep | null>(() => acknowledgeWelcome ? "welcome" : null);
  const pendingWelcome = useRef(acknowledgeWelcome);
  const [tutorialError,setTutorialError] = useState('');
  const endingTutorial=useRef(false);
  const quickStartOpener = useRef<HTMLButtonElement | null>(null);
  const startQuickStart = (opener: HTMLButtonElement | null) => {
    quickStartOpener.current = opener;
    setQuickStart("welcome");
  };
  const finishQuickStart = () => {
    if(managedTutorial&&acknowledgeWelcome) {
      if(endingTutorial.current)return;
      endingTutorial.current=true;setTutorialError('');
      void acknowledgeWelcome().catch(error=>{
        endingTutorial.current=false;
        setTutorialError(error instanceof Error?error.message:String(error));
      });
      return;
    }
    setQuickStart(null);
    const opener = quickStartOpener.current;
    quickStartOpener.current = null;
    if (opener) opener.ownerDocument.defaultView?.requestAnimationFrame(() => { if (opener.isConnected) opener.focus({preventScroll: true}); });
    const acknowledge = pendingWelcome.current;
    pendingWelcome.current = undefined;
    // An unavailable settings file must not stop the user from continuing.
    if (acknowledge) void acknowledge().catch(() => { pendingWelcome.current = acknowledge; });
  };
  // Finishing a managed tutorial closes its project. Skipping only hides the tour.
  const skipQuickStart = managedTutorial ? () => setQuickStart(null) : finishQuickStart;
  const activeTool=markerToolActive===true?'markers':markerToolActive===false&&selectedTool==='markers'?'select':selectedTool;
  const [assetTarget,setAssetTarget]=useState<{name?:string}>();
  const setActiveTool=(tool:string)=>{setSelectedTool(tool);if(tool!=='assets')setAssetTarget(undefined);onToolChange?.(tool);};
  const assetNavigation=toolPanels.assets&&!locked?{
    target:assetTarget,open(name?:string){setActiveTool('assets');setAssetTarget({name});},
  }:undefined;
  const mode = projectType;
  const shown = tabs[projectType].filter(([id]) => (id !== "controls" || quickControls) && (id !== "notes" || notes !== undefined) && (!review || id === "notes"))
    .map(entry => features.comments && entry[0] === "notes" ? ["notes", "评论", "Comments", "COMMENTS", "评论"] as const : entry);
  const available = shown.map(([id]) => id);
  const activeTab = available.includes(tab) ? tab : available[0];
  useEffect(()=>{if(!available.includes(tab))setTab(available[0]);},[projectType,tab,Boolean(quickControls),notes!==undefined]);
  const [compactSettings, setCompactSettings] = useState(false);
  // Fullscreen is a temporary presentation; keep both panel preferences intact.
  const [previewFullscreen, setPreviewFullscreen] = useState(false);
  const fullscreen = useMemo(() => ({
    active: previewFullscreen,
    toggle: () => setPreviewFullscreen(active => !active),
  }), [previewFullscreen]);
  const manualSize = useRef({
    dock: initialLayout?.dockWidth !== undefined,
    timeline: initialLayout?.timelineHeight !== undefined,
  });
  const measuredRoot = useRef({ width: 0, height: 0 });
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const board = useRef<HTMLDivElement>(null),
    clearArea = useRef<HTMLDivElement>(null),
    root = useRef<HTMLElement>(null);
  const [size, setSize] = useState<{ width: number; height: number; insets?: ViewInsets }>({ width: 1, height: 1 }),
    [bounds, setBounds] = useState({ width: 1200, height: 800 });
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      if (board.current && clearArea.current) {
        const next = {
          width: Math.max(1, board.current.clientWidth),
          height: Math.max(1, board.current.clientHeight),
          insets: readMonitorInsets(clearArea.current),
        };
        setSize(next);
        onCanvasSize?.(next);
      }
      if (root.current) {
        const next = { width: root.current.clientWidth, height: root.current.clientHeight };
        if (next.width !== measuredRoot.current.width || next.height !== measuredRoot.current.height) {
          measuredRoot.current = next;
          setBounds(next);
          setLayout((current) => ({
            ...current,
            ...(!manualSize.current.dock ? { dockWidth: dockWidth(next.width) } : {}),
            ...(!manualSize.current.timeline ? { timelineHeight: Math.min(330, Math.max(196, next.height * 0.34)) } : {}),
          }));
        }
      }
    });
    if (board.current) observer.observe(board.current);
    if (clearArea.current) observer.observe(clearArea.current);
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  // Only a tab the user picks is remembered; falling back to an available tab is not.
  const chooseTab = (next: DockTab) => {
    setTab(next);
    const layout = { ...layoutRef.current, dockTab: next };
    layoutRef.current = layout;
    onLayoutChange?.(layout);
  };
  const change = (patch: Partial<WorkspaceLayout>, commit = true) => {
    const next = { ...layoutRef.current, ...patch };
    layoutRef.current = next;
    setLayout(next);
    if (commit) {
      if (patch.dockWidth !== undefined) manualSize.current.dock = true;
      if (patch.timelineHeight !== undefined) manualSize.current.timeline = true;
      onLayoutChange?.(next);
    }
  };
  const compactDock = bounds.width <= 900;
  useLayoutEffect(() => { if (compactDock) setCompactSettings(false); }, [compactDock]);
  useLayoutEffect(() => { if (!splitting && compactDock && dockEditing) setCompactSettings(true); }, [compactDock, dockEditing,splitting]);
  const dockOpen = !splitting && !previewFullscreen && (compactDock ? compactSettings : !layout.dockCollapsed);
  const showQuickStart = quickStartReady && !locked && !splitting && !previewFullscreen && !review;
  useLayoutEffect(()=>{
    if(!proNavigation || projectType!=="pro")return;
    setPreviewFullscreen(false);
    setTab('panel' in proNavigation&&proNavigation.panel==='global'?'global':'properties');if(activeTool!=='markers')setActiveTool('select');
    change({dockCollapsed:false,timelineCollapsed:false});
    if(compactDock)setCompactSettings(true);
  },[proNavigation]);
  const toggleDock = () => {
    setPreviewFullscreen(false);
    if (compactDock) setCompactSettings(!dockOpen);
    else change({ dockCollapsed: dockOpen });
  };
  const openDock = (next: DockTab, commit = true) => {
    // Standard has no settings panel: its facts open as a sheet.
    if (standard && next === "global") { setInfoOpen(true); return; }
    setPreviewFullscreen(false);
    if (commit) chooseTab(next); else setTab(next);
    if (compactDock) setCompactSettings(true);
    else change({ dockCollapsed: false, dockTab: next }, commit);
  };
  const nextQuickStart = () => {
    if (!quickStart || quickStart === "export") { finishQuickStart(); return; }
    const step = ({welcome: "overview", overview: "play", play: "write", write: "pick", pick: "handoff", handoff: "export"} as const)[quickStart];
    if (step === "handoff") openDock("notes", false);
    setQuickStart(step);
  };
  useLayoutEffect(() => { if (!splitting && dockRequest) openDock(dockRequest.tab); }, [dockRequest?.nonce]);
  const timelineOpen = !splitting && !previewFullscreen && !layout.timelineCollapsed && !review;
  const timelineHeightKey = standard ? "standardTimelineHeight" : "timelineHeight";
  const timelineMinHeight = standard ? 150 : 176;
  const timelineMaxHeight = Math.max(timelineMinHeight, compactDock
    ? Math.min(bounds.height * 0.5, bounds.height - 280)
    : bounds.height - 280);
  const timelineHeight = Math.min(timelineMaxHeight, Math.max(timelineMinHeight, layout[timelineHeightKey] ?? 168));
  const timelineResetHeight = standard ? 168 : Math.min(330, Math.max(196, bounds.height * 0.34));
  const toggleTimeline = () => {
    setPreviewFullscreen(false);
    change({ timelineCollapsed: timelineOpen });
  };
  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent) => {
      if (!inStudioScope(scope, event) || splitting || event.isComposing || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      const chord = studioShortcutKey(event);
      const escape = chord === "Escape";
      if (escape && activeTool !== "select" && !target?.closest('[role="dialog"]') && !timelineOverlayOpen(root.current ?? document)) {
        setActiveTool("select");
        return;
      }
      const toggle = matchingShortcut(chord, "fullscreen", shortcuts);
      if (!toggle && !(escape && previewFullscreen)) return;
      if (target?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="dialog"],[role="menu"],[role="listbox"]') ||
          timelineOverlayOpen(root.current ?? document)) return;
      event.preventDefault();
      if (!event.repeat) setPreviewFullscreen(active => toggle && !active);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [activeTool, previewFullscreen, shortcuts, splitting, scope]);
  const {text,locale}=useStudioI18n();
  const timelineToggleLabel = text(timelineOpen ? "收起时间线" : "展开时间线");
  const timelineToggle = (
    <Button data-telemetry-id="components.workspace.workspace-shell.button.003"
      className="studio-timeline-toggle" variant="outline" size="icon-sm"
      aria-label={timelineToggleLabel} title={timelineToggleLabel}
      aria-expanded={timelineOpen} onClick={toggleTimeline}>
      {timelineOpen ? <PanelBottomClose /> : <PanelBottomOpen />}
    </Button>
  );
  const currentPanel = { properties: inspector, controls: quickControls, notes, global: settings, history, camera }[activeTab];
  return (
    <div style={{width:'100%',height:'100%',minWidth:0,minHeight:0,containerType:'size',containerName:'studio-workspace'}}>
    <PreviewFullscreen.Provider value={splitting ? null : fullscreen}>
    <AssetCenterNavigation.Provider value={assetNavigation}>
    <main
      {...metadata}
      ref={root}
      className="studio-workspace-shell"
      data-studio-shell=""
      data-studio-theme={theme}
      data-mode={mode}
      data-pro-workflow={splitting?'':undefined}
      data-pro-selecting={splitting?proWorkflow?.marking:undefined}
      data-compact={compactDock}
      data-timeline-collapsed={!timelineOpen}
      data-dock-collapsed={!dockOpen}
      data-rail-expanded={layout.railExpanded}
      data-layout={review ? "review" : undefined}
      style={
        {
          "--studio-dock-width": `${Math.min(layout.dockWidth, Math.max(260, bounds.width * 0.5), 560)}px`,
          "--studio-timeline-height": `${timelineHeight}px`,
          "--studio-timeline-row": !timelineOpen ? "auto" : "var(--studio-timeline-height)",
        } as CSSProperties
      }
    >
      <WorkspaceTopbar
        title={title}
        projectType={projectType}
        hostVersion={hostVersion}
        hostActions={<>{hostActions}{managedTutorial&&<Button data-telemetry-id="studio.quick-start.exit" type="button" variant="ghost" size="sm" onClick={finishQuickStart}>{locale==='en'?'Exit tutorial':'退出教程'}</Button>}</>}
        saveStatus={saveStatus}
        exportStatus={exportStatus}
        actions={actions}
        onExportProject={onExportProject}
        projectBusy={projectBusy}
        onLaunchProject={onLaunchProject}
        onRename={onRename}
        onThemeChange={onThemeChange}
        onQuickStart={managedTutorial || review ? undefined : onStartQuickStart ?? (agentInput && notes ? startQuickStart : undefined)}
        topbarActions={topbarActions}
        quickStartDisabled={!onStartQuickStart && !showQuickStart}
        onDock={openDock}
        dockOpen={dockOpen}
        dockId={dockId}
      />
      <div className="studio-workspace-grid">
        {!review && <WorkspaceToolrail
          projectType={projectType}
          expanded={layout.railExpanded}
          onExpandedChange={(railExpanded) => change({ railExpanded })}
          activeTool={activeTool}
          onSelect={setActiveTool}
          panels={toolPanels}
          onDeleteSelection={onDeleteSelection}
          locked={locked}
        />}
        <section className="studio-board-shell" data-telemetry-region="canvas" aria-label={text("画布监视器")}>
          <div className="studio-preview-tour-area" data-quick-start-anchor="preview" aria-hidden="true" />
          <div ref={clearArea} className="studio-monitor-clear-area" aria-hidden="true" />
          <div className="studio-stage" data-busy={stageBusy || undefined}>
            <StageControlsSlot.Provider value={controlsSlot}>
            <MonitorNotices>
            <ProWorkflowBanner/>
            <div ref={board} className="studio-canvas-mount">
              {canvas(size, mode)}
            </div>
            {canvasToolbar&&<StudioChrome className="studio-author-toolbar" role="toolbar" aria-label={text("组件工具栏")}>{canvasToolbar}</StudioChrome>}
            {canvasNotice}
            {notices}
            {canvasOverlay&&<StudioChrome className="studio-author-overlay" aria-label={text("组件画布控件")}>{canvasOverlay}</StudioChrome>}
            </MonitorNotices>
            </StageControlsSlot.Provider>
          </div>
          {/* The view controls and the To Agent row float over the picture; the
              monitor runs to the board's edges so a zoomed picture is never cut short. */}
          <div className="studio-stage-float">
            <div className="studio-stage-view">
              {stageNotice}
              <StudioChrome className="studio-stage-hud" data-mh-ui-glass="default"><span className="studio-stage-info">{stageInfo}</span><span className="studio-stage-controls" ref={setControlsSlot}>{stageControls}</span></StudioChrome>
            </div>
            {agentInput&&<StudioChrome className="studio-agent-row">{agentInput}</StudioChrome>}
          </div>
        </section>
        {/* The side panel is put away by dragging its edge to the screen's edge; this
            frosted handle brings it back (and, on a narrow screen, puts it away). */}
        {(!dockOpen || compactDock) && <StudioChrome className="studio-dock-handle-slot" data-open={dockOpen || undefined}>
          <button type="button" className="studio-dock-handle" data-quick-start-anchor="notes-handle" data-mh-ui-backdrop="" data-telemetry-id="dock.handle" aria-controls={dockId} aria-expanded={dockOpen}
            aria-label={text(dockOpen ? (standard ? "收起修改单" : "收起侧栏") : (standard ? "展开修改单" : "展开侧栏"))}
            title={text(dockOpen ? (standard ? "收起修改单" : "收起侧栏") : (standard ? "展开修改单" : "展开侧栏"))} onClick={toggleDock}>
            <i aria-hidden="true"/><i aria-hidden="true"/><i aria-hidden="true"/>
            {standard && !dockOpen && notesBadge !== undefined && notesBadge !== null && <b aria-hidden="true">{notesBadge}</b>}
          </button>
        </StudioChrome>}
        <StudioChrome id={dockId} className="studio-right-dock" data-mh-ui-backdrop={compactDock?undefined:''} data-telemetry-region="inspector" data-tab={activeTab}>
          <nav aria-label={text("设置面板")} className="studio-dock-tabs">
            {shown.map(([id, label, english, tag, chineseTag]) => (
              <button data-telemetry-id={`dock.${id}`}
                key={id}
                type="button"
                data-quick-start-anchor={id === "notes" ? "notes-tab" : undefined}
                data-keyframe-interaction={(id === "properties" || id === "camera") ? "" : undefined}
                disabled={id === "camera" && !camera || id === "controls" && !quickControls}
                hidden={id === "controls" && !quickControls}
                aria-pressed={activeTab === id}
                title={text(label)}
                onClick={() => chooseTab(id)}
              >
                <span>{locale==="en"?english:text(label)}</span>
                <small className="sr-only" lang={locale === "en" ? "zh-CN" : "en"}>{locale === "en" ? chineseTag : tag}</small>
                {id === "notes" && notesBadge !== undefined && notesBadge !== null && <Badge variant="count" tone={activeTab==="notes"?"accent":"neutral"} className="studio-dock-count" aria-hidden="true">{notesBadge}</Badge>}
              </button>
            ))}
            {standard && shown.map(([id, , , tag, chineseTag], index) => id === activeTab && <Annot key={id} className="studio-dock-annot" en={tag} zh={chineseTag}><b>{String(index + 1).padStart(2, "0")}</b></Annot>)}
          </nav>
          <div className="studio-inspector-scroll" data-tab={activeTab}>{currentPanel}</div>
        {dockOpen && !compactDock && (
          <PanelDivider
            axis="x"
            collapseBelow={190}
            onCollapse={() => change({ dockCollapsed: true })}
            onReset={() => { manualSize.current.dock = false; change({ dockWidth: dockWidth(bounds.width) }, false); }}
            resetValue={dockWidth(bounds.width)}
            label={text("调整设置面板宽度")}
            value={Math.min(layout.dockWidth, Math.max(260, bounds.width * 0.5), 560)}
            min={260}
            max={Math.min(560, bounds.width * 0.5)}
            onChange={(width) => change({ dockWidth: width }, false)}
            onCommit={(width) => change({ dockWidth: width })}
          />
        )}
        </StudioChrome>

        <StudioChrome
          className="studio-timeline-panel"
          data-compact-playback={!timelineOpen || undefined}
          data-telemetry-region="timeline"
          role="region"
          aria-label={text("时间线")}
        >
          {timelineOpen && (
            <PanelDivider
              axis="y"
              onReset={() => { manualSize.current.timeline = false; change({ [timelineHeightKey]: timelineResetHeight }, false); }}
              resetValue={timelineResetHeight}
              label={text("调整时间线高度")}
              value={timelineHeight}
              min={timelineMinHeight}
              max={timelineMaxHeight}
              onChange={(height) => change({ [timelineHeightKey]: height }, false)}
              onCommit={(height) => change({ [timelineHeightKey]: height })}
            />
          )}
          <div className="studio-transport">
            {typeof transport === "function" ? transport(timelineOpen) : transport}
            {!review && timelineToggle}
          </div>
          {standard&&<Activity mode={timelineOpen?'visible':'hidden'}>{standardTimeline}</Activity>}
          {!timelineOpen&&compactTimeline}
          <div className="studio-timeline-body" data-has-inspector={Boolean(timelineInspector)||undefined}><div className="studio-timeline-scroll"><Activity mode={!standard && timelineOpen ? "visible" : "hidden"}>{typeof timeline === "function" ? timeline(!standard && timelineOpen) : timeline}</Activity></div>{timelineInspector&&<aside className="studio-timeline-inspector" aria-label={text("运动曲线")}><header><span><small lang={locale === "en" ? "zh-CN" : "en"}>{locale === "en" ? "曲线编辑器" : "CURVE EDITOR"}</small><b>{text("运动曲线")}</b></span><Button data-telemetry-id="components.workspace.workspace-shell.button.007" variant="ghost" size="icon-sm" aria-label={text("关闭运动曲线")} onClick={onCloseTimelineInspector}>×</Button></header>{timelineInspector}</aside>}</div>
        </StudioChrome>
      </div>
      {standard && <Dialog open={infoOpen} onOpenChange={setInfoOpen}>
        <CornerFrame asChild tone="neutral" surface><DialogContent className="studio-project-info-dialog">
          <DialogHeading title={text("工程信息")} description={text("Standard 的画面、尺寸、时长和声音由工程源码决定，请让 Agent 修改源码来调整。")}/>
          {settings}
        </DialogContent></CornerFrame>
      </Dialog>}
      {overlays}
      {tutorialError&&quickStart!=="welcome"&&<div className="studio-product-notice" role="alert">{text(tutorialError)} <Button data-telemetry-id="studio.quick-start.retry-exit" size="sm" onClick={finishQuickStart}>{locale==='en'?'Retry exit':'重试退出'}</Button></div>}
      {quickStart === "welcome" && showQuickStart &&
        <StudioQuickStartWelcome error={tutorialError} onNext={nextQuickStart} onSkip={skipQuickStart} />}
      {quickStart === "overview" &&
        <StudioQuickStartOverview root={root} visible={showQuickStart} pro={!standard} dockOpen={dockOpen}
          onNext={nextQuickStart} onSkip={skipQuickStart} />}
      {quickStart && quickStart !== "welcome" && quickStart !== "overview" &&
        <StudioQuickStart root={root} step={quickStart} visible={showQuickStart}
          notesAnchor={!dockOpen ? "notes-handle" : activeTab === "notes" ? "copy" : "notes-tab"}
          focusOnOpen={quickStart === "play"} onNext={nextQuickStart} onSkip={skipQuickStart} />}
    </main>
    </AssetCenterNavigation.Provider>
    </PreviewFullscreen.Provider>
    </div>
  );
}
