import {useEffect, useId, useLayoutEffect, useMemo, useRef, type ComponentProps} from 'react';

const W = 1600, H = 900;
const SVG_NS = 'http://www.w3.org/2000/svg';
const SAMPLE_SEGMENTS = 24;
const AMBIENT_INTERVAL_MIN_MS = 3000;
const AMBIENT_INTERVAL_MAX_MS = 4500;
const AMBIENT_DURATION_MIN_MS = 5800;
const AMBIENT_DURATION_MAX_MS = 7000;
const AMBIENT_PEAK = .66;
const AMBIENT_RADIUS = 310;
const AMBIENT_JITTER_X = 180;
const AMBIENT_JITTER_Y = 110;
const AMBIENT_MAX = 2;
const CLICK_DURATION_MS = 3800;
const CLICK_PEAK = .88;
const CLICK_RADIUS = 295;
const CLICK_COOLDOWN_MS = 50;
const CLICK_MAX = 20;
const LOCAL_CANDIDATE_DELTA_SQ = 220 * 220;
const SINE_EASING = 'cubic-bezier(0.37, 0, 0.63, 1)';
const HOLD_EASING = 'cubic-bezier(0.42, 0, 0.58, 1)';
const EMBER_LAYERS = ['halo', 'core'] as const;
const EMBER_STOPS = [
 {offset: '0%', stop: 'core', opacity: '1'},
 {offset: '30%', stop: 'edge', opacity: '0.88'},
 {offset: '64%', stop: 'edge', opacity: '0.34'},
 {offset: '100%', stop: 'edge', opacity: '0'},
] as const;
const AMBIENT_KEYFRAMES: Keyframe[] = [
 {opacity: 0, offset: 0, easing: SINE_EASING},
 {opacity: AMBIENT_PEAK, offset: .4, easing: SINE_EASING},
 {opacity: 0, offset: 1},
];
const CLICK_KEYFRAMES: Keyframe[] = [
 {opacity: 0, offset: 0, easing: SINE_EASING},
 {opacity: CLICK_PEAK, offset: .22, easing: HOLD_EASING},
 {opacity: CLICK_PEAK * .88, offset: .34, easing: SINE_EASING},
 {opacity: CLICK_PEAK * .32, offset: .72, easing: SINE_EASING},
 {opacity: 0, offset: 1},
];

type Point = {x: number; y: number};
type Bounds = {minX: number; maxX: number; minY: number; maxY: number};
type ThreadPath = {index: number; d: string; opacity: number; samples: Point[]};
type EmberKind = 'ambient' | 'click';
type ActiveEmber = {kind: EmberKind; animation: Animation; stop: () => void};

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

function evalCubic(p0: number, p1: number, p2: number, p3: number, t: number) {
 const u = 1 - t;
 return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function threadPaths(focusX: number, focusY: number, count: number, seed: number): ThreadPath[] {
 const r = random(seed), cx = focusX * W, cy = focusY * H;
 const y = () => cy + (r() - .5) * H * 1.3;
 return Array.from({length: count}, (_, index) => {
  const ax = -20, ay = y(), bx = W + 20, by = y();
  const pull = .7 + r() * .3, j = () => (r() - .5) * 90;
  const c1x = ax + (cx - ax) * pull + j(), c1y = ay + (cy - ay) * pull + j();
  const c2x = bx + (cx - bx) * pull + j(), c2y = by + (cy - by) * pull + j();
  const opacity = .25 + r() * .75;
  r();
  const samples = Array.from({length: SAMPLE_SEGMENTS + 1}, (_, k) => {
   const t = k / SAMPLE_SEGMENTS;
   return {
    x: evalCubic(ax, c1x, c2x, bx, t),
    y: evalCubic(ay, c1y, c2y, by, t),
   };
  });
  return {
   index,
   d: `M${ax.toFixed(0)} ${ay.toFixed(0)}C${c1x.toFixed(0)} ${c1y.toFixed(0)} ${c2x.toFixed(0)} ${c2y.toFixed(0)} ${bx.toFixed(0)} ${by.toFixed(0)}`,
   opacity,
   samples,
  };
 });
}

function clipSegmentToBounds(a: Point, b: Point, bounds: Bounds): [number, number] | null {
 const dx = b.x - a.x;
 const dy = b.y - a.y;
 let t0 = 0;
 let t1 = 1;
 const edges: readonly [number, number][] = [
  [-dx, a.x - bounds.minX],
  [dx, bounds.maxX - a.x],
  [-dy, a.y - bounds.minY],
  [dy, bounds.maxY - a.y],
 ];
 for (const [p, q] of edges) {
  if (p === 0) {
   if (q < 0) return null;
  } else {
   const r = q / p;
   if (p < 0) {
    if (r > t1) return null;
    if (r > t0) t0 = r;
   } else {
    if (r < t0) return null;
    if (r < t1) t1 = r;
   }
  }
 }
 return [t0, t1];
}

function closestPointOnThread(thread: ThreadPath, x: number, y: number, bounds?: Bounds) {
 let bestX = thread.samples[0]!.x;
 let bestY = thread.samples[0]!.y;
 let bestD2 = Infinity;
 for (let i = 0; i < thread.samples.length - 1; i += 1) {
  const a = thread.samples[i]!;
  const b = thread.samples[i + 1]!;
  let minU = 0;
  let maxU = 1;
  if (bounds) {
   const clipped = clipSegmentToBounds(a, b, bounds);
   if (!clipped) continue;
   minU = clipped[0];
   maxU = clipped[1];
  }
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  const u = len2 > 0
   ? Math.max(minU, Math.min(maxU, ((x - a.x) * abx + (y - a.y) * aby) / len2))
   : minU;
  const px = a.x + abx * u;
  const py = a.y + aby * u;
  const dx = px - x;
  const dy = py - y;
  const d2 = dx * dx + dy * dy;
  if (d2 < bestD2) {
   bestD2 = d2;
   bestX = px;
   bestY = py;
  }
 }
 return {x: bestX, y: bestY, d2: bestD2};
}

function clientToSvg(svg: SVGSVGElement, clientX: number, clientY: number): {x: number; y: number; bounds: Bounds} | null {
 const rect = svg.getBoundingClientRect();
 if (
  rect.width <= 0 ||
  rect.height <= 0 ||
  clientX < rect.left ||
  clientX > rect.left + rect.width ||
  clientY < rect.top ||
  clientY > rect.top + rect.height
 ) return null;
 const scale = Math.max(rect.width / W, rect.height / H);
 const offsetX = (rect.width - W * scale) / 2;
 const offsetY = (rect.height - H * scale) / 2;
 return {
  x: (clientX - rect.left - offsetX) / scale,
  y: (clientY - rect.top - offsetY) / scale,
  bounds: {
   minX: -offsetX / scale,
   maxX: (rect.width - offsetX) / scale,
   minY: -offsetY / scale,
   maxY: (rect.height - offsetY) / scale,
  },
 };
}

function sanitizeId(raw: string) {
 return raw.replace(/[^a-zA-Z0-9_-]/g, ch => `_${ch.charCodeAt(0).toString(16)}_`);
}

export type ThreadsProps = Omit<ComponentProps<'div'>, 'children'> & {
 focusX?: number;
 focusY?: number;
 count?: number;
 seed?: number;
 interactive?: boolean;
};

export function Threads({focusX = .5, focusY = .5, count = 36, seed = 3, interactive = true, ...props}: ThreadsProps) {
 const gradientPrefix = `mh-ember-${sanitizeId(useId())}-`;
 const paths = useMemo(() => threadPaths(focusX, focusY, count, seed), [focusX, focusY, count, seed]);
 const svgRef = useRef<SVGSVGElement>(null);
 const defsRef = useRef<SVGDefsElement>(null);
 const embersRef = useRef<SVGGElement>(null);
 const interactiveRef = useRef(interactive);
 const syncPointerRef = useRef<(() => void) | null>(null);

 useEffect(() => {
  const svg = svgRef.current;
  const defs = defsRef.current;
  const host = embersRef.current;
  if (!svg || !defs || !host || paths.length === 0 || typeof host.animate !== 'function') return;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const activeEmbers = new Set<ActiveEmber>();
  const clickThreadCounts = new Map<number, number>();
  let activeAmbient = 0;
  let activeClick = 0;
  let lastClickAt = -Infinity;
  let lastAmbientIndex = -1;
  let gradientSeq = 0;
  let ambientTimer: number | undefined;
  let pointerListening = false;
  let reduced = Boolean(reducedMotion?.matches);
  let inView = true;

  const clearAmbientTimer = () => {
   if (ambientTimer === undefined) return;
   window.clearTimeout(ambientTimer);
   ambientTimer = undefined;
  };

  const stopAll = () => {
   clearAmbientTimer();
   for (const ember of [...activeEmbers]) ember.stop();
  };

  const spawnEmber = (thread: ThreadPath, cx: number, cy: number, radius: number, duration: number, kind: EmberKind) => {
   const gid = `${gradientPrefix}${++gradientSeq}`;
   const grad = document.createElementNS(SVG_NS, 'radialGradient');
   grad.setAttribute('id', gid);
   grad.setAttribute('gradientUnits', 'userSpaceOnUse');
   grad.setAttribute('cx', cx.toFixed(1));
   grad.setAttribute('cy', cy.toFixed(1));
   grad.setAttribute('r', radius.toFixed(1));
   for (const item of EMBER_STOPS) {
    const stop = document.createElementNS(SVG_NS, 'stop');
    stop.setAttribute('offset', item.offset);
    stop.setAttribute('data-stop', item.stop);
    stop.setAttribute('stop-opacity', item.opacity);
    grad.append(stop);
   }
   defs.append(grad);

   const group = document.createElementNS(SVG_NS, 'g');
   group.setAttribute('data-kind', kind);
   group.setAttribute('data-thread', String(thread.index));
   for (const layer of EMBER_LAYERS) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', thread.d);
    path.setAttribute('stroke', `url(#${gid})`);
    path.setAttribute('data-layer', layer);
    group.append(path);
   }
   host.append(group);

   const animation = group.animate(kind === 'ambient' ? AMBIENT_KEYFRAMES : CLICK_KEYFRAMES, {duration, fill: 'forwards'});
   if (kind === 'ambient') {
    activeAmbient += 1;
   } else {
    activeClick += 1;
    clickThreadCounts.set(thread.index, (clickThreadCounts.get(thread.index) ?? 0) + 1);
   }

   let done = false;
   const ember: ActiveEmber = {
    kind,
    animation,
    stop() {
     if (done) return;
     done = true;
     activeEmbers.delete(ember);
     if (kind === 'ambient') {
      activeAmbient = Math.max(0, activeAmbient - 1);
     } else {
      activeClick = Math.max(0, activeClick - 1);
      const nextCount = (clickThreadCounts.get(thread.index) ?? 1) - 1;
      if (nextCount <= 0) clickThreadCounts.delete(thread.index);
      else clickThreadCounts.set(thread.index, nextCount);
     }
     animation.onfinish = null;
     animation.oncancel = null;
     animation.cancel();
     group.remove();
     grad.remove();
    },
   };
   activeEmbers.add(ember);
   animation.onfinish = () => ember.stop();
   animation.oncancel = () => ember.stop();
  };

  const triggerAmbient = () => {
   if (reduced || document.hidden || !inView || activeAmbient >= AMBIENT_MAX) return;
   const thread = paths.length === 1
    ? paths[0]!
    : (() => {
     const offset = lastAmbientIndex >= 0
      ? Math.floor(Math.random() * (paths.length - 1))
      : Math.floor(Math.random() * paths.length);
     const index = lastAmbientIndex >= 0 && offset >= lastAmbientIndex ? offset + 1 : offset;
     return paths[index]!;
    })();
   lastAmbientIndex = thread.index;
   const targetX = focusX * W + (Math.random() - .5) * AMBIENT_JITTER_X * 2;
   const targetY = focusY * H + (Math.random() - .5) * AMBIENT_JITTER_Y * 2;
   const point = closestPointOnThread(thread, targetX, targetY);
   const duration = AMBIENT_DURATION_MIN_MS + Math.random() * (AMBIENT_DURATION_MAX_MS - AMBIENT_DURATION_MIN_MS);
   const radius = AMBIENT_RADIUS * (.9 + Math.random() * .2);
   spawnEmber(thread, point.x, point.y, radius, duration, 'ambient');
  };

  const scheduleAmbient = () => {
   if (ambientTimer !== undefined || reduced || document.hidden || !inView) return;
   const delay = AMBIENT_INTERVAL_MIN_MS + Math.random() * (AMBIENT_INTERVAL_MAX_MS - AMBIENT_INTERVAL_MIN_MS);
   ambientTimer = window.setTimeout(() => {
    ambientTimer = undefined;
    if (reduced || document.hidden || !inView) return;
    triggerAmbient();
    scheduleAmbient();
   }, delay);
  };

  const syncAmbient = () => {
   if (reduced || document.hidden) {
    stopAll();
    return;
   }
   if (!inView) {
    clearAmbientTimer();
    for (const ember of activeEmbers) {
     if (ember.kind === 'ambient') ember.animation.pause?.();
    }
    return;
   }
   for (const ember of activeEmbers) {
    if (ember.kind === 'ambient') ember.animation.play?.();
   }
   if (activeAmbient === 0) triggerAmbient();
   scheduleAmbient();
  };

  const onPointerDown = (event: PointerEvent) => {
   if (reduced || document.hidden || !interactiveRef.current) return;
   if (event.isPrimary === false || event.button > 0 || activeClick >= CLICK_MAX) return;
   const now = performance.now();
   if (now - lastClickAt < CLICK_COOLDOWN_MS) return;
   const hit = clientToSvg(svg, event.clientX, event.clientY);
   if (!hit) return;
   const visible = paths
    .map(thread => ({thread, ...closestPointOnThread(thread, hit.x, hit.y, hit.bounds)}))
    .filter(item => Number.isFinite(item.d2));
   const ranked = (visible.length > 0
    ? visible
    : paths.map(thread => ({thread, ...closestPointOnThread(thread, hit.x, hit.y)}))
   ).sort((a, b) => a.d2 - b.d2);
   const best = ranked[0];
   if (!best) return;
   const chosen = ranked.find(
    item => item.d2 <= best.d2 + LOCAL_CANDIDATE_DELTA_SQ && !clickThreadCounts.has(item.thread.index),
   ) ?? best;
   lastClickAt = now;
   spawnEmber(chosen.thread, chosen.x, chosen.y, CLICK_RADIUS, CLICK_DURATION_MS, 'click');
  };

  const syncPointer = () => {
   const shouldListen = !reduced && interactiveRef.current;
   if (shouldListen && !pointerListening) {
    pointerListening = true;
    window.addEventListener('pointerdown', onPointerDown, {passive: true, capture: true});
   } else if (!shouldListen && pointerListening) {
    pointerListening = false;
    window.removeEventListener('pointerdown', onPointerDown, true);
   }
  };
  syncPointerRef.current = syncPointer;

  const onVisibilityChange = () => {
   syncAmbient();
  };

  const onMotionChange = (event?: MediaQueryListEvent) => {
   reduced = typeof event?.matches === 'boolean' ? event.matches : Boolean(reducedMotion?.matches);
   syncPointer();
   syncAmbient();
  };

  const observer = typeof IntersectionObserver === 'function'
   ? new IntersectionObserver(entries => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const nextInView = entry.isIntersecting;
    if (nextInView === inView) return;
    inView = nextInView;
    syncAmbient();
   })
   : undefined;

  document.addEventListener('visibilitychange', onVisibilityChange);
  reducedMotion?.addEventListener?.('change', onMotionChange);
  observer?.observe(svg);
  syncPointer();
  syncAmbient();

  return () => {
   syncPointerRef.current = null;
   observer?.disconnect();
   document.removeEventListener('visibilitychange', onVisibilityChange);
   reducedMotion?.removeEventListener?.('change', onMotionChange);
   if (pointerListening) {
    pointerListening = false;
    window.removeEventListener('pointerdown', onPointerDown, true);
   }
   stopAll();
  };
 }, [paths, focusX, focusY, gradientPrefix]);

 useLayoutEffect(() => {
  interactiveRef.current = interactive;
  syncPointerRef.current?.();
 }, [interactive]);

 return <div aria-hidden="true" {...props} data-slot="threads">
  <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice">
   <defs ref={defsRef}/>
   <g data-slot="threads-base">
    {paths.map((p, i) => <path key={i} d={p.d} opacity={p.opacity}/>)}
   </g>
   <g data-slot="threads-embers" ref={embersRef}/>
  </svg>
 </div>;
}

export type PageBackgroundPattern = 'threads' | 'grid';

export function PageBackground({pattern, ...props}: Omit<ComponentProps<'div'>, 'children'> & {pattern: PageBackgroundPattern}) {
 return <div aria-hidden="true" {...props} data-slot="page-background" data-pattern={pattern}>
  {pattern === 'threads' && <Threads/>}
 </div>;
}
