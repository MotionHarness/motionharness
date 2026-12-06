// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PreviewSettingsMenu } from '../src/components/canvas/PreviewSettingsMenu.js';
import { ViewportControls } from '../src/components/canvas/ViewportControls.js';
import { PlaybackNotice } from '../src/components/workspace/PlaybackNotice.js';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { defaultPreviewSettings, type PreviewSettings } from '../src/studio/preview-settings.js';

const project = { width: 1920, height: 1080, fps: 60 };
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const open = () => fireEvent.keyDown(screen.getByRole('button', { name: '预览设置' }), { key: 'Enter' });
it('keeps quality and sequential playback together in the monitor settings, even when zoom controls collapse', async () => {
  function Controls() {
    const [settings, change] = useState<PreviewSettings>(defaultPreviewSettings), [sequential, changeSequential] = useState(true);
    return <><PlaybackNotice sequential={sequential} />
      <ViewportControls scale={1} hand={false} onHand={() => {}} onScale={() => {}} onFit={() => {}}
        settings={<PreviewSettingsMenu {...{ settings, change, sequential, changeSequential, project }} locked={false} />} />
      <output>{JSON.stringify(settings)}</output></>;
  }
  render(<Controls />, { wrapper: StudioThemeProvider });
  expect(within(screen.getByRole('note')).getByRole('button', { name: '关闭预览性能提示' })).toBeTruthy();
  expect(screen.getByRole('note').textContent).toContain('监视器右下角齿轮');
  fireEvent.click(screen.getByRole('button', { name: '收起监视器缩放控制' }));
  open();
  fireEvent.click(await screen.findByRole('menuitemradio', { name: '1/2 · 960 × 540' }));
  expect(screen.getByRole('status').textContent).toContain('"resolution":0.5');
  open(); fireEvent.click(await screen.findByRole('menuitemradio', { name: '8 fps' }));
  expect(screen.getByRole('status').textContent).toContain('"frameRate":8');
  open(); fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '逐帧慢放' }));
  expect(screen.getByRole('note').textContent).toContain('降低预览分辨率或帧率');
});
it('shows the effective rate for lower-FPS projects and locks all settings', async () => {
  const change = vi.fn(), changeSequential = vi.fn();
  render(<PreviewSettingsMenu settings={defaultPreviewSettings} {...{ change, changeSequential }} project={{ ...project, fps: 24 }} sequential locked />, { wrapper: StudioThemeProvider });
  open();
  expect((await screen.findByRole('menuitemradio', { name: /30 fps.*实际 24 fps/ })).getAttribute('aria-disabled')).toBe('true');
  for (const item of [...screen.getAllByRole('menuitemradio'), ...screen.getAllByRole('menuitemcheckbox')]) {
    expect(item.getAttribute('aria-disabled')).toBe('true'); fireEvent.click(item);
  }
  expect(change).not.toHaveBeenCalled(); expect(changeSequential).not.toHaveBeenCalled();
});
it('keeps monitoring advice in both the preview hint and the settings description', async () => {
  render(<><PlaybackNotice sequential canMuteAudio /><PreviewSettingsMenu settings={defaultPreviewSettings} change={() => {}} project={project} sequential changeSequential={() => {}} locked={false} canMuteAudio /></>, { wrapper: StudioThemeProvider });
  const advice = '如果预览非常卡顿，可以试着点击监听栏的喇叭按钮关闭声音。';
  expect(screen.getByRole('note').textContent).toContain(advice); open();
  expect((await screen.findByRole('menuitemcheckbox',{name:'逐帧慢放'})).title).toContain(advice);
});
it('uses one complete settings menu for both project types',async()=>{
  const change=vi.fn(),changeSequential=vi.fn();
  render(<PreviewSettingsMenu settings={defaultPreviewSettings} {...{project,change,changeSequential}} sequential={false} locked={false}/>,{wrapper:StudioThemeProvider});
  open();const item=await screen.findByRole('menuitemcheckbox',{name:'双缓冲预览'});
  expect(item.getAttribute('aria-checked')).toBe('false');
  expect(screen.getAllByRole('menuitemradio')).toHaveLength(7);
  expect(screen.queryByRole('menuitemcheckbox',{name:'循环播放'})).toBeNull();
  expect(screen.getByRole('menuitemcheckbox',{name:'逐帧慢放'}).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(item);expect(change).toHaveBeenCalledWith({...defaultPreviewSettings,doubleBuffered:true});
});

it('lets Pro turn off looping in the monitor settings', async () => {
  function Controls() {
    const [settings, change] = useState(defaultPreviewSettings);
    return <PreviewSettingsMenu {...{settings, change, project}} sequential={false} changeSequential={() => {}} locked={false} showLoopPlayback />;
  }
  render(<Controls />, {wrapper:StudioThemeProvider});
  open();
  let toggle=await screen.findByRole('menuitemcheckbox',{name:'循环播放'});
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  open();
  toggle=await screen.findByRole('menuitemcheckbox',{name:'循环播放'});
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});
