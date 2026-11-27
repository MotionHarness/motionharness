import {createCompositionAudioPlayer, type CompositionAudio} from '@motionharness/core/composition-audio';
import type {TemplateTarget} from '@motionharness/core/template-preview';

export function createTemplateAudio(options: {
  duration: number;
  locale: 'zh-CN' | 'en';
  create(target: TemplateTarget): Promise<CompositionAudio | undefined>;
}) {
  const player = createCompositionAudioPlayer();
  const button = document.createElement('button');
  button.type = 'button'; button.textContent = options.locale === 'en' ? 'Enable sound' : '启用声音';
  button.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:8px 14px;border:1px solid #ccc;border-radius:6px;background:white;color:#171717;font:14px system-ui;cursor:pointer;';
  button.hidden = true; document.body.append(button);
  let latest: TemplateTarget | undefined, receivedAt = 0, serial = 0, disposed = false;
  let starting = false, active: {epoch: number; revision: number} | undefined;
  let prepared: {revision: number; audio: Promise<CompositionAudio | undefined>} | undefined;
  function prepare(target: TemplateTarget): Promise<CompositionAudio | undefined> {
    if (!prepared || prepared.revision !== target.revision) prepared = {revision: target.revision, audio: options.create(target).then(async audio => {await audio?.prepare(); return audio;})};
    return prepared.audio;
  }
  const time = () => Math.min(options.duration, (latest?.time ?? 0) + (latest?.playing ? (performance.now() - receivedAt) / 1000 : 0));
  const stop = () => {serial++; starting = false; active = undefined; player.stop();};
  async function start(activate: boolean) {
    const target = latest;
    if (disposed || !target?.playing || starting) return;
    const token = ++serial; starting = true;
    const current = () => !disposed && token === serial && latest?.playing;
    const fail = () => {if (!current()) return; starting = false; active = undefined; button.hidden = false;};
    try {
      if (activate) await player.activate();
      if (!current()) return;
      const audio = await prepare(target);
      if (!current()) return;
      if (!audio) {starting = false; button.hidden = true; active = {epoch: target.epoch, revision: target.revision}; return;}
      await audio.prepare();
      if (!current()) return;
      await player.play(audio, time(), options.duration, fail, {once: true});
      if (!current()) return;
      starting = false;
      if (player.running) {active = {epoch: target.epoch, revision: target.revision}; button.hidden = true;}
    } catch {fail();}
  }
  button.onclick = () => {void start(true);};
  return {
    prepare,
    update(target: TemplateTarget) {
      latest = target; receivedAt = performance.now();
      if (!target.playing) {stop(); button.hidden = true; return;}
      if (active && (active.epoch !== target.epoch || active.revision !== target.revision || player.running && Math.abs(player.time - target.time) > 0.25)) stop();
      if (!active && !starting && button.hidden) void start(false);
    },
    pause() {if (latest) latest = {...latest, playing: false}; stop(); button.hidden = true;},
    async dispose() {if (disposed) return; disposed = true; stop(); button.remove(); await player.dispose();},
  };
}
