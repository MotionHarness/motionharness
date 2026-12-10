import {mountScene, type SceneOptions} from '@motionharness/core/standard-scene';
import {createStandardAudio} from '@motionharness/core/standard-audio';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import {createTemplateAudio} from './audio.js';
import {connectParent, envelope, frameIdentity, matchesIdentity, readTarget} from './wire.js';

export async function mountStandardHost(options: SceneOptions & {audio?: readonly StandardAudioTrack[]}) {
  const identity = frameIdentity(options.buildId);
  const root = document.getElementById('root')!;
  root.style.cssText = `position:relative;width:${options.config.width}px;height:${options.config.height}px;transform-origin:top left;`;
  const scene = await mountScene(options, root, 1);
  let disposed = false;
  const {port, locale} = await connectParent(identity);
  const cancellation = new AbortController();
  const tracks = options.audio?.map(track => ({...track, src: new URL(track.src, location.href).href})) ?? [];
  const audio = createTemplateAudio({
    duration: options.config.duration,
    locale,
    create: async () => tracks.length ? createStandardAudio(tracks, cancellation.signal) : undefined,
  });
  const layout = () => {
    const scale = Math.min(1, document.documentElement.clientWidth / options.config.width);
    root.style.transform = `scale(${scale})`;
    document.body.style.height = options.config.height * scale + 'px';
    port.postMessage(envelope(identity, {type: 'layout', height: options.config.height * scale}));
  };
  const observer = new ResizeObserver(layout);
  observer.observe(document.documentElement);
  layout();
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    cancellation.abort();
    observer.disconnect();
    port.close();
    await Promise.all([scene.dispose(), audio.dispose()]);
  };
  port.onmessage = async event => {
    if (!matchesIdentity(event.data, identity)) return;
    if (event.data.type === 'dispose') {
      await dispose();
      return;
    }
    if (event.data.type === 'playback' && event.data.playing === false) {
      audio.pause();
      return;
    }
    if (event.data.type !== 'target') return;
    const target = readTarget(event.data.target);
    audio.update(target);
    try {
      root.style.visibility = 'hidden';
      await audio.prepare(target);
      await scene.prepareFrame(target.time);
      if (disposed) return;
      root.style.visibility = 'visible';
      port.postMessage(envelope(identity, {
        type: 'presented',
        epoch: target.epoch,
        requestId: target.requestId,
        revision: target.revision,
        time: target.time,
      }));
    } catch (error) {
      port.postMessage(envelope(identity, {
        type: 'error',
        epoch: target.epoch,
        requestId: target.requestId,
        revision: target.revision,
        time: target.time,
        message: String(error),
      }));
    }
  };
  addEventListener('pagehide', () => {
    void dispose();
  }, {once: true});
}
