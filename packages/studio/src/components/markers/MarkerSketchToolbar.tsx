import {useState,type CSSProperties} from 'react';
import {ArrowUpRight,ChevronUp,Circle,Eraser,Minus,Pencil,Square,Trash2,Type,X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {Popover,PopoverContent,PopoverTrigger} from '@motionharness/ui/popover';
import {SwatchGroup} from '@motionharness/ui/swatch-group';
import {MARKER_SKETCH_COLORS,type SketchSizePreset} from '@motionharness/core/composition-markers';
import {useStudioI18n} from '../../lib/i18n.js';
import type {MarkerDrawTool,MarkerSketchController} from '../../studio/useMarkerSketch.js';

const DRAW_TOOLS: ReadonlyArray<{ id: Exclude<MarkerDrawTool, 'pick'>; label: string; icon: typeof Pencil }> = [
 { id: 'pen', label: '画笔', icon: Pencil },
 { id: 'line', label: '直线', icon: Minus },
 { id: 'arrow', label: '箭头', icon: ArrowUpRight },
 { id: 'rect', label: '矩形', icon: Square },
 { id: 'ellipse', label: '圆形', icon: Circle },
 { id: 'text', label: '文字', icon: Type },
 { id: 'eraser', label: '橡皮擦', icon: Eraser },
];

const SIZE_PRESETS: ReadonlyArray<{ id: SketchSizePreset; label: string; dot: number }> = [
 { id: 'sm', label: '细', dot: 4.5 },
 { id: 'md', label: '中', dot: 7 },
 { id: 'lg', label: '粗', dot: 10 },
];

const stagger = (index: number): CSSProperties => ({ '--stagger-i': index } as CSSProperties);

export function PickReticleGlyph({ className }: { className?: string }) {
 return <svg className={className} viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
  <path d="M1.5 6V1.5H6M14.5 10v4.5H10"/>
  <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/>
 </svg>;
}

/** Compact progressive-disclosure drawing controls rendered inside the upper floating tray:
 * Pen + active/more tools popover, 1 colour dot popover, 1 size dot popover, and Clear when strokes exist.
 * The fixed base-bar "点选标记" button stays outside and toggles marking on/off without changing size. */
export function MarkerSketchToolbar({
 sketch,
 locked,
 allowPick = true,
}: {
 sketch: MarkerSketchController;
 locked: boolean;
 allowPick?: boolean;
}) {
 const { text } = useStudioI18n();
 const [toolsOpen, setToolsOpen] = useState(false);
 const [sizeOpen, setSizeOpen] = useState(false);
 const styled = sketch.tool !== 'pick' && sketch.tool !== 'eraser';
 // One marker is one kind: once something is drawn, returning to point/box pick waits until saved or cleared.
 const pickBlocked = sketch.hasContent && sketch.tool !== 'pick';

 const companionId = sketch.tool !== 'pick' && sketch.tool !== 'pen' ? sketch.tool : sketch.secondaryTool;
 const companion = DRAW_TOOLS.find(item => item.id === companionId) ?? DRAW_TOOLS[1];
 const CompanionIcon = companion.icon;
 const companionActive = sketch.tool !== 'pick' && sketch.tool !== 'pen';
 const currentSize = SIZE_PRESETS.find(item => item.id === sketch.size) ?? SIZE_PRESETS[1];

 return <div className="studio-sketch-toolbar" role="toolbar" aria-label={text('画面标记工具栏')} data-drawing={sketch.tool !== 'pick' || undefined}>
  <div className="studio-sketch-group studio-sketch-group-draw" role="group" aria-label={text('画布写画工具')}>
   <Button
    type="button"
    variant="ghost"
    size="icon-sm"
    className="studio-sketch-tool-btn studio-stagger-item"
    style={stagger(0)}
    data-telemetry-id="markers.tool.pen"
    data-active={sketch.tool === 'pen' || undefined}
    aria-pressed={sketch.tool === 'pen'}
    aria-label={text('画笔')}
    title={sketch.tool === 'pen' && allowPick && !pickBlocked ? text('画笔（再点切回点选/框选）') : text('画笔')}
    disabled={locked}
    onClick={() => {
     setToolsOpen(false);
     if (sketch.tool === 'pen' && allowPick && !pickBlocked) sketch.setTool('pick');
     else sketch.setTool('pen');
    }}
   >
    <Pencil size={15}/>
   </Button>

   <Popover open={toolsOpen && !locked} onOpenChange={setToolsOpen}>
    <PopoverTrigger asChild>
     <Button
      type="button"
      variant="ghost"
      size="sm"
      className="studio-sketch-tool-btn studio-sketch-more-btn studio-stagger-item"
      style={stagger(1)}
      data-telemetry-id="markers.tool.more"
      data-active={companionActive || undefined}
      data-open={toolsOpen || undefined}
      aria-label={text('更多绘制工具（当前：{0}）', [text(companion.label)])}
      title={text('{0} · 点击切换直线、箭头、形状、文字或橡皮擦', [text(companion.label)])}
      disabled={locked}
     >
      <CompanionIcon size={15}/>
      <ChevronUp size={11} className="studio-sketch-chevron" aria-hidden="true"/>
     </Button>
    </PopoverTrigger>
    <PopoverContent side="top" align="start" sideOffset={10} className="studio-sketch-popover" data-sketch-popover="tools" data-mh-ui-glass="dense">
     <div className="studio-sketch-tool-grid" role="group" aria-label={text('画布写画工具')}>
      {allowPick && <button
       type="button"
       className="studio-sketch-popover-tool"
       style={stagger(0)}
       data-telemetry-id="markers.tool.pick"
       data-active={sketch.tool === 'pick' || undefined}
       aria-pressed={sketch.tool === 'pick'}
       aria-label={text('点选 / 框选')}
       title={pickBlocked ? text('先保存或放弃当前笔迹') : text('点选或框选画面')}
       disabled={locked || pickBlocked}
       onClick={() => { sketch.setTool('pick'); setToolsOpen(false); }}
      >
       <PickReticleGlyph className="studio-sketch-pick-glyph"/>
       <span>{text('点选')}</span>
      </button>}
      {DRAW_TOOLS.map(({ id, label, icon: Icon }, index) => (
       <button
        key={id}
        type="button"
        className="studio-sketch-popover-tool"
        style={stagger(index + (allowPick ? 1 : 0))}
        data-telemetry-id={`markers.tool.${id}`}
        data-active={sketch.tool === id || undefined}
        aria-pressed={sketch.tool === id}
        aria-label={text(label)}
        title={text(label)}
        disabled={locked}
        onClick={() => { sketch.setTool(id); setToolsOpen(false); }}
       >
        <Icon size={15}/>
        <span>{text(label)}</span>
       </button>
      ))}
     </div>
    </PopoverContent>
   </Popover>
  </div>

  <span className="studio-sketch-divider studio-stagger-item" style={stagger(2)} aria-hidden="true"/>
  <div className="studio-sketch-group studio-sketch-colors studio-stagger-item" style={stagger(2)} role="group" aria-label={text('画笔颜色')} data-disabled={!styled || undefined}>
   <SwatchGroup
    className="studio-sketch-swatches"
    label={text('画笔颜色')}
    collapsed
    value={sketch.activeColor}
    options={MARKER_SKETCH_COLORS.map(swatch => ({ value: swatch.value, label: text('画笔颜色：{0}', [text(swatch.label)]) }))}
    onValueChange={sketch.setActiveColor}
    disabled={locked || !styled}
    telemetryId="markers.sketch.color"
    custom={{ label: text('自定义画笔颜色'), telemetryId: 'markers.sketch.color.custom' }}
    collapse={{ label: text('画笔颜色'), telemetryId: 'markers.sketch.color.menu' }}
   />
  </div>

  <div className="studio-sketch-group studio-sketch-sizes studio-stagger-item" style={stagger(3)} role="group" aria-label={text('粗细')} data-disabled={!styled || undefined}>
   <Popover open={sizeOpen && !locked && styled} onOpenChange={setSizeOpen}>
    <PopoverTrigger asChild>
     <button
      type="button"
      className="studio-sketch-size-btn studio-sketch-size-trigger"
      data-telemetry-id="markers.sketch.size.menu"
      data-open={sizeOpen || undefined}
      aria-label={text('粗细：{0}', [text(currentSize.label)])}
      title={text('粗细：{0}', [text(currentSize.label)])}
      disabled={locked || !styled}
     >
      <i style={{ width: currentSize.dot, height: currentSize.dot }} aria-hidden="true"/>
     </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="center" sideOffset={10} className="studio-sketch-popover" data-sketch-popover="size" data-mh-ui-glass="dense">
     <div className="studio-sketch-size-menu" role="radiogroup" aria-label={text('粗细')}>
      {SIZE_PRESETS.map((preset, index) => (
       <button
        key={preset.id}
        type="button"
        role="radio"
        aria-checked={sketch.size === preset.id}
        className="studio-sketch-popover-size"
        style={stagger(index)}
        data-telemetry-id="markers.sketch.size"
        data-active={sketch.size === preset.id || undefined}
        aria-label={text(preset.label)}
        disabled={locked || !styled}
        onClick={() => { sketch.setSize(preset.id); setSizeOpen(false); }}
       >
        <span className="studio-sketch-popover-dot" aria-hidden="true"><i style={{ width: preset.dot, height: preset.dot }}/></span>
        <span>{text(preset.label)}</span>
       </button>
      ))}
     </div>
    </PopoverContent>
   </Popover>
  </div>

  {sketch.items.length > 0 && <>
   <span className="studio-sketch-divider studio-sketch-clear-enter" aria-hidden="true"/>
   <Button type="button" variant="ghost" size="icon-sm" className="studio-sketch-tool-btn studio-sketch-clear-enter" data-telemetry-id="markers.sketch.clear"
    aria-label={text('清空笔迹')} title={text('清空笔迹')} disabled={locked} onClick={sketch.clear}>
    <Trash2 size={15}/>
   </Button>
  </>}
 </div>;
}

/** Leaving marking: sits at the far right of the upper floating tray. */
export function SketchExitButton({ locked, onExit }: { locked: boolean; onExit(): void }) {
 const { text } = useStudioI18n();
 return <Button
  type="button"
  variant="ghost"
  size="icon-sm"
  className="studio-sketch-tool-btn studio-sketch-exit-btn studio-stagger-item"
  style={stagger(6)}
  data-telemetry-id="markers.tool.exit"
  aria-label={text('退出标记')}
  title={text('退出（Esc）')}
  disabled={locked}
  onClick={onExit}
 >
  <X size={15}/>
 </Button>;
}
