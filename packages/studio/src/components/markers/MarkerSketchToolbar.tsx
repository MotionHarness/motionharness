import {ArrowUpRight,Circle,Eraser,Pencil,Redo2,Square,Trash2,Type,Undo2,X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {SwatchGroup} from '@motionharness/ui/swatch-group';
import {MARKER_SKETCH_COLORS,type SketchSizePreset} from '@motionharness/core/composition-markers';
import {useStudioI18n} from '../../lib/i18n.js';
import type {MarkerDrawTool,MarkerSketchController} from '../../studio/useMarkerSketch.js';

const DRAW_TOOLS: ReadonlyArray<{ id: Exclude<MarkerDrawTool, 'pick'>; label: string; icon: typeof Pencil }> = [
 { id: 'pen', label: '画笔', icon: Pencil },
 { id: 'arrow', label: '箭头', icon: ArrowUpRight },
 { id: 'rect', label: '矩形', icon: Square },
 { id: 'ellipse', label: '圆形', icon: Circle },
 { id: 'text', label: '文字', icon: Type },
 { id: 'eraser', label: '橡皮擦', icon: Eraser },
];

const SIZE_PRESETS: ReadonlyArray<{ id: SketchSizePreset; label: string; dot: number }> = [
 { id: 'sm', label: '细', dot: 4 },
 { id: 'md', label: '中', dot: 6.5 },
 { id: 'lg', label: '粗', dot: 9.5 },
];

export function PickReticleGlyph({ className }: { className?: string }) {
 return <svg className={className} viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
  <path d="M1.5 6V1.5H6M14.5 10v4.5H10"/>
  <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/>
 </svg>;
}

/** The bottom row of the marking bar. It never changes shape: picking on the left, the
 * drawing tools, then the colour, size and history segments, which stay in place and
 * are only dimmed where the chosen tool has no use for them. Leaving lives on the top
 * row, so nothing here moves when the top row changes. */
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
 const styled = sketch.tool !== 'pick' && sketch.tool !== 'eraser';
 // One marker is one kind: once something is drawn, picking waits until it is saved or dropped.
 const pickBlocked = sketch.hasContent && sketch.tool !== 'pick';
 const pickTitle = pickBlocked ? text('先保存或放弃当前笔迹') : text('点选或框选画面');

 return <div className="studio-sketch-toolbar" role="toolbar" aria-label={text('画面标记工具栏')} data-drawing={sketch.tool !== 'pick' || undefined}>
  {allowPick && <>
   <Button
    type="button"
    variant="ghost"
    size="sm"
    className="studio-sketch-pick-btn"
    data-telemetry-id="markers.tool.pick"
    data-active={sketch.tool === 'pick' || undefined}
    aria-pressed={sketch.tool === 'pick'}
    aria-label={text('点选 / 框选')}
    disabled={locked || pickBlocked}
    title={pickTitle}
    onClick={() => sketch.setTool('pick')}
   >
    <PickReticleGlyph className="studio-sketch-pick-glyph"/>
    <span>{text('点选 / 框选')}</span>
   </Button>
   <span className="studio-sketch-divider" aria-hidden="true"/>
  </>}

  <div className="studio-sketch-group studio-sketch-group-draw" role="group" aria-label={text('画布写画工具')}>
   {DRAW_TOOLS.map(({ id, label, icon: Icon }) => (
    <Button
     key={id}
     type="button"
     variant="ghost"
     size="icon-sm"
     className="studio-sketch-tool-btn"
     data-telemetry-id={`markers.tool.${id}`}
     data-active={sketch.tool === id || undefined}
     aria-pressed={sketch.tool === id}
     aria-label={text(label)}
     title={text(label)}
     disabled={locked}
     onClick={() => sketch.setTool(id)}
    >
     <Icon size={15}/>
    </Button>
   ))}
  </div>

  <span className="studio-sketch-divider" aria-hidden="true"/>
  <div className="studio-sketch-group studio-sketch-colors" role="group" aria-label={text('画笔颜色')} data-disabled={!styled || undefined}>
   <SwatchGroup
    className="studio-sketch-swatches"
    label={text('画笔颜色')}
    value={sketch.activeColor}
    options={MARKER_SKETCH_COLORS.map(swatch => ({ value: swatch.value, label: text('画笔颜色：{0}', [text(swatch.label)]) }))}
    onValueChange={sketch.setActiveColor}
    disabled={locked || !styled}
    telemetryId="markers.sketch.color"
    custom={{ label: text('自定义画笔颜色'), telemetryId: 'markers.sketch.color.custom' }}
    collapse={{ label: text('画笔颜色'), telemetryId: 'markers.sketch.color.menu' }}
   />
  </div>
  <span className="studio-sketch-divider" aria-hidden="true"/>
  <div className="studio-sketch-group studio-sketch-sizes" role="group" aria-label={text('粗细')} data-disabled={!styled || undefined}>
   {SIZE_PRESETS.map(preset => (
    <button
     key={preset.id}
     type="button"
     className="studio-sketch-size-btn"
     data-telemetry-id="markers.sketch.size"
     data-active={sketch.size === preset.id || undefined}
     aria-pressed={sketch.size === preset.id}
     aria-label={text(preset.label)}
     title={text(preset.label)}
     disabled={locked || !styled}
     onClick={() => sketch.setSize(preset.id)}
    >
     <i style={{ width: preset.dot, height: preset.dot }} aria-hidden="true"/>
    </button>
   ))}
  </div>
  <span className="studio-sketch-divider" aria-hidden="true"/>

  <div className="studio-sketch-group studio-sketch-history" role="group" aria-label={text('笔迹操作')}>
   <Button type="button" variant="ghost" size="icon-sm" className="studio-sketch-tool-btn" data-telemetry-id="markers.sketch.undo"
    aria-label={text('撤销笔迹')} title={text('撤销笔迹（⌘Z）')} disabled={locked || !sketch.canUndo} onClick={sketch.undo}>
    <Undo2 size={15}/>
   </Button>
   <Button type="button" variant="ghost" size="icon-sm" className="studio-sketch-tool-btn" data-telemetry-id="markers.sketch.redo"
    aria-label={text('重做笔迹')} title={text('重做笔迹（⌘⇧Z）')} disabled={locked || !sketch.canRedo} onClick={sketch.redo}>
    <Redo2 size={15}/>
   </Button>
   <Button type="button" variant="ghost" size="icon-sm" className="studio-sketch-tool-btn" data-telemetry-id="markers.sketch.clear"
    aria-label={text('清空笔迹')} title={text('清空笔迹')} disabled={locked || !sketch.items.length} onClick={sketch.clear}>
    <Trash2 size={15}/>
   </Button>
  </div>
 </div>;
}

/** Leaving marking: the top row's right corner, beside the hint, the note or the question. */
export function SketchExitButton({ locked, onExit }: { locked: boolean; onExit(): void }) {
 const { text } = useStudioI18n();
 return <Button
  type="button"
  variant="ghost"
  size="icon-sm"
  className="studio-sketch-tool-btn studio-sketch-exit-btn"
  data-telemetry-id="markers.tool.exit"
  aria-label={text('退出标记')}
  title={text('退出（Esc）')}
  disabled={locked}
  onClick={onExit}
 >
  <X size={15}/>
 </Button>;
}
