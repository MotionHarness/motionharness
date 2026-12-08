import {useEffect, useMemo, useRef, type ComponentProps} from 'react';

const W = 1600, H = 900;
const SVG_NS = 'http://www.w3.org/2000/svg';
const PATH_LENGTH = 1000;
const REACTIVE_MAX_CONCURRENT = 6;
const REACTIVE_MIN_INTERVAL_MS = 90;
const REACTIVE_BASE_DURATION_MS = 780;
const REACTIVE_DURATION_JITTER_MS = 160;
const REACTIVE_EASING = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
const REACTIVE_TAIL_LENGTH = 300;
const REACTIVE_GAP = PATH_LENGTH + REACTIVE_TAIL_LENGTH + 100;
const REACTIVE_LAYERS = [
 {name: 'tail', length: REACTIVE_TAIL_LENGTH},
 {name: 'core', length: 160},
 {name: 'head', length: 45},
] as const;
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);

function random(seed: number) {
 let s = seed >>> 0;
 return () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
 };
}

function threadPaths(focusX: number, focusY: number, count: number, accents: number, seed: number) {
 const r = random(seed), cx = focusX * W, cy = focusY * H;
 const y = () => cy + (r() - .5) * H * 1.3;
 return Array.from({length: count}, (_, i) => {
  const ax = -20, ay = y(), bx = W + 20, by = y();
  const pull = .7 + r() * .3, j = () => (r() - .5) * 90;
  const c1x = ax + (cx - ax) * pull + j(), c1y = ay + (cy - ay) * pull + j();
  const c2x = bx + (cx - bx) * pull + j(), c2y = by + (cy - by) * pull + j();
  return {
   d: `M${ax.toFixed(0)} ${ay.toFixed(0)}C${c1x.toFixed(0)} ${c1y.toFixed(0)} ${c2x.toFixed(0)} ${c2y.toFixed(0)} ${bx.toFixed(0)} ${by.toFixed(0)}`,
   accent: i < accents, opacity: .25 + r() * .75, delay: r(),
  };
 });
}

function pickThreadIndex(count: number, active: ReadonlySet<number>, previous: number): number {
 const candidates: number[] = [];
 for (let i = 0; i < count; i += 1) {
  if (!active.has(i) && i !== previous) candidates.push(i);
 }
 if (candidates.length === 0) {
  for (let i = 0; i < count; i += 1) {
   if (!active.has(i)) candidates.push(i);
  }
 }
 if (candidates.length === 0) return -1;
 return candidates[Math.floor(Math.random() * candidates.length)]!;
}

export type ThreadsMode = 'ambient' | 'reactive';

export type ThreadsProps = Omit<ComponentProps<'div'>, 'children'> & {
 focusX?: number;
 focusY?: number;
 count?: number;
 accents?: number;
 seed?: number;
 mode?: ThreadsMode;
};

export function Threads({focusX = .5, focusY = .5, count = 36, accents = 4, seed = 3, mode = 'ambient', ...props}: ThreadsProps) {
 const reactive = mode === 'reactive';
 const paths = useMemo(() => threadPaths(focusX, focusY, count, reactive ? 0 : accents, seed), [focusX, focusY, count, reactive, accents, seed]);
 const pulses = useRef<HTMLDivElement>(null);
 const signals = useRef<SVGGElement>(null);

 useEffect(() => {
  if (reactive) return;
  const host = pulses.current;
  if (!host || typeof host.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
  const probe = document.createElementNS(SVG_NS, 'path');
  if (typeof probe.getTotalLength !== 'function') return;
  const runs = paths.filter(p => p.accent).map(p => {
   probe.setAttribute('d', p.d);
   const length = probe.getTotalLength(), N = 40;
   const points = Array.from({length: N + 1}, (_, i) => probe.getPointAtLength(length * i / N));
   let previous = 0;
   const frames = points.map((q, i) => {
    const a = points[Math.min(N, i + 1)]!, b = points[Math.max(0, i - 1)]!;
    let deg = Math.atan2(a.y - b.y, a.x - b.x) * 180 / Math.PI;
    if (i) { while (deg - previous > 180) deg -= 360; while (deg - previous < -180) deg += 360; }
    previous = deg;
    return {transform: `translate(${(q.x / 16).toFixed(3)}%,${(q.y / 9).toFixed(3)}%) rotate(${deg.toFixed(1)}deg)`, opacity: i < 2 || i > N - 2 ? 0 : 1};
   });
   const element = document.createElement('i');
   host.append(element);
   const run = element.animate(frames, {duration: 3600, iterations: Infinity, delay: -p.delay * 3600});
   return {element, run};
  });
  const seen = typeof IntersectionObserver === 'function'
   ? new IntersectionObserver(([entry]) => runs.forEach(r => entry?.isIntersecting ? r.run.play() : r.run.pause()))
   : undefined;
  seen?.observe(host);
  return () => { seen?.disconnect(); runs.forEach(r => { r.run.cancel(); r.element.remove(); }); };
 }, [paths, reactive]);

 useEffect(() => {
  if (!reactive || paths.length === 0) return;
  const host = signals.current;
  if (!host || typeof host.animate !== 'function') return;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const activePaths = new Set<number>();
  const activeStops = new Set<() => void>();
  let lastFiredAt = -Infinity;
  let lastIndex = -1;
  let listening = false;
  let reduced = Boolean(reducedMotion?.matches);

  const stopAll = () => {
   for (const stop of [...activeStops]) stop();
  };

  const fire = () => {
   if (reduced || document.hidden || activePaths.size >= REACTIVE_MAX_CONCURRENT) return;
   const now = performance.now();
   if (now - lastFiredAt < REACTIVE_MIN_INTERVAL_MS) return;
   const index = pickThreadIndex(paths.length, activePaths, lastIndex);
   if (index < 0) return;
   const thread = paths[index]!;
   lastFiredAt = now;
   lastIndex = index;
   activePaths.add(index);

   const direction = Math.random() < .5 ? 1 : -1;
   const duration = REACTIVE_BASE_DURATION_MS + Math.random() * REACTIVE_DURATION_JITTER_MS;
   const travel = PATH_LENGTH + REACTIVE_TAIL_LENGTH;
   const group = document.createElementNS(SVG_NS, 'g');
   group.dataset.direction = direction > 0 ? 'ltr' : 'rtl';
   group.dataset.thread = String(index);
   const layerElements = REACTIVE_LAYERS.map(layer => {
    const pathElement = document.createElementNS(SVG_NS, 'path');
    pathElement.setAttribute('d', thread.d);
    pathElement.setAttribute('pathLength', String(PATH_LENGTH));
    pathElement.setAttribute('stroke-dasharray', `${layer.length} ${REACTIVE_GAP}`);
    pathElement.dataset.layer = layer.name;
    group.append(pathElement);
    return {layer, pathElement};
   });

   host.append(group);

   const animations = layerElements.map(({layer, pathElement}) => {
    const from = direction > 0 ? layer.length : -PATH_LENGTH;
    const to = direction > 0 ? layer.length - travel : REACTIVE_TAIL_LENGTH;
    return pathElement.animate(
     [{strokeDashoffset: String(from)}, {strokeDashoffset: String(to)}],
     {duration, easing: REACTIVE_EASING, fill: 'forwards'},
    );
   });

   let cleaned = false;
   const stop = () => {
    if (cleaned) return;
    cleaned = true;
    activeStops.delete(stop);
    activePaths.delete(index);
    for (const animation of animations) animation.cancel();
    group.remove();
   };
   activeStops.add(stop);
   const lead = animations[0];
   if (lead) {
    lead.onfinish = stop;
    lead.oncancel = stop;
   }
  };

  const onKeyDown = (event: KeyboardEvent) => {
   if (event.repeat || MODIFIER_KEYS.has(event.key)) return;
   fire();
  };
  const onPointerDown = (event: PointerEvent) => {
   if (event.isPrimary === false || event.button > 0) return;
   fire();
  };
  const onVisibilityChange = () => {
   if (document.hidden) stopAll();
  };

  const attach = () => {
   if (listening) return;
   listening = true;
   window.addEventListener('keydown', onKeyDown, {passive: true, capture: true});
   window.addEventListener('pointerdown', onPointerDown, {passive: true, capture: true});
   document.addEventListener('visibilitychange', onVisibilityChange);
  };
  const detach = () => {
   if (!listening) return;
   listening = false;
   window.removeEventListener('keydown', onKeyDown, true);
   window.removeEventListener('pointerdown', onPointerDown, true);
   document.removeEventListener('visibilitychange', onVisibilityChange);
   stopAll();
  };
  const onMotionChange = (event?: MediaQueryListEvent) => {
   reduced = typeof event?.matches === 'boolean' ? event.matches : Boolean(reducedMotion?.matches);
   if (reduced) detach();
   else attach();
  };

  if (!reduced) attach();
  reducedMotion?.addEventListener?.('change', onMotionChange);
  return () => {
   reducedMotion?.removeEventListener?.('change', onMotionChange);
   detach();
  };
 }, [paths, reactive]);

 return <div aria-hidden="true" {...props} data-slot="threads" data-mode={reactive ? 'reactive' : undefined}>
  <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice">
   {reactive ? <>
    <g data-slot="threads-base">
     {paths.map((p, i) => <path key={i} d={p.d} opacity={p.opacity}/>)}
    </g>
    <g data-slot="threads-signals" ref={signals}/>
   </> : paths.map((p, i) => <path key={i} d={p.d} data-accent={p.accent || undefined} opacity={p.opacity}/>)}
  </svg>
  {!reactive && <div data-slot="threads-pulses" ref={pulses}/>}
 </div>;
}

export type PageBackgroundPattern = 'threads' | 'grid';

export function PageBackground({pattern, mode, ...props}: Omit<ComponentProps<'div'>, 'children'> & {pattern: PageBackgroundPattern; mode?: ThreadsMode}) {
 const reactive = pattern === 'threads' && mode === 'reactive';
 return <div aria-hidden="true" {...props} data-slot="page-background" data-pattern={pattern} data-mode={reactive ? 'reactive' : undefined}>
  {pattern === 'threads' && <Threads mode={mode}/>}
 </div>;
}
