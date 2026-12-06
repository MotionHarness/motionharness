// @vitest-environment jsdom
import {act, cleanup, fireEvent, renderHook} from '@testing-library/react';
import type {PointerEvent as ReactPointerEvent} from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {useTimelineDragCommit, useTimelinePointerDrag} from '../src/studio/timeline-drag.js';

beforeEach(() => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit) {super(type, init); this.pointerId = init.pointerId ?? 1;}
  });
});
afterEach(() => {cleanup(); document.body.replaceChildren(); vi.unstubAllGlobals();});
const deferred = () => {
  let resolve!: (revision?: number) => void, reject!: (cause: Error) => void;
  const promise = new Promise<number | void>((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
};

function pointerFixture() {
  const target = document.createElement('button'); document.body.append(target);
  const release = vi.fn();
  Object.assign(target, {setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: release});
  const options = {revision: 0, context: 'first', disabled: false, move: vi.fn(), end: vi.fn(), cancel: vi.fn()};
  const hook = renderHook(props => useTimelinePointerDrag(props), {initialProps: options});
  const down = () => act(() => hook.result.current.start({button: 0, pointerId: 1, currentTarget: target} as unknown as ReactPointerEvent));
  return {target, options, hook, down, release};
}

it('keeps delivery after lost capture/removal, uses the current callbacks and ends exactly once', () => {
  const {target, options, hook, down, release} = pointerFixture();
  down();
  fireEvent.lostPointerCapture(target, {pointerId: 1}); target.remove();
  const end = vi.fn(); hook.rerender({...options, end});
  fireEvent.pointerMove(window, {pointerId: 2, clientX: 400});
  expect(options.move).not.toHaveBeenCalled();
  fireEvent.pointerMove(window, {pointerId: 1, clientX: 140});
  fireEvent.pointerUp(window, {pointerId: 1, clientX: 180});
  fireEvent.pointerUp(window, {pointerId: 1, clientX: 200});
  fireEvent.pointerCancel(window, {pointerId: 1});
  expect(options.move).toHaveBeenCalledOnce();
  expect(end).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({clientX: 180}));
  expect(options.end).not.toHaveBeenCalled(); expect(options.cancel).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it.each(['escape', 'blur', 'pointercancel', 'revision', 'context', 'lock', 'unmount'] as const)('cancels active delivery on %s and removes its listeners', reason => {
  const {target, options, hook, down} = pointerFixture(); down();
  if (reason === 'escape') fireEvent.keyDown(window, {key: 'Escape'});
  if (reason === 'blur') fireEvent.blur(window);
  if (reason === 'pointercancel') fireEvent.pointerCancel(window, {pointerId: 1});
  if (reason === 'revision') hook.rerender({...options, revision: 1});
  if (reason === 'context') hook.rerender({...options, context: 'other'});
  if (reason === 'lock') hook.rerender({...options, disabled: true});
  if (reason === 'unmount') hook.unmount();
  fireEvent.pointerMove(target, {clientX: 100}); fireEvent.pointerUp(window, {clientX: 200});
  expect(options.cancel).toHaveBeenCalledOnce(); expect(options.move).not.toHaveBeenCalled(); expect(options.end).not.toHaveBeenCalled();
});

it('leaves ancestor pointerup delivery intact for timeline row retention', () => {
  const {target, down} = pointerFixture(), up = vi.fn();
  target.addEventListener('pointerup', up); down(); fireEvent.pointerUp(target, {clientX: 120});
  expect(up).toHaveBeenCalledOnce();
});

function commitFixture() {
  const options = {revision: 0, context: 'first', disabled: false, clear: vi.fn(), error: vi.fn()};
  return {options, ...renderHook(props => useTimelineDragCommit(props), {initialProps: options})};
}

it.each(['request first', 'document first'] as const)('holds edits until both the request and document finish: %s', async order => {
  const {options, result, rerender} = commitFixture(), write = deferred(), applied = vi.fn();
  act(() => {void result.current.run(() => write.promise, 0, applied);});
  if (order === 'request first') {
    await act(async () => write.resolve(1));
    expect(options.clear).not.toHaveBeenCalled();
  } else {
    rerender({...options, revision: 1});
    expect(options.clear).toHaveBeenCalled(); // Saved data replaces the old draft immediately.
  }
  expect(result.current.pending).toBe(true);
  const second = vi.fn(async () => 2);
  await act(async () => {await result.current.run(second);});
  fireEvent.blur(window); fireEvent.keyDown(window, {key: 'Escape'});
  expect(second).not.toHaveBeenCalled(); expect(result.current.pending).toBe(true); expect(applied).not.toHaveBeenCalled();
  if (order === 'request first') rerender({...options, revision: 1});
  else await act(async () => write.resolve(1));
  expect(result.current.pending).toBe(false); expect(applied).toHaveBeenCalledOnce();
});

it('uses an explicit accepted revision, including a no-op, and supports void commands', async () => {
  const {options, result, rerender} = commitFixture();
  await act(async () => result.current.run(async () => 0));
  expect(result.current.pending).toBe(false);
  options.clear.mockClear();
  await act(async () => result.current.run(async () => 2));
  rerender({...options, revision: 1}); expect(result.current.pending).toBe(true); expect(options.clear).not.toHaveBeenCalled();
  rerender({...options, revision: 2}); expect(result.current.pending).toBe(false);
  await act(async () => result.current.run(async () => {}));
  expect(result.current.pending).toBe(true);
  rerender({...options, revision: 3}); expect(result.current.pending).toBe(false);
});

it('rolls back a failed save and lets the next edit proceed', async () => {
  const {options, result} = commitFixture(), cause = new Error('conflict');
  await act(async () => result.current.run(async () => {throw cause;}));
  expect(options.error).toHaveBeenCalledExactlyOnceWith(cause); expect(options.clear).toHaveBeenCalledOnce(); expect(result.current.pending).toBe(false);
  const next = vi.fn(async () => 0); await act(async () => result.current.run(next)); expect(next).toHaveBeenCalledOnce();
});

it.each(['context', 'lock', 'unmount'] as const)('ignores an old completion after %s', async reason => {
  const {options, result, rerender, unmount} = commitFixture(), old = deferred(), applied = vi.fn();
  act(() => {void result.current.run(() => old.promise, 0, applied);});
  if (reason === 'unmount') unmount();
  else rerender({...options, context: reason === 'context' ? 'second' : 'first', disabled: reason === 'lock'});
  options.clear.mockClear();
  await act(async () => old.resolve(1));
  expect(options.clear).not.toHaveBeenCalled(); expect(applied).not.toHaveBeenCalled(); expect(options.error).not.toHaveBeenCalled();
});
