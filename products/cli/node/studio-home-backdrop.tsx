import { useEffect, useRef } from 'react';

const ORANGE = '237, 90, 26';
const WARM = '255, 158, 96';
const WHITE = '236, 238, 242';

interface Thread {
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  alpha: number;
  width: number;
  speed: number;
  phase: number;
  warm: boolean;
  tail: number;
}

function makeRng(seed: number) {
  let s = seed;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0xffffffff;
  };
}

function buildThreads(count: number): Thread[] {
  const rand = makeRng(0x2b1e);
  const threads: Thread[] = [];
  for (let i = 0; i < count; i++) {
    // Silk perspective threads sweeping across left/right edges toward/past center,
    // echoing the website's landing-screen light-thread aesthetic.
    const fromLeft = i % 2 === 0;
    const band = (i / count) * 1.16 - 0.08;
    const x0 = fromLeft ? -0.06 : 1.06;
    const x1 = fromLeft ? 1.06 : -0.06;
    const y0 = band + (rand() - 0.5) * 0.24;
    const y1 = 1 - band * 0.72 + (rand() - 0.5) * 0.34;
    const cx = 0.5 + (rand() - 0.5) * 0.36;
    const cy = 0.42 + (rand() - 0.5) * 0.44;
    threads.push({
      x0,
      y0,
      cx,
      cy,
      x1,
      y1,
      alpha: 0.032 + rand() * 0.06,
      width: 0.65 + rand() * 0.55,
      speed: 0.08 + rand() * 0.14,
      phase: rand(),
      warm: rand() < 0.42,
      tail: 0.09 + rand() * 0.11,
    });
  }
  return threads;
}

function quadPoint(t: Thread, u: number, w: number, h: number, px: number, py: number) {
  const m = 1 - u;
  const cx = t.cx * w + px;
  const cy = t.cy * h + py;
  return {
    x: m * m * t.x0 * w + 2 * m * u * cx + u * u * t.x1 * w,
    y: m * m * t.y0 * h + 2 * m * u * cy + u * u * t.y1 * h,
  };
}

/** Ambient silk light-threads backdrop inspired by the MotionHarness landing screen. */
export function HomeSilkBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const threads = buildThreads(28);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let raf = 0;
    let pointerX = 0;
    let pointerY = 0;
    let targetX = 0;
    let targetY = 0;
    const start = performance.now();

    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };

    const onMove = (event: PointerEvent) => {
      targetX = ((event.clientX / Math.max(1, width)) - 0.5) * 28;
      targetY = ((event.clientY / Math.max(1, height)) - 0.5) * 20;
    };

    const draw = (now: number) => {
      const elapsed = (now - start) / 1000;
      pointerX += (targetX - pointerX) * 0.04;
      pointerY += (targetY - pointerY) * 0.04;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Subtle warm center-top glow matching the website landing atmosphere
      const glow = ctx.createRadialGradient(width * 0.5, height * 0.24, 0, width * 0.5, height * 0.24, Math.max(width, height) * 0.55);
      glow.addColorStop(0, `rgba(${ORANGE}, 0.055)`);
      glow.addColorStop(0.5, `rgba(${WARM}, 0.015)`);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // Base silk threads
      for (const t of threads) {
        const cx = t.cx * width + pointerX;
        const cy = t.cy * height + pointerY;
        ctx.beginPath();
        ctx.moveTo(t.x0 * width, t.y0 * height);
        ctx.quadraticCurveTo(cx, cy, t.x1 * width, t.y1 * height);
        ctx.strokeStyle = `rgba(${WHITE}, ${t.alpha})`;
        ctx.lineWidth = t.width;
        ctx.stroke();

        if (reduced) continue;

        // Travelling light pulse along the silk thread
        const head = (t.phase + elapsed * t.speed) % 1.35;
        if (head > 1 + t.tail) continue;
        const from = Math.max(0, head - t.tail);
        const to = Math.min(1, head);
        if (to <= from) continue;

        const p0 = quadPoint(t, from, width, height, pointerX, pointerY);
        const p1 = quadPoint(t, to, width, height, pointerX, pointerY);
        const grad = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
        const color = t.warm ? ORANGE : WHITE;
        const peak = t.warm ? 0.55 : 0.32;
        grad.addColorStop(0, `rgba(${color}, 0)`);
        grad.addColorStop(0.7, `rgba(${color}, ${peak * 0.45})`);
        grad.addColorStop(1, `rgba(${t.warm ? WARM : WHITE}, ${peak})`);

        ctx.beginPath();
        const steps = 10;
        for (let s = 0; s <= steps; s++) {
          const u = from + ((to - from) * s) / steps;
          const pt = quadPoint(t, u, width, height, pointerX, pointerY);
          if (s === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.strokeStyle = grad;
        ctx.lineWidth = t.width + 0.6;
        ctx.stroke();
      }

      if (!reduced && document.visibilityState === 'visible') {
        raf = requestAnimationFrame(draw);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !reduced) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(draw);
      }
    };

    resize();
    raf = requestAnimationFrame(draw);
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return <canvas ref={canvasRef} className="home-silk-backdrop" aria-hidden="true" />;
}
