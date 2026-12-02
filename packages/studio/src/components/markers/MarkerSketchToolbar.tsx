import {ArrowUpRight,Circle,Eraser,Pencil,Redo2,Square,Trash2,Type,Undo2,X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogTitle} from '@motionharness/ui/dialog';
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

/** Bottom-row mode switcher & drawing controls inside the expanded marking bar.
 * Visually separates the original Pick/Box locator on the left from the Sketch toolset on the right. */
export function MarkerSketchToolbar({
 sketch,
 locked,
 allowPick = true,
 onExit,
}: {
 sketch: MarkerSketchController;
 locked: boolean;
 allowPick?: boolean;
 onExit(): void;
}) {
 const { text } = useStudioI18n();
 const drawing = sketch.tool !== 'pick';
 const isPresetColor = MARKER_SKETCH_COLORS.some(c => c.value === sketch.activeColor);

 return <div className="studio-sketch-toolbar" role="toolbar" aria-label={text('画面标记工具栏')} data-drawing={drawing || undefined}>
  {allowPick && <>
   <div className="studio-sketch-group studio-sketch-group-pick" role="group" aria-label={text('点选定位')}>
    <Button
     type="button"
     variant="ghost"
     size="sm"
     className="studio-sketch-pick-btn"
     data-telemetry-id="markers.tool.pick"
     data-active={sketch.tool === 'pick' || undefined}
     aria-pressed={sketch.tool === 'pick'}
     disabled={locked}
     title={text('点选或框选画面')}
     onClick={() => sketch.setTool('pick')}
    >
     <PickReticleGlyph className="studio-sketch-pick-glyph"/>
     <span>{text('点选 / 框选')}</span>
    </Button>
   </div>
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
     <Icon size={14}/>
    </Button>
   ))}
  </div>

  {drawing && <>
   <span className="studio-sketch-divider" aria-hidden="true"/>
   {sketch.tool !== 'eraser' && <>
    <div className="studio-sketch-group studio-sketch-colors" role="group" aria-label={text('画笔颜色')}>
     {MARKER_SKETCH_COLORS.map(swatch => (
      <button
       key={swatch.value}
       type="button"
       className="studio-sketch-swatch"
       data-active={sketch.activeColor === swatch.value || undefined}
       aria-pressed={sketch.activeColor === swatch.value}
       aria-label={text('画笔颜色：{0}', [text(swatch.label)])}
       title={text(swatch.label)}
       disabled={locked}
       style={{ '--swatch': swatch.value } as React.CSSProperties}
       onClick={() => sketch.setActiveColor(swatch.value)}
      />
     ))}
     <label
      className="studio-sketch-color-custom"
      data-active={!isPresetColor || undefined}
      title={text('自定义颜色')}
      style={{ '--swatch': sketch.activeColor } as React.CSSProperties}
     >
      <input
       type="color"
       aria-label={text('自定义画笔颜色')}
       disabled={locked}
       value={sketch.activeColor}
       onChange={event => sketch.setActiveColor(event.target.value)}
      />
     </label>
    </div>
    <span className="studio-sketch-divider" aria-hidden="true"/>
    <div className="studio-sketch-group studio-sketch-sizes" role="group" aria-label={text('粗细')}>
     {SIZE_PRESETS.map(preset => (
      <button
       key={preset.id}
       type="button"
       className="studio-sketch-size-btn"
       data-active={sketch.size === preset.id || undefined}
       aria-pressed={sketch.size === preset.id}
       aria-label={text(preset.label)}
       title={text(preset.label)}
       disabled={locked}
       onClick={() => sketch.setSize(preset.id)}
      >
       <i style={{ width: preset.dot, height: preset.dot }} aria-hidden="true"/>
      </button>
     ))}
    </div>
    <span className="studio-sketch-divider" aria-hidden="true"/>
   </>}

   <div className="studio-sketch-group studio-sketch-history" role="group" aria-label={text('笔迹操作')}>
    <Button
     type="button"
     variant="ghost"
     size="icon-sm"
     className="studio-sketch-tool-btn"
     data-telemetry-id="markers.sketch.undo"
     aria-label={text('撤销笔迹')}
     title={text('撤销笔迹（⌘Z）')}
     disabled={locked || !sketch.canUndo}
     onClick={sketch.undo}
    >
     <Undo2 size={14}/>
    </Button>
    <Button
     type="button"
     variant="ghost"
     size="icon-sm"
     className="studio-sketch-tool-btn"
     data-telemetry-id="markers.sketch.redo"
     aria-label={text('重做笔迹')}
     title={text('重做笔迹（⌘⇧Z）')}
     disabled={locked || !sketch.canRedo}
     onClick={sketch.redo}
    >
     <Redo2 size={14}/>
    </Button>
    <Button
     type="button"
     variant="ghost"
     size="icon-sm"
     className="studio-sketch-tool-btn"
     data-telemetry-id="markers.sketch.clear"
     aria-label={text('清空笔迹')}
     title={text('清空笔迹')}
     disabled={locked || !sketch.items.length}
     onClick={sketch.clear}
    >
     <Trash2 size={13}/>
    </Button>
   </div>
  </>}

  <div className="studio-sketch-exit-wrap">
   <Button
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
    <X size={14}/>
   </Button>
  </div>
 </div>;
}

/** Lightweight confirmation before discarding unsaved canvas drawings. */
export function SketchDiscardDialog({
 open,
 editing = false,
 onKeep,
 onDiscard,
}: {
 open: boolean;
 editing?: boolean;
 onKeep(): void;
 onDiscard(): void;
}) {
 const { text } = useStudioI18n();
 return <Dialog open={open} onOpenChange={next => { if (!next) onKeep(); }}>
  <DialogContent className="studio-sketch-discard-dialog" role="alertdialog" showCloseButton={false}>
   <DialogTitle>{text(editing ? '放弃未保存的笔迹修改？' : '放弃未保存的画布笔迹？')}</DialogTitle>
   <DialogDescription>{text(editing ? '退出后将丢弃本次对笔迹和备注的未保存更改。' : '当前画面上还有未保存的涂鸦或标注，退出后将被清空。')}</DialogDescription>
   <DialogFooter>
    <Button type="button" variant="outline" size="sm" onClick={onKeep}>{text('继续编辑')}</Button>
    <Button type="button" variant="destructive" size="sm" onClick={onDiscard}>{text('放弃并退出')}</Button>
   </DialogFooter>
  </DialogContent>
 </Dialog>;
}
