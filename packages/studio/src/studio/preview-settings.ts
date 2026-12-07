export const previewResolutions = [1, .5, .25] as const;
export const previewFrameRates = ['project', 30, 15, 8] as const;
export const previewPlaybackRates = [0.5, 1, 1.5, 2, 3] as const;
export type PreviewPlaybackRate = typeof previewPlaybackRates[number];
export type PreviewPlaybackMode = PreviewPlaybackRate | 'sequential';
export const defaultPreviewPlaybackRate: PreviewPlaybackRate = 1;
export interface PreviewSettings {
  resolution: typeof previewResolutions[number];
  frameRate: typeof previewFrameRates[number];
  doubleBuffered: boolean;
  loopPlayback: boolean;
}
export const defaultPreviewSettings: PreviewSettings = {
  resolution: 1, frameRate: 'project', doubleBuffered: false, loopPlayback: true,
};
export const previewSettingsPreference = 'mh.studio.preview-settings';

export function readPreviewSettings(): PreviewSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(previewSettingsPreference) ?? 'null');
    return {
      resolution: previewResolutions.includes(saved?.resolution) ? saved.resolution : defaultPreviewSettings.resolution,
      frameRate: previewFrameRates.includes(saved?.frameRate) ? saved.frameRate : defaultPreviewSettings.frameRate,
      doubleBuffered: saved?.doubleBuffered === true,
      loopPlayback: saved?.loopPlayback !== false,
    };
  } catch { return { ...defaultPreviewSettings }; }
}

export function savePreviewSettings(settings: PreviewSettings) {
  try { localStorage.setItem(previewSettingsPreference, JSON.stringify(settings)); } catch { /* Keep the session setting when storage is unavailable. */ }
}

export function previewFramesPerSecond(projectFps: number, frameRate: PreviewSettings['frameRate']) {
  return frameRate === 'project' ? projectFps : Math.min(projectFps, frameRate);
}
