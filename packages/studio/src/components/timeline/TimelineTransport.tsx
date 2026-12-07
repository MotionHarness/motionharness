import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStudioI18n } from "../../lib/i18n.js";
import {
  Play,
  Pause,
  DiamondPlus,
  Spline,
} from "lucide-react";
import type {
  PlaybackState,
  PlaybackOperation,
} from "../../studio/playback.js";
import type {
  TimelineState,
  TimelineOperation,
} from "../../studio/timeline.js";
import { Button } from "@motionharness/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@motionharness/ui/popover";
import { TimelineZoomControls } from "./TimelineZoomControls.js";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@motionharness/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@motionharness/ui/tooltip";
import { NumericEditor } from "../parameters/NumericEditor.js";
import { ToolbarOverflow } from '../common/ToolbarOverflow.js';
import { timecode } from "../../lib/timecode.js";
import { previewPlaybackRates, type PreviewPlaybackMode } from "../../studio/preview-settings.js";
import { shortcutAria, shortcutKeyLabel, shortcutKeys, useStudioShortcutBindings } from "../../studio/shortcut-bindings.js";
export function TimelineTransport({
  state,
  monitor,
  audioControls,
  markers,
  curveOpen,
  onCurveToggle,
  canAddKeyframe = false,
  onAddKeyframe,
  keyframeHelp,
  timeline,
  timelineOpen = true,
  fps,
  locked,
  playbackMode,
  onPlaybackModeChange,
  playback,
  operation,
}: {
  monitor?:import('react').ReactNode;
  audioControls?:import('react').ReactNode;
  markers?:import('react').ReactNode|((presentation:'all'|'primary'|'secondary')=>import('react').ReactNode);
  curveOpen?: boolean;
  onCurveToggle?():void;
  canAddKeyframe?: boolean;
  onAddKeyframe?(): Promise<void>;
  keyframeHelp?: readonly string[];
  state: PlaybackState;
  timeline: TimelineState;
  timelineOpen?: boolean;
  fps: number;
  locked: boolean;
  playbackMode?: PreviewPlaybackMode;
  onPlaybackModeChange?(mode: PreviewPlaybackMode): void;
  playback(operation: PlaybackOperation): void;
  operation(operation: TimelineOperation): void;
}) {
  const {text,locale}=useStudioI18n();
  const shortcuts=useStudioShortcutBindings();
  const playKey=shortcutKeyLabel(shortcutKeys('playback',shortcuts)[0],{Space:text('空格')});
  const [timeUnit, setTimeUnit] = useState<"seconds" | "frames">("seconds");
  const [rateOpen, setRateOpen] = useState(false);
  const playButton=useRef<HTMLButtonElement>(null);
  const ratePopover=useRef<HTMLDivElement>(null);
  const lastMeasurement=useRef<{width:number;content:number;overflow:number;context:string}>(undefined);
  const [overflow,setOverflow]=useState(0);
  const layoutContext=`${locale}:${timeUnit}:${fps}:${state.duration}:${timelineOpen}:${Boolean(onAddKeyframe)}:${Boolean(onCurveToggle)}:${Boolean(markers)}:${Boolean(monitor)}:${Boolean(audioControls)}:${Boolean(onPlaybackModeChange)}:${playbackMode ?? ''}`;
  useLayoutEffect(()=>{
    const bar=playButton.current?.closest<HTMLElement>('.studio-transport');
    if(!bar||typeof ResizeObserver==='undefined')return;
    const measure=()=>{
      const width=bar.clientWidth;if(!width)return;
      // Auto margins consume spare room. Summing their resolved values with
      // rounded item widths can report overflow even on an almost empty bar.
      const items=[...bar.children].filter((child):child is HTMLElement=>child instanceof HTMLElement&&child.offsetWidth>0);
      const content=items.reduce((sum,item)=>sum+item.offsetWidth,0);
      const previous=lastMeasurement.current;
      lastMeasurement.current={width,content,overflow,context:layoutContext};
      // Refit from the full toolbar when its available space or contents change.
      // Widths cached at another breakpoint can otherwise leave tools hidden.
      // Changing presentation can also resize an intrinsically sized parent.
      // Only refit for size changes after the current presentation has settled.
      if(overflow>0&&previous&&(previous.context!==layoutContext||
        (previous.overflow===overflow&&(previous.width!==width||previous.content!==content)))){setOverflow(0);return;}
      // scrollWidth and clientWidth use the same layout coordinates, including
      // under browser zoom, CSS scaling and fractional flex-item dimensions.
      if(bar.scrollWidth>width+1&&overflow<6)setOverflow(overflow+1);
    };
    measure();const observer=new ResizeObserver(measure);observer.observe(bar);
    for(const child of bar.children)observer.observe(child);
    return ()=>observer.disconnect();
  },[overflow,layoutContext]);
  // Labels yield first, then audio, then secondary editing tools. Zoom retains
  // a dedicated control even when only its compact popover fits on the bar.
  const compact=overflow>=1,hideMonitor=overflow>=2,hideEditing=overflow>=3,hideTime=overflow>=5,hideRate=overflow>=6;
  useEffect(()=>{if(locked||hideRate)setRateOpen(false);},[locked,hideRate]);
  const frames = timeUnit === "frames";
  const timeBase = `${timeUnit}:${fps}:${state.duration}`;
  const scrubTime = useRef({start:state.time,last:state.time});
  const toSeconds = (value:number) => frames ? Math.min(state.duration, Math.round(value) / fps) : value;
  const seek = (time:number) => playback({type:"seek",time});
  const keyframeDisabled = locked || !canAddKeyframe;
  const keyframeTips = keyframeHelp ?? [text("在属性面板点击菱形添加关键帧。"), text("拖动关键帧调整时间，双击编辑运动曲线。")];
  const curveTip = text(curveOpen ? "拖动关键帧 · Shift 仅改时间 · 右键缓动" : "Shift / ⌘ / Ctrl 多选 · 空白处框选 · 拖动改时间");
  const editingControls=(onAddKeyframe||onCurveToggle)&&<TooltipProvider delayDuration={250} skipDelayDuration={0} disableHoverableContent><div className="studio-transport-editing" data-compact={compact||undefined}>
      {onAddKeyframe && <Tooltip>
        <TooltipTrigger asChild>
          <span className="studio-transport-tooltip-trigger" tabIndex={keyframeDisabled ? 0 : undefined} onMouseDown={event => { if (keyframeDisabled) event.preventDefault(); }}>
            <Button data-telemetry-id="components.timeline.timeline-transport.button.002" data-keyframe-interaction="" className="studio-add-keyframe" aria-label={text("添加关键帧")} variant="outline" size="sm" disabled={keyframeDisabled} onClick={()=>void onAddKeyframe()}><DiamondPlus size={14}/><span className="studio-control-label">{text("添加关键帧")}</span></Button>
          </span>
        </TooltipTrigger>
        <TooltipContent data-help-content="" className="studio-info-tooltip" showArrow={false} side="top" sideOffset={8} collisionPadding={12}>
          <strong>{text("关键帧操作说明")}</strong>
          {keyframeTips.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
        </TooltipContent>
      </Tooltip>}
      {onCurveToggle && <Tooltip>
        <TooltipTrigger asChild>
          <Button data-telemetry-id="components.timeline.timeline-transport.button.003" data-keyframe-interaction="" className="studio-transport-curves" variant="outline" size="sm" aria-pressed={curveOpen} aria-label={text("运动曲线")} onClick={onCurveToggle}><Spline/><span className="studio-control-label">{text("运动曲线")}</span></Button>
        </TooltipTrigger>
        <TooltipContent data-help-content="" className="studio-info-tooltip" showArrow={false} side="top" sideOffset={8} collisionPadding={12}>
          <strong>{text("运动曲线")}</strong>
          <p>{curveTip}</p>
        </TooltipContent>
      </Tooltip>}
  </div></TooltipProvider>;
  const markerControls=markers&&<div className="studio-transport-markers" data-compact={compact||undefined}>{typeof markers==='function'?markers(hideEditing?'primary':'all'):markers}</div>;
  const secondaryMarkers=hideEditing&&typeof markers==='function'&&<div className="studio-transport-markers">{markers('secondary')}</div>;
  const rateOptions=playbackMode!==undefined&&onPlaybackModeChange&&<div
    className="studio-rate-options"
    role="radiogroup"
    aria-label={text("播放倍速")}
    onKeyDown={event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')];
      const index = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
      if (index < 0 || !items.length) return;
      event.preventDefault();
      const nextIndex = event.key === "Home" ? 0
        : event.key === "End" ? items.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
      items[nextIndex].focus();
    }}
  >
    {previewPlaybackRates.map(rate => (
      <button
        key={rate}
        type="button"
        role="radio"
        aria-checked={playbackMode === rate}
        tabIndex={playbackMode === rate || (playbackMode === "sequential" && rate === 1) ? 0 : -1}
        data-telemetry-id={`components.timeline.timeline-transport.rate.${rate}`}
        className="studio-rate-option"
        disabled={locked}
        onClick={() => { onPlaybackModeChange(rate); setRateOpen(false); }}
      >
        {`${rate}×`}
      </button>
    ))}
  </div>;
  const hasOverflow=Boolean((hideMonitor&&monitor)||(hideEditing&&editingControls)||secondaryMarkers||hideTime||(hideRate&&rateOptions));
  const timeControl=<div className="studio-transport-time" data-compact={compact||undefined}>
        <span>{text("时间")}</span>
        <div className="studio-time-entry">
          <span className="studio-timecode" aria-hidden="true">{frames ? Math.round(state.time * fps) : timecode(state.time)}</span>
          <NumericEditor
            key={timeUnit}
            label={frames ? text("时间（帧）") : "Time (seconds)"}
            value={frames ? Math.round(state.time * fps) : Math.round(state.time * 1000) / 1000}
            contextKey={`${timeBase}:${state.time}`}
            min={0}
            max={frames ? Math.round(state.duration * fps) : state.duration}
            step={frames ? 1 : 1 / fps}
            displayPrecision={frames ? 0 : 3}
            restrictInput
            disabled={locked}
            onStart={() => {
              scrubTime.current={start:state.time,last:state.time};
              playback({type:"pause"});
            }}
            scrub={{
              contextKey:timeBase,
              change:value=>{
                const time=toSeconds(value);
                if(time!==scrubTime.current.last){scrubTime.current.last=time;seek(time);}
              },
              cancel:()=>{
                const {start,last}=scrubTime.current;
                if(last!==start && state.time===last) seek(start);
              },
            }}
            onCommit={async value => seek(toSeconds(value))}
          />
          <Select value={timeUnit} onValueChange={value => setTimeUnit(value as "seconds" | "frames")}>
            <SelectTrigger data-telemetry-id="components.timeline.timeline-transport.selecttrigger.001" className="studio-time-unit" aria-label={text("时间显示单位")}><SelectValue>{locale === "en" ? (frames ? "f" : "s") : text(frames ? "帧" : "秒")}</SelectValue></SelectTrigger>
            <SelectContent className="studio-time-unit-menu" position="popper" align="end" sideOffset={4}><SelectItem data-telemetry-id="components.timeline.timeline-transport.selectitem.001" value="seconds">{text("秒")}</SelectItem><SelectItem data-telemetry-id="components.timeline.timeline-transport.selectitem.002" value="frames">{text("帧")}</SelectItem></SelectContent>
          </Select>
        </div>
        <span className="studio-transport-total" aria-hidden="true">/ {frames ? Math.round(state.duration * fps) : timecode(state.duration)}</span>
      </div>;
  return (
    <>
      <Button data-telemetry-id="components.timeline.timeline-transport.button.001"
        ref={playButton}
        data-quick-start-anchor="play"
        className="studio-transport-play"
        data-playing={state.playing || undefined}
        size="icon-sm"
        aria-label={text(state.playing ? "暂停播放" : "播放时间线")}
        aria-keyshortcuts={shortcutAria('playback',shortcuts)}
        title={text("{0}（{1}）", [text("播放 / 暂停"), playKey])}
        disabled={locked}
        onClick={() => playback({ type: state.playing ? "pause" : "play" })}
      >
        {state.playing ? <Pause /> : <Play />}
      </Button>
      <span className="studio-transport-divider" data-compact={compact||undefined} aria-hidden="true" />
      {!hideTime&&timeControl}
      {!hideEditing&&editingControls}
      {markerControls}
      {!hideRate && playbackMode !== undefined && onPlaybackModeChange && <Popover open={!locked && rateOpen} onOpenChange={open => setRateOpen(!locked && open)}>
        <PopoverTrigger asChild>
          <Button
            data-telemetry-id="components.timeline.timeline-transport.button.rate"
            className="studio-transport-rate"
            variant="ghost"
            size="sm"
            disabled={locked}
            data-active={playbackMode !== 1 || undefined}
            data-mode={playbackMode === "sequential" ? "sequential" : undefined}
            aria-label={text("播放倍速")}
            title={text("播放倍速")}
          >
            {playbackMode === "sequential" ? text("逐帧") : `${playbackMode}×`}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          ref={ratePopover}
          side="top"
          align="end"
          collisionPadding={12}
          className="studio-rate-popover"
          aria-label={text("播放倍速")}
          onOpenAutoFocus={event => {
            event.preventDefault();
            ratePopover.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"], [role="radio"][tabindex="0"]')?.focus();
          }}
        >
          {rateOptions}
        </PopoverContent>
      </Popover>}
      {timelineOpen&&<TimelineZoomControls timeline={timeline} time={state.time} locked={locked} operation={operation} compact={overflow>=4}/>}
      {audioControls}
      {!hideMonitor&&monitor}
      {hasOverflow&&<ToolbarOverflow label={text('更多时间线工具')} telemetryId="timeline.more" side="top" size="icon-sm" className="studio-transport-more">
        {hideRate&&rateOptions}{hideTime&&timeControl}{secondaryMarkers}{hideEditing&&editingControls}{hideMonitor&&monitor}
      </ToolbarOverflow>}
    </>
  );
}
