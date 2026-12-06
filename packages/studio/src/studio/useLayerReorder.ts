import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { CompositionDocument } from '@motionharness/core/composition';
import type { CompositionSchema } from '@motionharness/sdk';
import type { MessageKey } from '@motionharness/core/i18n';
import { inStudioScope, type StudioScope } from './scope.js';
import type { TimelineRow } from './timeline-rows.js';

const DRAG_THRESHOLD_PX = 4;
const AUTO_SCROLL_EDGE_PX = 36;
const AUTO_SCROLL_MAX_PX = 10;
const SETTLE_DURATION_MS = 420;
const FLIP_DURATION_MS = 190;

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface SiblingBlock {
  id: string;
  firstRowId: string;
  lastRowId: string;
  startIndex: number;
  endIndex: number;
  top: number;
  bottom: number;
  mid: number;
  displayDepth: number;
  childCount: number;
  row: TimelineRow;
}

export interface LayerDragView {
  source: string;
  target?: string;
  dropY?: number;
  groupTop: number;
  groupBottom: number;
  displayDepth: number;
  blocked: boolean;
  blockedMessage?: MessageKey;
  ghost: {
    left: number;
    width: number;
    top: number;
    label: string;
    typeLabel: string;
    childCount: number;
  };
}

/** Whether `id` is `group` or a descendant owned by `group`. */
export function belongsToInstanceGroup(
  id: string,
  group: string | undefined,
  owners: ReadonlyMap<string, string>,
): boolean {
  if (!group) return false;
  for (let current: string | undefined = id; current; current = owners.get(current)) {
    if (current === group) return true;
  }
  return false;
}

/** Whether `source` and `target` can exchange order within the same parent group. */
export function canReorderSibling(
  document: CompositionDocument,
  owners: ReadonlyMap<string, string>,
  source: string,
  target: string,
): boolean {
  return (
    source !== target &&
    owners.has(source) &&
    owners.has(target) &&
    owners.get(source) === owners.get(target) &&
    (document.instances[source]?.componentId === 'mh.text') ===
      (document.instances[target]?.componentId === 'mh.text')
  );
}

/** Mirror edit-kernel's `layer-order` mutation (`remove(from)` then `insert(to)`) for instant UI preview. */
export function applyOptimisticLayerOrder(
  document: CompositionDocument,
  owners: ReadonlyMap<string, string>,
  source: string,
  target: string,
): readonly string[] {
  const order = [...(document.layerOrder ?? [])];
  const keys = Object.keys(document.instances);
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i];
    if (owners.has(key) && !order.includes(key)) order.push(key);
  }
  const from = order.indexOf(source);
  const to = order.indexOf(target);
  if (from < 0 || to < 0 || from === to) return order;
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  return order;
}

export function blockedReorderMessage(
  document: CompositionDocument,
  schema: CompositionSchema,
  source: string,
): MessageKey {
  const componentId = document.instances[source]?.componentId;
  if (componentId === 'mh.text') {
    return '文本暂时只能放在画布顶层；拖到其他自由文本处可调整顺序。';
  }
  if (componentId && schema.components[componentId]?.audio) {
    return '拖拽只调整顺序。要改变声音归属，请使用右键菜单“更改所属组…”。';
  }
  return '只能拖到同组图层，不能改变所属组';
}

export function buildSiblingBlocks(
  rows: readonly TimelineRow[],
  offsets: readonly number[],
  owners: ReadonlyMap<string, string>,
  document: CompositionDocument,
  source: string,
): { blocks: SiblingBlock[]; sourceIndex: number } {
  const blocks: SiblingBlock[] = [];
  let sourceIndex = -1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.property) continue;
    const isSource = row.instanceId === source;
    if (!isSource && !canReorderSibling(document, owners, source, row.instanceId)) continue;
    let endIndex = i;
    let childCount = 0;
    while (
      endIndex + 1 < rows.length &&
      belongsToInstanceGroup(rows[endIndex + 1].instanceId, row.instanceId, owners)
    ) {
      endIndex++;
      if (!rows[endIndex].property && rows[endIndex].instanceId !== row.instanceId) childCount++;
    }
    const top = offsets[i] ?? 0;
    const bottom = offsets[endIndex + 1] ?? top;
    if (isSource) sourceIndex = blocks.length;
    blocks.push({
      id: row.instanceId,
      firstRowId: row.id,
      lastRowId: rows[endIndex].id,
      startIndex: i,
      endIndex,
      top,
      bottom,
      mid: (top + bottom) / 2,
      displayDepth: row.displayDepth,
      childCount,
      row,
    });
  }
  return { blocks, sourceIndex };
}

export function resolveLayerDrop(params: {
  blocks: readonly SiblingBlock[];
  sourceIndex: number;
  hoveredId?: string;
  pointerY: number;
  hasGeometry: boolean;
  owners: ReadonlyMap<string, string>;
}): { target?: string; dropY?: number; blocked: boolean } {
  const { blocks, sourceIndex, hoveredId, pointerY, hasGeometry, owners } = params;
  if (sourceIndex < 0 || blocks.length < 2) return { blocked: false };

  let matchedIndex = -1;
  if (hoveredId) {
    const blockById = new Map(blocks.map((block, index) => [block.id, index]));
    for (let current: string | undefined = hoveredId; current; current = owners.get(current)) {
      const hit = blockById.get(current);
      if (hit !== undefined) {
        matchedIndex = hit;
        break;
      }
    }
    if (matchedIndex < 0) return { blocked: true };
  }

  let slotIndex: number;
  if (hasGeometry) {
    slotIndex = blocks.length;
    for (let i = 0; i < blocks.length; i++) {
      if (pointerY < blocks[i].mid) {
        slotIndex = i;
        break;
      }
    }
  } else if (matchedIndex >= 0) {
    if (matchedIndex === sourceIndex) return { blocked: false };
    slotIndex = matchedIndex < sourceIndex ? matchedIndex : matchedIndex + 1;
  } else {
    return { blocked: false };
  }

  if (slotIndex === sourceIndex || slotIndex === sourceIndex + 1) {
    return { blocked: false };
  }
  if (slotIndex < sourceIndex) {
    const targetBlock = blocks[slotIndex];
    return { target: targetBlock.id, dropY: targetBlock.top, blocked: false };
  }
  const targetBlock = blocks[slotIndex - 1];
  return { target: targetBlock.id, dropY: targetBlock.bottom, blocked: false };
}

function findVerticalScroller(node: HTMLElement | null): HTMLElement | null {
  if (!node) return null;
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return node;
}

function rowTypeLabel(row: TimelineRow, document: CompositionDocument): string {
  if (row.audio) return 'AUDIO';
  if (row.instanceId === document.rootInstanceId) return 'PROJECT';
  if (row.instanceId === document.cameraInstanceId) return 'CAM';
  return row.group ? 'GROUP' : 'COMP';
}

interface ActivePointerDrag {
  source: string;
  pointer: number;
  revision: number;
  context?: string;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
  target?: string;
  headingLeft: number;
  headingWidth: number;
}

export interface LayerReorderLayout {
  rows: readonly TimelineRow[];
  offsets: readonly number[];
  movableInstances: ReadonlySet<string>;
}

export function useLayerReorder(options: {
  root: RefObject<HTMLElement | null>;
  rowsContainer: RefObject<HTMLDivElement | null>;
  layoutRef: RefObject<LayerReorderLayout>;
  studioScope: StudioScope | null;
  document: CompositionDocument;
  baseLayerOrder?: readonly string[];
  schema: CompositionSchema;
  owners: ReadonlyMap<string, string>;
  headingWidth: number;
  locked: boolean;
  contextKey?: string;
  reorder?: (instanceId: string, targetId: string, revision: number) => Promise<void>;
  onError: (message: string) => void;
}) {
  const {
    root,
    rowsContainer,
    layoutRef,
    studioScope,
    document,
    baseLayerOrder,
    schema,
    owners,
    headingWidth,
    locked,
    contextKey,
    reorder,
    onError,
  } = options;

  const [layerDrag, setLayerDrag] = useState<LayerDragView>();
  const [pendingOrder, setPendingOrder] = useState(false);
  const [optimistic, setOptimistic] = useState<{ revision: number; context?: string; order: readonly string[] }>();
  const [settledId, setSettledId] = useState<string>();
  const dragRef = useRef<ActivePointerDrag | null>(null);
  const autoScrollRaf = useRef(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flipSnapshot = useRef<Map<string, number> | null>(null);
  const latest = useRef({ owners, document, schema, headingWidth });
  latest.current = { owners, document, schema, headingWidth };

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRaf.current) {
      cancelAnimationFrame(autoScrollRaf.current);
      autoScrollRaf.current = 0;
    }
  }, []);

  const clearOrder = useCallback(() => {
    stopAutoScroll();
    dragRef.current = null;
    setLayerDrag(undefined);
  }, [stopAutoScroll]);

  useEffect(() => {
    clearOrder();
    setOptimistic(previous =>
      previous && previous.revision === document.revision && previous.context === contextKey ? previous : undefined,
    );
  }, [document.revision, contextKey, locked, clearOrder]);

  useEffect(() => {
    const cancelOnKey = (event: globalThis.KeyboardEvent) => {
      if (!inStudioScope(studioScope, event)) return;
      if (event.key === 'Escape') clearOrder();
    };
    window.addEventListener('keydown', cancelOnKey);
    window.addEventListener('blur', clearOrder);
    return () => {
      window.removeEventListener('keydown', cancelOnKey);
      window.removeEventListener('blur', clearOrder);
      stopAutoScroll();
      if (settleTimer.current !== undefined) clearTimeout(settleTimer.current);
    };
  }, [studioScope, clearOrder, stopAutoScroll]);

  const effectiveLayerOrder =
    optimistic && optimistic.revision === document.revision && optimistic.context === contextKey
      ? optimistic.order
      : baseLayerOrder;

  const snapshotRowRects = useCallback(() => {
    const container = rowsContainer.current;
    if (!container || reducedMotion()) return;
    const map = new Map<string, number>();
    for (const element of container.querySelectorAll<HTMLElement>('[data-timeline-row-id]')) {
      const id = element.dataset.timelineRowId;
      if (!id) continue;
      const rect = element.getBoundingClientRect();
      if (rect.height > 0) map.set(id, rect.top);
    }
    if (map.size > 0) flipSnapshot.current = map;
  }, [rowsContainer]);

  useLayoutEffect(() => {
    const snapshot = flipSnapshot.current;
    if (!snapshot) return;
    flipSnapshot.current = null;
    const container = rowsContainer.current;
    if (!container || reducedMotion() || typeof Element.prototype.animate !== 'function') return;
    for (const element of container.querySelectorAll<HTMLElement>('[data-timeline-row-id]')) {
      const id = element.dataset.timelineRowId;
      if (!id) continue;
      const prevTop = snapshot.get(id);
      if (prevTop === undefined) continue;
      const delta = prevTop - element.getBoundingClientRect().top;
      if (Math.abs(delta) > 0.5) {
        element.animate(
          [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
          { duration: FLIP_DURATION_MS, easing: 'cubic-bezier(.22, 1, .36, 1)' },
        );
      }
    }
  }, [effectiveLayerOrder, document.revision, rowsContainer]);

  const markSettled = useCallback((instanceId: string) => {
    if (settleTimer.current !== undefined) clearTimeout(settleTimer.current);
    setSettledId(instanceId);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = undefined;
      setSettledId(undefined);
    }, SETTLE_DURATION_MS);
  }, []);

  const commitOrder = useCallback(
    (source: string, target: string, revision: number) => {
      const { document: doc, owners: currentOwners } = latest.current;
      if (!reorder || locked || pendingOrder || !canReorderSibling(doc, currentOwners, source, target)) return;
      snapshotRowRects();
      setOptimistic({ revision, context: contextKey, order: applyOptimisticLayerOrder(doc, currentOwners, source, target) });
      markSettled(source);
      setPendingOrder(true);
      onError('');
      void reorder(source, target, revision)
        .catch(cause => {
          setOptimistic(undefined);
          onError(cause instanceof Error ? cause.message : String(cause));
        })
        .finally(() => setPendingOrder(false));
    },
    [reorder, locked, pendingOrder, contextKey, snapshotRowRects, markSettled, onError],
  );

  const evaluateAt = useCallback(
    (active: ActivePointerDrag, clientX: number, clientY: number) => {
      const { owners: currentOwners, document: doc, schema: currentSchema } = latest.current;
      const { rows: currentRows, offsets: currentOffsets } = layoutRef.current;
      const { blocks, sourceIndex } = buildSiblingBlocks(currentRows, currentOffsets, currentOwners, doc, active.source);
      if (sourceIndex < 0 || blocks.length < 2) {
        active.target = undefined;
        setLayerDrag(undefined);
        return;
      }

      const rowsEl = rowsContainer.current;
      const rowsRect = rowsEl?.getBoundingClientRect();
      const scroller = findVerticalScroller(rowsEl);
      const hasGeometry = Boolean(rowsRect && rowsRect.height > 0);
      const pointerY = hasGeometry
        ? clientY - rowsRect!.top + (scroller === rowsEl ? rowsEl!.scrollTop : 0)
        : 0;

      const ownerDoc = root.current?.ownerDocument ?? window.document;
      const hoveredEl = ownerDoc.elementFromPoint?.(clientX, clientY)?.closest<HTMLElement>('[data-timeline-instance]');
      const hoveredId = hoveredEl && root.current?.contains(hoveredEl) ? hoveredEl.dataset.timelineInstance : undefined;

      const resolved = resolveLayerDrop({
        blocks,
        sourceIndex,
        hoveredId,
        pointerY,
        hasGeometry,
        owners: currentOwners,
      });

      active.target = resolved.target;
      const sourceBlock = blocks[sourceIndex];
      const rootRect = root.current?.getBoundingClientRect();
      const ghostHeight = 40;
      const rawTop = clientY - ghostHeight / 2;
      const clampedTop =
        rootRect && rootRect.height > ghostHeight
          ? Math.max(rootRect.top + 4, Math.min(rootRect.bottom - ghostHeight - 4, rawTop))
          : rawTop;

      setLayerDrag({
        source: active.source,
        target: resolved.target,
        dropY: resolved.dropY,
        groupTop: blocks[0].top,
        groupBottom: blocks[blocks.length - 1].bottom,
        displayDepth: sourceBlock.displayDepth,
        blocked: resolved.blocked,
        blockedMessage: resolved.blocked ? blockedReorderMessage(doc, currentSchema, active.source) : undefined,
        ghost: {
          left: active.headingLeft,
          width: active.headingWidth,
          top: clampedTop,
          label: sourceBlock.row.label,
          typeLabel: rowTypeLabel(sourceBlock.row, doc),
          childCount: sourceBlock.childCount,
        },
      });
    },
    [root, rowsContainer, layoutRef],
  );

  const ensureAutoScroll = useCallback(() => {
    if (autoScrollRaf.current) return;
    const step = () => {
      autoScrollRaf.current = 0;
      const active = dragRef.current;
      if (!active?.active) return;
      const scroller = findVerticalScroller(rowsContainer.current);
      if (!scroller) return;
      const rect = scroller.getBoundingClientRect();
      if (rect.height <= 0) return;
      let velocity = 0;
      const topDist = active.lastY - rect.top;
      const bottomDist = rect.bottom - active.lastY;
      if (topDist < AUTO_SCROLL_EDGE_PX) {
        velocity = -Math.max(2, Math.round(((AUTO_SCROLL_EDGE_PX - Math.max(0, topDist)) / AUTO_SCROLL_EDGE_PX) * AUTO_SCROLL_MAX_PX));
      } else if (bottomDist < AUTO_SCROLL_EDGE_PX) {
        velocity = Math.max(2, Math.round(((AUTO_SCROLL_EDGE_PX - Math.max(0, bottomDist)) / AUTO_SCROLL_EDGE_PX) * AUTO_SCROLL_MAX_PX));
      }
      if (velocity !== 0) {
        const before = scroller.scrollTop;
        scroller.scrollTop = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, before + velocity));
        if (scroller.scrollTop !== before) {
          evaluateAt(active, active.lastX, active.lastY);
          autoScrollRaf.current = requestAnimationFrame(step);
        }
      }
    };
    autoScrollRaf.current = requestAnimationFrame(step);
  }, [rowsContainer, evaluateAt]);

  const reorderKey = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, instanceId: string) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      event.stopPropagation();
      const { owners: currentOwners, document: doc } = latest.current;
      const items = layoutRef.current.rows.filter(
        item => !item.property && (item.instanceId === instanceId || canReorderSibling(doc, currentOwners, instanceId, item.instanceId)),
      );
      const index = items.findIndex(item => item.instanceId === instanceId);
      const target = items[index + (event.key === 'ArrowUp' ? -1 : 1)];
      if (target) commitOrder(instanceId, target.instanceId, doc.revision);
    },
    [commitOrder, layoutRef],
  );

  const reorderStart = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, instanceId: string) => {
      if (event.button !== 0 || locked || pendingOrder || !layoutRef.current.movableInstances.has(instanceId) || !reorder) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.focus({ preventScroll: true });
      onError('');
      const headingRect =
        event.currentTarget.closest<HTMLElement>('.studio-timeline-track-heading')?.getBoundingClientRect() ??
        root.current?.getBoundingClientRect();
      const left = headingRect && headingRect.width > 0 ? headingRect.left + 4 : 0;
      const width =
        headingRect && headingRect.width > 0 ? Math.max(120, headingRect.width - 8) : Math.max(120, latest.current.headingWidth - 8);
      dragRef.current = {
        source: instanceId,
        pointer: event.pointerId,
        revision: latest.current.document.revision,
        context: contextKey,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        active: false,
        headingLeft: left,
        headingWidth: width,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [locked, pendingOrder, layoutRef, reorder, onError, root, contextKey],
  );

  const reorderMove = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const active = dragRef.current;
      if (!active || active.pointer !== event.pointerId) return;
      active.lastX = event.clientX;
      active.lastY = event.clientY;
      if (!active.active) {
        if (Math.hypot(event.clientX - active.startX, event.clientY - active.startY) < DRAG_THRESHOLD_PX) return;
        active.active = true;
      }
      evaluateAt(active, event.clientX, event.clientY);
      ensureAutoScroll();
    },
    [evaluateAt, ensureAutoScroll],
  );

  const reorderEnd = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const active = dragRef.current;
      clearOrder();
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (
        active?.active &&
        active.target &&
        active.revision === latest.current.document.revision &&
        active.context === contextKey
      ) {
        commitOrder(active.source, active.target, active.revision);
      }
    },
    [clearOrder, contextKey, commitOrder],
  );

  return {
    layerDrag,
    pendingOrder,
    settledId,
    effectiveLayerOrder,
    reorderKey,
    reorderStart,
    reorderMove,
    reorderEnd,
    reorderCancel: clearOrder,
  };
}
