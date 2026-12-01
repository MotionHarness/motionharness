import {useEffect, useMemo, useRef, type ComponentProps} from 'react';

const W = 1600, H = 900;

// Seeded, so the same picture comes back on every render.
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
 // Every thread runs from the left edge to the right one, spread over the height.
 const y = () => cy + (r() - .5) * H * 1.3;
 return Array.from({length: count}, (_, i) => {
  const ax = -20, ay = y(), bx = W + 20, by = y();
  // Both handles lean towards the focus: the threads gather there, cross, and fan out again.
  const pull = .7 + r() * .3, j = () => (r() - .5) * 90;
  const c1x = ax + (cx - ax) * pull + j(), c1y = ay + (cy - ay) * pull + j();
  const c2x = bx + (cx - bx) * pull + j(), c2y = by + (cy - by) * pull + j();
  return {
   d: `M${ax.toFixed(0)} ${ay.toFixed(0)}C${c1x.toFixed(0)} ${c1y.toFixed(0)} ${c2x.toFixed(0)} ${c2y.toFixed(0)} ${bx.toFixed(0)} ${by.toFixed(0)}`,
   accent: i < accents, opacity: .25 + r() * .75, delay: r(),
  };
 });
}

export type ThreadsProps = Omit<ComponentProps<'div'>, 'children'> & {
 /** Where the threads gather, as a fraction of the box width. */
 focusX?: number;
 /** Where the threads gather, as a fraction of the box height. */
 focusY?: number;
 count?: number;
 /** How many of the threads are drawn in the accent colour, each with a running pulse. */
 accents?: number;
 seed?: number;
};

/**
 * Thin threads that gather on a focus and fan out again, as at the end of the website's opening.
 * Fills its positioned box like `object-fit: cover`; lines take `currentColor`, the accents `--mh-ui-threads-accent`.
 */
export function Threads({focusX = .5, focusY = .5, count = 36, accents = 4, seed = 3, ...props}: ThreadsProps) {
 const paths = useMemo(() => threadPaths(focusX, focusY, count, accents, seed), [focusX, focusY, count, accents, seed]);
 const pulses = useRef<HTMLDivElement>(null);
 // The pulse path is sampled once and played as a transform animation, which the compositor runs on its own
 // (an animated dash would repaint the whole layer every frame); it pauses off screen.
 useEffect(() => {
  const host = pulses.current;
  if (!host || typeof host.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
  const probe = document.createElementNS('http://www.w3.org/2000/svg', 'path');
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
 }, [paths]);
 return <div aria-hidden="true" {...props} data-slot="threads">
  <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice">
   {paths.map((p, i) => <path key={i} d={p.d} data-accent={p.accent || undefined} opacity={p.opacity}/>)}
  </svg>
  <div data-slot="threads-pulses" ref={pulses}/>
 </div>;
}

export type PageBackgroundPattern = 'threads' | 'grid';

/**
 * The backdrop of a whole page, fixed to the viewport under the page content.
 * `threads` marks template and entry pages, `grid` the review workbench.
 *
 * It sits at `z-index: -1`, so the page root must paint the page colour and form a stacking context
 * (`isolation: isolate`); nothing between the root and this layer may paint a background.
 */
export function PageBackground({pattern, ...props}: Omit<ComponentProps<'div'>, 'children'> & {pattern: PageBackgroundPattern}) {
 return <div aria-hidden="true" {...props} data-slot="page-background" data-pattern={pattern}>
  {pattern === 'threads' && <Threads/>}
 </div>;
}
