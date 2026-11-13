import {useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent} from 'react';
import {inStudioScope, useStudioScope} from './scope.js';

type Context = {revision?: number; context?: string; disabled?: boolean};

/** Only owns pointer delivery. Each editor keeps its own coordinates and math. */
export function useTimelinePointerDrag(options: Context & {
  move(event: PointerEvent): void;
  end(event: PointerEvent): void;
  cancel(): void;
}) {
  const scope = useStudioScope(), latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const pointer = useRef<{id: number; target: Element; removeListeners(): void} | null>(null);
  const release = () => {
    const active = pointer.current;
    pointer.current = null;
    if (!active) return;
    active.removeListeners();
    if (active.target.hasPointerCapture?.(active.id)) active.target.releasePointerCapture(active.id);
  };
  const cancel = () => {
    if (!pointer.current) return;
    release(); latest.current.cancel();
  };
  useLayoutEffect(cancel, [options.revision, options.context, options.disabled]);
  useLayoutEffect(() => cancel, []);
  const capture = (target: Element) => {
    if (!pointer.current) return;
    pointer.current.target = target;
    target.setPointerCapture?.(pointer.current.id);
  };
  const start = (event: ReactPointerEvent, target = event.currentTarget.closest('[data-keyframe-interaction]') ?? scope?.root.current ?? event.currentTarget) => {
    if (pointer.current || latest.current.disabled || event.button !== 0) return false;
    const owner = target.ownerDocument.defaultView ?? window;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointer.current?.id) return;
      latest.current.move(event);
    };
    const end = (event: PointerEvent) => {
      if (event.pointerId !== pointer.current?.id) return;
      // Detach before submitting: duplicate up/cancel events cannot finish twice.
      release(); latest.current.end(event);
    };
    const cancelled = (event: PointerEvent) => {
      if (event.pointerId !== pointer.current?.id) return;
      cancel();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !inStudioScope(scope, event)) return;
      event.preventDefault(); event.stopPropagation(); cancel();
    };
    // Capture loss and removal of the dragged element do not mean cancellation.
    // Window listeners keep the final release coordinates in both cases.
    owner.addEventListener('pointermove', move, true);
    owner.addEventListener('pointerup', end, true);
    owner.addEventListener('pointercancel', cancelled, true);
    owner.addEventListener('blur', cancel);
    owner.addEventListener('keydown', key);
    pointer.current = {id: event.pointerId, target, removeListeners() {
      owner.removeEventListener('pointermove', move, true);
      owner.removeEventListener('pointerup', end, true);
      owner.removeEventListener('pointercancel', cancelled, true);
      owner.removeEventListener('blur', cancel);
      owner.removeEventListener('keydown', key);
    }};
    capture(target);
    return true;
  };
  return {start, capture, cancel};
}

/** A void callback waits for the next revision; commands can return the exact saved revision. */
export type TimelineCommitResult = number | void;
export function useTimelineDragCommit(options: Context & {
  revision: number;
  clear(): void;
  error(cause: unknown): void;
}) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const saving = useRef<{revision: number; context: string | undefined; done: boolean; applied?(): void} | null>(null);
  const [pending, setPending] = useState(false);
  const finish = () => {
    const saved = saving.current;
    if (!saved?.done || latest.current.revision < saved.revision) return;
    saving.current = null; setPending(false);
    saved.applied?.(); latest.current.clear();
  };
  useLayoutEffect(() => {
    const saved = saving.current;
    if (!saved) return;
    // A new editor context owns neither the old preview nor its completion.
    if (saved.context !== options.context || options.disabled) {
      saving.current = null; setPending(false); options.clear();
    } else {
      // New document data must not be combined with the previous draft, even if
      // the request Promise is still completing. Keep edits locked until then.
      if (saved.done) finish();
      else if (options.revision >= saved.revision) options.clear();
    }
  }, [options.revision, options.context, options.disabled]);
  useLayoutEffect(() => () => {
    if (!saving.current) return;
    saving.current = null; setPending(false); latest.current.clear();
  }, []);
  const run = async (write: () => Promise<TimelineCommitResult>, revision = latest.current.revision, applied?: () => void) => {
    if (saving.current || latest.current.disabled) return;
    const saved = {revision: revision + 1, context: latest.current.context, done: false, applied};
    saving.current = saved; setPending(true);
    try {
      const accepted = await write();
      if (saving.current !== saved) return;
      if (accepted !== undefined) saved.revision = accepted;
      saved.done = true; finish();
    } catch (cause) {
      if (saving.current !== saved) return;
      saving.current = null; setPending(false);
      latest.current.clear(); latest.current.error(cause);
    }
  };
  return {pending, isPending: () => saving.current !== null, run};
}
