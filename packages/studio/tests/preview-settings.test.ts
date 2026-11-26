// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { defaultPreviewSettings, previewFramesPerSecond, previewSettingsPreference, readPreviewSettings, savePreviewSettings } from '../src/studio/preview-settings.js';
import { framePlaybackPreference, readFramePlaybackPreference } from '../src/studio/preview-playback.js';

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
it('defaults frame-by-frame playback off and restores only an explicit opt-in', () => {
  expect(readFramePlaybackPreference()).toBe(false);
  for (const value of ['false', '', 'null', '1', 'invalid']) {
    localStorage.setItem(framePlaybackPreference, value);
    expect(readFramePlaybackPreference()).toBe(false);
  }
  localStorage.setItem(framePlaybackPreference, 'true');
  expect(readFramePlaybackPreference()).toBe(true);
  localStorage.setItem(framePlaybackPreference, 'false');
  expect(readFramePlaybackPreference()).toBe(false);
});
it('restores preview preferences independently of the project and existing playback preference', () => {
  localStorage.setItem('mh.studio.frame-playback', 'false');
  expect(readPreviewSettings()).toEqual(defaultPreviewSettings);
  const settings = { ...defaultPreviewSettings, resolution: .25, frameRate: 8, doubleBuffered: true, loopPlayback: false } as const;
  savePreviewSettings(settings);
  expect(readPreviewSettings()).toEqual(settings);
  expect(localStorage.getItem('mh.studio.frame-playback')).toBe('false');
});
it('ignores malformed or unsupported stored values', () => {
  for (const value of ['{', 'null', '{"resolution":0,"frameRate":60}', '{"resolution":".5","frameRate":"8"}']) {
    localStorage.setItem(previewSettingsPreference, value);
    expect(readPreviewSettings()).toEqual(defaultPreviewSettings);
  }
  localStorage.setItem(previewSettingsPreference, '{"resolution":0.5,"frameRate":null}');
  expect(readPreviewSettings()).toEqual({ ...defaultPreviewSettings, resolution: .5 });
});
it('keeps usable defaults when browser storage is unavailable', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  expect(readPreviewSettings()).toEqual(defaultPreviewSettings);
  expect(readFramePlaybackPreference()).toBe(false);
  expect(() => savePreviewSettings({ ...defaultPreviewSettings, resolution: .5, frameRate: 15 })).not.toThrow();
});
it('defaults old preferences to a single scene and accepts only an explicit boolean opt-in',()=>{
  for(const value of [undefined,false,'true',1,null]){
    localStorage.setItem(previewSettingsPreference,JSON.stringify({resolution:.5,frameRate:15,doubleBuffered:value}));
    expect(readPreviewSettings()).toEqual({...defaultPreviewSettings,resolution:.5,frameRate:15});
  }
  savePreviewSettings({...defaultPreviewSettings,doubleBuffered:true});
  expect(readPreviewSettings().doubleBuffered).toBe(true);
  savePreviewSettings({...readPreviewSettings(),doubleBuffered:false});
  expect(readPreviewSettings().doubleBuffered).toBe(false);
});
it('defaults earlier preferences and invalid loop values to looping', () => {
  for (const loopPlayback of [undefined, null, 'false', 0, true]) {
    localStorage.setItem(previewSettingsPreference, JSON.stringify({ loopPlayback }));
    expect(readPreviewSettings().loopPlayback).toBe(true);
  }
});
it('caps preview requests at the project frame rate without changing it', () => {
  expect(previewFramesPerSecond(60, 'project')).toBe(60);
  expect(previewFramesPerSecond(60, 8)).toBe(8);
  expect(previewFramesPerSecond(24, 30)).toBe(24);
  expect(previewFramesPerSecond(6, 8)).toBe(6);
});
