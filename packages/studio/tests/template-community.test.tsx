import {useState, type ComponentProps, type ReactNode} from 'react';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {createTemplateExperience, type TemplatePreviewState} from '@motionharness/core/template-preview';
import {createNetworkBall} from '@motionharness/ui/network-ball';
import {UiProvider} from '@motionharness/ui/provider';
import {CatalogPage, CommunityProvider, DetailPage, Experience, FavoritesPage, SubmissionFields, TemplateTile, consumeCrossPageHandoff, createCommunityViewCache, fixedTemplateUrl, isTemplateId, markCrossPageHandoff, matchesVersion, normalizeSubmissionMetadata, parseTemplateDetail, submissionMetadataReady, submissionTargets, templateLink, useSpaNavigation, type CommunityClient, type DetailAccount, type RuntimePreview, type TemplateCard, type TemplateDetail} from '../src/template-community/index.js';

vi.mock('@motionharness/core/template-preview', () => ({createTemplateExperience: vi.fn()}));
vi.mock('@motionharness/ui/network-ball', () => ({createNetworkBall: vi.fn()}));

const detail: TemplateDetail = {
  id: 'qXD96Wq4', versionId: 'R9ipT3mn', versionNumber: 2, title: 'Motion sample', author: '', description: '',
  projectType: 'standard', coverUrl: '', license: 'CC BY 4.0', attribution: '', externalSourceUrl: null,
  sourceSha256: 'a'.repeat(64), runtimeManifestSha256: 'b'.repeat(64),
};
const previewDetail: TemplateDetail = {
  ...detail,
  coverUrl: 'https://preview.example/published/R9ipT3mn/cover.png',
  previewVideoUrl: 'https://preview.example/published/R9ipT3mn/preview.mp4',
};
const makeCard = (overrides: Partial<TemplateCard> = {}): TemplateCard => ({
  id: 'qXD96Wq4', versionId: 'R9ipT3mn', versionNumber: 1, title: 'Sample', author: 'A',
  projectType: 'standard', coverUrl: 'https://example.com/1.png', favoriteCount: 0, ...overrides,
});
const makeClient = (overrides: Partial<Record<keyof CommunityClient, unknown>> = {}) => ({
  home: vi.fn(async () => ({weeklyHot: [], featured: [], hasMoreFeatured: false})),
  catalog: vi.fn(async () => ({items: [], nextCursor: null})),
  template: vi.fn(async () => detail),
  favorites: vi.fn(async () => ({userId: 'same', items: [], unavailableTemplateIds: []})),
  ...overrides,
}) as unknown as CommunityClient;
const wrap = (ui: ReactNode, props: Partial<ComponentProps<typeof CommunityProvider>> = {}, uiTheme?: 'light' | 'dark') => {
  const node = <CommunityProvider siteOrigin="https://motionharness.com" locale="zh-CN" {...props}>{ui}</CommunityProvider>;
  return uiTheme ? <UiProvider theme={uiTheme}>{node}</UiProvider> : node;
};
const renderCommunity = (ui: ReactNode, props?: Partial<ComponentProps<typeof CommunityProvider>>, uiTheme?: 'light' | 'dark') => render(wrap(ui, props, uiTheme));
const stubMedia = (playImpl?: () => Promise<void>) => ({
  play: vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(playImpl ?? (async () => {})),
  pause: vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {}),
  load: vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {}),
});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const setDocHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', {value: hidden, configurable: true});
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};

afterEach(() => { history.replaceState(null, '', '/'); });

it('keeps one mask through the runtime fetch and first frame, then leaves it off while seeking and restores it on retry', async () => {
  const settings = {width: 800, height: 450, fps: 30, duration: 2};
  const preview: RuntimePreview = {
    versionId: detail.versionId, manifestSha256: detail.runtimeManifestSha256, runtimeBase: 'https://preview.example/runtime/',
    context: {format: 'mh-template-runtime', version: 1, projectType: 'standard', sourceSha256: detail.sourceSha256,
      toolchainDigest: 'sha256:' + 'c'.repeat(64), buildId: 'd'.repeat(64), entry: 'experience.html', cover: 'cover.png', frame: 'frame.html',
      styles: [], assets: [], settings, config: {version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'scene.js', ...settings}},
  };
  let provideRuntime!: (value: RuntimePreview) => void, notify: (() => void) | undefined;
  const load = vi.fn(() => new Promise<RuntimePreview>(resolve => { provideRuntime = resolve; }));
  let state: TemplatePreviewState = {ready: false, playing: false, time: 0, revision: 0};
  const publish = (next: Partial<TemplatePreviewState>) => { state = {...state, ...next}; notify?.(); };
  const play = vi.fn(() => publish({playing: true})), seek = vi.fn((time: number) => publish({time, playing: false, ready: false})), dispose = vi.fn();
  vi.mocked(createTemplateExperience).mockReturnValue({
    getSnapshot: () => state, subscribe(listener) { notify = listener; return () => { notify = undefined; }; },
    play, seek, dispose, pause: vi.fn(), retry: vi.fn(),
  });
  const ball = {update: vi.fn(), destroy: vi.fn()};
  vi.mocked(createNetworkBall).mockReturnValue(ball);

  const {container} = renderCommunity(<Experience title="Sample" load={load}/>, {siteOrigin: 'https://example.com'});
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
  const value = {title:'Older draft',description:'',license:'MIT',attribution:'Existing source credit'}, change = vi.fn();
  renderCommunity(<SubmissionFields value={value} authorName="发布账户" onChange={change}/>, {siteOrigin: 'https://motionharness.top'}, 'light');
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
  renderCommunity(<SubmissionFields value={{...base, purpose: 'data', styles: ['dark', 'tech', 'glow']}} onChange={change}/>, {siteOrigin: 'https://motionharness.top'}, 'light');
  const purpose = screen.getByRole('combobox', {name: '模板用途'});
  expect(purpose.textContent).toBe('数据图表');
  expect(purpose.getAttribute('aria-required')).toBe('true');
  fireEvent.keyDown(purpose, {key: 'ArrowDown'});
  fireEvent.click(screen.getByRole('option', {name: '音乐节拍'}));
  expect(change).toHaveBeenCalledWith('purpose', 'music');
  expect(screen.getByRole('checkbox', {name: '像素游戏'})).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('checkbox', {name: '科技未来'}));
  expect(change).toHaveBeenLastCalledWith('styles', ['dark', 'glow']);
});

it('ignores a VMG grant from a retired login and exposes download without folding', async () => {
  let resolveGrant!: (value: Awaited<ReturnType<CommunityClient['download']>>) => void, signal: AbortSignal | undefined;
  const client = makeClient({download: ((_, options) => { signal = options.signal; return new Promise(resolve => { resolveGrant = resolve; }); }) as CommunityClient['download']});
  const clickAnchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const view = (identityKey: string) => wrap(<DetailPage client={client} templateId={detail.id} versionId={detail.versionId} account={{userId: 'same', identityKey}}/>);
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
  renderCommunity(<DetailPage client={makeClient()} templateId={detail.id} account={null}
    renderSecondary={template => <a href={`/edit/${template.id}`}>secondary action</a>}
    renderExtra={() => <button>extra action</button>}/>);
  const copyStyle = await screen.findByRole('button', {name: '以该风格继续创作'});
  const secondary = screen.getByRole('link', {name: 'secondary action'});
  const copyAgent = screen.getByRole('button', {name: '使用该模板建立工程'});
  const download = screen.getByRole('button', {name: '下载原始模板 .vmg'});
  const extra = screen.getByRole('button', {name: 'extra action'});
  expect(secondary.getAttribute('href')).toBe('/edit/qXD96Wq4');
  for (const [a, b] of [[copyStyle, secondary], [secondary, copyAgent], [copyAgent, download], [download, extra]]) {
    expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(screen.queryByText(/尚未安装 MotionHarness/)).toBeNull();
  expect(screen.queryByRole('button', {name: '创建本地工程并打开…'})).toBeNull();
});

it('links fixed versions by number and accepts only short template and version IDs', () => {
  expect(templateLink('qXD96Wq4', 3)).toBe('/templates/t/qXD96Wq4/?version=3');
  expect(templateLink('qXD96Wq4')).toBe('/templates/t/qXD96Wq4/');
  expect(fixedTemplateUrl('qXD96Wq4', 1, 'https://motionharness.top')).toBe('https://motionharness.top/templates/t/qXD96Wq4/?version=1');
  expect(fixedTemplateUrl('qXD96Wq4', 1, '')).toBe(`${location.origin}/templates/t/qXD96Wq4/?version=1`);
  const version = {versionId: 'R9ipT3mn', versionNumber: 2}, old = '6f1c2a4e-0d7b-4c11-9a9e-1b2c3d4e5f60';
  expect(['2', 'R9ipT3mn'].map(value => matchesVersion(value, version))).toEqual([true, true]);
  expect(['1', '02', 'other'].map(value => matchesVersion(value, version))).toEqual([false, false, false]);
  expect(isTemplateId(old)).toBe(false);
  expect(matchesVersion(old, {versionId: old, versionNumber: 2})).toBe(false);
  expect(parseTemplateDetail(new URL(`https://motionharness.top/templates/t/${old}/`))).toBeUndefined();
  expect(parseTemplateDetail(new URL(`https://motionharness.top/templates/t/qXD96Wq4/?version=${old}`))).toBeUndefined();
  expect(parseTemplateDetail(new URL('https://motionharness.top/templates/t/qXD96Wq4/?version=R9ipT3mn'))).toEqual({templateId:'qXD96Wq4',versionId:'R9ipT3mn'});
});

it('builds clean style and template-import handoffs without embedding install instructions', async () => {
  const writeText = vi.fn<Clipboard['writeText']>(async () => {});
  Object.assign(navigator, {clipboard: {writeText}});
  renderCommunity(<DetailPage client={makeClient()} templateId={detail.id} account={null}/>);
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
  const client = makeClient({template: async () => ({...detail, favoriteCount: 2}), favorite: vi.fn(async (_id: string, next: boolean) => next)});
  renderCommunity(<DetailPage client={client} templateId={detail.id} account={{userId: 'same', identityKey: 'k1'}}/>);
  const btn = await screen.findByRole('button', {name: '收藏模板 (2)'}) as HTMLButtonElement;
  await vi.waitFor(() => expect(btn.disabled).toBe(false));
  fireEvent.click(btn);
  await screen.findByRole('button', {name: '取消收藏 (3)'});
  fireEvent.click(screen.getByRole('button', {name: '取消收藏 (3)'}));
  await screen.findByRole('button', {name: '收藏模板 (2)'});
});

it('keeps Detail mounted when the initial session resolves from undefined, and remounts only when the account changes', async () => {
  const client = makeClient();
  const view = (account: DetailAccount) => wrap(<DetailPage client={client} templateId={detail.id} versionId={detail.versionId} account={account}/>);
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
  const catalog = vi.fn().mockResolvedValueOnce({items: [detail], nextCursor: null})
    .mockImplementationOnce(() => new Promise<{items: TemplateDetail[]; nextCursor: string | null}>(resolve => { resolveSecondCatalog = resolve; }));
  const client = makeClient({
    home: vi.fn(() => new Promise<{weeklyHot: TemplateDetail[]; featured: TemplateDetail[]; hasMoreFeatured: boolean}>(resolve => { resolveHome = resolve; })),
    catalog,
  });

  renderCommunity(<CatalogPage client={client}/>);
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
  const media = stubMedia(() => new Promise<void>(resolve => { resolvePlay = resolve; }));
  const staticCard = {...detail, id: 'Lm4kP2qa', versionId: 'P2qaR9ip', coverUrl: 'https://preview.example/published/Lm4kP2qa/cover.png'};
  const {container} = renderCommunity(<div><TemplateTile template={previewDetail}/><TemplateTile template={previewDetail}/><TemplateTile template={staticCard}/></div>);
  const cards = container.querySelectorAll<HTMLAnchorElement>('.hub-template-card');
  const covers = container.querySelectorAll<HTMLDivElement>('.hub-cover');
  const bodies = container.querySelectorAll<HTMLDivElement>('.hub-card-body');
  expect(cards).toHaveLength(3); expect(covers).toHaveLength(3);
  expect(container.querySelectorAll('video')).toHaveLength(0); expect(container.querySelectorAll('.hub-cover-dwell')).toHaveLength(0);

  fireEvent.pointerEnter(bodies[0], {pointerType: 'mouse'}); fireEvent.mouseEnter(bodies[0]);
  await advance(300);
  expect(cards[0].querySelector('.hub-cover-dwell')).toBeNull(); expect(cards[0].querySelector('video')).toBeNull();

  fireEvent.pointerEnter(covers[2], {pointerType: 'mouse'});
  await advance(300);
  expect(cards[2].querySelector('.hub-cover-dwell')).toBeNull(); expect(cards[2].querySelector('video')).toBeNull();
  fireEvent.pointerLeave(covers[2]);

  fireEvent.pointerEnter(covers[0], {pointerType: 'mouse'});
  const briefBar = covers[0].querySelector<HTMLSpanElement>('.hub-cover-dwell');
  expect(briefBar).not.toBeNull();
  expect(briefBar?.getAttribute('data-state')).toBe('dwelling');
  expect(briefBar?.style.getPropertyValue('--hub-dwell-duration')).toBe('250ms');
  expect(covers[0].getAttribute('data-hover-preview')).toBe('dwelling');
  await advance(200);
  fireEvent.pointerLeave(covers[0]);
  expect(covers[0].querySelector('.hub-cover-dwell')).toBeNull();
  expect(covers[0].getAttribute('data-hover-preview')).toBeNull();
  await advance(100);
  expect(container.querySelectorAll('video')).toHaveLength(0);

  fireEvent.pointerEnter(covers[0], {pointerType: 'mouse'});
  expect(covers[0].querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('dwelling');
  await advance(250);
  expect(cards[0].querySelectorAll('video')).toHaveLength(1); expect(cards[1].querySelectorAll('video')).toHaveLength(0);
  const waitingBar = covers[0].querySelector<HTMLSpanElement>('.hub-cover-dwell')!;
  expect(waitingBar).not.toBeNull();
  expect(waitingBar.getAttribute('data-state')).toBe('waiting');
  expect(waitingBar.className).not.toContain('hub-cover-dwell--done');
  expect(covers[0].getAttribute('data-hover-preview')).toBe('loading');
  const video0 = cards[0].querySelector<HTMLVideoElement>('video')!;
  expect(video0.getAttribute('src')).toBe(previewDetail.previewVideoUrl);
  expect(video0.muted).toBe(true); expect(video0.loop).toBe(true);
  expect(video0.className).not.toContain('hub-cover-video--ready');
  expect(media.play).toHaveBeenCalledTimes(1);

  fireEvent.loadedData(video0);
  expect(video0.className).not.toContain('hub-cover-video--ready');
  expect(waitingBar.className).not.toContain('hub-cover-dwell--done');
  await act(async () => { resolvePlay(); });
  expect(video0.className).toContain('hub-cover-video--ready');
  expect(covers[0].getAttribute('data-hover-preview')).toBe('playing');
  expect(covers[0].querySelector('.hub-cover-dwell')?.className).toContain('hub-cover-dwell--done');
  expect(covers[0].querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('done');

  fireEvent.pointerEnter(covers[1], {pointerType: 'mouse'});
  await advance(250);
  expect(cards[0].querySelectorAll('video')).toHaveLength(0); expect(cards[0].querySelector('.hub-cover-dwell')).toBeNull();
  expect(cards[1].querySelectorAll('video')).toHaveLength(1);
  expect(media.pause).toHaveBeenCalled(); expect(media.load).toHaveBeenCalled();

  fireEvent.pointerLeave(covers[1]);
  expect(cards[1].querySelectorAll('video')).toHaveLength(0); expect(cards[1].querySelector('.hub-cover-dwell')).toBeNull();
  await act(async () => { resolvePlay(); });
  expect(cards[1].querySelectorAll('video')).toHaveLength(0);
});

it('skips or stops hover dwell bar and preview for touch, visibility/blur, and video errors, while keeping explicit mouse hover under reduced motion', async () => {
  vi.useFakeTimers();
  stubMedia();
  const {container} = renderCommunity(<TemplateTile template={previewDetail}/>);
  const cover = container.querySelector<HTMLDivElement>('.hub-cover')!;

  fireEvent.touchStart(cover); fireEvent.pointerDown(cover, {pointerType: 'touch'});
  fireEvent.pointerEnter(cover, {pointerType: 'touch'}); fireEvent.mouseEnter(cover);
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  await advance(300);
  expect(container.querySelector('video')).toBeNull();

  const mouseEnter = () => {
    const event = new MouseEvent('pointerover', {bubbles: true});
    Object.defineProperty(event, 'pointerType', {value: 'mouse'});
    fireEvent(cover, event);
  };
  const matchMediaSpy = vi.fn().mockReturnValue({matches: true});
  vi.stubGlobal('matchMedia', matchMediaSpy);
  mouseEnter();
  expect(container.querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('dwelling');
  await advance(250);
  expect(container.querySelector('video')).not.toBeNull();
  fireEvent.pointerLeave(cover);
  expect(container.querySelector('video')).toBeNull(); expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  matchMediaSpy.mockReturnValue({matches: false});

  mouseEnter();
  expect(container.querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('dwelling');
  act(() => { window.dispatchEvent(new Event('blur')); });
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  await advance(300);
  expect(container.querySelector('video')).toBeNull();

  mouseEnter(); await advance(250);
  expect(container.querySelector('video')).not.toBeNull();
  act(() => { window.dispatchEvent(new Event('blur')); });
  expect(container.querySelector('video')).toBeNull(); expect(container.querySelector('.hub-cover-dwell')).toBeNull();

  mouseEnter();
  expect(container.querySelector('.hub-cover-dwell')?.getAttribute('data-state')).toBe('dwelling');
  setDocHidden(true); expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  setDocHidden(false); await advance(300);
  expect(container.querySelector('video')).toBeNull();

  mouseEnter(); await advance(250);
  expect(container.querySelector('video')).not.toBeNull();
  setDocHidden(true); expect(container.querySelector('video')).toBeNull();
  setDocHidden(false);

  mouseEnter(); await advance(250);
  fireEvent.error(container.querySelector('video')!);
  expect(container.querySelector('video')).toBeNull(); expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  fireEvent.pointerLeave(cover); mouseEnter();
  expect(container.querySelector('.hub-cover-dwell')).toBeNull();
  await advance(300);
  expect(container.querySelector('video')).toBeNull();
});

it('autoplays detail preview video once on entry, shows start experience after ended, and falls back on error or reduced motion', async () => {
  let resolvePlay!: () => void;
  const media = stubMedia(() => new Promise<void>(resolve => { resolvePlay = resolve; }));
  const experienceRuntime = vi.fn();
  const client = makeClient({template: async () => previewDetail, experienceRuntime});
  const renderDetail = () => renderCommunity(<DetailPage client={client} templateId={detail.id} account={{userId: 'same', identityKey: 'k1'}}/>);

  const {container, unmount} = renderDetail();
  await screen.findByRole('heading', {name: 'Motion sample'});
  const video = container.querySelector<HTMLVideoElement>('.hub-experience-cover video.hub-experience-intro-video')!;
  expect(video).not.toBeNull();
  expect(video.getAttribute('src')).toBe(previewDetail.previewVideoUrl);
  expect(video.muted).toBe(true); expect(video.loop).toBe(false);
  expect(screen.queryByRole('button', {name: '开始体验'})).toBeNull();
  expect(experienceRuntime).not.toHaveBeenCalled();

  await waitFor(() => expect(media.play).toHaveBeenCalledTimes(1));
  fireEvent.loadedData(video);
  await act(async () => { resolvePlay(); });
  expect(video.className).toContain('hub-experience-intro-video--ready');

  fireEvent.ended(video);
  expect(container.querySelector('.hub-experience-cover video')).toBeNull();
  expect(screen.getByRole('button', {name: '开始体验'})).toBeTruthy();
  const replay = screen.getByRole('button', {name: '重播预览'});
  expect(replay).toBeTruthy();

  fireEvent.click(replay);
  const replayed = container.querySelector<HTMLVideoElement>('.hub-experience-cover video.hub-experience-intro-video')!;
  expect(replayed).not.toBeNull();
  expect(screen.queryByRole('button', {name: '开始体验'})).toBeNull();
  expect(screen.queryByRole('button', {name: '重播预览'})).toBeNull();
  await waitFor(() => expect(media.play).toHaveBeenCalledTimes(2));
  fireEvent.loadedData(replayed);
  await act(async () => { resolvePlay(); });
  expect(replayed.className).toContain('hub-experience-intro-video--ready');
  fireEvent.ended(replayed);
  expect(screen.getByRole('button', {name: '开始体验'})).toBeTruthy();
  expect(screen.getByRole('button', {name: '重播预览'})).toBeTruthy();

  fireEvent.click(screen.getByRole('button', {name: '重播预览'}));
  fireEvent.error(container.querySelector<HTMLVideoElement>('.hub-experience-cover video')!);
  expect(screen.getByRole('button', {name: '开始体验'})).toBeTruthy();
  expect(screen.queryByRole('button', {name: '重播预览'})).toBeNull();
  unmount();

  media.play.mockRejectedValueOnce(new Error('NotAllowedError'));
  const view2 = renderDetail();
  await screen.findByRole('button', {name: '开始体验'});
  expect(screen.getByRole('button', {name: '重播预览'})).toBeTruthy();
  expect(view2.container.querySelector('.hub-experience-cover video')).toBeNull();
  view2.unmount();

  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({matches: true}));
  const view3 = renderDetail();
  await screen.findByRole('button', {name: '开始体验'});
  expect(screen.getByRole('button', {name: '重播预览'})).toBeTruthy();
  expect(view3.container.querySelector('.hub-experience-cover video')).toBeNull();
});

it('omits host-specific heading actions by default and renders a provided headingAction slot', async () => {
  const client = makeClient();
  const {rerender} = renderCommunity(<CatalogPage client={client}/>, {siteOrigin: 'https://example.com'});
  await screen.findByText('还没有公开模板');
  expect(document.querySelector('.hub-heading a[target="_blank"]')).toBeNull();

  rerender(wrap(<CatalogPage client={client}/>, {siteOrigin: 'https://example.com', headingAction: <a href="https://example.com/apply" target="_blank" rel="noopener noreferrer">Apply</a>}));
  const link = document.querySelector<HTMLAnchorElement>('.hub-heading a[target="_blank"]');
  expect(link?.textContent).toBe('Apply');
  expect(link?.href).toBe('https://example.com/apply');
});

it('shows back label and invokes goBack when entered in-app, and falls back to all templates on direct entry', async () => {
  const client = makeClient(), goBack = vi.fn(), navigate = vi.fn();
  const {rerender} = renderCommunity(<DetailPage client={client} templateId={detail.id} account={null}/>, {siteOrigin: 'https://motionharness.top', canGoBack: false, goBack, navigate});
  const directLink = await screen.findByRole('link', {name: '全部模板'});
  expect(directLink.getAttribute('href')).toBe('/templates/');
  fireEvent.click(directLink);
  expect(goBack).not.toHaveBeenCalled(); expect(navigate).toHaveBeenCalledWith('/templates/');

  navigate.mockClear();
  rerender(wrap(<DetailPage client={client} templateId={detail.id} account={null}/>, {siteOrigin: 'https://motionharness.top', canGoBack: true, goBack, navigate}));
  const backLink = screen.getByRole('link', {name: '返回'});
  expect(backLink.getAttribute('href')).toBe('/templates/');
  fireEvent.click(backLink, {metaKey: true}); expect(goBack).not.toHaveBeenCalled();
  fireEvent.click(backLink); expect(goBack).toHaveBeenCalledTimes(1);

  rerender(wrap(<DetailPage client={client} templateId={detail.id} account={null}/>, {siteOrigin: 'https://motionharness.top', locale: 'en', canGoBack: true, goBack, navigate}));
  expect(screen.getByRole('link', {name: 'Back'})).toBeTruthy();
});

it('restores cached catalog pagination and scroll position on back navigation without refetching, and syncs favorites', async () => {
  history.replaceState(null, '', '/templates/');
  let currentY = 0;
  Object.defineProperty(window, 'scrollY', {configurable: true, get: () => currentY});
  const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation((arg1: unknown, arg2?: number) => {
    currentY = typeof arg1 === 'object' && arg1 && 'top' in arg1 ? Number((arg1 as {top?: number}).top ?? 0) : Number(arg2 ?? 0);
  });

  const card1 = makeCard({title: 'Page One Item', favoriteCount: 2});
  const card2 = makeCard({id: 'Lm4kP2qa', versionId: 'Zp8nW4kv', versionNumber: 2, title: 'Page Two Item', author: 'B', projectType: 'pro', coverUrl: 'https://example.com/2.png', favoriteCount: 5});
  const detail2: TemplateDetail = {...detail, id: card2.id, versionId: card2.versionId, versionNumber: card2.versionNumber, title: card2.title, favoriteCount: 5};
  const savedCards = new Map<string, TemplateCard>();
  const client = makeClient({
    catalog: vi.fn(async (input: {cursor?: string}) => input.cursor === 'cursor-2' ? {items: [card2], nextCursor: null} : {items: [card1], nextCursor: 'cursor-2'}),
    template: vi.fn(async () => detail2),
    favorites: vi.fn(async () => ({userId: 'u1', items: [...savedCards.values()], unavailableTemplateIds: []})),
    favorite: vi.fn(async (id: string, saved: boolean) => { if (saved) savedCards.set(id, id === card2.id ? card2 : card1); else savedCards.delete(id); return saved; }),
  });

  const cache = createCommunityViewCache(), account: DetailAccount = {userId: 'u1', identityKey: 'k1'};
  function Harness() {
    const nav = useSpaNavigation('test-community');
    const parsed = parseTemplateDetail(new URL(nav.href, location.origin));
    return wrap(
      parsed ? <DetailPage key={parsed.templateId} client={client} templateId={parsed.templateId} versionId={parsed.versionId} account={account}/> : <CatalogPage key={nav.entryKey} client={client} account={account}/>,
      {siteOrigin: location.origin, navigate: nav.push, canGoBack: nav.canGoBack, goBack: nav.goBack, viewCache: cache, paginationStore: nav.paginationStore, onViewReady: nav.notifyViewReady, onFavoriteChange: (id, saved, count) => cache.patchFavorite(id, saved, count)},
    );
  }

  render(<Harness/>);
  await screen.findByText('Page One Item');
  fireEvent.click(screen.getByRole('button', {name: '下一页'}));
  await screen.findByText('Page Two Item');
  expect(client.catalog).toHaveBeenCalledTimes(2); expect(client.home).toHaveBeenCalledTimes(1);

  currentY = 1280;
  fireEvent.click(screen.getByText('Page Two Item').closest('a')!);
  await screen.findByRole('link', {name: '返回'});
  expect(currentY).toBe(0);

  const favoriteButton = screen.getByRole('button', {name: '收藏模板 (5)'}) as HTMLButtonElement;
  await vi.waitFor(() => expect(favoriteButton.disabled).toBe(false));
  fireEvent.click(favoriteButton);
  await screen.findByRole('button', {name: '取消收藏 (6)'});
  const catalogCallsBeforeBack = vi.mocked(client.catalog).mock.calls.length;

  const backSpy = vi.spyOn(history, 'back').mockImplementation(() => {
    const snapshots = JSON.parse(sessionStorage.getItem('mh.community.nav.snapshots.v1') ?? '{}') as {order?: string[]};
    history.replaceState({__mhNav: {key: snapshots.order?.[0] ?? '', index: 0, scope: 'test-community'}}, '', '/templates/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

  fireEvent.click(screen.getByRole('link', {name: '返回'}));
  expect(backSpy).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Page Two Item')).toBeTruthy();
  const syncedFavoriteButton = await screen.findByRole('button', {name: '取消收藏 (6)'});
  expect(syncedFavoriteButton.getAttribute('aria-pressed')).toBe('true');
  expect(syncedFavoriteButton.querySelector('.hub-web-grid-fav-count')?.textContent).toBe('6');
  expect(screen.getByRole('button', {name: '上一页'}).hasAttribute('disabled')).toBe(false);
  expect(client.home).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(catalogCallsBeforeBack);
  expect(scrollToSpy).toHaveBeenLastCalledWith({top: 1280, behavior: 'instant'});
});

it('switches spotlight hero items, toggles card favorites, triggers login when signed out, jumps pages, and revalidates on externalSyncSeq', async () => {
  const hot1 = makeCard({id: 'hot01', versionId: 'vh1', title: 'Hot Alpha', projectType: 'pro', coverUrl: 'https://example.com/h1.png', favoriteCount: 10});
  const hot2 = makeCard({id: 'hot02', versionId: 'vh2', versionNumber: 2, title: 'Hot Beta', author: 'B', coverUrl: 'https://example.com/h2.png', favoriteCount: 8});
  const page1Card = makeCard({id: 'cat01', versionId: 'vc1', title: 'Catalog One', author: 'C', coverUrl: 'https://example.com/c1.png', favoriteCount: 3});
  const page2Card = makeCard({id: 'cat02', versionId: 'vc2', title: 'Catalog Two', author: 'D', projectType: 'pro', coverUrl: 'https://example.com/c2.png', favoriteCount: 4});
  const page3Card = makeCard({id: 'cat03', versionId: 'vc3', title: 'Catalog Three', author: 'E', coverUrl: 'https://example.com/c3.png', favoriteCount: 1});
  let syncGeneration = 0;
  const savedIds = new Set<string>();
  const client = makeClient({
    home: vi.fn(async () => ({weeklyHot: [hot1, hot2], featured: [], hasMoreFeatured: false, facets: {purposes: {product_showcase: 72}, styles: {}}})),
    catalog: vi.fn(async (input: {cursor?: string}) => input.cursor === 'c2' ? {items: [page2Card], nextCursor: 'c3'} : input.cursor === 'c3' ? {items: [page3Card], nextCursor: null} : {items: [{...page1Card, title: syncGeneration > 0 ? 'Catalog One Synced' : page1Card.title}], nextCursor: 'c2'}),
    favorites: vi.fn(async () => ({userId: 'u1', items: savedIds.has(page1Card.id) ? [page1Card] : [], unavailableTemplateIds: []})),
    favorite: vi.fn(async (id: string, saved: boolean) => { if (saved) savedIds.add(id); else savedIds.delete(id); return saved; }),
  });

  const onFavoriteChange = vi.fn(), requestLogin = vi.fn(), account: DetailAccount = {userId: 'u1', identityKey: 'k1'};
  const providerProps = {siteOrigin: 'https://motionharness.top', onFavoriteChange, requestLogin};
  const {container, rerender} = renderCommunity(<CatalogPage client={client} account={account} externalSyncSeq={0}/>, providerProps, 'dark');

  await screen.findByText('Catalog One');
  expect(container.querySelector('.hub-web-hero-title')?.textContent).toBe('Hot Alpha');
  const railButtons = container.querySelectorAll<HTMLButtonElement>('[data-telemetry-id="website.catalog.spotlight.select"]');
  expect(railButtons).toHaveLength(2); expect(railButtons[0].getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(railButtons[1]);
  expect(container.querySelector('.hub-web-hero-title')?.textContent).toBe('Hot Beta');
  expect(railButtons[1].getAttribute('aria-pressed')).toBe('true');

  const favBtn = await screen.findByRole('button', {name: '收藏模板 (3)'}) as HTMLButtonElement;
  await vi.waitFor(() => expect(favBtn.disabled).toBe(false));
  fireEvent.click(favBtn);
  const savedBtn = await screen.findByRole('button', {name: '取消收藏 (4)'});
  expect(savedBtn.getAttribute('aria-pressed')).toBe('true');
  expect(onFavoriteChange).toHaveBeenCalledWith('cat01', true, 4);

  fireEvent.click(savedBtn);
  const unsavedBtn = await screen.findByRole('button', {name: '收藏模板 (3)'});
  expect(unsavedBtn.getAttribute('aria-pressed')).toBe('false');
  expect(onFavoriteChange).toHaveBeenCalledWith('cat01', false, 3);

  fireEvent.change(screen.getByLabelText('跳转到指定页码'), {target: {value: '3'}});
  fireEvent.click(screen.getByRole('button', {name: '跳转'}));
  await screen.findByText('Catalog Three');
  fireEvent.click(screen.getByRole('button', {name: '第 1 页'}));
  await screen.findByText('Catalog One');

  syncGeneration = 1;
  const homeCallsBeforeSync = vi.mocked(client.home).mock.calls.length;
  rerender(wrap(<CatalogPage client={client} account={account} externalSyncSeq={1}/>, providerProps, 'dark'));
  await screen.findByText('Catalog One Synced');
  expect(vi.mocked(client.home).mock.calls.length).toBeGreaterThan(homeCallsBeforeSync);

  rerender(wrap(<CatalogPage client={client} account={null} externalSyncSeq={1}/>, providerProps, 'dark'));
  fireEvent.click(await screen.findByRole('button', {name: '收藏模板 (3)'}));
  expect(requestLogin).toHaveBeenCalledTimes(1);
});

it('invalidates favorites cache after mutation and consumes cross-page handoff only for matching path', async () => {
  const cache = createCommunityViewCache(), favItem = makeCard({title: 'Saved Item', favoriteCount: 1});
  const client = makeClient({
    favorites: vi.fn().mockResolvedValueOnce({userId: 'u1', items: [favItem], unavailableTemplateIds: []}).mockResolvedValueOnce({userId: 'u1', items: [], unavailableTemplateIds: []}),
    favorite: vi.fn(async () => false),
  });

  const first = renderCommunity(<FavoritesPage client={client} userId="u1"/>, {siteOrigin: 'https://motionharness.top', viewCache: cache});
  await screen.findByText('Saved Item'); first.unmount();

  const second = renderCommunity(<FavoritesPage client={client} userId="u1"/>, {siteOrigin: 'https://motionharness.top', viewCache: cache});
  expect(screen.getByText('Saved Item')).toBeTruthy(); expect(client.favorites).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', {name: '取消收藏'}));
  await screen.findByText('还没有收藏模板'); expect(client.favorites).toHaveBeenCalledTimes(2);
  second.unmount();

  markCrossPageHandoff('/templates/qXD96Wq4/studio/', 'src-1');
  expect(consumeCrossPageHandoff('/templates/other/studio')).toBe(false);
  expect(consumeCrossPageHandoff('/templates/qXD96Wq4/studio')).toBe(true);
  expect(consumeCrossPageHandoff('/templates/qXD96Wq4/studio')).toBe(true);
});

it('keeps favorite mutation alive across quick navigation to FavoritesPage and notifies mounted FavoritesPage', async () => {
  const card = makeCard({title: 'Quick Saved Item', favoriteCount: 4}), serverSaved = new Map<string, TemplateCard>();
  let resolveFavorite!: (saved: boolean) => void;
  const client = makeClient({
    catalog: vi.fn(async () => ({items: [card], nextCursor: null})),
    favorites: vi.fn(async () => ({userId: 'u1', items: [...serverSaved.values()], unavailableTemplateIds: []})),
    favorite: vi.fn((id: string) => new Promise<boolean>(resolve => {
      resolveFavorite = result => { if (result) serverSaved.set(id, card); else serverSaved.delete(id); resolve(result); };
    })),
  });
  const cache = createCommunityViewCache(), account: DetailAccount = {userId: 'u1', identityKey: 'k1'};
  function Harness() {
    const [page, setPage] = useState<'catalog' | 'favorites'>('catalog');
    return wrap(page === 'catalog' ? <CatalogPage client={client} account={account}/> : <FavoritesPage client={client} userId="u1"/>, {
      siteOrigin: 'https://motionharness.top', viewCache: cache,
      navigate: path => setPage(path.includes('favorites') ? 'favorites' : 'catalog'),
      onFavoriteChange: (id, saved, count) => cache.patchFavorite(id, saved, count),
    });
  }

  render(<Harness/>);
  const favBtn = await screen.findByRole('button', {name: '收藏模板 (4)'}) as HTMLButtonElement;
  await vi.waitFor(() => expect(favBtn.disabled).toBe(false));
  fireEvent.click(favBtn);
  fireEvent.click(screen.getByRole('link', {name: '我的收藏'}));
  await screen.findByText('还没有收藏模板');
  await act(async () => { resolveFavorite(true); });
  await screen.findByText('Quick Saved Item');
});

it('clears stale pagination cursors and exact last page after catalog refresh so page jumps do not skip items', async () => {
  const numCard = (num: number) => makeCard({id: `tpl${String(num).padStart(5, '0')}`, versionId: `ver${String(num).padStart(5, '0')}`, title: `Template #${num}`, author: 'Tester', coverUrl: `https://example.com/${num}.png`});
  let dataset: TemplateCard[] = Array.from({length: 72}, (_, index) => numCard(72 - index));
  const client = makeClient({
    home: vi.fn(async () => ({weeklyHot: [], featured: [], hasMoreFeatured: false, facets: {purposes: {product: dataset.length}, styles: {}}})),
    catalog: vi.fn(async (input: {cursor?: string}) => {
      const startIdx = input.cursor ? dataset.findIndex(item => item.id === input.cursor) : 0;
      const from = startIdx >= 0 ? startIdx : 0;
      return {items: dataset.slice(from, from + 24), nextCursor: dataset[from + 24]?.id ?? null};
    }),
    favorites: vi.fn(async () => ({userId: 'u1', items: [], unavailableTemplateIds: []})),
  });

  const cache = createCommunityViewCache();
  const {rerender} = renderCommunity(<CatalogPage client={client} externalSyncSeq={0}/>, {siteOrigin: 'https://motionharness.top', viewCache: cache});
  await screen.findByText('Template #72');
  fireEvent.click(screen.getByRole('button', {name: '下一页'})); await screen.findByText('Template #48');
  fireEvent.click(screen.getByRole('button', {name: '下一页'})); await screen.findByText('Template #24');
  fireEvent.click(screen.getByRole('button', {name: '第 1 页'})); await screen.findByText('Template #72');

  dataset = [numCard(73), ...dataset];
  rerender(wrap(<CatalogPage client={client} externalSyncSeq={1}/>, {siteOrigin: 'https://motionharness.top', viewCache: cache}));
  await screen.findByText('Template #73');
  expect(screen.getByRole('button', {name: '第 4 页'})).toBeTruthy();
  expect(screen.getByText('/ 4 页')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: '第 3 页'}));
  await screen.findByText('Template #25');
});

it('revalidates account favorites and drops stale local favoriteCount overrides when returning to catalog', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-11T00:00:00Z'));
  let serverCount = 4, serverSaved = false;
  const currentCard = () => makeCard({title: 'Synced Card', favoriteCount: serverCount});
  const client = makeClient({
    catalog: vi.fn(async () => ({items: [currentCard()], nextCursor: null})),
    favorites: vi.fn(async () => ({userId: 'u1', items: serverSaved ? [currentCard()] : [], unavailableTemplateIds: []})),
    favorite: vi.fn(async (_id: string, saved: boolean) => { serverSaved = saved; serverCount += saved ? 1 : -1; return saved; }),
  });

  const cache = createCommunityViewCache(), account: DetailAccount = {userId: 'u1', identityKey: 'k1'};
  renderCommunity(<CatalogPage client={client} account={account}/>, {
    siteOrigin: 'https://motionharness.top', viewCache: cache,
    onFavoriteChange: (id, saved, count) => cache.patchFavorite(id, saved, count),
  });
  await act(async () => { await vi.runAllTimersAsync(); });
  const initialBtn = screen.getByRole('button', {name: '收藏模板 (4)'}) as HTMLButtonElement;
  expect(initialBtn.disabled).toBe(false);
  await act(async () => { fireEvent.click(initialBtn); });
  expect(screen.getByRole('button', {name: '取消收藏 (5)'}).getAttribute('aria-pressed')).toBe('true');

  serverSaved = false; serverCount = 9;
  vi.advanceTimersByTime(31_000);
  Object.defineProperty(document, 'visibilityState', {value: 'visible', configurable: true});
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.runAllTimersAsync(); });
  expect(screen.getByRole('button', {name: '收藏模板 (9)'}).getAttribute('aria-pressed')).toBe('false');
  expect(client.favorites).toHaveBeenCalledTimes(2);
});

it('displays reusable parameters, components and copies the partial component reuse prompt', async () => {
  const {parseReusableSummary, CatalogGridCard} = await import('../src/template-community/index.js');
  expect(parseReusableSummary(null)).toBeUndefined();
  expect(parseReusableSummary({width: 1920, height: 1080, duration: 8, fps: 30, editableParams: ['主标题', ' '], components: ['线索卡片']})).toEqual({
    width: 1920, height: 1080, duration: 8, fps: 30, editableParams: ['主标题'], components: ['线索卡片'],
  });
  const proDetail: TemplateDetail = {
    ...detail,
    projectType: 'pro',
    purpose: 'explainer',
    author: 'Tester',
    reusable: {width: 1920, height: 1080, duration: 8, fps: 30, editableParams: ['主标题', '主题色'], components: ['线索卡片']},
  };
  const writeText = vi.fn<Clipboard['writeText']>(async () => {});
  Object.assign(navigator, {clipboard: {writeText}});
  const client = {template: async () => proDetail, favorites: async () => ({userId: 'same', items: [], unavailableTemplateIds: []})} as unknown as CommunityClient;
  const {unmount} = render(<CommunityProvider siteOrigin="https://motionharness.top" locale="zh-CN">
    <CatalogGridCard template={proDetail}/>
  </CommunityProvider>);
  expect(screen.getByText('讲解说明 · 2 项可调 · Tester')).toBeTruthy();
  unmount();

  render(<CommunityProvider siteOrigin="https://motionharness.top" locale="zh-CN">
    <DetailPage client={client} templateId={proDetail.id} account={null}/>
  </CommunityProvider>);
  expect(await screen.findByText('1920 × 1080')).toBeTruthy();
  expect(screen.getByText('8 秒 · 30 fps')).toBeTruthy();
  expect(screen.getByText('主标题')).toBeTruthy();
  expect(screen.getByText('线索卡片')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: '复用其中组件'}));
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.lastCall?.[0]).toContain('mh hub import "https://motionharness.top/templates/t/qXD96Wq4/?version=2" --directory ".tmp/hub-ref-component" --no-open');
});
