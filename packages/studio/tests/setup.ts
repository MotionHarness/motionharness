import { setLocale } from '@motionharness/core/i18n';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

if (typeof window !== 'undefined') {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof globalThis.ResizeObserver;
  }
  if (!globalThis.IntersectionObserver) {
    globalThis.IntersectionObserver = class IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds: readonly number[] = [];
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    } as unknown as typeof globalThis.IntersectionObserver;
  }
  if (!globalThis.PointerEvent) {
    class PointerEventPolyfill extends MouseEvent {
      readonly pointerId: number;
      readonly pointerType: string;
      readonly isPrimary: boolean;
      readonly width: number;
      readonly height: number;
      readonly pressure: number;
      readonly tiltX: number;
      readonly tiltY: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? 'mouse';
        this.isPrimary = init.isPrimary ?? true;
        this.width = init.width ?? 1;
        this.height = init.height ?? 1;
        this.pressure = init.pressure ?? 0;
        this.tiltX = init.tiltX ?? 0;
        this.tiltY = init.tiltY ?? 0;
      }
    }
    globalThis.PointerEvent = PointerEventPolyfill as unknown as typeof globalThis.PointerEvent;
  }
  for (const proto of [HTMLElement.prototype, SVGElement.prototype]) {
    if (!('setPointerCapture' in proto)) {
      Object.defineProperties(proto, {
        setPointerCapture: { value() {}, configurable: true, writable: true },
        releasePointerCapture: { value() {}, configurable: true, writable: true },
        hasPointerCapture: { value() { return false; }, configurable: true, writable: true },
      });
    }
  }
  if (!Element.prototype.scrollIntoView) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value() {},
      configurable: true,
      writable: true,
    });
  }
  if (typeof document !== 'undefined' && !('fonts' in document)) {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve(), load: async () => [], check: () => true, add() {}, delete() {} },
    });
  }
}

afterEach(() => {
  if (typeof document !== 'undefined') cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setLocale('zh-CN');
  if (typeof localStorage !== 'undefined') {
    try { localStorage.clear(); } catch {}
  }
  if (typeof sessionStorage !== 'undefined') {
    try { sessionStorage.clear(); } catch {}
  }
});
