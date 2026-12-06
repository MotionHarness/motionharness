// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {createTemplateExperience, type TemplatePreviewState} from '@motionharness/core/template-preview';
import {createNetworkBall} from '@motionharness/ui/network-ball';
import {UiProvider} from '@motionharness/ui/provider';
import {CatalogPage, CommunityProvider, DetailPage, Experience, SubmissionFields, TemplateTile, normalizeSubmissionMetadata, submissionMetadataReady, submissionTargets, type CommunityClient, type DetailAccount, type RuntimePreview, type TemplateDetail} from '../src/template-community/index.js';

vi.mock('@motionharness/core/template-preview', () => ({createTemplateExperience: vi.fn()}));
vi.mock('@motionharness/ui/network-ball', () => ({createNetworkBall: vi.fn()}));

const detail: TemplateDetail = {
  id: 'qXD96Wq4', versionId: 'R9ipT3mn', versionNumber: 2, title: 'Motion sample', author: '', description: '',
  projectType: 'standard', coverUrl: '', license: 'CC BY 4.0', attribution: '', externalSourceUrl: null,
  sourceSha256: 'a'.repeat(64), runtimeManifestSha256: 'b'.repeat(64),
};

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); history.replaceState(null, '', '/'); });

it('keeps one mask through the runtime fetch and first frame, then leaves it off while seeking and restores it on retry', async () => {
  const settings = {width: 800, height: 450, fps: 30, duration: 2};
  const preview: RuntimePreview = {
    versionId: detail.versionId, manifestSha256: detail.runtimeManifestSha256, runtimeBase: 'https://preview.example/runtime/',
    context: {format: 'mh-template-runtime', version: 1, projectType: 'standard', sourceSha256: detail.sourceSha256,
      toolchainDigest: 'sha256:' + 'c'.repeat(64), buildId: 'd'.repeat(64), entry: 'experience.html', cover: 'cover.png', frame: 'frame.html',
      styles: [], assets: [], settings, config: {version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'scene.js', ...settings}},
  };
  let provideRuntime!: (value: RuntimePreview) => void;
  const load = vi.fn(() => new Promise<RuntimePreview>(resolve => { provideRuntime = resolve; }));
  let state: TemplatePreviewState = {ready: false, playing: false, time: 0, revision: 0};
  let notify: (() => void) | undefined;
  const publish = (next: Partial<TemplatePreviewState>) => { state = {...state, ...next}; notify?.(); };
  const play = vi.fn(() => publish({playing: true}));
  const seek = vi.fn((time: number) => publish({time, playing: false, ready: false}));
  const dispose = vi.fn();
  vi.mocked(createTemplateExperience).mockReturnValue({
    getSnapshot: () => state, subscribe(listener) { notify = listener; return () => { notify = undefined; }; },
    play, seek, dispose, pause: vi.fn(), retry: vi.fn(),
  });
  const ball = {update: vi.fn(), destroy: vi.fn()};
  vi.mocked(createNetworkBall).mockReturnValue(ball);

  const {container} = render(<CommunityProvider locale="zh-CN" siteOrigin="https://example.com"><Experience title="Sample" load={load}/></CommunityProvider>);
  fireEvent.click(screen.getByRole('button', {name: '开始体验'}));
  const stage = within(container.querySelector<HTMLElement>('.hub-experience-stage')!);
  const initialMask = stage.getByRole('status');
  expect(initialMask.textContent).toBe('正在准备完整画面…');
  expect(ball.update).toHaveBeenCalledWith('loading', false, false);
  expect(createTemplateExperience).not.toHaveBeenCalled();

  await act(async () => provideRuntime(preview));
  await vi.waitFor(() => expect(createTemplateExperience).toHaveBeenCalledTimes(1));
  expect(stage.getByRole('status')).toBe(initialMask);
  expect(container.querySelector('.hub-experience-frame')?.hasAttribute('inert')).toBe(true);
  expect(screen.getByRole('button', {name: '播放体验'})).toHaveProperty('disabled', true);
  expect(play).not.toHaveBeenCalled();

  await act(async () => publish({ready: true}));
  expect(screen.queryByText('正在准备完整画面…')).toBeNull();
  expect(container.querySelector('.hub-experience-frame')?.hasAttribute('inert')).toBe(false);
  expect(ball.destroy).toHaveBeenCalledTimes(1);
  expect(play).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole('slider', {name: '体验时间'}), {target: {value: '1'}});
  expect(seek).toHaveBeenCalledWith(1);
  expect(screen.queryByText('正在准备完整画面…')).toBeNull();

  await act(async () => publish({error: 'Preview failed'}));
  expect(screen.getByRole('alert').textContent).toContain('体验未能完成加载');
  fireEvent.click(screen.getByRole('button', {name: '重试体验'}));
  expect(stage.getByRole('status').textContent).toBe('正在准备完整画面…');
  expect(load).toHaveBeenCalledTimes(2);
  expect(dispose).toHaveBeenCalledTimes(1);
});

it('offers each template once at its newest title and leaves withdrawn templates out', () => {
  expect(submissionTargets([
    {templateId:'qXD96Wq4', title:'Old title', versionNumber:1, templateVisibility:'listed'},
    {templateId:'qXD96Wq4', title:'New title', versionNumber:2, templateVisibility:'listed'},
    {templateId:'R9ipT3mn', title:'Withdrawn', versionNumber:3, templateVisibility:'withdrawn'},
    {templateId:'R9ipT3mn', title:'Withdrawn', versionNumber:1},
    {templateId:'Lm4kP2qa', title:'Pending', versionNumber:1},
  ])).toEqual([
    {templateId:'qXD96Wq4', title:'New title', version:2},
    {templateId:'Lm4kP2qa', title:'Pending', version:1},
  ]);
});

it('shows the account author as read-only and preserves attribution on older drafts', () => {
  const value = {title:'Older draft',description:'',license:'MIT',attribution:'Existing source credit'};
  const change = vi.fn();
  render(<UiProvider><CommunityProvider siteOrigin="https://motionharness.top" locale="zh-CN">
    <SubmissionFields value={value} authorName="发布账户" onChange={change}/>
  </CommunityProvider></UiProvider>);
  expect(screen.getByText('发布账户').tagName).toBe('STRONG');
  expect(screen.queryByRole('textbox', {name:/署名/})).toBeNull();
  expect(screen.getByRole('combobox', {name: '模板用途'}).textContent).toBe('请选择用途');
  fireEvent.change(screen.getByRole('textbox', {name:'模板标题'}), {target:{value:'New title'}});
  expect(change).toHaveBeenCalledWith('title','New title');
  expect(normalizeSubmissionMetadata({...value,title:'New title'}).attribution).toBe('Existing source credit');
});

it('asks the author for one purpose and one to three styles before the metadata is ready', () => {
  const base = {title: 'A title', description: '', license: 'MIT', attribution: ''};
  expect(submissionMetadataReady(base)).toBe(false);
  expect(submissionMetadataReady({...base, purpose: 'data'})).toBe(false);
  expect(submissionMetadataReady({...base, styles: ['dark']})).toBe(false);
  expect(submissionMetadataReady({...base, purpose: 'data', styles: ['dark']})).toBe(true);
  expect(submissionMetadataReady({...base, purpose: 'data', styles: ['dark', 'tech', 'glow']})).toBe(true);
  expect(submissionMetadataReady({...base, purpose: 'data', styles: ['dark', 'tech', 'glow', 'pop']})).toBe(false);
  expect(submissionMetadataReady({...base, purpose: 'data', styles: ['dark', 'dark']})).toBe(false);

  const change = vi.fn();
  render(<UiProvider><CommunityProvider siteOrigin="https://motionharness.top" locale="zh-CN">
    <SubmissionFields value={{...base, purpose: 'data', styles: ['dark', 'tech', 'glow']}} onChange={change}/>
  </CommunityProvider></UiProvider>);
  const purpose = screen.getByRole('combobox', {name: '模板用途'});
  expect(purpose.textContent).toBe('数据图表');
  expect(purpose.getAttribute('aria-required')).toBe('true');
  fireEvent.keyDown(purpose, {key: 'ArrowDown'});
  fireEvent.click(screen.getByRole('option', {name: '音乐节拍'}));
  expect(change).toHaveBeenCalledWith('purpose', 'music');
  // Three styles are chosen: the others wait until one is cleared.
  expect(screen.getByRole('checkbox', {name: '像素游戏'})).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('checkbox', {name: '科技未来'}));
  expect(change).toHaveBeenLastCalledWith('styles', ['dark', 'glow']);
});

it('ignores a VMG grant from a retired login and exposes download without folding', async () => {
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
  const view = (identityKey: string) => <CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} versionId={detail.versionId} account={{userId: 'same', identityKey}}/>
  </CommunityProvider>;
  const {rerender} = render(view('old-login'));
  fireEvent.click(await screen.findByRole('button', {name: '下载原始模板 .vmg'}));
  expect(resolveGrant).toBeTypeOf('function');

  rerender(view('new-login'));
  expect(signal?.aborted).toBe(true);
  await act(async () => resolveGrant({url: 'https://example.com/retired.vmg'}));
  expect(clickAnchor).not.toHaveBeenCalled();
  expect(screen.queryByText('重新打开下载')).toBeNull();
  expect(screen.queryByRole('textbox', {name: '你想怎么改？'})).toBeNull();
});

it('places style handoff first, host secondary and project import in one row, and host extras last', async () => {
  const client = {template: async () => detail, favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []})} as unknown as CommunityClient;
  render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} account={null}
      renderSecondary={template => <a href={`/edit/${template.id}`}>secondary action</a>}
      renderExtra={() => <button>extra action</button>}/>
  </CommunityProvider>);
  const copyStyle = await screen.findByRole('button', {name: '以该风格继续创作'});
  const secondary = screen.getByRole('link', {name: 'secondary action'});
  const copyAgent = screen.getByRole('button', {name: '使用该模板建立工程'});
  const download = screen.getByRole('button', {name: '下载原始模板 .vmg'});
  const extra = screen.getByRole('button', {name: 'extra action'});
  expect(secondary.getAttribute('href')).toBe('/edit/qXD96Wq4');
  expect(copyStyle.compareDocumentPosition(secondary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(secondary.compareDocumentPosition(copyAgent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(copyAgent.compareDocumentPosition(download) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(download.compareDocumentPosition(extra) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText(/尚未安装 MotionHarness/)).toBeNull();
  expect(screen.queryByRole('button', {name: '创建本地工程并打开…'})).toBeNull();
});

it('links fixed versions by number and accepts only short template and version IDs', async () => {
  const {isTemplateId, matchesVersion, parseTemplateDetail, templateLink, fixedTemplateUrl} = await import('../src/template-community/index.js');
  expect(templateLink('qXD96Wq4', 3)).toBe('/templates/t/qXD96Wq4/?version=3');
  expect(templateLink('qXD96Wq4')).toBe('/templates/t/qXD96Wq4/');
  expect(fixedTemplateUrl('qXD96Wq4', 1, 'https://motionharness.top')).toBe('https://motionharness.top/templates/t/qXD96Wq4/?version=1');
  expect(fixedTemplateUrl('qXD96Wq4', 1, '')).toBe(`${location.origin}/templates/t/qXD96Wq4/?version=1`);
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

it('builds clean style and template-import handoffs without embedding install instructions', async () => {
  const client = {template: async () => detail, favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []})} as unknown as CommunityClient;
  const writeText = vi.fn<Clipboard['writeText']>(async () => {});
  Object.assign(navigator, {clipboard: {writeText}});
  render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} account={null}/>
  </CommunityProvider>);
  fireEvent.click(await screen.findByRole('button', {name: '以该风格继续创作'}));
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.lastCall?.[0]).toContain('mh hub preview "https://motionharness.com/templates/t/qXD96Wq4/?version=2" --contact-sheet');
  expect(writeText.mock.lastCall?.[0]).toContain('mh-style');
  expect(writeText.mock.lastCall?.[0]).not.toContain('npm install');
  expect(writeText.mock.lastCall?.[0]).not.toContain(detail.versionId);

  fireEvent.click(screen.getByRole('button', {name: '使用该模板建立工程'}));
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  expect(writeText.mock.lastCall?.[0]).toContain('mh hub import "https://motionharness.com/templates/t/qXD96Wq4/?version=2"');
  expect(writeText.mock.lastCall?.[0]).not.toContain('npm install');

  fireEvent.click(await screen.findByRole('button', {name: '复制安装指令'}));
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
  expect(writeText.mock.lastCall?.[0]).toContain('npm install -g @motionharness/cli');
});

it('displays favoriteCount in accessible label and updates count optimistically on toggle', async () => {
  const favorite = vi.fn(async (_id: string, next: boolean) => next);
  const client = {
    template: async () => ({...detail, favoriteCount: 2}),
    favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []}),
    favorite,
  } as unknown as CommunityClient;
  render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} account={{userId: 'same', identityKey: 'k1'}}/>
  </CommunityProvider>);
  const btn = await screen.findByRole('button', {name: '收藏模板 (2)'});
  await vi.waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(btn);
  await screen.findByRole('button', {name: '取消收藏 (3)'});
  fireEvent.click(screen.getByRole('button', {name: '取消收藏 (3)'}));
  await screen.findByRole('button', {name: '收藏模板 (2)'});
});

it('keeps Detail mounted when the initial session resolves from undefined, and remounts only when the account changes', async () => {
  const client = {
    template: vi.fn(async () => detail),
    catalog: vi.fn(async () => ({items: [], nextCursor: null})),
    favorites: vi.fn(async () => ({userId: 'same', items: [], unavailableTemplateIds: []})),
  } as unknown as CommunityClient;
  const view = (account: DetailAccount) => <CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} versionId={detail.versionId} account={account}/>
  </CommunityProvider>;
  const {rerender} = render(view(undefined));
  const headingBefore = await screen.findByRole('heading', {name: 'Motion sample'});

  rerender(view({userId: 'same', identityKey: 'k1'}));
  await vi.waitFor(() => expect(client.favorites).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('heading', {name: 'Motion sample'})).toBe(headingBefore);
  expect(client.template).toHaveBeenCalledTimes(1);

  rerender(view({userId: 'other', identityKey: 'k2'}));
  expect(screen.getByRole('heading', {name: 'Motion sample'})).not.toBe(headingBefore);
});

it('waits for home before showing catalog sections and keeps previous cards while filters refresh', async () => {
  let resolveHome!: (value: {weeklyHot: TemplateDetail[]; featured: TemplateDetail[]; hasMoreFeatured: boolean}) => void;
  let resolveSecondCatalog!: (value: {items: TemplateDetail[]; nextCursor: string | null}) => void;
  const home = vi.fn(() => new Promise<{weeklyHot: TemplateDetail[]; featured: TemplateDetail[]; hasMoreFeatured: boolean}>(resolve => { resolveHome = resolve; }));
  const catalog = vi.fn()
    .mockResolvedValueOnce({items: [detail], nextCursor: null})
    .mockImplementationOnce(() => new Promise<{items: TemplateDetail[]; nextCursor: string | null}>(resolve => { resolveSecondCatalog = resolve; }));
  const client = {home, catalog} as unknown as CommunityClient;

  render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <CatalogPage client={client}/>
  </CommunityProvider>);
  expect(screen.getByRole('status').textContent).toContain('正在加载模板');
  expect(screen.queryByRole('heading', {name: '最新投稿'})).toBeNull();

  await act(async () => resolveHome({weeklyHot: [], featured: [], hasMoreFeatured: false}));
  await screen.findByRole('heading', {name: '最新投稿'});
  expect(screen.getByText('Motion sample')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', {name: 'Pro'}));
  await vi.waitFor(() => expect(catalog).toHaveBeenCalledTimes(2));
  expect(screen.getByText('Motion sample')).toBeTruthy();
  expect(document.querySelector('.hub-grid--refreshing')).not.toBeNull();

  await act(async () => resolveSecondCatalog({items: [{...detail, id: 'Lm4kP2qa', versionId: 'P2qaR9ip', title: 'Pro sample', projectType: 'pro'}], nextCursor: null}));
  await screen.findByText('Pro sample');
  expect(document.querySelector('.hub-grid--refreshing')).toBeNull();
});

it('shows a 250ms cover dwell bar, triggers hover preview only on the cover, fades the bar out once ready, and keeps one active instance', async () => {
  vi.useFakeTimers();
  let resolvePlay!: () => void;
  const playMock = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => new Promise<void>(resolve => { resolvePlay = resolve; }));
  const pauseMock = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const loadMock = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});

  const previewCard = {
    ...detail,
    coverUrl: 'https://preview.example/published/R9ipT3mn/cover.png',
    previewVideoUrl: 'https://preview.example/published/R9ipT3mn/preview.mp4',
  };
  const staticCard = {
    ...detail,
    id: 'Lm4kP2qa',
    versionId: 'P2qaR9ip',
    coverUrl: 'https://preview.example/published/Lm4kP2qa/cover.png',
  };
  const {container} = render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <div>
      <TemplateTile template={previewCard}/>
      <TemplateTile template={previewCard}/>
      <TemplateTile template={staticCard}/>
    </div>
  </CommunityProvider>);

  const cards = container.querySelectorAll<HTMLAnchorElement>('.hub-template-card');
  const covers = container.querySelectorAll<HTMLDivElement>('.hub-cover');
  const bodies = container.querySelectorAll<HTMLDivElement>('.hub-card-body');
  expect(cards).toHaveLength(3);
  expect(covers).toHaveLength(3);
  expect(container.querySelectorAll('video')).toHaveLength(0);
  expect(container.querySelectorAll('.hub-cover-dwell')).toHaveLength(0);

  // Hovering the card body (outside .hub-cover) never shows the dwell bar or mounts a video.
  fireEvent.pointerEnter(bodies[0], {pointerType: 'mouse'});
  fireEvent.mouseEnter(bodies[0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(cards[0].querySelector('.hub-cover-dwell')).toBeNull();
  expect(cards[0].querySelector('video')).toBeNull();

  // Templates without a preview video never show the dwell bar on cover hover.
  fireEvent.pointerEnter(covers[2], {pointerType: 'mouse'});
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(cards[2].querySelector('.hub-cover-dwell')).toBeNull();
  expect(cards[2].querySelector('video')).toBeNull();
  fireEvent.pointerLeave(covers[2]);

  // Brief cover hover (< 250ms) shows the dwell bar while hovering, then cancels cleanly on leave.
  fireEvent.pointerEnter(covers[0], {pointerType: 'mouse'});
  const briefBar = covers[0].querySelector<HTMLSpanElement>('.hub-cover-dwell');
  expect(briefBar).not.toBeNull();
  expect(briefBar?.getAttribute('data-state')).toBe('dwelling');
  expect(briefBar?.style.getPropertyValue('--hub-dwell-duration')).toBe('250ms');
  expect(covers[0].getAttribute('data-hover-preview')).toBe('dwelling');
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  fireEvent.pointerLeave(covers[0]);
  expect(covers[0].querySelector('.hub-cover-dwell')).toBeNull();
  expect(covers[0].getAttribute('data-hover-preview')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(container.querySelectorAll('video')).toHaveLength(0);

  // Dwell >= 250ms mounts muted looping video on card 0 only; bar stays full while waiting for first frame.
  fireEvent.pointerEnter(covers[0], {pointerType: 'mouse'});
  expect(covers[0].querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('dwelling');
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(cards[0].querySelectorAll('video')).toHaveLength(1);
  expect(cards[1].querySelectorAll('video')).toHaveLength(0);
  const waitingBar = covers[0].querySelector<HTMLSpanElement>('.hub-cover-dwell')!;
  expect(waitingBar).not.toBeNull();
  expect(waitingBar.getAttribute('data-state')).toBe('waiting');
  expect(waitingBar.className).not.toContain('hub-cover-dwell--done');
  expect(covers[0].getAttribute('data-hover-preview')).toBe('loading');
  const video0 = cards[0].querySelector<HTMLVideoElement>('video')!;
  expect(video0.getAttribute('src')).toBe(previewCard.previewVideoUrl);
  expect(video0.muted).toBe(true);
  expect(video0.loop).toBe(true);
  expect(video0.className).not.toContain('hub-cover-video--ready');
  expect(playMock).toHaveBeenCalledTimes(1);

  fireEvent.loadedData(video0);
  expect(video0.className).not.toContain('hub-cover-video--ready');
  expect(waitingBar.className).not.toContain('hub-cover-dwell--done');
  await act(async () => { resolvePlay(); });
  expect(video0.className).toContain('hub-cover-video--ready');
  expect(covers[0].getAttribute('data-hover-preview')).toBe('playing');
  expect(covers[0].querySelector('.hub-cover-dwell')?.className).toContain('hub-cover-dwell--done');
  expect(covers[0].querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('done');

  // Hovering a second card cover (even for the same template ID) immediately stops the first after 250ms.
  fireEvent.pointerEnter(covers[1], {pointerType: 'mouse'});
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(cards[0].querySelectorAll('video')).toHaveLength(0);
  expect(cards[0].querySelector('.hub-cover-dwell')).toBeNull();
  expect(cards[1].querySelectorAll('video')).toHaveLength(1);
  expect(pauseMock).toHaveBeenCalled();
  expect(loadMock).toHaveBeenCalled();

  // Leaving the cover before play() resolves tears down video and bar, and ignores stale play completion.
  fireEvent.pointerLeave(covers[1]);
  expect(cards[1].querySelectorAll('video')).toHaveLength(0);
  expect(cards[1].querySelector('.hub-cover-dwell')).toBeNull();
  await act(async () => { resolvePlay(); });
  expect(cards[1].querySelectorAll('video')).toHaveLength(0);
});

it('skips or stops hover dwell bar and preview for touch, visibility/blur, and video errors, while keeping explicit mouse hover under reduced motion', async () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});

  const previewCard = {
    ...detail,
    coverUrl: 'https://preview.example/published/R9ipT3mn/cover.png',
    previewVideoUrl: 'https://preview.example/published/R9ipT3mn/preview.mp4',
  };
  const {container} = render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <TemplateTile template={previewCard}/>
  </CommunityProvider>);
  const cover = container.querySelector<HTMLDivElement>('.hub-cover')!;

  // Touch never starts hover dwell or preview (including compatibility mouseEnter after touchStart).
  fireEvent.touchStart(cover);
  fireEvent.pointerDown(cover, {pointerType: 'touch'});
  fireEvent.pointerEnter(cover, {pointerType: 'touch'});
  fireEvent.mouseEnter(cover);
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(container.querySelector('video')).toBeNull();

  // Subsequent explicit mouse hover on cover still shows the dwell bar and plays preview even under reduced motion.
  const mouseEnter = () => {
    const event = new MouseEvent('pointerover', {bubbles: true});
    Object.defineProperty(event, 'pointerType', {value: 'mouse'});
    fireEvent(cover, event);
  };
  const matchMediaSpy = vi.fn().mockReturnValue({matches: true});
  vi.stubGlobal('matchMedia', matchMediaSpy);
  mouseEnter();
  expect(container.querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('dwelling');
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(container.querySelector('video')).not.toBeNull();
  fireEvent.pointerLeave(cover);
  expect(container.querySelector('video')).toBeNull();
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  matchMediaSpy.mockReturnValue({matches: false});

  // Window blur cancels pending dwell before 250ms and stops active hover preview.
  mouseEnter();
  expect(container.querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('dwelling');
  act(() => { window.dispatchEvent(new Event('blur')); });
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(container.querySelector('video')).toBeNull();

  mouseEnter();
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(container.querySelector('video')).not.toBeNull();
  act(() => { window.dispatchEvent(new Event('blur')); });
  expect(container.querySelector('video')).toBeNull();
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();

  // Document hidden via visibilitychange cancels pending dwell and stops active hover preview.
  mouseEnter();
  expect(container.querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('dwelling');
  Object.defineProperty(document, 'hidden', {value: true, configurable: true});
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  Object.defineProperty(document, 'hidden', {value: false, configurable: true});
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(container.querySelector('video')).toBeNull();

  mouseEnter();
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(container.querySelector('video')).not.toBeNull();
  Object.defineProperty(document, 'hidden', {value: true, configurable: true});
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(container.querySelector('video')).toBeNull();
  Object.defineProperty(document, 'hidden', {value: false, configurable: true});

  // Video error falls back cleanly to static cover and does not retry or show the dwell bar again.
  mouseEnter();
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  const video = container.querySelector('video')!;
  fireEvent.error(video);
  expect(container.querySelector('video')).toBeNull();
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  fireEvent.pointerLeave(cover);
  mouseEnter();
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(container.querySelector('video')).toBeNull();
  vi.unstubAllGlobals();
});

it('autoplays detail preview video once on entry, shows start experience after ended, and falls back on error or reduced motion', async () => {
  let resolvePlay!: () => void;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => new Promise<void>(resolve => { resolvePlay = resolve; }));
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

  const withVideo: TemplateDetail = {
    ...detail,
    coverUrl: 'https://preview.example/published/R9ipT3mn/cover.png',
    previewVideoUrl: 'https://preview.example/published/R9ipT3mn/preview.mp4',
  };
  const experienceRuntime = vi.fn();
  const client = {
    template: async () => withVideo,
    catalog: async () => ({items: [], nextCursor: null}),
    favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []}),
    experienceRuntime,
  } as unknown as CommunityClient;

  const {container, unmount} = render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} account={{userId: 'same', identityKey: 'k1'}}/>
  </CommunityProvider>);

  await screen.findByRole('heading', {name: 'Motion sample'});
  const video = container.querySelector<HTMLVideoElement>('.hub-experience-cover video.hub-experience-intro-video')!;
  expect(video).not.toBeNull();
  expect(video.getAttribute('src')).toBe(withVideo.previewVideoUrl);
  expect(video.muted).toBe(true);
  expect(video.loop).toBe(false);
  expect(screen.queryByRole('button', {name: '开始体验'})).toBeNull();
  expect(experienceRuntime).not.toHaveBeenCalled();

  fireEvent.loadedData(video);
  await act(async () => { resolvePlay(); });
  expect(video.className).toContain('hub-experience-intro-video--ready');

  fireEvent.ended(video);
  expect(container.querySelector('.hub-experience-cover video')).toBeNull();
  expect(screen.getByRole('button', {name: '开始体验'})).toBeTruthy();
  const replay = screen.getByRole('button', {name: '重播预览'});
  expect(replay).toBeTruthy();

  // Clicking replay starts the intro video again and hides both buttons until it finishes.
  fireEvent.click(replay);
  const replayed = container.querySelector<HTMLVideoElement>('.hub-experience-cover video.hub-experience-intro-video')!;
  expect(replayed).not.toBeNull();
  expect(screen.queryByRole('button', {name: '开始体验'})).toBeNull();
  expect(screen.queryByRole('button', {name: '重播预览'})).toBeNull();
  fireEvent.loadedData(replayed);
  await act(async () => { resolvePlay(); });
  expect(replayed.className).toContain('hub-experience-intro-video--ready');
  fireEvent.ended(replayed);
  expect(screen.getByRole('button', {name: '开始体验'})).toBeTruthy();
  expect(screen.getByRole('button', {name: '重播预览'})).toBeTruthy();

  // A media error hides the replay button while keeping start experience available.
  fireEvent.click(screen.getByRole('button', {name: '重播预览'}));
  fireEvent.error(container.querySelector<HTMLVideoElement>('.hub-experience-cover video')!);
  expect(screen.getByRole('button', {name: '开始体验'})).toBeTruthy();
  expect(screen.queryByRole('button', {name: '重播预览'})).toBeNull();

  unmount();

  // Autoplay block falls back immediately to showing start experience and keeps replay available.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValueOnce(new Error('NotAllowedError'));
  const view2 = render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} account={{userId: 'same', identityKey: 'k1'}}/>
  </CommunityProvider>);
  await screen.findByRole('button', {name: '开始体验'});
  expect(screen.getByRole('button', {name: '重播预览'})).toBeTruthy();
  expect(view2.container.querySelector('.hub-experience-cover video')).toBeNull();
  view2.unmount();

  // Reduced motion skips initial autoplay and shows both start experience and explicit replay.
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({matches: true}));
  const view3 = render(<CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN">
    <DetailPage client={client} templateId={detail.id} account={{userId: 'same', identityKey: 'k1'}}/>
  </CommunityProvider>);
  await screen.findByRole('button', {name: '开始体验'});
  expect(screen.getByRole('button', {name: '重播预览'})).toBeTruthy();
  expect(view3.container.querySelector('.hub-experience-cover video')).toBeNull();
  vi.unstubAllGlobals();
});

it('omits host-specific heading actions by default and renders a provided headingAction slot', async () => {
  const client = {
    home: vi.fn(async () => ({weeklyHot: [], featured: [], hasMoreFeatured: false})),
    catalog: vi.fn(async () => ({items: [], nextCursor: null})),
  } as unknown as CommunityClient;
  const {rerender} = render(<CommunityProvider siteOrigin="https://example.com" locale="zh-CN">
    <CatalogPage client={client}/>
  </CommunityProvider>);
  await screen.findByText('还没有公开模板');
  expect(document.querySelector('.hub-heading a[target="_blank"]')).toBeNull();

  rerender(<CommunityProvider siteOrigin="https://example.com" locale="zh-CN" headingAction={<a href="https://example.com/apply" target="_blank" rel="noopener noreferrer">Apply</a>}>
    <CatalogPage client={client}/>
  </CommunityProvider>);
  const link = document.querySelector<HTMLAnchorElement>('.hub-heading a[target="_blank"]');
  expect(link?.textContent).toBe('Apply');
  expect(link?.href).toBe('https://example.com/apply');
});
