// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NumericEditor } from '../src/components/parameters/NumericEditor.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (document as unknown as Record<string, unknown>).pointerLockElement;
  delete (document as unknown as Record<string, unknown>).exitPointerLock;
});
function pointer(element: HTMLElement, type: string, x: number, shiftKey = false, pointerType = 'mouse') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1, clientX: x, clientY: 100, shiftKey });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
  fireEvent(element, event);
}
function lockMock(element: HTMLElement, request: () => Promise<void> | void = () => {}) {
  let locked: Element | null = null;
  const exit = vi.fn(() => { locked = null; fireEvent(document, new Event('pointerlockchange')); });
  Object.defineProperties(document, { pointerLockElement: { configurable: true, get: () => locked }, exitPointerLock: { configurable: true, value: exit } });
  Object.assign(element, { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(), requestPointerLock: vi.fn(request) });
  return { exit, acquire() { locked = element; fireEvent(document, new Event('pointerlockchange')); }, unlock() { locked = null; fireEvent(document, new Event('pointerlockchange')); } };
}
function relative(dx: number, dy = 0, shiftKey = false) {
  const event = new MouseEvent('mousemove', { bubbles: true, cancelable: true, buttons: 1, clientX: 1000, clientY: 100, shiftKey });
  Object.defineProperties(event, { movementX: { value: dx }, movementY: { value: dy } });
  fireEvent(document, event);
}
it('continues at constant screen coordinates, changes Shift without jumping and saves once on mouse release', async () => {
  const commit = vi.fn(async () => {});
  render(<NumericEditor label="位置" value={100} contextKey="a" onCommit={commit}/>);
  const input = screen.getByRole('spinbutton') as HTMLInputElement, lock = lockMock(input);
  pointer(input, 'pointerdown', 990); pointer(input, 'pointermove', 1000);
  expect(input.value).toBe('105'); lock.acquire();
  pointer(input, 'lostpointercapture', 1000); // Lock intentionally releases pointer capture.
  relative(1000); relative(20, 0, true); relative(-10);
  pointer(input, 'pointermove', 1000); // Compatibility pointer events must not count twice.
  expect(input.value).toBe('601'); expect(commit).not.toHaveBeenCalled();
  fireEvent.mouseUp(document, { button: 0 }); fireEvent.blur(input);
  await waitFor(() => expect(commit).toHaveBeenCalledExactlyOnceWith(601));
  expect(lock.exit).toHaveBeenCalledTimes(1);
});

it('uses relative vertical motion for dials and cancels browser unlock without saving', () => {
  const commit = vi.fn(async () => {}), preview = vi.fn();
  render(<NumericEditor label="旋转" value={720} contextKey="a" dial="rotation" onCommit={commit} onPreview={preview}/>);
  const dial = screen.getByRole('spinbutton', { name: '旋转旋钮' }), lock = lockMock(dial);
  pointer(dial, 'pointerdown', 990); pointer(dial, 'pointermove', 1000); lock.acquire();
  relative(0, -800);
  expect((screen.getByRole('spinbutton', { name: '旋转' }) as HTMLInputElement).value).toBe('1125');
  lock.unlock(); fireEvent.mouseUp(document, { button: 0 });
  expect(commit).not.toHaveBeenCalled(); expect(preview).toHaveBeenLastCalledWith(undefined);
});

it('exits a late asynchronous lock after release and never resumes a finished gesture', async () => {
  let resolve!: () => void;
  const commit = vi.fn(async () => {});
  render(<NumericEditor label="位置" value={0} contextKey="a" onCommit={commit}/>);
  const input = screen.getByRole('spinbutton'), lock = lockMock(input, () => new Promise<void>(done => { resolve = done; }));
  pointer(input, 'pointerdown', 100); pointer(input, 'pointermove', 120); pointer(input, 'pointerup', 120);
  await waitFor(() => expect(commit).toHaveBeenCalledExactlyOnceWith(10));
  lock.acquire(); await act(async () => resolve()); relative(900);
  expect(lock.exit).toHaveBeenCalledTimes(1); expect(commit).toHaveBeenCalledTimes(1);
});

it('keeps pointer capture when lock is denied, and never requests a lock for clicks or touch', async () => {
  const commit = vi.fn(async () => {});
  render(<NumericEditor label="位置" value={0} contextKey="a" onCommit={commit}/>);
  const input = screen.getByRole('spinbutton');
  lockMock(input, () => Promise.reject(new DOMException('Browser could not acquire pointer lock', 'UnknownError')));
  pointer(input, 'pointerdown', 100); pointer(input, 'pointerup', 100);
  expect(input.requestPointerLock).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled();
  act(() => input.blur());
  pointer(input, 'pointerdown', 100); pointer(input, 'pointermove', 120);
  await act(async () => {});
  // Chromium also sends a reason-less event after rejecting the promise.
  // Keep the actual failure inspectable while retaining bounded drag fallback.
  fireEvent(document, new Event('pointerlockerror'));
  expect(input.dataset.numericDragError).toBe('UnknownError');
  expect(input.dataset.numericDragErrorMessage).toBe('Browser could not acquire pointer lock');
  pointer(input, 'lostpointercapture', 120);
  expect((input as HTMLInputElement).value).toBe('10'); // Capture was already restored after rejection.
  pointer(input, 'pointermove', 140); pointer(input, 'pointerup', 140);
  await waitFor(() => expect(commit).toHaveBeenLastCalledWith(20));
  await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false));
  pointer(input, 'pointerdown', 100, false, 'touch'); pointer(input, 'pointermove', 120, false, 'touch'); pointer(input, 'pointerup', 120, false, 'touch');
  await waitFor(() => expect(commit).toHaveBeenLastCalledWith(10));
  expect(input.requestPointerLock).toHaveBeenCalledTimes(1);
});

it('cancels when pointer capture is actually lost', () => {
  const commit = vi.fn(async () => {}), preview = vi.fn();
  render(<NumericEditor label="位置" value={0} contextKey="a" onCommit={commit} onPreview={preview}/>);
  const input = screen.getByRole('spinbutton');
  Object.assign(input, {setPointerCapture: vi.fn(), hasPointerCapture: () => false});
  pointer(input, 'pointerdown', 100); pointer(input, 'pointermove', 120);
  pointer(input, 'lostpointercapture', 120); pointer(input, 'pointerup', 120);
  expect(commit).not.toHaveBeenCalled(); expect(preview).toHaveBeenLastCalledWith(undefined);
});

it('hands capture to pointer lock before requesting it and keeps drag gestures out of text editing', async () => {
  const commit = vi.fn(async () => {});
  render(<NumericEditor label="位置" value={0} contextKey="a" onCommit={commit}/>);
  const input=screen.getByRole('spinbutton');
  const lock=lockMock(input,()=>{expect(input.releasePointerCapture).toHaveBeenCalled();});
  pointer(input,'pointerdown',100);expect(document.activeElement).not.toBe(input);
  pointer(input,'pointermove',120);lock.acquire();relative(2000);
  fireEvent.mouseUp(document,{button:0});fireEvent.click(input);
  await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(1010));
  expect(document.activeElement).not.toBe(input);
  await waitFor(()=>expect((input as HTMLInputElement).disabled).toBe(false));
  pointer(input,'pointerdown',100);pointer(input,'pointerup',100);
  expect(document.activeElement).toBe(input);
});

it('releases locks on context changes, Escape, blur and unmount without saving', () => {
  const commit = vi.fn(async () => {});
  const props = { label: '位置', value: 0, contextKey: 'a', onCommit: commit };
  const view = render(<NumericEditor {...props}/>), input = screen.getByRole('spinbutton');
  const lock = lockMock(input);
  const start = () => { pointer(input, 'pointerdown', 100); pointer(input, 'pointermove', 120); lock.acquire(); };
  start(); fireEvent.keyDown(document, { key: 'Escape' });
  start(); fireEvent(window, new Event('blur'));
  start(); view.rerender(<NumericEditor {...props} contextKey="b"/>);
  start(); view.unmount();
  expect(lock.exit).toHaveBeenCalledTimes(4); expect(commit).not.toHaveBeenCalled();
});
