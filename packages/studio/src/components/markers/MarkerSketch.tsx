import {Fragment,useEffect,useLayoutEffect,useRef,type CSSProperties,type PointerEvent} from 'react';
import {arrowHeadGeometry,estimateSketchTextBox} from '@motionharness/core/composition-markers';
import type {MarkerSketch,MarkerSketchItem,MarkerSketchPoint} from '@motionharness/sdk';
import {StudioChrome} from '../../lib/theme.js';
import type {ViewportState} from '../../studio/viewport.js';
import type {MarkerSketchController} from '../../studio/useMarkerSketch.js';

function penPathData(points: readonly MarkerSketchPoint[]): string {
 if (!points.length) return '';
 if (points.length === 1) return `M ${points[0][0]} ${points[0][1]} L ${points[0][0] + 0.01} ${points[0][1]}`;
 let d = `M ${points[0][0]} ${points[0][1]}`;
 for (let i = 1; i < points.length - 1; i++) {
  const xc = (points[i][0] + points[i + 1][0]) / 2;
  const yc = (points[i][1] + points[i + 1][1]) / 2;
  d += ` Q ${points[i][0]} ${points[i][1]} ${xc} ${yc}`;
 }
 const last = points[points.length - 1];
 d += ` L ${last[0]} ${last[1]}`;
 return d;
}

function SketchSvgItem({ item, dimming = false }: { item: MarkerSketchItem; dimming?: boolean }) {
 const opacity = dimming ? 0.32 : 1;
 const strokeFilter = dimming ? 'drop-shadow(0 0 6px rgba(255,59,48,0.85))' : 'drop-shadow(0 1px 2.5px rgba(0,0,0,0.48))';
 if (item.kind === 'pen') {
  return <path d={penPathData(item.points)} fill="none" stroke={item.color} strokeWidth={item.strokeWidth}
   strokeLinecap="round" strokeLinejoin="round" opacity={opacity} style={{ filter: strokeFilter }}/>;
 }
 if (item.kind === 'arrow') {
  const head = arrowHeadGeometry(item.from, item.to, item.strokeWidth);
  if (head.len <= 1) return null;
  const poly = `${item.to[0]},${item.to[1]} ${head.left[0]},${head.left[1]} ${head.right[0]},${head.right[1]}`;
  return <g opacity={opacity} style={{ filter: strokeFilter }}>
   <line x1={item.from[0]} y1={item.from[1]} x2={head.shaftEnd[0]} y2={head.shaftEnd[1]} stroke={item.color} strokeWidth={item.strokeWidth} strokeLinecap="round"/>
   <polygon points={poly} fill={item.color}/>
  </g>;
 }
 if (item.kind === 'rect') {
  const radius = Math.min(8, item.width / 4, item.height / 4);
  return <rect x={item.x} y={item.y} width={item.width} height={item.height} rx={radius} ry={radius}
   fill="none" stroke={item.color} strokeWidth={item.strokeWidth} strokeLinejoin="round" opacity={opacity} style={{ filter: strokeFilter }}/>;
 }
 if (item.kind === 'ellipse') {
  return <ellipse cx={item.x + item.width / 2} cy={item.y + item.height / 2} rx={item.width / 2} ry={item.height / 2}
   fill="none" stroke={item.color} strokeWidth={item.strokeWidth} opacity={opacity} style={{ filter: strokeFilter }}/>;
 }
 if (item.kind !== 'text') return null;
 const lines = item.text.split(/\r?\n/);
 const lineHeight = item.fontSize * 1.3;
 // Shadow only, no stroke outline — matches drawMarkerOverlay.
 const textFilter = dimming ? 'drop-shadow(0 0 6px rgba(255,59,48,0.85))' : 'drop-shadow(0 2px 6px rgba(0,0,0,0.82))';
 return <text x={item.x} y={item.y} fill={item.color} fontSize={item.fontSize} fontWeight={600}
  dominantBaseline="text-before-edge" opacity={opacity}
  style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif', filter: textFilter }}>
  {lines.map((line, i) => <tspan key={i} x={item.x} dy={i === 0 ? 0 : lineHeight}>{line || ' '}</tspan>)}
 </text>;
}

/** Read-only vector layer for saved canvas markers (never blocks clicks on the picture). */
export function MarkerSketchLayer({
 sketch,
 compositionSize,
 viewport,
 highlighted = false,
 leaving = false,
 style,
 id,
 erasingIndex,
 hideIndex,
}: {
 sketch?: MarkerSketch;
 compositionSize: { width: number; height: number };
 viewport: ViewportState;
 highlighted?: boolean;
 leaving?: boolean;
 style?: CSSProperties;
 id?: string;
 erasingIndex?: number;
 hideIndex?: number;
}) {
 if (!sketch?.items.length) return null;
 const { width, height } = compositionSize;
 return <svg
  className={`studio-marker-sketch${highlighted ? ' is-highlighted' : ''}${leaving ? ' is-leaving' : ''}`}
  data-marker-sketch={id ?? 'draft'}
  viewBox={`0 0 ${width} ${height}`}
  aria-hidden="true"
  style={{
   left: viewport.x,
   top: viewport.y,
   width: width * viewport.scale,
   height: height * viewport.scale,
   ...style,
  }}
 >
  {sketch.items.map((item, index) => (
   index === hideIndex ? null : <Fragment key={index}><SketchSvgItem item={item} dimming={index === erasingIndex}/></Fragment>
  ))}
 </svg>;
}

/** Interactive monitor overlay for sketching (pen/arrow/rect/ellipse/text/eraser).
 * Passes through Space+drag panning and wheel zooming so the creator can inspect details while drawing. */
export function MarkerSketchEditorOverlay({
 sketch,
 compositionSize,
 viewport,
 locked,
 active: panelActive = true,
}: {
 sketch: MarkerSketchController;
 compositionSize: { width: number; height: number };
 viewport: ViewportState;
 locked: boolean;
 active?: boolean;
}) {
 const layerRef = useRef<HTMLDivElement>(null);
 const textRef = useRef<HTMLTextAreaElement>(null);
 const spaceHeld = useRef(false);
 const activePointer = useRef<number | null>(null);
 const active = panelActive && sketch.tool !== 'pick';

 useEffect(() => {
  if (!active) return;
  const down = (event: KeyboardEvent) => {
   if (event.code === 'Space' && !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)) spaceHeld.current = true;
  };
  const up = (event: KeyboardEvent) => { if (event.code === 'Space') spaceHeld.current = false; };
  const blur = () => { spaceHeld.current = false; };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', blur);
  return () => {
   window.removeEventListener('keydown', down, true);
   window.removeEventListener('keyup', up, true);
   window.removeEventListener('blur', blur);
  };
 }, [active]);

 useLayoutEffect(() => {
  const node = textRef.current;
  if (!node || !sketch.textEditor) return;
  node.focus();
  const end = node.value.length;
  node.setSelectionRange(end, end);
 }, [sketch.textEditor?.x, sketch.textEditor?.y, sketch.textEditor?.index]);

 useLayoutEffect(() => {
  const node = textRef.current;
  if (!node) return;
  node.style.height = 'auto';
  node.style.height = `${Math.max(node.scrollHeight, Math.ceil((sketch.textEditor?.fontSize ?? 28) * viewport.scale * 1.3))}px`;
 }, [sketch.textEditor?.text, sketch.textEditor?.fontSize, viewport.scale]);

 const toCompPoint = (clientX: number, clientY: number): MarkerSketchPoint | undefined => {
  const box = layerRef.current?.getBoundingClientRect();
  if (!box || !box.width || !box.height) return undefined;
  const x = Math.max(0, Math.min(compositionSize.width, ((clientX - box.left) / box.width) * compositionSize.width));
  const y = Math.max(0, Math.min(compositionSize.height, ((clientY - box.top) / box.height) * compositionSize.height));
  return [x, y];
 };

 const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
  if (locked || !active || event.button !== 0 || spaceHeld.current) return;
  if ((event.target as Element).closest('.studio-sketch-text-editor')) return;
  const pt = toCompPoint(event.clientX, event.clientY);
  if (!pt) return;
  event.preventDefault();
  event.stopPropagation();
  if (sketch.beginPointer(pt, viewport.scale) && sketch.tool !== 'text') {
   activePointer.current = event.pointerId;
   event.currentTarget.setPointerCapture?.(event.pointerId);
  }
 };

 const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
  if (!active || locked) return;
  const pt = toCompPoint(event.clientX, event.clientY);
  if (!pt) return;
  if (activePointer.current !== null && event.pointerId === activePointer.current) {
   event.preventDefault();
   event.stopPropagation();
   sketch.movePointer(pt, viewport.scale);
  } else if (activePointer.current === null && sketch.tool === 'eraser') {
   sketch.movePointer(pt, viewport.scale);
  }
 };

 const finishPointer = (event: PointerEvent<HTMLDivElement>) => {
  if (activePointer.current !== event.pointerId) return;
  activePointer.current = null;
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  sketch.endPointer();
 };

 const cancelPointer = (event: PointerEvent<HTMLDivElement>) => {
  if (activePointer.current !== event.pointerId) return;
  activePointer.current = null;
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  sketch.cancelPointer();
 };

 const previewSketch: MarkerSketch | undefined = sketch.previewItem
  ? { items: [...sketch.items, sketch.previewItem] }
  : sketch.sketch;

 if (!active && !previewSketch?.items.length && !sketch.textEditor) return null;

 return <StudioChrome className="studio-canvas-markers studio-sketch-layer" data-studio-canvas-overlay="" data-studio-sketch-active={active || undefined}>
  <MarkerSketchLayer
   sketch={previewSketch}
   compositionSize={compositionSize}
   viewport={viewport}
   erasingIndex={sketch.hoveredEraseIndex}
   hideIndex={sketch.textEditor?.index}
  />
  {active && <div
   ref={layerRef}
   className="studio-sketch-surface"
   data-sketch-tool={sketch.tool}
   style={{
    left: viewport.x,
    top: viewport.y,
    width: compositionSize.width * viewport.scale,
    height: compositionSize.height * viewport.scale,
   }}
   onPointerDown={onPointerDown}
   onPointerMove={onPointerMove}
   onPointerUp={finishPointer}
   onPointerCancel={cancelPointer}
   onPointerLeave={() => { if (activePointer.current === null) sketch.setHoveredEraseIndex(undefined); }}
   onDoubleClick={event => {
    if (sketch.tool === 'eraser' || locked) return;
    const pt = toCompPoint(event.clientX, event.clientY);
    if (!pt) return;
    for (let i = sketch.items.length - 1; i >= 0; i--) {
     const item = sketch.items[i];
     if (item.kind !== 'text') continue;
     const box = estimateSketchTextBox(item);
     if (pt[0] >= item.x - 8 && pt[0] <= item.x + box.width + 8 && pt[1] >= item.y - 8 && pt[1] <= item.y + box.height + 8) {
      event.preventDefault();
      event.stopPropagation();
      sketch.editTextAt(i);
      return;
     }
    }
   }}
  >
   {sketch.textEditor && <textarea
    ref={textRef}
    className="studio-sketch-text-editor"
    data-telemetry-id="markers.sketch.text"
    aria-label="画面标注文字"
    placeholder="输入文字…"
    rows={1}
    spellCheck={false}
    value={sketch.textEditor.text}
    style={{
     left: sketch.textEditor.x * viewport.scale,
     top: sketch.textEditor.y * viewport.scale,
     color: sketch.textEditor.color,
     fontSize: Math.max(11, sketch.textEditor.fontSize * viewport.scale),
     lineHeight: 1.3,
    }}
    onPointerDown={event => event.stopPropagation()}
    onChange={event => sketch.updateTextValue(event.target.value)}
    onBlur={() => sketch.commitText()}
    onKeyDown={event => {
     if (event.nativeEvent.isComposing) return;
     if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      sketch.commitText();
     } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      sketch.cancelText();
     }
    }}
   />}
  </div>}
 </StudioChrome>;
}
