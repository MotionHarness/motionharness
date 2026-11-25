import type { StudioProjectType } from "./ProjectTypeInfo.js";
import { useStudioI18n } from "../../lib/i18n.js";
import type { ReactNode } from "react";
import {
  Crosshair,
  Plus,
  Diamond,
  Spline,
  Layers,
  Sparkles,
  Bot,
  ChevronRight,
  ChevronLeft,
  X,
} from "lucide-react";
import { StudioChrome } from "../../lib/theme.js";
import { Button } from "@motionharness/ui/button";
import { CornerFrame } from "@motionharness/ui/decoration";
import { useStudioFeatures } from "../../studio/studio-features.js";
const tools = [
  ["select", "选择", Crosshair],
  ["assets", "素材", Plus],
  ["components", "组件", Diamond],
  ["paths", "路径", Spline],
  ["layers", "图层", Layers],
  ["effects", "效果库", Sparkles],
  ["agent", "Agent", Bot],
] as const;
export function WorkspaceToolrail({
  expanded,
  projectType = "pro",
  onExpandedChange,
  activeTool,
  onSelect,
  panels,
  locked,
  onDeleteSelection,
}: {
  expanded: boolean;
  projectType?: StudioProjectType;
  onExpandedChange(value: boolean): void;
  activeTool: string;
  onSelect(id: string): void;
  panels: Record<string, ReactNode>;
  locked: boolean;
  onDeleteSelection?():void;
}) {
  const {text,locale}=useStudioI18n();
  const features=useStudioFeatures();
  const compactEnglish: Partial<Record<(typeof tools)[number][0],string>> = {assets:"Assets",components:"Parts",effects:"Effects"};
  return (
    <StudioChrome
      className="studio-toolrail"
      data-locale={locale}
      data-telemetry-region="toolrail"
      role="complementary"
      aria-label={text("编辑工具栏")}
    >
      <Button data-telemetry-id="toolrail.toggle"
        variant="ghost"
        size="icon"
        aria-label={text(expanded ? "收起工具栏" : "展开工具栏")}
        onClick={() => onExpandedChange(!expanded)}
      >
        {expanded ? <ChevronLeft /> : <ChevronRight />}
      </Button>
      <div className="studio-toolrail-buttons">
        {tools.filter(([id])=>(projectType === "pro" || id === "select" || id === "assets" || id === "agent") && (id !== "assets" || features.assets) && (id !== "agent" || features.agent)).map(([id, label, Icon]) => (
          <Button data-telemetry-id={`toolrail.${id}`}
            key={id}
            variant="outline"
            disabled={locked || (id !== "select" && !panels[id])}
            aria-label={text(label)}
            aria-pressed={activeTool === id}
            title={text(label)}
            onClick={() => onSelect(activeTool === id ? "select" : id)}
          >
            <Icon />
            <span>{locale === "en" ? compactEnglish[id] ?? text(label) : text(label)}</span>
          </Button>
        ))}
      </div>
      {projectType === "pro" && <Button data-telemetry-id="toolrail.delete" className="studio-toolrail-delete" variant="outline" disabled={locked||!onDeleteSelection} aria-label={text("删除选中内容")} onClick={onDeleteSelection}><X/><span>{text("删除")}</span></Button>}
      {((activeTool !== "select" && Boolean(panels[activeTool])) || expanded) && (
        <CornerFrame asChild tone="neutral" surface><aside
          className="studio-tool-panel"
          data-mh-ui-backdrop={expanded?undefined:''}
          data-tool={activeTool}
          aria-label={text(tools.find((item) => item[0] === activeTool)?.[1] ?? "")}
        >
          <header className="studio-tool-panel-header"><span><b>{text(({assets:"素材中心",components:"添加组件",layers:"图层",effects:"效果库",agent:"Agent"} as Record<string,string>)[activeTool]??(projectType === "standard" ? "选择" : "图层"))}</b>{activeTool==="components"&&<small>{text("选择一项，添加到画布")}</small>}{activeTool==="assets"&&<small>{text("导入、查找和管理工程素材")}</small>}</span><Button data-telemetry-id="toolrail.close"
            variant="ghost"
            size="icon"
            className="studio-tool-panel-close"
            aria-label={text("关闭")}
            onClick={() => {
              onSelect("select");
              if (expanded) onExpandedChange(false);
            }}
          >
            <X size={16}/>
          </Button></header>
          <div className="studio-tool-panel-body">{panels[activeTool] ?? (projectType === "pro" ? panels.layers : undefined) ?? <p>{text("选择画面中的元素")}</p>}</div>
        </aside></CornerFrame>
      )}
    </StudioChrome>
  );
}
