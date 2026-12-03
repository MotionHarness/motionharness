import { useSyncExternalStore } from 'react';

export const studioShortcutActions = {
  playback: { label: '播放 / 暂停', keys: ['Space'], extra: ['Shift+Space'] },
  fullscreen: { label: '切换全屏预览', keys: ['F'] },
  undo: { label: '撤销', keys: ['Cmd/Ctrl+Z'] },
  redo: { label: '重做', keys: ['Cmd/Ctrl+Shift+Z', 'Cmd/Ctrl+Y'], extra: ['Cmd/Ctrl+Shift+Y'] },
  stepBack: { label: '后退一帧', keys: ['ArrowLeft'], extra: ['Shift+ArrowLeft'] },
  stepForward: { label: '前进一帧', keys: ['ArrowRight'], extra: ['Shift+ArrowRight'] },
  jumpStart: { label: '跳到工程起点', keys: ['Home'], extra: ['Shift+Home'] },
  jumpEnd: { label: '跳到工程终点', keys: ['End'], extra: ['Shift+End'] },
  zoomIn: { label: '放大时间线', keys: ['Plus', '=', 'Cmd/Ctrl+Plus', 'Cmd/Ctrl+='], extra: ['Shift+Plus', 'Shift+=', 'Cmd/Ctrl+Shift+Plus', 'Cmd/Ctrl+Shift+='] },
  zoomOut: { label: '缩小时间线', keys: ['-', 'Cmd/Ctrl+-'], extra: ['Shift+-', 'Cmd/Ctrl+Shift+-'] },
  zoomFit: { label: '让时间线显示完整时长', keys: ['Shift+Z', '\\'] },
  pointMarker: { label: '开关点选标记', keys: ['M'] },
  copyKeys: { label: '复制关键帧', keys: ['Cmd/Ctrl+C'] },
  cutKeys: { label: '剪切关键帧', keys: ['Cmd/Ctrl+X'] },
  pasteKeys: { label: '在播放头粘贴关键帧', keys: ['Cmd/Ctrl+V'] },
  removeSelection: { label: '删除选中的图层、关键帧或标记', keys: ['Delete', 'Backspace'], extra: ['Shift+Delete', 'Shift+Backspace'] },
} satisfies Record<string, { label: string; keys: readonly string[]; extra?: readonly string[] }>;

export type StudioShortcutId = keyof typeof studioShortcutActions;
type Overrides = Readonly<Partial<Record<StudioShortcutId, string>>>;
type ShortcutIssue = StudioShortcutId | 'reserved';
const ids = Object.keys(studioShortcutActions) as StudioShortcutId[];
export const expandShortcutKey = (key: string): string[] => key.startsWith('Cmd/Ctrl+')
  ? [key.replace('Cmd/Ctrl', 'Cmd'), key.replace('Cmd/Ctrl', 'Ctrl')] : [key];
const defaultBindings = Object.fromEntries(ids.map(id => {
  const action = studioShortcutActions[id];
  return [id, [...action.keys, ...('extra' in action ? action.extra : [])].flatMap(expandShortcutKey)];
})) as Record<StudioShortcutId, string[]>;

/** Use the layout's character. Option can produce a symbol or dead key for a letter on macOS. */
export function studioShortcutKey(event: KeyboardEvent): string {
  if (event.isComposing || event.getModifierState?.('AltGraph')) return '';
  const key = performanceShortcutPressed(event) ? 'P'
    : event.key === ' ' || event.code === 'Space' ? 'Space'
    : event.key === '+' ? 'Plus' : /^[a-z]$/i.test(event.key) ? event.key.toUpperCase()
    : event.altKey && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key;
  if (['Control', 'Alt', 'Meta', 'Shift'].includes(key)) return '';
  return key ? [event.metaKey && 'Cmd', event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', key].filter(Boolean).join('+') : '';
}

function activeKeys(id: StudioShortcutId, overrides: Overrides): readonly string[] {
  const key = overrides[id];
  return key === undefined ? defaultBindings[id] : [key];
}

export function matchingShortcut(chord: string, id: StudioShortcutId, overrides: Overrides): boolean {
  const key = overrides[id];
  return key === undefined ? defaultBindings[id].includes(chord) : key === chord;
}

export const studioShortcutAction = (chord: string, overrides: Overrides) =>
  ids.find(id => matchingShortcut(chord, id, overrides));

export function shortcutKeys(id: StudioShortcutId, overrides: Overrides): readonly string[] {
  const key = overrides[id];
  return key === undefined ? studioShortcutActions[id].keys : [key];
}

export const isNativeHistory = (chord: string) => /^(Cmd(?:\+Ctrl)?|Ctrl)\+(Shift\+)?[ZY]$/.test(chord);
export const performanceShortcut = 'Cmd/Ctrl+Alt+Shift+P';
export const performanceShortcutPressed = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) && event.altKey && event.shiftKey && event.code === 'KeyP';
const performanceChord = /^(Cmd(?:\+Ctrl)?|Ctrl)\+Alt\+Shift\+P$/;

const keyLabels: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', Plus: '+' };
export const shortcutKeyLabel = (chord: string, labels: Record<string, string> = keyLabels) =>
  chord.split('+').map(key => labels[key] ?? keyLabels[key] ?? key).join('+');
export const shortcutAria = (id: StudioShortcutId, overrides: Overrides) => activeKeys(id, overrides).map(key =>
  key.replace(/^Cmd(?=\+)/, 'Meta').replace(/\bCtrl(?=\+)/, 'Control')).join(' ');

export function timelineStepShortcut(chord: string, overrides: Overrides): -1 | 1 | undefined {
  return matchingShortcut(chord, 'stepBack', overrides) ? -1 : matchingShortcut(chord, 'stepForward', overrides) ? 1 : undefined;
}

export function timelineZoomShortcut(chord: string, overrides: Overrides) {
  return matchingShortcut(chord, 'zoomIn', overrides) ? 'in' : matchingShortcut(chord, 'zoomOut', overrides) ? 'out' : matchingShortcut(chord, 'zoomFit', overrides) ? 'fit' : null;
}

// Focused editors own navigation keys. Reserve common browser/window commands and native text history.
export function shortcutIssue(id: StudioShortcutId, chord: string | undefined, overrides: Overrides): ShortcutIssue | undefined {
  if (chord !== undefined && (!/^(Cmd\+)?(Ctrl\+)?(Alt\+)?(Shift\+)?([!-~]|Plus|Space)$/.test(chord)
    || /^(Cmd|Ctrl)\+(Shift\+)?[\dBDFGHJLMNOPQRSTUW]$/.test(chord)
    || performanceChord.test(chord)
    || (chord.endsWith('Space') && (id !== 'playback' || !/^(Shift\+)?Space$/.test(chord)))
    || (isNativeHistory(chord) && id !== 'undo' && id !== 'redo'))) return 'reserved';
  const keys = chord === undefined ? defaultBindings[id] : [chord];
  return ids.find(other => other !== id && keys.some(key => matchingShortcut(key, other, overrides)));
}

const preference = 'mh.studio.keyboard-shortcuts';
const defaults: Overrides = {};
let cached: Overrides = defaults, lastStored: string | null | undefined;
const listeners = new Set<() => void>();

// A local host keeps shortcuts with the person's other settings; a browser-only
// Studio keeps them in this browser. Once a host answers, storage is not read.
let host: ((next: Overrides) => void) | undefined;

function validBindings(saved: unknown): Overrides {
  const next: Partial<Record<StudioShortcutId, string>> = {};
  for (const id of ids) {
    const chord = (saved as Record<string, unknown> | null | undefined)?.[id];
    if (typeof chord === 'string') next[id] = chord;
  }
  return ids.some(id => next[id] !== undefined && shortcutIssue(id, next[id], next)) ? defaults : next;
}

/** Adopts the host's saved shortcuts and sends later changes to it. */
export function applyHostShortcuts(saved: unknown, save: (next: Overrides) => void) {
  host = save;
  const next = validBindings(saved);
  if (JSON.stringify(next) === JSON.stringify(cached)) return;
  cached = next;
  notify();
}

function readBindings(): Overrides {
  if (host) return cached;
  // Studio projects share one browser origin. Keep this outside project data.
  let raw: string | null;
  try { raw = localStorage.getItem(preference); }
  catch { return cached; }
  if (raw === lastStored) return cached;
  lastStored = raw;
  try {
    if (raw === null) return cached = defaults;
    cached = validBindings(JSON.parse(raw));
  } catch { cached = defaults; }
  return cached;
}

const notify = () => { for (const listener of listeners) listener(); };
const storageChanged = (event: StorageEvent) => { if (event.key === preference || event.key === null) notify(); };
function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener('storage', storageChanged);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener('storage', storageChanged);
  };
}

const serverBindings = () => defaults;
export const useStudioShortcutBindings = () => useSyncExternalStore(subscribe, readBindings, serverBindings);

function saveBindings(next: Overrides) {
  if (host) { cached = next; notify(); host(next); return; }
  try {
    const raw = Object.keys(next).length ? JSON.stringify(next) : null;
    if (raw === null) localStorage.removeItem(preference);
    else localStorage.setItem(preference, raw);
    lastStored = raw;
  } catch { /* Keep the choice in this tab if storage is unavailable. */ }
  cached = next;
  notify();
}

export function changeStudioShortcut(id: StudioShortcutId, chord?: string) {
  const current = readBindings();
  const keys = studioShortcutActions[id].keys;
  // Re-entering the only displayed default also restores its legacy aliases,
  // unless another action currently owns one of those aliases.
  const restore = chord === undefined || keys.length === 1 && keys[0] === chord;
  const defaultIssue = restore ? shortcutIssue(id, undefined, current) : undefined;
  if (restore && !defaultIssue) chord = undefined;
  const issue = chord === undefined ? defaultIssue : shortcutIssue(id, chord, current);
  if (issue) return issue;
  if (chord === current[id]) return;
  const next = {...current};
  if (chord === undefined) delete next[id];
  else next[id] = chord;
  saveBindings(next);
}

export const resetStudioShortcuts = () => saveBindings(defaults);
