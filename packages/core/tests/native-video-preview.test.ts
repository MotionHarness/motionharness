// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {preparePreviewVideo, stopNativeVideoPreview} from '../src/runtime/native-video-preview.js';

function fixture() {
  const video = document.createElement('video');
  video.src = '/original.mp4';
  video.muted = true;
  video.dataset.mhNativeVideo = '1x';
  document.body.append(video);
  let paused = true, time = 0;
  const seeks = vi.fn(value => {time = value; queueMicrotask(() => video.dispatchEvent(new Event('seeked')));});
  const pause = vi.fn(() => {paused = true;});
  const play = vi.fn(async () => {paused = false;});
  const subscribe = vi.fn((_callback: VideoFrameRequestCallback) => 4);
  const cancel = vi.fn();
  Object.defineProperties(video, {
    paused: {get: () => paused}, duration: {value: 60}, readyState: {value: 2},
    currentTime: {get: () => time, set: seeks}, pause: {value:pause}, play: {value:play},
    requestVideoFrameCallback: {value:subscribe}, cancelVideoFrameCallback: {value:cancel},
  });
  return {video, play, seeks, subscribe, cancel};
}

afterEach(() => {document.body.replaceChildren(); vi.useRealTimers();});

it('keeps the decoder running without claiming an exact frame and seeks precisely on pause', async () => {
  const {video, play, seeks, subscribe, cancel} = fixture();
  expect(await preparePreviewVideo(video, 3, 0, {})).toBeUndefined();
  subscribe.mock.calls[0][0](0, {mediaTime: 3} as VideoFrameCallbackMetadata);
  expect(await preparePreviewVideo(video, 3.04, .04, {})).toBeUndefined();
  expect(seeks).toHaveBeenCalledOnce();
  expect(play).toHaveBeenCalledOnce();
  expect(await preparePreviewVideo(video, 3.04, undefined, {})).toBe(3.04);
  expect(cancel).toHaveBeenCalledWith(4);
  expect(video.paused).toBe(true);
  expect(seeks).toHaveBeenLastCalledWith(3.04);
});

it('aborts a stuck play request immediately when the preview stops', async () => {
  const {video, play} = fixture();
  play.mockImplementation(() => new Promise(() => {}));
  const work = preparePreviewVideo(video, 0, 0, {});
  const stopped = expect(work).rejects.toMatchObject({name:'AbortError'});
  await Promise.resolve();
  expect(play).toHaveBeenCalledOnce();
  stopNativeVideoPreview(video);
  await stopped;
  expect(await preparePreviewVideo(video, .5, undefined, {})).toBe(.5);
  expect(video.paused).toBe(true);
});

it('falls back to exact positioning after a play timeout or a changed source clock', async () => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  const {video, play, seeks} = fixture();
  play.mockImplementationOnce(() => new Promise(() => {}));
  const work = preparePreviewVideo(video, 0, 0, {});
  await vi.advanceTimersByTimeAsync(500);
  expect(await work).toBe(0);
  expect(await preparePreviewVideo(video, .25, .25, {})).toBe(.25);
  expect(play).toHaveBeenCalledOnce();
  stopNativeVideoPreview(video);
  await preparePreviewVideo(video, .25, .25, {});
  expect(await preparePreviewVideo(video, .25, .5, {})).toBe(.25);
  expect(video.paused).toBe(true);
  expect(await preparePreviewVideo(video, .5, .75, {})).toBe(.5);
  expect(seeks).toHaveBeenLastCalledWith(.5);
});
