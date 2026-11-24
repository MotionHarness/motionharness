// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {CommunityProvider, DetailPage, SubmissionFields, normalizeSubmissionMetadata, type CommunityClient, type TemplateDetail} from '../src/template-community/index.js';

const detail: TemplateDetail = {
  id: 'qXD96Wq4', versionId: 'R9ipT3mn', versionNumber: 2, title: 'Motion sample', author: '', description: '',
  projectType: 'standard', coverUrl: '', license: 'CC BY 4.0', attribution: '', externalSourceUrl: null,
  sourceSha256: 'a'.repeat(64), runtimeManifestSha256: 'b'.repeat(64),
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('shows the account author as read-only and preserves attribution on older drafts', () => {
  const value = {title:'Older draft',description:'',license:'MIT',attribution:'Existing source credit'};
  const change = vi.fn();
  render(<CommunityProvider siteOrigin="https://motionharness.top" locale="zh-CN">
    <SubmissionFields value={value} authorName="发布账号" onChange={change}/>
  </CommunityProvider>);
  expect(screen.getByText('发布账号').tagName).toBe('STRONG');
  expect(screen.queryByRole('textbox', {name:/署名/})).toBeNull();
  fireEvent.change(screen.getByRole('textbox', {name:'模板标题'}), {target:{value:'New title'}});
  expect(change).toHaveBeenCalledWith('title','New title');
  expect(normalizeSubmissionMetadata({...value,title:'New title'}).attribution).toBe('Existing source credit');
});

it('retains the requirements for a fixed template and ignores a VMG grant from a retired login', async () => {
  let resolveGrant!: (value: Awaited<ReturnType<CommunityClient['download']>>) => void;
  let signal: AbortSignal | undefined;
  const grant: CommunityClient['download'] = (_, options) => {
    signal = options.signal;
    return new Promise(resolve => { resolveGrant = resolve; });
  };
  const client = {
    template: async () => detail,
    favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []}),
    download: grant,
  } as unknown as CommunityClient;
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
  await act(async () => resolveGrant({url: 'https://example.com/retired.vmg'}));
  expect(clickAnchor).not.toHaveBeenCalled();
  expect(screen.queryByText('重新打开下载')).toBeNull();
  expect((screen.getByRole('textbox', {name: '你想怎么改？'}) as HTMLTextAreaElement).value).toBe('改成蓝色');
});

it('places host primary actions before the requirements and host extras after the built-in actions', async () => {
  const client = {template: async () => detail, favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []})} as unknown as CommunityClient;
  render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} account={null}
      renderPrimary={template => <a href={`/edit/${template.id}`}>primary action</a>}
      renderExtra={() => <button>extra action</button>}/>
  </CommunityProvider>);
  const primary = await screen.findByRole('link', {name: 'primary action'});
  const requirements = screen.getByRole('textbox', {name: '你想怎么改？'});
  const extra = screen.getByRole('button', {name: 'extra action'});
  expect(primary.getAttribute('href')).toBe('/edit/qXD96Wq4');
  expect(primary.compareDocumentPosition(requirements) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(requirements.compareDocumentPosition(extra) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('links fixed versions by number and accepts only short template and version IDs', async () => {
  const {isTemplateId, matchesVersion, parseTemplateDetail, templateLink, fixedTemplateUrl} = await import('../src/template-community/index.js');
  expect(templateLink('qXD96Wq4', 3)).toBe('/templates/t/qXD96Wq4/?version=3');
  expect(templateLink('qXD96Wq4')).toBe('/templates/t/qXD96Wq4/');
  expect(fixedTemplateUrl('qXD96Wq4', 1, 'https://motionharness.top')).toBe('https://motionharness.top/templates/t/qXD96Wq4/?version=1');
  const version = {versionId: 'R9ipT3mn', versionNumber: 2};
  expect(['2', 'R9ipT3mn'].map(value => matchesVersion(value, version))).toEqual([true, true]);
  expect(['1', '02', 'other'].map(value => matchesVersion(value, version))).toEqual([false, false, false]);
  const old = '6f1c2a4e-0d7b-4c11-9a9e-1b2c3d4e5f60';
  expect(isTemplateId(old)).toBe(false);
  expect(matchesVersion(old, {versionId: old, versionNumber: 2})).toBe(false);
  expect(parseTemplateDetail(new URL(`https://motionharness.top/templates/t/${old}/`))).toBeUndefined();
  expect(parseTemplateDetail(new URL(`https://motionharness.top/templates/t/qXD96Wq4/?version=${old}`))).toBeUndefined();
  expect(parseTemplateDetail(new URL('https://motionharness.top/templates/t/qXD96Wq4/?version=R9ipT3mn'))).toEqual({templateId:'qXD96Wq4',versionId:'R9ipT3mn'});
});

it('builds the Agent handoff and detail links from the version number', async () => {
  const client = {template: async () => detail, favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []})} as unknown as CommunityClient;
  const writeText = vi.fn<Clipboard['writeText']>(async () => {});
  Object.assign(navigator, {clipboard: {writeText}});
  render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} account={null}/>
  </CommunityProvider>);
  fireEvent.click(await screen.findByRole('button', {name: '复制给 Agent'}));
  await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
  expect(writeText.mock.lastCall?.[0]).toContain('https://motionharness.com/templates/t/qXD96Wq4/?version=2');
  expect(writeText.mock.lastCall?.[0]).not.toContain(detail.versionId);
});
