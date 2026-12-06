import type {MarkerAnchor,MarkerSketch,MarkerSketchItem,MarkerSketchPoint} from '@motionharness/sdk';

/** High-contrast preset stroke colors for monitor sketching. */
export const MARKER_SKETCH_COLORS = [
 { value: '#ff3b30', label: '红' },
 { value: '#ff9500', label: '橙' },
 { value: '#ffd60a', label: '黄' },
 { value: '#34c759', label: '绿' },
 { value: '#38bdf8', label: '青' },
 { value: '#f8fafc', label: '白' },
] as const;

export const DEFAULT_SKETCH_STROKE_COLOR = '#ff3b30';
export const DEFAULT_SKETCH_TEXT_COLOR = '#f8fafc';

export const SKETCH_MAX_ITEMS = 120;
export const SKETCH_MAX_STROKE_POINTS = 512;
export const SKETCH_MAX_TOTAL_POINTS = 4000;
export const SKETCH_MAX_TEXT_CHARS = 500;

export type SketchSizePreset = 'sm' | 'md' | 'lg';
export function sketchStrokeWidth(preset: SketchSizePreset, compositionHeight: number): number {
 const base = Math.max(1, compositionHeight / 720);
 const raw = preset === 'sm' ? 3 * base : preset === 'lg' ? 9 * base : 5.5 * base;
 return Math.min(128, Math.max(1.5, Math.round(raw * 10) / 10));
}
export function sketchFontSize(preset: SketchSizePreset, compositionHeight: number): number {
 const base = Math.max(1, compositionHeight / 720);
 const raw = preset === 'sm' ? 22 * base : preset === 'lg' ? 44 * base : 30 * base;
 return Math.min(256, Math.max(12, Math.round(raw)));
}

function roundCoord(value: number): number {
 return Math.round(value * 10) / 10;
}

function pointSegmentDistance(p: MarkerSketchPoint, a: MarkerSketchPoint, b: MarkerSketchPoint): number {
 const dx = b[0] - a[0], dy = b[1] - a[1];
 const lenSq = dx * dx + dy * dy;
 if (lenSq < 1e-9) return Math.hypot(p[0] - a[0], p[1] - a[1]);
 const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
 return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function rdp(points: readonly MarkerSketchPoint[], epsilon: number): MarkerSketchPoint[] {
 if (points.length <= 2) return points.slice();
 let maxDist = -1, index = 0;
 const first = points[0], last = points[points.length - 1];
 for (let i = 1; i < points.length - 1; i++) {
  const dist = pointSegmentDistance(points[i], first, last);
  if (dist > maxDist) { maxDist = dist; index = i; }
 }
 if (maxDist > epsilon) {
  const left = rdp(points.slice(0, index + 1), epsilon);
  const right = rdp(points.slice(index), epsilon);
  return [...left.slice(0, -1), ...right];
 }
 return [first, last];
}

/** Simplify a freehand stroke via Ramer-Douglas-Peucker and enforce the kernel point cap. */
export function simplifySketchPoints(
 points: readonly MarkerSketchPoint[],
 epsilon = 1.6,
 maxPoints = SKETCH_MAX_STROKE_POINTS,
): MarkerSketchPoint[] {
 if (points.length === 0) return [];
 const limit = Math.max(2, Math.floor(maxPoints));
 const rounded: MarkerSketchPoint[] = [];
 for (const [x, y] of points) {
  const rx = roundCoord(x), ry = roundCoord(y);
  const prev = rounded[rounded.length - 1];
  if (!prev || Math.hypot(rx - prev[0], ry - prev[1]) >= 0.5) rounded.push([rx, ry]);
 }
 if (rounded.length <= 2) return rounded;
 let current = rdp(rounded, epsilon);
 let tol = epsilon;
 while (current.length > limit && tol < 64) {
  tol *= 1.5;
  current = rdp(rounded, tol);
 }
 if (current.length > limit) {
  const sampled: MarkerSketchPoint[] = [];
  const step = (current.length - 1) / (limit - 1);
  for (let i = 0; i < limit; i++) sampled.push(current[Math.min(current.length - 1, Math.round(i * step))]);
  return sampled;
 }
 return current;
}

/** Estimate text dimensions in composition pixels without requiring DOM layout. */
export function estimateSketchTextBox(item: Extract<MarkerSketchItem, { kind: 'text' }>): { width: number; height: number } {
 const lines = item.text.split(/\r?\n/);
 let maxCols = 1;
 for (const line of lines) {
  let cols = 0;
  for (const ch of line) cols += ch.charCodeAt(0) > 0x2e80 ? 1.0 : 0.6;
  maxCols = Math.max(maxCols, cols);
 }
 const lineHeight = item.fontSize * 1.3;
 return {
  width: Math.max(item.fontSize, maxCols * item.fontSize + item.fontSize * 0.25),
  height: Math.max(lineHeight, lines.length * lineHeight),
 };
}

export function sketchItemBounds(item: MarkerSketchItem): { minX: number; minY: number; maxX: number; maxY: number } {
 if (item.kind === 'pen') {
  const pad = item.strokeWidth / 2;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of item.points) {
   if (x < minX) minX = x; if (y < minY) minY = y;
   if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
 }
 if (item.kind === 'line') {
  const pad = item.strokeWidth / 2;
  return {
   minX: Math.min(item.from[0], item.to[0]) - pad,
   minY: Math.min(item.from[1], item.to[1]) - pad,
   maxX: Math.max(item.from[0], item.to[0]) + pad,
   maxY: Math.max(item.from[1], item.to[1]) + pad,
  };
 }
 if (item.kind === 'arrow') {
  const pad = Math.max(item.strokeWidth * 2.2, 10);
  return {
   minX: Math.min(item.from[0], item.to[0]) - pad,
   minY: Math.min(item.from[1], item.to[1]) - pad,
   maxX: Math.max(item.from[0], item.to[0]) + pad,
   maxY: Math.max(item.from[1], item.to[1]) + pad,
  };
 }
 if (item.kind === 'rect' || item.kind === 'ellipse') {
  const pad = item.strokeWidth / 2;
  return { minX: item.x - pad, minY: item.y - pad, maxX: item.x + item.width + pad, maxY: item.y + item.height + pad };
 }
 if (item.kind !== 'text') return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
 const box = estimateSketchTextBox(item);
 return { minX: item.x, minY: item.y, maxX: item.x + box.width, maxY: item.y + box.height };
}

/** Bounding box of all sketch items in composition pixels, clamped to optional canvas size. */
export function sketchAnchorBounds(
 sketch: MarkerSketch | undefined,
 canvasSize?: { width: number; height: number },
): MarkerAnchor | undefined {
 if (!sketch?.items.length) return undefined;
 let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
 for (const item of sketch.items) {
  const b = sketchItemBounds(item);
  if (b.minX < minX) minX = b.minX;
  if (b.minY < minY) minY = b.minY;
  if (b.maxX > maxX) maxX = b.maxX;
  if (b.maxY > maxY) maxY = b.maxY;
 }
 if (!Number.isFinite(minX) || !Number.isFinite(minY)) return undefined;
 if (canvasSize) {
  minX = Math.max(0, Math.min(canvasSize.width, minX));
  minY = Math.max(0, Math.min(canvasSize.height, minY));
  maxX = Math.max(0, Math.min(canvasSize.width, maxX));
  maxY = Math.max(0, Math.min(canvasSize.height, maxY));
 }
 const width = Math.max(1, roundCoord(maxX - minX));
 const height = Math.max(1, roundCoord(maxY - minY));
 return { x: roundCoord(minX), y: roundCoord(minY), width, height };
}

/** Shift every item in a sketch by (dx, dy) in composition pixels. */
export function translateSketch(sketch: MarkerSketch, dx: number, dy: number): MarkerSketch {
 if (dx === 0 && dy === 0) return sketch;
 return {
  items: sketch.items.map((item): MarkerSketchItem => {
   if (item.kind === 'pen') {
    return { ...item, points: item.points.map(([x, y]) => [roundCoord(x + dx), roundCoord(y + dy)] as const) };
   }
   if (item.kind === 'line' || item.kind === 'arrow') {
    return {
     ...item,
     from: [roundCoord(item.from[0] + dx), roundCoord(item.from[1] + dy)],
     to: [roundCoord(item.to[0] + dx), roundCoord(item.to[1] + dy)],
    };
   }
   return { ...item, x: roundCoord(item.x + dx), y: roundCoord(item.y + dy) };
  }),
 };
}

/** Hit-test a single sketch item for the object eraser (distance in composition pixels). */
export function hitTestSketchItem(item: MarkerSketchItem, x: number, y: number, tolerance: number): boolean {
 if (item.kind === 'pen') {
  const threshold = tolerance + item.strokeWidth / 2;
  if (item.points.length === 1) return Math.hypot(x - item.points[0][0], y - item.points[0][1]) <= threshold;
  for (let i = 1; i < item.points.length; i++) {
   if (pointSegmentDistance([x, y], item.points[i - 1], item.points[i]) <= threshold) return true;
  }
  return false;
 }
 if (item.kind === 'line') {
  return pointSegmentDistance([x, y], item.from, item.to) <= tolerance + item.strokeWidth / 2 + 2;
 }
 if (item.kind === 'arrow') {
  return pointSegmentDistance([x, y], item.from, item.to) <= tolerance + item.strokeWidth / 2 + 4;
 }
 if (item.kind === 'rect') {
  const t = tolerance + item.strokeWidth / 2;
  const x1 = item.x, y1 = item.y, x2 = item.x + item.width, y2 = item.y + item.height;
  const onH = x >= x1 - t && x <= x2 + t && (Math.abs(y - y1) <= t || Math.abs(y - y2) <= t);
  const onV = y >= y1 - t && y <= y2 + t && (Math.abs(x - x1) <= t || Math.abs(x - x2) <= t);
  return onH || onV;
 }
 if (item.kind === 'ellipse') {
  const cx = item.x + item.width / 2, cy = item.y + item.height / 2;
  const rx = Math.max(1, item.width / 2), ry = Math.max(1, item.height / 2);
  const t = tolerance + item.strokeWidth / 2;
  const nx = (x - cx) / (rx + t), ny = (y - cy) / (ry + t);
  if (nx * nx + ny * ny > 1) return false;
  const irx = Math.max(0.5, rx - t), iry = Math.max(0.5, ry - t);
  if (rx <= t || ry <= t) return true;
  const ix = (x - cx) / irx, iy = (y - cy) / iry;
  return ix * ix + iy * iy >= 1;
 }
 if (item.kind !== 'text') return false;
 const box = estimateSketchTextBox(item);
 const pad = Math.max(6, tolerance);
 return x >= item.x - pad && x <= item.x + box.width + pad && y >= item.y - pad && y <= item.y + box.height + pad;
}

export function sketchTexts(sketch?: MarkerSketch): string[] {
 if (!sketch?.items.length) return [];
 return sketch.items.flatMap(item => item.kind === 'text' ? [item.text] : []);
}

export function sketchPointCount(sketch?: MarkerSketch): number {
 if (!sketch?.items.length) return 0;
 let total = 0;
 for (const item of sketch.items) if (item.kind === 'pen') total += item.points.length;
 return total;
}

export function arrowHeadGeometry(from: MarkerSketchPoint, to: MarkerSketchPoint, strokeWidth: number) {
 const dx = to[0] - from[0], dy = to[1] - from[1];
 const len = Math.hypot(dx, dy);
 const headLen = Math.min(Math.max(strokeWidth * 3.6, 14), Math.max(10, len * 0.45));
 const angle = Math.atan2(dy, dx);
 const spread = Math.PI / 6.5;
 const left: MarkerSketchPoint = [to[0] - headLen * Math.cos(angle - spread), to[1] - headLen * Math.sin(angle - spread)];
 const right: MarkerSketchPoint = [to[0] - headLen * Math.cos(angle + spread), to[1] - headLen * Math.sin(angle + spread)];
 const shaftEnd: MarkerSketchPoint = len > headLen * 0.75
  ? [to[0] - Math.cos(angle) * headLen * 0.65, to[1] - Math.sin(angle) * headLen * 0.65]
  : from;
 return { left, right, shaftEnd, len };
}

/** Draw marker anchor or vector sketch onto a 2D canvas context.
 * Text uses a soft drop shadow only (no stroke outline) for readability on any frame. */
export function drawMarkerOverlay(
 context: CanvasRenderingContext2D,
 { anchor, sketch, width, canvasWidth, color }: {
  anchor?: MarkerAnchor;
  sketch?: MarkerSketch;
  width: number;
  canvasWidth: number;
  color?: string;
 },
): void {
 const ratio = width > 0 ? canvasWidth / width : 1;
 if (sketch?.items.length) {
  for (const item of sketch.items) {
   context.save();
   context.lineCap = 'round';
   context.lineJoin = 'round';
   if (item.kind === 'pen') {
    const lw = Math.max(1.25, item.strokeWidth * ratio);
    context.strokeStyle = item.color;
    context.fillStyle = item.color;
    context.lineWidth = lw;
    context.shadowColor = 'rgba(0, 0, 0, 0.45)';
    context.shadowBlur = Math.max(2, lw * 0.6);
    context.shadowOffsetY = Math.max(0.5, lw * 0.15);
    if (item.points.length === 1) {
     context.beginPath();
     context.arc(item.points[0][0] * ratio, item.points[0][1] * ratio, lw / 2, 0, Math.PI * 2);
     context.fill();
    } else {
     context.beginPath();
     context.moveTo(item.points[0][0] * ratio, item.points[0][1] * ratio);
     for (let i = 1; i < item.points.length - 1; i++) {
      const xc = ((item.points[i][0] + item.points[i + 1][0]) / 2) * ratio;
      const yc = ((item.points[i][1] + item.points[i + 1][1]) / 2) * ratio;
      context.quadraticCurveTo(item.points[i][0] * ratio, item.points[i][1] * ratio, xc, yc);
     }
     const last = item.points[item.points.length - 1];
     context.lineTo(last[0] * ratio, last[1] * ratio);
     context.stroke();
    }
   } else if (item.kind === 'line') {
    const lw = Math.max(1.25, item.strokeWidth * ratio);
    const fx = item.from[0] * ratio, fy = item.from[1] * ratio;
    const tx = item.to[0] * ratio, ty = item.to[1] * ratio;
    context.strokeStyle = item.color;
    context.lineWidth = lw;
    context.shadowColor = 'rgba(0, 0, 0, 0.45)';
    context.shadowBlur = Math.max(2, lw * 0.6);
    context.shadowOffsetY = Math.max(0.5, lw * 0.15);
    context.beginPath();
    context.moveTo(fx, fy);
    context.lineTo(tx, ty);
    context.stroke();
   } else if (item.kind === 'arrow') {
    const lw = Math.max(1.25, item.strokeWidth * ratio);
    const from: MarkerSketchPoint = [item.from[0] * ratio, item.from[1] * ratio];
    const to: MarkerSketchPoint = [item.to[0] * ratio, item.to[1] * ratio];
    const head = arrowHeadGeometry(from, to, lw);
    context.strokeStyle = item.color;
    context.fillStyle = item.color;
    context.lineWidth = lw;
    context.shadowColor = 'rgba(0, 0, 0, 0.45)';
    context.shadowBlur = Math.max(2, lw * 0.6);
    context.shadowOffsetY = Math.max(0.5, lw * 0.15);
    if (head.len > 1) {
     context.beginPath();
     context.moveTo(from[0], from[1]);
     context.lineTo(head.shaftEnd[0], head.shaftEnd[1]);
     context.stroke();
     context.beginPath();
     context.moveTo(to[0], to[1]);
     context.lineTo(head.left[0], head.left[1]);
     context.lineTo(head.right[0], head.right[1]);
     context.closePath();
     context.fill();
    }
   } else if (item.kind === 'rect') {
    const lw = Math.max(1.25, item.strokeWidth * ratio);
    context.strokeStyle = item.color;
    context.lineWidth = lw;
    context.shadowColor = 'rgba(0, 0, 0, 0.45)';
    context.shadowBlur = Math.max(2, lw * 0.6);
    context.shadowOffsetY = Math.max(0.5, lw * 0.15);
    const rx = item.x * ratio, ry = item.y * ratio, rw = item.width * ratio, rh = item.height * ratio;
    const radius = Math.min(8 * ratio, rw / 4, rh / 4);
    context.beginPath();
    if (typeof context.roundRect === 'function') context.roundRect(rx, ry, rw, rh, radius);
    else context.rect(rx, ry, rw, rh);
    context.stroke();
   } else if (item.kind === 'ellipse') {
    const lw = Math.max(1.25, item.strokeWidth * ratio);
    context.strokeStyle = item.color;
    context.lineWidth = lw;
    context.shadowColor = 'rgba(0, 0, 0, 0.45)';
    context.shadowBlur = Math.max(2, lw * 0.6);
    context.shadowOffsetY = Math.max(0.5, lw * 0.15);
    context.beginPath();
    context.ellipse(
     (item.x + item.width / 2) * ratio,
     (item.y + item.height / 2) * ratio,
     Math.max(0.5, (item.width / 2) * ratio),
     Math.max(0.5, (item.height / 2) * ratio),
     0,
     0,
     Math.PI * 2,
    );
    context.stroke();
   } else if (item.kind === 'text') {
    const fontSize = Math.max(10, item.fontSize * ratio);
    const lineHeight = fontSize * 1.3;
    context.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif`;
    context.textBaseline = 'top';
    context.fillStyle = item.color;
    // Shadow only, no stroke outline
    context.shadowColor = 'rgba(0, 0, 0, 0.78)';
    context.shadowBlur = Math.max(4, fontSize * 0.28);
    context.shadowOffsetX = 0;
    context.shadowOffsetY = Math.max(1, fontSize * 0.06);
    const lines = item.text.split(/\r?\n/);
    const tx = item.x * ratio, ty = item.y * ratio;
    for (let i = 0; i < lines.length; i++) {
     context.fillText(lines[i], tx, ty + i * lineHeight);
    }
   }
   context.restore();
  }
  return;
 }
 if (!anchor) return;
 const x = anchor.x * ratio, y = anchor.y * ratio;
 if (anchor.width !== undefined) {
  const tone = color ?? '#169cff', w = anchor.width * ratio, h = anchor.height * ratio, line = Math.min(3, w, h), inset = line / 2;
  context.save();
  context.strokeStyle = tone; context.lineWidth = line; context.lineJoin = 'round'; context.beginPath();
  const radius = Math.max(0, Math.min(9, w / 2, h / 2) - inset);
  if (typeof context.roundRect === 'function') context.roundRect(x + inset, y + inset, w - line, h - line, radius);
  else context.rect(x + inset, y + inset, w - line, h - line);
  context.shadowColor = tone; context.shadowBlur = 8; context.globalAlpha = 0.45; context.stroke();
  context.shadowBlur = 2; context.globalAlpha = 0.8; context.stroke();
  context.shadowBlur = 0; context.lineWidth = Math.min(1.25, line); context.strokeStyle = '#ffffff'; context.globalAlpha = 0.78; context.stroke();
  context.restore();
 } else {
  for (const [tone, line] of [['#ffffff', 5], [color ?? '#e5484d', 2.5]] as const) {
   context.strokeStyle = tone; context.lineWidth = line; context.beginPath(); context.arc(x, y, 14, 0, Math.PI * 2); context.stroke();
  }
 }
}
