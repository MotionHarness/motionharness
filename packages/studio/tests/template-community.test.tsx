// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {CommunityProvider, DetailPage, type HubClient, type TemplateDetail} from '../src/template-community/index.js';

const detail: TemplateDetail = {
  id: 'sample', versionId: 'sample-v2', versionNumber: 2, title: 'Motion sample', author: '', description: '',
  projectType: 'standard', coverUrl: '', license: 'CC BY 4.0', attribution: '', externalSourceUrl: null,
  sourceSha256: 'a'.repeat(64), runtimeManifestSha256: 'b'.repeat(64), studioAvailable: false,
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('retains the requirements for a fixed template and ignores a VMG grant from a retired login', async () => {
  let resolveGrant!: (value: Awaited<ReturnType<HubClient['download']>>) => void;
  let signal: AbortSignal | undefined;
  const grant: HubClient['download'] = (_, options) => {
    signal = options.signal;
    return new Promise(resolve => { resolveGrant = resolve; });
  };
  const client = {
    template: async () => detail,
    favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []}),
    download: grant,
  } as unknown as HubClient;
  const clickAnchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const requirements = new Map<string, string>();
  const view = (identityKey: string) => <CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN"
    readRequirements={link => requirements.get(link)} saveRequirements={(link, text) => requirements.set(link, text)}>
    <DetailPage client={client} templateId={detail.id} versionId={detail.versionId} account={{userId: 'same', identityKey}}/>
  </CommunityProvider>;
  const {rerender} = render(view('old-login'));
  const input = await screen.findByRole('textbox', {name: '你想怎么改？'});
  fireEvent.change(input, {target: {value: '改成蓝色'}});
  fireEvent.click(screen.getByText('更多操作'));
  fireEvent.click(screen.getByRole('button', {name: '下载原始模板 .vmg'}));
  expect(resolveGrant).toBeTypeOf('function');

  rerender(view('new-login'));
  expect(signal?.aborted).toBe(true);
  await act(async () => resolveGrant({url: 'https://example.com/retired.vmg', expiresAt: 999}));
  expect(clickAnchor).not.toHaveBeenCalled();
  expect(screen.queryByText('重新打开下载')).toBeNull();
  expect((screen.getByRole('textbox', {name: '你想怎么改？'}) as HTMLTextAreaElement).value).toBe('改成蓝色');
});
