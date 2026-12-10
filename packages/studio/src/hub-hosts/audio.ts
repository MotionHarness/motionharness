import {createCompositionAudioPlayer, type CompositionAudio} from '@motionharness/core/composition-audio';
import type {TemplateTarget} from '@motionharness/core/template-preview';

export function createTemplateAudio(options: {
  duration: number;
  locale: 'zh-CN' | 'en';
  create(target: TemplateTarget): Promise<CompositionAudio | undefined>;
}) {
  const player = createCompositionAudioPlayer();
  const {host, button} = createSoundButton(options.locale === 'en' ? 'Enable sound' : '启用声音');
  button.hidden = true;
  document.body.append(host);
  let latest: TemplateTarget | undefined, receivedAt = 0, serial = 0, disposed = false;
  let starting = false, active: {epoch: number; revision: number} | undefined;
  let prepared: {revision: number; audio: Promise<CompositionAudio | undefined>} | undefined;
  function prepare(target: TemplateTarget): Promise<CompositionAudio | undefined> {
    if (!prepared || prepared.revision !== target.revision) {
      prepared = {
        revision: target.revision,
        audio: options.create(target).then(async audio => {
          await audio?.prepare();
          return audio;
        }),
      };
    }
    return prepared.audio;
  }
  const time = () => Math.min(options.duration, (latest?.time ?? 0) + (latest?.playing ? (performance.now() - receivedAt) / 1000 : 0));
  const stop = () => {
    serial++;
    starting = false;
    active = undefined;
    player.stop();
  };
  async function start(activate: boolean) {
    const target = latest;
    if (disposed || !target?.playing || starting) return;
    const token = ++serial;
    starting = true;
    const current = () => !disposed && token === serial && latest?.playing;
    const fail = () => {
      if (!current()) return;
      starting = false;
      active = undefined;
      button.hidden = false;
    };
    try {
      if (activate) await player.activate();
      if (!current()) return;
      const audio = await prepare(target);
      if (!current()) return;
      if (!audio) {
        starting = false;
        button.hidden = true;
        active = {epoch: target.epoch, revision: target.revision};
        return;
      }
      await audio.prepare();
      if (!current()) return;
      await player.play(audio, time(), options.duration, fail, {once: true});
      if (!current()) return;
      starting = false;
      if (player.running) {
        active = {epoch: target.epoch, revision: target.revision};
        button.hidden = true;
      }
    } catch {
      fail();
    }
  }
  button.onclick = () => {
    void start(true);
  };
  return {
    prepare,
    update(target: TemplateTarget) {
      latest = target;
      receivedAt = performance.now();
      if (!target.playing) {
        stop();
        button.hidden = true;
        return;
      }
      if (active && (active.epoch !== target.epoch || active.revision !== target.revision || player.running && Math.abs(player.time - target.time) > 0.25)) stop();
      if (!active && !starting && button.hidden) void start(false);
    },
    pause() {
      if (latest) latest = {...latest, playing: false};
      stop();
      button.hidden = true;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      host.remove();
      await player.dispose();
    },
  };
}

const soundButtonStyle = `
:host{all:initial}
button{position:fixed;left:12px;bottom:12px;z-index:2147483647;display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 14px 0 11px;
 border:1px solid rgba(255,255,255,.16);border-radius:999px;background:rgba(18,19,21,.68);color:#e8e8e6;
 -webkit-backdrop-filter:blur(14px) saturate(1.3);backdrop-filter:blur(14px) saturate(1.3);
 box-shadow:0 10px 28px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.06);
 font:500 12.5px/1 "PingFang SC",-apple-system,BlinkMacSystemFont,"Helvetica Neue","Segoe UI","Microsoft YaHei",sans-serif;letter-spacing:.01em;
 cursor:pointer;-webkit-font-smoothing:antialiased;animation:mh-sound-in .28s cubic-bezier(.2,.8,.2,1) both;
 transition:background-color .16s cubic-bezier(.2,.8,.2,1),border-color .16s cubic-bezier(.2,.8,.2,1),transform .16s cubic-bezier(.2,.8,.2,1)}
button[hidden]{display:none}
button:hover{background:rgba(30,31,34,.82);border-color:rgba(255,106,26,.6)}
button:active{transform:scale(.97)}
button:focus-visible{outline:2px solid #ff8a3d;outline-offset:2px}
svg{flex:none;width:15px;height:15px;color:#ff6a1a}
@keyframes mh-sound-in{from{opacity:0;transform:translateY(6px)}}
@media (prefers-reduced-motion:reduce){button{animation:none;transition:none}}`;

function createSoundButton(label: string) {
  const host = document.createElement('div');
  host.setAttribute('data-mh-sound-unlock', '');
  const root = host.attachShadow({mode: 'open'});
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(soundButtonStyle);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = soundButtonStyle;
    root.append(style);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
    + '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/>'
    + '<path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.4 18.4a9 9 0 0 0 0-12.8"/></svg>';
  button.append(label);
  root.append(button);
  return {host, button};
}
